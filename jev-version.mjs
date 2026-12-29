// Which Jev version answers. A version seen for the first time is written here; the service then runs the quality set once (jev-quality.mjs).
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretsFolder } from './data-folder.mjs';

export const versionFile = root => join(secretsFolder(root), 'jev-version.json');
const seen = new Set(); // versions this process has already looked up

export function readVersions(root) {
  try { const value = JSON.parse(readFileSync(versionFile(root), 'utf8')); return value && typeof value.versions === 'object' ? value : { versions: {} }; }
  catch { return { versions: {} }; }
}
export function writeVersions(root, value) {
  const file = versionFile(root), temporary = `${file}.${process.pid}.tmp`;
  if (!existsSync(secretsFolder(root))) mkdirSync(secretsFolder(root), { recursive: true });
  writeFileSync(temporary, JSON.stringify(value, null, 1));
  renameSync(temporary, file);
}
/** Never holds up or fails the call that brought the answer. */
export function noteVersion(root, model) {
  if (typeof model !== 'string' || !/^[\w.-]{1,60}$/.test(model) || seen.has(model)) return false;
  seen.add(model);
  try {
    const state = readVersions(root);
    const known = Object.hasOwn(state.versions, model);
    if (!known) state.versions[model] = { first_seen: new Date().toISOString() };
    if (!known || state.current !== model) writeVersions(root, { ...state, current: model });
    return !known;
  } catch { return false; }
}

const RUNNING_MS = 10 * 60_000, RUN_MS = 5 * 60_000;
const isRunning = entry => Date.now() - Date.parse(entry?.running ?? 0) < RUNNING_MS;
/** Another of the owner's computers may have measured this version already, or be doing it now. */
async function elsewhere(root, version, peers, call) {
  const replies = await Promise.all(peers.map(async peer => {
    try { return JSON.parse((await call(root, peer, { action: 'call', name: 'judge_accuracy', arguments: {} })).json.content[0].text).versions?.[version]; } catch { return undefined; }
  }));
  return replies.find(entry => entry?.quality) ?? replies.find(isRunning);
}
function store(root, version, change) {
  const state = readVersions(root);
  state.versions[version] = { ...state.versions[version], ...change };
  writeVersions(root, state);
}
/** What the owner should know when the new version does worse than the one before it. */
export function worse(quality, before) {
  if (!before || (quality.correct >= before.correct && quality.confident_mistakes <= before.confident_mistakes)) return undefined;
  return `${quality.correct} of ${quality.cases} test questions right (before: ${before.correct}), ${quality.confident_mistakes} confident mistakes (before: ${before.confident_mistakes}). Nexus keeps using the new version.`;
}
/** Measures a version that has no score yet. Returns true while another computer is still measuring it. */
export async function checkNewVersion(root, { measure, peers, call, notify }) {
  const { versions } = readVersions(root), version = Object.keys(versions).find(name => !versions[name].quality && !isRunning(versions[name]) && !(versions[name].failures >= 3));
  if (!version) return Object.values(versions).some(entry => !entry.quality && isRunning(entry));
  const known = await elsewhere(root, version, await peers(root), call);
  if (known) { if (known.quality) store(root, version, { quality: known.quality }); return !known.quality; }
  store(root, version, { running: new Date().toISOString() });
  let quality;
  try { quality = await measure(version); } catch { /* offline or no key: tried again later */ }
  if (!quality || quality.errors) { store(root, version, { running: undefined, failures: (versions[version].failures ?? 0) + 1 }); return false; }
  store(root, version, { running: undefined, failures: undefined, quality });
  const before = Object.values(versions).map(entry => entry.quality).filter(Boolean).sort((a, b) => a.at.localeCompare(b.at)).at(-1), problem = worse(quality, before);
  if (problem) notify(`Jev ${version.replace(/^jev-/, '')} scores lower`, problem, 'settings');
  return false;
}
/** Runs the quality set in a program of its own, so the service never loads the Jev library. */
async function measureApart() {
  const { execFile } = await import('node:child_process'), { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, 'jev-use/cli.mjs'), 'judge_accuracy', '{"action":"run"}'], { windowsHide: true, timeout: RUN_MS, maxBuffer: 1024 * 1024 });
  const { status, ...quality } = JSON.parse(stdout);
  return quality;
}
export async function startVersionCheck(root, { log = () => {} } = {}) {
  const [{ whenChanged }, { ownRoutes }, { callPeerTools }, { notify }] = await Promise.all([import('./coordination-lock.mjs'), import('./peers.mjs'), import('./peer-tools.mjs'), import('./notify.mjs')]);
  let modified;
  return whenChanged(async () => {
    const now = statSync(versionFile(root), { throwIfNoEntry: false })?.mtimeMs;
    if (now === modified) return;
    const busy = await checkNewVersion(root, { measure: measureApart, peers: async () => (await ownRoutes(root)).map(peer => peer.name), call: callPeerTools, notify });
    if (!busy) modified = statSync(versionFile(root), { throwIfNoEntry: false })?.mtimeMs;
    return busy;
  }, { folders: [secretsFolder(root)], ms: 60_000, onError: error => log('Jev quality check: ' + error.message) });
}
