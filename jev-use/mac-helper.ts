// Things only a native Mac program can do (text recognition, quitting and reopening an app). The Nexus app itself offers them as commands.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

export function macApp() {
  const file = process.env.NEXUS_MAC_HELPER ?? '/Applications/Nexus.app/Contents/MacOS/Nexus';
  if (!existsSync(file)) throw new Error('This needs the installed Nexus app');
  return file;
}

export function macHelper(args: string[], timeout = 30_000) {
  const file = macApp();
  return new Promise<any>((resolve, reject) => execFile(file, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) return reject(new Error(stderr.trim().split('\n').at(-1) || error.message));
    try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Unexpected answer from the Nexus app')); }
  }));
}

/** Asks the person for control of one app when macOS does not allow it yet. Returns what to tell the agent, or nothing when Nexus may go on. */
export async function askForControl(pid: number): Promise<string | undefined> {
  if (process.platform !== 'darwin') return;
  const reply = await fetch('http://127.0.0.1:8769/api/mac/control', { method: 'POST', headers: { 'X-Nexus': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ pid }), signal: AbortSignal.timeout(10_000) });
  if (!reply.ok) throw new Error('The Nexus app did not answer');
  const { allowed, app } = await reply.json() as { allowed: boolean; app: string };
  if (!allowed) return `macOS does not let Nexus control ${app} yet. The person at the Mac has a notification that says how to allow it. Repeat this after they did.`;
}
