// Use the installed Nexus notification identity even when the desktop window is closed.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('./Nexus.Desktop.exe', import.meta.url));

/** On a Mac the Nexus app runs this service and reads these lines from its output. */
export const tellApp = (kind, value) => { if (process.env.NEXUS_APP === '1') process.stdout.write(`@${kind} ${JSON.stringify(value)}\n`); };

export function notify(title, body, view = 'updates') {
  if (process.env.NEXUS_NOTIFY !== '0') tellApp('notify', { title: String(title ?? ''), body: String(body ?? '').slice(0, 1000), view });
  if (process.platform !== 'win32' || process.env.NEXUS_NOTIFY === '0' || !existsSync(desktop)) return;
  const child = spawn(desktop, ['--notify'], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', chunk => { if (stderr.length < 512) stderr += String(chunk).slice(0, 512 - stderr.length); });
  child.on('error', err => console.error('Could not start the Nexus notification host: ' + err.message));
  child.on('close', (code, signal) => {
    if (code === 0 || (code === null && !signal)) return;
    const detail = stderr.trim().replace(/\s+/g, ' ');
    console.error(`Windows did not accept the Nexus notification (${signal ?? 'exit ' + code}${detail ? ': ' + detail : ''}).`);
  });
  child.stdin.on('error', () => {}); // The notification host can exit before the pipe is written.
  child.stdin.end(JSON.stringify({ title: String(title ?? ''), body: String(body ?? ''), view }));
}
