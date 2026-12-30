import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { accountFolder } from '../data-folder.mjs';
import { driverExecutable } from './cua-driver.js';
import { macHelper } from './mac-helper.js';
import { listProcesses } from './terminal-sessions.js';

const base = () => join(accountFolder(), 'restarts');
const validId = (id: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
const root = join(import.meta.dirname, '..');
const run = (exe: string, args: string[], timeout = 15000) => new Promise<void>((resolve, reject) => {
  execFile(exe, args, { windowsHide: true, timeout },
    (error, stdout, stderr) => error ? reject(new Error(stderr.trim() || stdout.trim() || error.message)) : resolve());
});

let sourceHelper: Promise<string> | undefined;
function restartHelper() {
  const packaged = join(root, 'Nexus.UpdateHelper.exe');
  if (existsSync(packaged)) return Promise.resolve(packaged);
  return sourceHelper ??= run('dotnet', ['run', '--project', join(root, 'installer', 'Nexus.Setup.csproj'),
    '--', 'source-helper', root], 330000)
    .then(() => packaged).catch(error => { sourceHelper = undefined; throw error; });
}

export async function restartApplication(args: { pid: number; expected_name: string; expected_start_time: string; confirm: boolean; quit_via_ctrl_q?: boolean }) {
  if (!Number.isSafeInteger(args.pid) || args.pid < 1 || args.confirm !== true ||
      !/^[\w .,()+@&'-]{1,100}$/.test(args.expected_name) || !/^\d{1,20}$/.test(args.expected_start_time))
    throw new Error('Provide the exact observed PID, name, start identity, and confirm=true');
  if (args.quit_via_ctrl_q !== undefined && typeof args.quit_via_ctrl_q !== 'boolean')
    throw new Error('quit_via_ctrl_q must be a boolean');
  const found = (await listProcesses({ pid: args.pid, limit: 1 })).processes[0];
  if (!found || found.name.toLowerCase() !== args.expected_name.toLowerCase() || found.start_identity !== args.expected_start_time)
    throw new Error('Process identity mismatch; refresh the process list');
  const id = randomUUID();
  if (process.platform === 'darwin') return restartMacApp(args, id);
  const driver = driverExecutable();
  if (args.quit_via_ctrl_q && !existsSync(driver)) throw new Error('Cua Driver is missing, so the quit shortcut cannot be sent. Nothing was closed. Repair Nexus, or restart without quit_via_ctrl_q.');
  const helper = await restartHelper();
  await mkdir(base(), { recursive: true });
  await writeFile(join(base(), id + '.json'), JSON.stringify({ ...args, id, driver, state: 'preparing', updated_at: Date.now() }), { flag: 'wx' });
  try {
    await run(helper, ['restart', 'schedule', root, id]);
  } catch (error) {
    await run(helper, ['restart', 'cancel', root, id]).catch(() => {});
    await writeFile(join(base(), id + '.json'), JSON.stringify({ ...args, id, state: 'failed', error: String(error) }));
    throw error;
  }
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const result = await restartStatus(id);
    if (result.state === 'ready') {
      await writeFile(join(base(), id + '.commit'), '', { flag: 'wx' });
      return result;
    }
    if (result.state === 'failed') throw new Error(String(result.error));
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  await run(helper, ['restart', 'cancel', root, id]);
  const failed = { ...args, id, state: 'failed', error: 'Restart supervisor did not become ready; the scheduled task was stopped.' };
  await writeFile(join(base(), id + '.json'), JSON.stringify(failed));
  throw new Error(failed.error + ' Restart id: ' + id);
}

/** The Nexus app asks the application to quit, waits for it and opens it again; the result file is written by it as on Windows. */
async function restartMacApp(args: object & { pid: number }, id: string) {
  await mkdir(base(), { recursive: true });
  const file = join(base(), id + '.json'), state = { ...args, id, state: 'close_requested', updated_at: Date.now() };
  await writeFile(file, JSON.stringify(state), { flag: 'wx' });
  void macHelper(['restart-app', String(args.pid)], 90_000).then(result => ({ ...state, ...result }), error => ({ ...state, state: 'failed', error: error.message }))
    .then(result => writeFile(file, JSON.stringify({ ...result, updated_at: Date.now() })));
  return state;
}

export async function restartStatus(id: string): Promise<Record<string, unknown>> {
  if (!validId(id)) throw new Error('Invalid restart id');
  const state = JSON.parse(await readFile(join(base(), id + '.json'), 'utf8'));
  if (['preparing', 'ready', 'close_requested', 'exited'].includes(state.state) && Date.now() - state.updated_at > 120000)
    return { ...state, state: 'unknown', error: 'The supervisor has not reported a result; inspect the application before retrying.' };
  return state;
}
