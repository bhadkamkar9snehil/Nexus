// Installs Nexus on a Mac and changes from one version to another. Each version has its own folder; `versions/current` names the one in use.
// A version that does not come up healthy is left again at once, and the one before it keeps running.
//   node mac/install.mjs <archive.tar.gz> <sha256>    install this file
//   node mac/install.mjs                              finish the installation this file belongs to (used after unpacking by hand)
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, cp, mkdir, open, readFile, readdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { accountFolder } from '../data-folder.mjs';
import { appBuild, buildApp, installedBuild, replaceApp, restart } from './app.mjs';
import { connectAgents } from './agents.mjs';
import { fileHash } from './releases.mjs';

const exec = promisify(execFile), VERSION = /^\d+\.\d+\.\d+(-[\w.]+)?$/, HEALTHY_MS = 90_000, STEADY_MS = 12_000;
const versions = () => join(accountFolder(), 'versions'), current = () => join(versions(), 'current'), stateFile = () => join(accountFolder(), 'updates.json');
const running = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function updateState() { try { return JSON.parse(await readFile(stateFile(), 'utf8')); } catch { return {}; } }
export async function saveUpdateState(change) {
  const next = { ...await updateState(), ...change }, temporary = stateFile() + `.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(next, null, 1));
  await rename(temporary, stateFile());
  return next;
}
export async function currentFolder() { try { return realpathSync(current()); } catch { return undefined; } }

/** Only one installation at a time. A lock left by a program that ended is taken over. */
async function locked(work) {
  const path = join(accountFolder(), 'update.lock');
  await mkdir(accountFolder(), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try { const file = await open(path, 'wx'); await file.writeFile(String(process.pid)); await file.close(); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = Number(await readFile(path, 'utf8').catch(() => 0));
      if (attempt || (owner && running(owner))) throw new Error('Another Nexus update is already running.');
      await rm(path, { force: true });
    }
  }
  try { return await work(); } finally { await rm(path, { force: true }); }
}

/** Every file must be the one the release was built with, and nothing may be extra. */
export async function verifyPayload(folder) {
  const listed = new Map((await readFile(join(folder, 'payload.sha256'), 'utf8')).trim().split('\n').map(line => [line.slice(66).replaceAll('\\', '/'), line.slice(0, 64).toLowerCase()]));
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() || entry.isSymbolicLink())
    .map(entry => ({ path: join(entry.parentPath, entry.name), link: entry.isSymbolicLink() })).map(file => ({ ...file, name: relative(folder, file.path) })).filter(file => file.name !== 'payload.sha256');
  const wrong = [], left = [...files];
  if (files.length !== listed.size) wrong.push(`${files.length} files instead of ${listed.size}`);
  await Promise.all(Array.from({ length: 8 }, async () => { for (let file; (file = left.pop());) if (file.link || listed.get(file.name) !== await fileHash(file.path)) wrong.push(file.name); }));
  if (wrong.length) throw new Error('This Nexus package is damaged: ' + wrong.slice(0, 3).join(', '));
}
/** An archive made on Windows does not say which files are programs; their first bytes do. */
async function markPrograms(folder) {
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !/\.\w+$/.test(entry.name));
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name), file = await open(path), { buffer } = await file.read(Buffer.alloc(4), 0, 4, 0);
    await file.close();
    if (buffer.readUInt32LE() === 0xfeedfacf) await chmod(path, 0o755);
  }
}
async function unpack(archive, sha256) {
  if (await fileHash(archive) !== sha256.toLowerCase()) throw new Error('This Nexus package does not match its checksum, so it was not installed.');
  const work = join(versions(), `.unpack-${process.pid}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    await exec('/usr/bin/tar', ['-xzf', archive, '-C', work]);
    const folder = join(work, 'nexus'), version = (await readFile(join(folder, 'VERSION'), 'utf8')).trim();
    if (!VERSION.test(version)) throw new Error('This Nexus package has no valid version.');
    await verifyPayload(folder);
    await markPrograms(folder);
    const place = join(versions(), version);
    if (await currentFolder() === place) throw new Error(`Nexus ${version} is already installed.`);
    await rm(place, { recursive: true, force: true });
    await rename(folder, place);
    return place;
  } finally { await rm(work, { recursive: true, force: true }); }
}
async function pointTo(folder) {
  const link = current() + `.${process.pid}`;
  await rm(link, { force: true });
  await symlink(folder.split('/').at(-1), link);
  await rename(link, current());
}

