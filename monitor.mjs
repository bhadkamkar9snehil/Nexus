import { createServer } from 'node:http';
import { existsSync, watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {readRunSnapshot} from './run-history.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { runtimeStatus } from './runtime-status.mjs';
import { events, startWebhook, webhookPort } from './webhook.mjs';
import { startEventDelivery } from './events-webhooks.mjs';
import { startPeerDiscovery } from './peers-auto.mjs';
import { applySettings } from './environment.mjs';
import { mailboxSummary } from './peers.mjs';
import { accountFolder, peersFolder } from './data-folder.mjs';
import { whenChanged } from './coordination-lock.mjs';
import { notify, tellApp } from './notify.mjs';
import {startOutbox,wakePairedOutbox} from './peers.mjs';
import { startRelay } from './relay-client.mjs';
import { startAutoUpdate } from './auto-update.mjs';
import { announceVersion, installerFromPeer } from './peer-install.mjs';
import { Readable } from 'node:stream';
import { startVisualWatches } from './visual-watch.mjs';
import { startConsumption } from './agent-responder.mjs';
import { firewall } from './firewall.mjs';
import { handleApi } from './peers-api.mjs';
import { runtimeInventory } from './fleet.mjs';
import { startWorkflows } from './fleet-workflows.mjs';
import {startTriggers} from './fleet-triggers.mjs';
import {runFleetProfile,loadResponderConfig} from './agent-responder.mjs';
import {startChat} from './fleet-chat.mjs';
import { versionInfo } from './version.mjs';
import { startVersionCheck } from './jev-version.mjs';
import { startAwake } from './peer-tools.mjs';
import {listTaskViews,requestTaskStop} from './jev-use/task-state.mjs';

applySettings(import.meta.dirname);
const OPEN_HINT = process.platform === 'darwin' ? 'Open Nexus from the menu bar.' : 'Open Nexus from the Windows Start menu.';
if (process.platform !== 'win32') process.umask(0o077); // the data folder holds pairings and messages
const execute = promisify(execFile);
const node = process.execPath;
const port = Number(process.env.NEXUS_MONITOR_PORT || 8769);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid monitor port');
const origin = `http://127.0.0.1:${port}`;
const compiled = new URL('./jev-use/dist/inspect.js', import.meta.url);
async function inspect(tool) {
  const observe = existsSync(compiled) && !existsSync(join(import.meta.dirname, '.git')) ? (await import(compiled.href)).observations[tool] : undefined;
  if (observe) {
    const result = await observe();
    if (result.status === 'error') throw new Error(tool + ' reported an error');
    return result;
  }
  const { stdout } = await execute(node, [join(import.meta.dirname, 'jev-use/cli.mjs'), tool], {
    windowsHide: true, timeout: 40000, maxBuffer: 1024 * 1024, env:{...process.env,HARNESS_MONITOR_OBSERVATION:'1'},
  }).catch(error => {
    // CLI exit 2 is a valid blocked result.
    if (error.code !== 2 || JSON.parse(error.stdout || 'null')?.status !== 'blocked') throw error;
    return { stdout: error.stdout };
  });
  return JSON.parse(stdout);
}
let catalog;
const toolCatalog = () => catalog ??= inspect('tools').catch(error => { catalog = undefined; throw error; });
let healthCheck;
let runtimeCheck;
let runtimeAt=0;
let runCache;
const assets = Object.fromEntries(['app.js','app.css','mermaid.js','geist.woff2','geist-mono.woff2'].flatMap(name => ['/assets/', '/monitor-ui/dist/'].map(prefix => [prefix + name, new URL('./monitor-ui/dist/' + name, import.meta.url)])));

const html = await readFile(new URL('./desktop.html', import.meta.url));
const managed = process.env.HARNESS_MONITOR_MANAGED === '1';
// Name the fault in monitor-error.log. A stray background rejection (relay timeout, peer discovery) must not take the monitor down; a synchronous throw leaves unknown state, so exit and let the host restart it.
process.on('unhandledRejection', reason => console.error(new Date().toISOString() + ' unhandledRejection: ' + (reason?.stack || reason)));
process.on('uncaughtException', error => { console.error(new Date().toISOString() + ' uncaughtException: ' + (error?.stack || error)); process.exit(1); });
async function recentRuns(){
  const snapshot=await readRunSnapshot(import.meta.dirname);
  if(snapshot.gap)throw Error('Run log changed while reading');
  if(snapshot.missing){runCache=undefined;return []}
  if(runCache?.key!==snapshot.key){
    const rows=snapshot.rows.slice(0,500);
    runCache={key:snapshot.key,rows,json:JSON.stringify(rows)};
  }
  return runCache.rows;
}
/** For the updater on this computer: the installer from another of the owner's computers, resumable, or 404. */
async function sendPeerInstaller(req,res,send){
  const query=new URL(req.url,origin).searchParams,offset=Number(/^bytes=(\d+)-$/.exec(req.headers.range??'')?.[1]??0);
  const found=await installerFromPeer(import.meta.dirname,{file:query.get('file'),sha256:query.get('sha256'),offset});
  if(!found)return send(404,'text/plain','No other computer has this installer');
  res.writeHead(offset?206:200,{'Content-Type':'application/octet-stream','Content-Length':found.size-offset,'X-Nexus-Peer':found.peer,
    ...(offset?{'Content-Range':`bytes ${offset}-${found.size-1}/${found.size}`}:{})});
  Readable.fromWeb(found.response.body).on('error',()=>res.destroy()).pipe(res);
}
/** Which Nexus this is, and installer bytes for its updater. True when the request was one of these. */
async function installationReads(req,res,send){
  if (req.url === '/version') {
    // The window asks this first. Load the slow lists now, so their pages do not wait for them later.
    if (req.headers.origin === 'https://app.nexus.local') { toolCatalog().catch(() => {}); runtimeInventory().catch(() => {}); }
    send(200, 'application/json', JSON.stringify(await versionInfo(import.meta.dirname)));
  }
  else if (req.url.startsWith('/peer-installer?')) await sendPeerInstaller(req,res,send).catch(()=>res.destroy());
  else return false;
  return true;
}
/** What only the Mac app needs: its unread state, and desktop control under the app's own permissions. */
async function startMacParts(root){
  const { startCuaService } = await import('./cua-service.mjs'), { takeNotice } = await import('./mac/notices.mjs');
  const [driver, socket] = await macDriver();
  if (driver) startCuaService({ driver, socket, log: console.error }).catch(e => console.error('Desktop control not started: ' + e.message));
  let told, calls;
  // The window reads again when it hears of a change, so it does not have to ask all the time.
  watch(peersFolder(root), { persistent: false }, (_, name) => { if (name === 'runs.jsonl') calls ??= setTimeout(() => { calls = undefined; tellApp('changed', { calls: true }); }, 1000); });
  whenChanged(async () => {
    tellApp('changed', {});
    const unread = (await mailboxSummary(root)).reduce((sum, thread) => sum + thread.unread, 0);
    if (unread !== told) tellApp('state', { unread: told = unread });
    const notice = takeNotice();
    if (notice) notify(notice.title, notice.body, notice.view);
  }, { folders: [peersFolder(root)], ms: 30_000, onError: () => {} });
}
async function macDriver(){
  const root = import.meta.dirname, driver = join(root, 'runtime/CuaDriver.app/Contents/MacOS/cua-driver');
  return existsSync(driver) ? [driver, join(accountFolder(), 'cua.sock')] : [];
}
function desktopApprovalRequired(url, body) {
  if (new URL(url, origin).pathname === '/api/workflows/submit') return body?.preapproveFull === true;
  if (new URL(url, origin).pathname === '/api/peers/set') return body?.allow?.tools === true;
  return ['/api/workflows/control/', '/api/fleet/workspaces/reconcile/', '/api/fleet/triggers/config',
    '/api/fleet/knowledge/config', '/api/fleet/knowledge/verify', '/api/fleet/policy-change'].some(path=>url.startsWith(path));
}

createServer(async (req, res) => {
  const appOrigin = req.headers.origin === 'https://app.nexus.local' ? 'https://app.nexus.local' : null;
  const cors = appOrigin ? {
    'Access-Control-Allow-Origin': appOrigin,
    'Access-Control-Allow-Headers': 'Content-Type, X-Nexus, If-None-Match',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'ETag',
    'Vary': 'Origin',
  } : {};
  const send = (status, type, body) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...cors });
    res.end(body);
  };
  if (req.headers.host !== `127.0.0.1:${port}`) return send(403, 'text/plain', 'Forbidden');
  if (req.method === 'OPTIONS' && appOrigin) { res.writeHead(204, cors); return res.end(); }
  // The Peers page API: POST needs a same-origin (or app.nexus.local) request carrying X-Nexus.
  if (req.url.startsWith('/api/')) {
    if (req.method === 'POST' && (req.headers['x-nexus'] !== '1' || (req.headers.origin && req.headers.origin !== origin && req.headers.origin !== 'https://app.nexus.local'))) return send(403, 'text/plain', 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'POST') return send(405, 'text/plain', 'Method not allowed');
    let body = {};
    if (req.method === 'POST') {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 180 * 1024) return send(413, 'text/plain', 'Too large'); chunks.push(c); }
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(400, 'text/plain', 'Bad JSON'); }
    }
    if(req.url==='/api/tasks/cancel'&&req.method==='POST'){
      if(req.headers['user-agent']?.trim().split(' ').at(-1)!=='NexusDesktop/1.0')return send(403,'text/plain','Forbidden');
      try{await requestTaskStop(body.taskId);return send(202,'application/json',JSON.stringify({status:'requested'}));}catch{return send(404,'text/plain','Task not found or unavailable');}
    }
    if(req.method==='POST'&&desktopApprovalRequired(req.url,body)&&req.headers['user-agent']?.trim().split(' ').at(-1)!=='NexusDesktop/1.0')return send(403,'text/plain','Open Nexus Desktop for workflow approval or cancellation');
    const result = await handleApi(import.meta.dirname, req.method, new URL(req.url, origin), body);
    return send(result.status, 'application/json', JSON.stringify(result.json));
  }
  if (req.method !== 'GET') return send(403, 'text/plain', 'Forbidden');
  if (await installationReads(req,res,send)) return;
  if (req.url === '/monitor-status') return send(200, 'application/json', JSON.stringify({ application: 'shared-computer-use-monitor', root: import.meta.dirname, pid: process.pid, managed }));
  if (req.url === '/runtime') {
    try {
      if (!runtimeCheck || Date.now()-runtimeAt>30000) {
        runtimeAt=Date.now();
        runtimeCheck=runtimeStatus(inspect).catch(error=>{runtimeCheck=undefined;throw error;});
      }
      return send(200,'application/json',JSON.stringify(await runtimeCheck));
    } catch {return send(503,'text/plain','Runtime observations unavailable. The monitor remains online.');}
  }
  if (req.url === '/webhook-events') return send(200, 'application/json', JSON.stringify({ port: webhookPort, events }));
  if(req.url==='/tasks'){
    if(req.headers['user-agent']?.trim().split(' ').at(-1)!=='NexusDesktop/1.0')return send(404,'text/plain','Open Nexus Desktop');
    try{return send(200,'application/json',JSON.stringify({tasks:await listTaskViews()}));}catch{return send(503,'text/plain','Task registry unavailable');}
  }
  if (req.url === '/sessions') {
    try {
      const result = await inspect('list_sessions');
      return send(200, 'application/json', JSON.stringify({sessions: result.sessions.map(s => ({
        session_id: s.session_id, pid: s.pid, shell: s.shell, state: s.state,
        started_at: s.started_at, ended_at: s.ended_at, exit_code: s.exit_code,
      }))}));
    } catch { return send(503, 'text/plain', 'Terminal sessions unavailable.'); }
  }
  if (new URL(req.url, origin).pathname === '/') {
    if (req.headers['user-agent']?.trim().split(' ').at(-1) !== 'NexusDesktop/1.0') {
      return send(404, 'text/plain; charset=utf-8', OPEN_HINT);
    }
    return send(200, 'text/html; charset=utf-8', html);
  }
  if (req.url === '/favicon.ico') return send(204, 'image/x-icon', '');
  if (Object.hasOwn(assets, req.url)) {
    const type = req.url.endsWith('.js') ? 'text/javascript' : req.url.endsWith('.css') ? 'text/css' : 'font/woff2';
    try { return send(200, type, await readFile(assets[req.url])); }
    catch { return send(503, 'text/plain', 'Monitor assets missing. Run node monitor-ui/build.mjs.'); }
  }
  if (req.url === '/docs/USAGE.md' || req.url === '/docs/AGENTS.md') {
    try { return send(200, 'text/plain; charset=utf-8', await readFile(new URL('./' + req.url.slice(6), import.meta.url))); }
    catch { return send(404, 'text/plain', 'Guide unavailable'); }
  }
  if (req.url === '/tools' || req.url === '/health') {
    try {
      if (req.url === '/tools') {
        return send(200, 'application/json', JSON.stringify(await toolCatalog()));
      }
      healthCheck ??= inspect('search_status').finally(() => { healthCheck = undefined; });
      return send(200, 'application/json', JSON.stringify(await healthCheck));
    } catch { return send(503, 'text/plain', 'Harness inspection failed. Check launcher and runtime dependencies.'); }
  }
  if (req.url !== '/runs') return send(404, 'text/plain', 'Not found');
  try { const rows=await recentRuns(); const etag=runCache?.rows===rows?'"'+runCache.key+'"':'"empty"'; if(req.headers['if-none-match']===etag){res.writeHead(304,{'ETag':etag,'Cache-Control':'no-store',...cors});return res.end();} res.setHeader('ETag',etag);send(200,'application/json',runCache?.rows===rows?runCache.json:JSON.stringify(rows)); }
  catch { send(500, 'text/plain', 'Could not read the run log'); }
}).on('error', error => { console.error(new Date().toISOString() + ' monitor server error: ' + error.message); process.exit(1); }).listen(port, '127.0.0.1', async () => {
  console.log('Computer & Browser Use Monitor: ' + origin);
  if (process.env.NEXUS_APP === '1') { tellApp('ready', {}); process.stdin.resume().once('end', () => process.exit(0)); }
  // Admin: the peer port is opened automatically. Peers: pair with the owner's own Tailscale devices, answer chat with the owner's agent.
  firewall({ create: true }).then(f => { if (f.created) console.log('Opened inbound port ' + f.port + ' for peers.'); else if (!f.open) console.error('Peer port ' + f.port + ' is closed in Windows Firewall; run Nexus as administrator once, or use Open port on the Peers page.'); });
  startWebhook(import.meta.dirname, { onRelayPort: port => startRelay(import.meta.dirname, { port, log: console.log,onConnected:()=>wakePairedOutbox(import.meta.dirname) }) }).catch(e => console.error('Webhook receiver not started: ' + e.message)).then(()=>{if(managed)startAwake(import.meta.dirname);});
  startEventDelivery(import.meta.dirname, { log: console.error });
  if(managed){startVisualWatches(import.meta.dirname,{log:console.error});startWorkflows(import.meta.dirname,{log:console.error});startTriggers(import.meta.dirname,{execute:runFleetProfile,log:console.error});startChat(import.meta.dirname,{execute:runFleetProfile,loadResponder:loadResponderConfig,log:console.error});}
  startPeerDiscovery(import.meta.dirname, { log: console.log });
  if(managed){startOutbox(import.meta.dirname,{log:console.error});startConsumption(import.meta.dirname,{log:console.error});}
  if (process.platform === 'darwin' && managed) startMacParts(import.meta.dirname).catch(e => console.error(e.message));
  startAutoUpdate(import.meta.dirname, { log: console.error });
  if(managed)void startVersionCheck(import.meta.dirname,{log:console.error});
  if(managed)setTimeout(()=>void announceVersion(import.meta.dirname).catch(()=>{}),5000).unref();
});
