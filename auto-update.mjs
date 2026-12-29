import { execFile } from 'node:child_process';
import {promisify} from 'node:util';
import {periodic} from './coordination-lock.mjs';
import {installedOnMac} from './data-folder.mjs';
import {refreshCua} from './cua-release.mjs';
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

/** Runs `run` when it is due by the clock. A timer stands still while a computer sleeps, so a Mac that sleeps often would hardly ever check. */
export function byClock(run, { firstMs, everyMs, now = Date.now }) {
  let next = now() + firstMs;
  return () => { if (now() < next) return; next = now() + everyMs; return run(); };
}
/** Keeps the driver of an installed Nexus on the newest Cua release, without waiting for a Nexus release. */
export function startCuaRefresh(root,{log=()=>{},firstMs=60_000,everyMs=3_600_000}={}) {
  if(process.platform!=='win32'||!updatable(root))return ()=>{};
  const refresh=async()=>{const done=await refreshCua(root);if(done)log(`Cua Driver ${done.from} -> ${done.to}`)};
  return periodic(byClock(refresh,{firstMs,everyMs}),Math.min(firstMs,everyMs),e=>log('Cua Driver check failed: '+e.message));
}
// Source checkouts are updated through Git, never the installer.
export function startAutoUpdate(root, { log = () => {}, firstMs = 60_000, everyMs = 600_000 } = {}) {
  if (!updatable(root)) return () => {};
  return periodic(byClock(()=>checkForUpdate(root),{firstMs,everyMs}),Math.min(firstMs,everyMs),e=>log('Automatic update check failed: '+(String(e.stderr??'').trim()||e.message)));
}
