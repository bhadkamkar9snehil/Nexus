// Cua Driver is always the newest release (owner rule 2026-12-29): no file names a version, and a new one is taken at once.
//   node cua-release.mjs            the newest release as JSON; builds and tests read it once and pass it on in NEXUS_CUA_RELEASE
//   node cua-release.mjs refresh    bring the driver of this installation to it (Windows)
// An installed Nexus looks every hour and replaces its own driver, so a new driver does not wait for a Nexus release.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { accountFolder } from './data-folder.mjs';

const run = promisify(execFile), PROGRAMS = ['cua-driver.exe', 'cua-driver-uia.exe'], MANIFEST = 'SHA256.json';
const RELEASES = 'https://api.github.com/repos/trycua/cua/releases?per_page=100';
const FILES = { 'win-x64': v => `cua-driver-rs-${v}-windows-x86_64-cli.zip`, 'darwin-arm64': v => `cua-driver-rs-${v}-darwin-arm64-cli.tar.gz` };

/** Every tool and argument Nexus sends through the shared service, and the ones agents use through desktop. */
export const SERVICE = {
  list_windows: ['session'],
  launch_app: ['aumid', 'session'],
  get_window_state: ['pid', 'window_id', 'full_output', 'include_accessibility_tree', 'include_screenshot', 'session'],
  click: ['pid', 'window_id', 'element_token', 'delivery_mode', 'session'],
  set_value: ['pid', 'window_id', 'element_token', 'value', 'session'],
  press_key: ['pid', 'window_id', 'key', 'modifiers', 'delivery_mode', 'session'],
};
export const AGENT = { apps: ['select'], browser: ['steps', 'query'], computer: ['view', 'actions'] };
/** The first thing Nexus needs that this driver no longer offers, or undefined. */
export function missing(tools, expected) {
  for (const [name, properties] of Object.entries(expected)) {
    const schema = tools.find(tool => tool.name === name)?.inputSchema;
    if (!schema) return `Tool removed: ${name}`;
    const gone = properties.find(property => !(property in (schema.properties ?? {})));
    if (gone) return `Argument removed: ${name}.${gone}`;
  }
}

export function newer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
/** The newest plain numbered release that has a checksum for every system. Cua marks all driver releases as pre-releases; nightlies have a longer tag. */
export function newestCua(releases) {
  let best;
  for (const release of releases) {
    const version = /^cua-driver-rs-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
    if (!version || release.draft || best && !newer(version, best.version)) continue;
    const found = Object.entries(FILES).map(([platform, name]) => {
      const file = release.assets.find(asset => asset.name === name(version)), sha256 = /^sha256:([a-f0-9]{64})$/.exec(file?.digest ?? '')?.[1];
      return sha256 && [platform, { url: file.browser_download_url, sha256 }];
    });
    if (found.every(Boolean)) best = { version, ...Object.fromEntries(found) };
  }
  return best;
}
let known, etag;
/** Asks GitHub. An unchanged list costs nothing: GitHub answers 304 and does not count it. */
export async function latestCua() {
  if (process.env.NEXUS_CUA_RELEASE) return JSON.parse(process.env.NEXUS_CUA_RELEASE);
  const reply = await fetch(RELEASES, { signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': 'nexus',
    ...(etag ? { 'If-None-Match': etag } : {}), ...(process.env.GH_TOKEN ? { Authorization: 'Bearer ' + process.env.GH_TOKEN } : {}) } });
  if (reply.status === 304) return known;
  if (!reply.ok) throw new Error('GitHub answered HTTP ' + reply.status + ' for the Cua Driver releases');
  const found = newestCua(await reply.json());
  if (!found) throw new Error('No Cua Driver release has files for every system');
  etag = reply.headers.get('etag');
  return known = found;
}

