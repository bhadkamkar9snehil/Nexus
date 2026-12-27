import { execFile } from 'node:child_process';
import {promisify} from 'node:util';
import {periodic} from './coordination-lock.mjs';
const exec=promisify(execFile);
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const updater=root=>{
  const path=join(root,'Nexus.Setup.exe');
  return process.platform==='win32'&&existsSync(path)?path:null;
};
/** One update check. The native updater keeps a lock, so a second check at the same time ends at once. */
export async function checkForUpdate(root) {
  const path=updater(root);
  if(path)await exec(path,['auto-update'],{windowsHide:true,timeout:20*60_000});
}

// Source checkouts are updated through Git, never the installer.
export function startAutoUpdate(root, { log = () => {}, firstMs = 60_000, everyMs = 600_000 } = {}) {
  if (!updater(root)) return () => {};
  return periodic(()=>checkForUpdate(root),everyMs,e=>log('Automatic update check failed: '+(String(e.stderr??'').trim()||e.message)),firstMs);
}
