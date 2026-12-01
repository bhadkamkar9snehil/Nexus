import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

export function readSavedKey(alias = 'computeruse_1') {
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(alias) || !existsSync(join(root, 'secrets', alias + '.xml'))) return;
  const setup = join(root, 'Nexus.Setup.exe');
  const command = ['key-read', root, alias];
  const options = { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] };
  const result = existsSync(setup)
    ? spawnSync(setup, command, options)
    : spawnSync('dotnet', ['run', '--project', join(root, 'installer/Nexus.Setup.csproj'), '--verbosity', 'quiet', '--', ...command], { ...options, timeout: 60000 });
  if (result.status !== 0) return;
  try { return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)).trim() || undefined; }
  catch { return undefined; }
}