const programVersion = async exe => /(\d+\.\d+\.\d+)/.exec((await run(exe, ['--version'], { windowsHide: true, timeout: 20_000 })).stdout)?.[1];
/** The tools a driver offers when it is started with these arguments. */
export async function toolsOf(exe, args) {
  const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const timer = setTimeout(() => child.kill(), 20_000);
  child.stdin.on('error', () => {});
  try {
    const failed = new Promise((_, reject) => child.once('error', reject));
    const answer = (async () => {
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nexus-cua-check', version: '1.0.0' } } });
      for await (const line of createInterface({ input: child.stdout })) {
        const message = JSON.parse(line);
        if (message.id === 1) { send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/list' }); }
        if (message.id === 2) return message.result.tools;
      }
      throw new Error('The Cua Driver gave no list of its tools');
    })();
    return await Promise.race([answer, failed]);
  } finally { clearTimeout(timer); child.kill(); }
}
/** Throws unless this driver has everything Nexus uses. It opens no window and touches no app. */
async function checkTools(exe) {
  const pipe = '\\\\.\\pipe\\nexus-cua-check-' + randomUUID();
  const service = spawn(exe, ['serve', '--no-overlay', '--socket', pipe], { windowsHide: true, stdio: 'ignore' });
  service.on('error', () => {});
  try {
    for (let i = 0; i < 100 && !existsSync(pipe); i++) await sleep(100);
    const gone = missing(await toolsOf(exe, ['mcp', '--legacy-mcp', '--socket', pipe]), SERVICE) ?? missing(await toolsOf(exe, ['mcp', '--grant', 'existing-profile']), AGENT);
    if (gone) throw new Error(gone);
  } finally { service.kill(); }
}
async function checkSignature(files) {
  const script = '$ErrorActionPreference="Stop"; foreach ($f in $env:NEXUS_FILES -split "\\|") { $s = Get-AuthenticodeSignature -LiteralPath $f; if ($s.Status -ne "Valid" -or $s.SignerCertificate.Subject -notlike \'CN="Cua AI, Inc.",*\') { throw "$f is not signed by Cua AI, Inc." } }';
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  // Another PowerShell's module path would keep Windows PowerShell from loading its own security module.
  const { PSModulePath, ...env } = process.env;
  await run(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 60_000, env: { ...env, NEXUS_FILES: files.join('|') } });
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function download({ url, sha256 }, folder) {
  const reply = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!reply.ok) throw new Error('HTTP ' + reply.status + ' for the Cua Driver download');
  const bytes = Buffer.from(await reply.arrayBuffer());
  if (digest(bytes) !== sha256) throw new Error('The Cua Driver download does not match its checksum');
  await writeFile(join(folder, 'driver.zip'), bytes);
  await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/tar.exe'), ['-xf', join(folder, 'driver.zip'), '-C', folder], { windowsHide: true, timeout: 60_000 });
  const files = await readdir(folder, { recursive: true });
  return PROGRAMS.map(name => {
    const file = files.find(entry => entry.split(/[\\/]/).at(-1) === name);
    if (!file) throw new Error(name + ' is missing from the Cua Driver download');
    return join(folder, file);
  });
}
/** Puts the new programs in place of the old ones. A program that runs can be renamed, so agents keep the old one until they reconnect. */
async function replacePrograms(runtime, files) {
  const mark = '.nexus-old.' + Date.now(), moved = [], list = join(runtime, MANIFEST), before = await readFile(list, 'utf8');
  const entries = JSON.parse(before.replace(/^\ufeff/, ''));
  for (const [i, name] of PROGRAMS.entries()) entries.find(entry => entry.name === name).sha256 = digest(await readFile(files[i])).toUpperCase();
  try {
    for (const [i, name] of PROGRAMS.entries()) {
      const place = join(runtime, name);
      await rename(place, place + mark);
      moved.push(place);
      await rename(files[i], place);
    }
    await writeFile(list, JSON.stringify(entries, null, 4));
  } catch (error) {
    for (const place of moved) { await rm(place, { force: true }); await rename(place + mark, place); }
    await writeFile(list, before);
    throw error;
  }
}
async function removeOld(runtime) {
  // The copies that agents still run cannot be deleted yet; the next check tries again.
  for (const name of await readdir(runtime)) if (/^(cua-driver.*\.nexus-old\.\d+|\.cua-next-.+)$/.test(name)) await rm(join(runtime, name), { recursive: true, force: true }).catch(() => {});
}
/** A held desktop lock means that an agent is clicking or typing through the service right now. */
const desktopBusy = () => stat(join(process.env.NEXUS_LOCK_DIR ?? join(accountFolder(), 'locks'), 'desktop.lock')).then(file => Date.now() - file.mtimeMs < 10_000, () => false);

async function restartService(exe) {
  await run(exe, ['stop'], { windowsHide: true, timeout: 30_000 }).catch(() => {});
  await run(exe, ['autostart', 'kick'], { windowsHide: true, timeout: 30_000 }).catch(() => {}); // the supervisor starts it within a minute otherwise
}
let refused; // a release that failed its checks is not downloaded again every hour
/** Brings the installed driver to the newest release. Answers the new version, or undefined when nothing changed. */
export async function refreshCua(root, { latest = latestCua, restart = restartService } = {}) {
  const runtime = join(root, 'runtime'), exe = join(runtime, PROGRAMS[0]);
  if (process.platform !== 'win32' || !existsSync(exe)) return;
  await removeOld(runtime);
  const release = await latest(), current = await programVersion(exe);
  if (!newer(release.version, current) || release.version === refused) return;
  const folder = join(runtime, '.cua-next-' + randomUUID()); // the same drive, so the new files are renamed into place
  await mkdir(folder);
  try {
    const files = await download(release['win-x64'], folder);
    try { await checkSignature(files); await checkTools(files[0]); }
    catch (error) { refused = release.version; throw new Error(`Cua Driver ${release.version} was not installed: ${error.message}`); }
    for (let i = 0; await desktopBusy(); i++) { if (i > 60) throw new Error('The desktop stayed in use; the next check tries again'); await sleep(5000); }
    await replacePrograms(runtime, files);
  } finally { await rm(folder, { recursive: true, force: true }).catch(() => {}); }
  await restart(exe);
  return { from: current, to: release.version };
}

if (process.argv[1] === import.meta.filename) {
  if (process.argv[2] === 'refresh') { const done = await refreshCua(import.meta.dirname); console.log(done ? `Cua Driver ${done.from} -> ${done.to}` : 'Cua Driver is on its newest release.'); }
  else console.log(JSON.stringify(await latestCua()));
}
