import { execFile } from 'node:child_process';
import {promisify} from 'node:util';
import {periodic} from './coordination-lock.mjs';
const exec=promisify(execFile);
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Source checkouts are updated through Git, never the installer.
export function startAutoUpdate(root, { log = () => {}, firstMs = 60_000, everyMs = 600_000 } = {}) {
  if (process.platform !== 'win32') return () => {};
  const nativeUpdater = join(root, 'Nexus.Setup.exe');
  if (!existsSync(nativeUpdater)) return () => {};
  const run = () => exec(nativeUpdater,['auto-update'],{windowsHide:true,timeout:20*60_000});
  return periodic(run,everyMs,e=>log('Automatic update check failed: '+(String(e.stderr??'').trim()||e.message)),firstMs);
}
