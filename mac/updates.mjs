// Updates of the installed Mac app from published releases. The service checks every ten minutes, and again when another computer says it
// updated. The installation itself runs as a program of its own, because it restarts the service and sometimes the app.
//   node mac/updates.mjs <tag> [github|gitlab]    install this release, and print each step as a line of JSON
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isNewer } from '../version.mjs';
import { currentFolder, installArchive, saveUpdateState, updateState } from './install.mjs';
import { leaveNotice } from './notices.mjs';
import { download, installable, listReleases } from './releases.mjs';

const RETRY_MS = 86_400_000, version = tag => tag.replace(/^v/, '');
export const installedVersion = async () => { const folder = await currentFolder(); return folder && (await readFile(join(folder, 'VERSION'), 'utf8')).trim(); };

/** The newest release that is newer than this one. A version that failed is left alone for a day. */
export function chooseUpdate(releases, current, state, now = Date.now()) {
  const newest = releases.find(release => installable(release) && isNewer(release.tag, current));
  if (!newest || state.autoUpdate === false) return undefined;
  return state.failed?.version === version(newest.tag) && now - state.failed.at < RETRY_MS ? undefined : newest;
}
/** Starts the installation as a separate program that outlives this one. */
export function startInstallation(release, stdio) {
  const logs = join(homedir(), 'Library/Logs/Nexus');
  mkdirSync(logs, { recursive: true });
  const log = openSync(join(logs, 'update.log'), 'a', 0o600);
  const child = spawn(process.execPath, [import.meta.filename, release.tag, release.source], { detached: true, stdio: ['ignore', stdio ?? log, log] });
  closeSync(log);
  child.unref();
  return child;
}
export async function checkForUpdate(root) {
  const current = await installedVersion();
  if (!current || root !== await currentFolder()) return;
  const chosen = chooseUpdate((await listReleases()).releases, current, await updateState());
  if (chosen) startInstallation(chosen);
}
async function install(tag, source) {
  process.stdout.on('error', () => {}); // the window that shows the progress may close
  const { releases } = await listReleases(), release = releases.find(item => item.tag === tag && (!source || item.source === source) && installable(item)) ?? releases.find(item => item.tag === tag && installable(item));
  if (!release) throw new Error('That release has no Mac package with a published checksum, so it is not installed.');
  const progress = step => process.stdout.write(JSON.stringify(step) + '\n');
  await installArchive(() => download(release, progress), release.sha256, progress);
  return `Nexus ${version(tag)} is installed.`;
}
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [tag, source] = process.argv.slice(2);
  try {
    const message = await install(tag, source);
    leaveNotice('Nexus was updated', message);
    process.stdout.write(JSON.stringify({ done: true, message }) + '\n');
  } catch (error) {
    console.error(new Date().toISOString(), error.message);
    if (!/already (running|installed)/.test(error.message)) {
      await saveUpdateState({ failed: { version: version(tag), at: Date.now(), reason: error.message } });
      leaveNotice('Nexus update did not finish', error.message);
    }
    process.stdout.write(JSON.stringify({ done: false, message: error.message }) + '\n');
    process.exitCode = 1;
  }
}