const status = () => fetch('http://127.0.0.1:8769/monitor-status', { signal: AbortSignal.timeout(2000) }).then(reply => reply.json()).catch(() => null);
/** The service must answer from this version and stay up, and its agent server must offer its tools. */
async function healthy(folder) {
  const deadline = Date.now() + HEALTHY_MS;
  let first;
  while (Date.now() < deadline) {
    const now = await status();
    if (now?.root !== folder) first = undefined;
    else if (first?.pid !== now.pid) first = { pid: now.pid, at: Date.now() };
    else if (Date.now() - first.at >= STEADY_MS) return agentServerWorks(folder);
    await sleep(500);
  }
  throw new Error('The new version did not start.');
}
async function agentServerWorks(folder) {
  const call = exec(join(folder, 'runtime/node'), [join(folder, 'jev-use/start.mjs')], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  call.child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  const { stdout } = await call.catch(() => { throw new Error('The new version cannot serve agents.'); });
  if (!JSON.parse(stdout.split('\n')[0]).result?.tools?.length) throw new Error('The new version offers no tools.');
}

/** Older versions go, except the one before and any that an agent still uses. */
async function cleanUp(keep) {
  const { stdout } = await exec('/bin/ps', ['-axo', 'command=']);
  for (const name of await readdir(versions())) {
    const folder = join(versions(), name);
    if (name !== 'current' && !keep.includes(folder) && !stdout.includes(folder + '/')) await rm(folder, { recursive: true, force: true });
  }
}
/** Changes to an unpacked version. Any failure puts the version before it back, together with its app. */
export async function activate(folder, progress = () => {}) {
  const before = await currentFolder(), changed = await installedBuild() !== appBuild(folder);
  let previousApp, replaced = false;
  if (changed) { progress({ message: 'Building the menu bar app' }); }
  const built = changed ? await buildApp(folder) : undefined;
  try {
    progress({ message: 'Starting the new version' });
    await pointTo(folder);
    if (built) { previousApp = await replaceApp(built); replaced = true; }
    await restart(changed);
    await healthy(folder);
  } catch (error) {
    if (!before || before === folder) throw error;
    await pointTo(before);
    if (replaced && previousApp) await replaceApp(previousApp);
    await restart(changed);
    await healthy(before);
    throw new Error(`${error.message} Nexus went back to ${before.split('/').at(-1)}.`);
  }
  await saveUpdateState({ previous: before?.split('/').at(-1) });
  await cleanUp([folder, before]);
}
/** `archive` is a path, or a function that downloads the package first: a second update must not write to the same download. */
export const installArchive = (archive, sha256, progress) => locked(async () => {
  const file = typeof archive === 'function' ? await archive() : archive;
  progress?.({ message: 'Checking the package' });
  const folder = await unpack(file, sha256);
  await activate(folder, progress);
  await finish();
  return folder.split('/').at(-1);
});
/** What a new installation needs once and a later one leaves as it is. */
async function finish() {
  const folder = await currentFolder();
  await connectAgents(folder);
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  if (process.platform !== 'darwin') throw new Error('This installs Nexus on a Mac. Use the Windows installer on a PC.');
  const [archive, sha256] = process.argv.slice(2), show = step => console.log(step.message);
  if (archive && !sha256) throw new Error('Give the SHA-256 of the package from its release page as well.');
  if (archive) console.log('Installed Nexus ' + await installArchive(archive, sha256, show));
  else await locked(async () => {
    const here = join(import.meta.dirname, '..'), version = (await readFile(join(here, 'VERSION'), 'utf8')).trim(), place = join(versions(), version);
    await verifyPayload(here);
    if (here !== place) { await mkdir(versions(), { recursive: true }); await rm(place, { recursive: true, force: true }); await cp(here, place, { recursive: true, verbatimSymlinks: true }); }
    await markPrograms(place);
    await activate(place, show);
    await finish();
    console.log('Installed Nexus ' + version);
  });
}
