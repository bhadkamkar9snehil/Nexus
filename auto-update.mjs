import { execFile } from 'node:child_process';
import {promisify} from 'node:util';
import {periodic} from './coordination-lock.mjs';
import {installedOnMac} from './data-folder.mjs';
const exec=promisify(execFile);
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const setup=root=>join(root,'Nexus.Setup.exe');
const updatable=root=>process.platform==='win32'?existsSync(setup(root)):installedOnMac(root);
/** One update check. The updater keeps a lock, so a second check at the same time ends at once. */
export async function checkForUpdate(root) {
  if(!updatable(root))return;
  if(process.platform==='win32')await exec(setup(root),['auto-update'],{windowsHide:true,timeout:20*60_000});
  else await (await import('./mac/updates.mjs')).checkForUpdate(root);
}

// Source checkouts are updated through Git, never the installer.
export function startAutoUpdate(root, { log = () => {}, firstMs = 60_000, everyMs = 600_000 } = {}) {
  if (!updatable(root)) return () => {};
  return periodic(()=>checkForUpdate(root),everyMs,e=>log('Automatic update check failed: '+(String(e.stderr??'').trim()||e.message)),firstMs);
}
