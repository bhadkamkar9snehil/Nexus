// Cua Driver is always the newest release (owner rule 2026-12-29): no file names a version, and a new one is taken at once.
//   node cua-release.mjs            the newest release as JSON; builds and tests read it once and pass it on in NEXUS_CUA_RELEASE
//   node cua-release.mjs refresh    bring the driver of this installation to it (Windows)
// Nothing looks for new drivers by itself: the owner asks for an update, and an agent runs refresh (owner rule 2026-12-29).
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
const REPOSITORY = 'https://github.com/trycua/cua', PREFIX = 'cua-driver-rs-v', RELEASE = 'https://api.github.com/repos/trycua/cua/releases/tags/';
const FILES = { 'win-x64': v => `cua-driver-rs-${v}-windows-x86_64-cli.zip`, 'darwin-arm64': v => `cua-driver-rs-${v}-darwin-arm64-cli.tar.gz` };

export function newer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
/** Plain numbered versions in Git's list of tags, newest first. Nightlies have a longer tag. */
const versionsIn = text => [...new Set([...text.matchAll(/refs\/tags\/cua-driver-rs-v(\d+\.\d+\.\d+)(?=\s|$)/g)].map(found => found[1]))].sort((a, b) => newer(a, b) ? -1 : 1);

const line = text => (text.length + 4).toString(16).padStart(4, '0') + text;
/** Every tagged driver version, newest first. Cua publishes many other packages in the same place, so its list of the last 100 releases
 * can be without a driver. Git answers for one kind of tag, without the hourly limit of the GitHub API. */
export async function driverVersions(ask = fetch) {
  const reply = await ask(REPOSITORY + '.git/git-upload-pack', { method: 'POST', signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/x-git-upload-pack-request', 'Git-Protocol': 'version=2', 'User-Agent': 'nexus' },
    body: line('command=ls-refs\n') + '0001' + line(`ref-prefix refs/tags/${PREFIX}\n`) + '0000' });
  if (!reply.ok) throw new Error('GitHub answered HTTP ' + reply.status + ' for the Cua Driver versions');
  return versionsIn(await reply.text());
}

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

/** Address and checksum of the files of one release, or undefined while one is missing. */
export function filesOf(release, version) {
  const found = Object.entries(FILES).map(([platform, name]) => {
    const file = release.assets.find(asset => asset.name === name(version)), sha256 = /^sha256:([a-f0-9]{64})$/.exec(file?.digest ?? '')?.[1];
    return sha256 && [platform, { url: file.browser_download_url, sha256 }];
  });
  if (!release.draft && found.every(Boolean)) return { version, ...Object.fromEntries(found) };
}
/** The newest driver that has a checksum for every system. */
export async function latestCua(ask = fetch) {
  if (process.env.NEXUS_CUA_RELEASE) return JSON.parse(process.env.NEXUS_CUA_RELEASE);
  for (const version of (await driverVersions(ask)).slice(0, 10)) {
    const reply = await ask(RELEASE + PREFIX + version, { signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': 'nexus', ...(process.env.GH_TOKEN ? { Authorization: 'Bearer ' + process.env.GH_TOKEN } : {}) } });
    if (reply.status === 404) continue; // tagged, not published yet
    if (!reply.ok) throw new Error('GitHub answered HTTP ' + reply.status + ' for the Cua Driver release ' + version);
    const found = filesOf(await reply.json(), version);
    if (found) return found;
  }
  throw new Error('No Cua Driver release has files for every system');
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
  // The copies that agents still run cannot be deleted yet; the next start or update tries again.
  for (const name of await readdir(runtime)) if (/^(cua-driver.*\.nexus-old\.\d+|\.cua-next-.+)$/.test(name)) await rm(join(runtime, name), { recursive: true, force: true }).catch(() => {});
}
/** A held desktop lock means that an agent is clicking or typing through the service right now. */
const desktopBusy = () => stat(join(process.env.NEXUS_LOCK_DIR ?? join(accountFolder(), 'locks'), 'desktop.lock')).then(file => Date.now() - file.mtimeMs < 10_000, () => false);

async function restartService(exe) {
  await run(exe, ['stop'], { windowsHide: true, timeout: 30_000 }).catch(() => {});
  await run(exe, ['autostart', 'kick'], { windowsHide: true, timeout: 30_000 }).catch(() => {}); // the supervisor starts it within a minute otherwise
}
/** Brings the installed driver to the newest release. */
export async function refreshCua(root, { latest = latestCua, restart = restartService } = {}) {
  const runtime = join(root, 'runtime'), exe = join(runtime, PROGRAMS[0]);
  if (process.platform !== 'win32' || !existsSync(exe)) return;
  await removeOld(runtime);
  const release = await latest(), current = await programVersion(exe);
  if (!newer(release.version, current)) return;
  const folder = join(runtime, '.cua-next-' + randomUUID()); // the same drive, so the new files are renamed into place
  await mkdir(folder);
  try {
    const files = await download(release['win-x64'], folder);
    try { await checkSignature(files); await checkTools(files[0]); }
    catch (error) { throw new Error(`Cua Driver ${release.version} was not installed: ${error.message}`); }
    for (let i = 0; await desktopBusy(); i++) { if (i > 60) throw new Error('The desktop stayed in use'); await sleep(5000); }
    await replacePrograms(runtime, files);
  } finally { await rm(folder, { recursive: true, force: true }).catch(() => {}); }
  await restart(exe);
  return { from: current, to: release.version };
}

if (process.argv[1] === import.meta.filename) {
  if (process.argv[2] === 'refresh') { const done = await refreshCua(import.meta.dirname); console.log(done ? `Cua Driver ${done.from} -> ${done.to}` : 'Cua Driver is on its newest release.'); }
  else console.log(JSON.stringify(await latestCua()));
}
