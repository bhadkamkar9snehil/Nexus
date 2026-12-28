import {secretsFolder} from '../data-folder.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const run = (file, args, timeout = 8000) => {
  const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout, stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 ? result.stdout : undefined;
};
const keychain = alias => run('/usr/bin/security', ['find-generic-password', '-a', alias, '-s', 'Nexus', '-w'])?.trim() || undefined;
const saved = alias => join(secretsFolder(root), alias + '.xml');

/** A saved TypeSafe key: from the login Keychain on a Mac, from a file only this Windows account can decrypt elsewhere. */
export function readSavedKey(alias = 'computeruse_1') {
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(alias)) return;
  if (process.platform === 'darwin') return keychain(alias);
  if (!existsSync(saved(alias))) return;
  const setup = join(root, 'Nexus.Setup.exe');
  const command = ['key-read', root, alias];
  const output = existsSync(setup) ? run(setup, command)
    : run('dotnet', ['run', '--project', join(root, 'installer/Nexus.Setup.csproj'), '--verbosity', 'quiet', '--', ...command], 60000);
  try { return JSON.parse(output.trim().split(/\r?\n/).at(-1)).trim() || undefined; }
  catch { return undefined; }
}
/** Whether a key is saved, without reading its value. */
export const hasSavedKey = (alias = 'computeruse_1') => process.platform === 'darwin'
  ? run('/usr/bin/security', ['find-generic-password', '-a', alias, '-s', 'Nexus']) !== undefined : existsSync(saved(alias));
