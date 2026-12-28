// Whether macOS lets Nexus control an app. When it does not, the Nexus app tells the person at the Mac how to allow it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tellApp } from '../notify.mjs';

const app = process.env.NEXUS_MAC_HELPER ?? '/Applications/Nexus.app/Contents/MacOS/Nexus';

export async function mayControl({ body }, { run = promisify(execFile), ask = tellApp } = {}) {
  if (process.platform !== 'darwin' || !Number.isSafeInteger(body?.pid) || body.pid < 1) return { status: 400, json: { error: 'Send the pid of an app on a Mac' } };
  const answer = JSON.parse((await run(app, ['may-control', String(body.pid)], { timeout: 8000 })).stdout);
  if (!answer.allowed) ask('control', { app: answer.app });
  return { status: 200, json: answer };
}
