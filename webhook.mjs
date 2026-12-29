// GitLab webhook receiver: lets GitLab push release and pipeline events to this computer.
// Accepts only POST /gitlab-webhook with the shared secret, keeps the last events in memory.
import {secretsFolder} from './data-folder.mjs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { receive, sendMessage, peerFleetInventory, deliveryCapability, peerProcessingReceipt, takeReports } from './peers.mjs';
import { handleHello, handlePair } from './peers-auto.mjs';
import { handleRemoteTools, VIA_RELAY } from './jev-use/remote-host.mjs';
import { relayProof } from './relay-client.mjs';
import { handlePeerInstaller } from './peer-install.mjs';
import { createReadStream } from 'node:fs';
import { emit } from './events.mjs';
import {sharedEventStore} from './peer-message-store.mjs';
import { accepts, loadWebhookConfig } from './webhook-config.mjs';
import { notify } from './notify.mjs';
import { recentTailscale } from './peers-auto.mjs';
import { periodic } from './coordination-lock.mjs';

export const webhookPort = Number(process.env.NEXUS_WEBHOOK_PORT || 8770);
export const events = [];
const kinds = new Set(['release', 'pipeline', 'merge_request', 'push', 'tag_push', 'note', 'issue']);

export async function webhookSecret(root) {
  const file = join(secretsFolder(root),'webhook-secret.txt');
  try { return (await readFile(file, 'utf8')).trim(); } catch { /* first run */ }
  const secret = randomBytes(24).toString('hex');
  await mkdir(secretsFolder(root), { recursive: true });
  await writeFile(file, secret);
  return secret;
}

const safe = value => String(value ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 80);
function summarizePipeline(body,project){
    const attrs = body.object_attributes ?? {};
    const id = Number.isSafeInteger(attrs.id) ? ' #' + attrs.id : '';
    const status = safe(attrs.status || 'unknown').slice(0, 24);
    const ref = safe(attrs.ref || 'unknown');
    const rawSha = String(attrs.sha || body.commit?.id || '');
    const sha = /^[0-9a-f]{40}$/i.test(rawSha) ? ' @' + rawSha.slice(0, 10) : '';
    const seconds = value => Number.isFinite(value) && value >= 0 && value <= 86400
      ? Math.round(value) + 's' : '';
    const duration = seconds(attrs.duration);
    const builds = Array.isArray(body.builds) ? body.builds : [];
    const failed = builds.filter(job => job?.status === 'failed').slice(0, 4)
      .map(job => safe(job.name || 'unknown').slice(0, 35));
    const jobs = builds.filter(job => ['success', 'failed'].includes(job?.status) && seconds(job.duration))
      .slice(0, 4).map(job => safe(job.name || 'unknown').slice(0, 24) + '=' + seconds(job.duration));
    const details = [duration ? 'duration ' + duration : '', jobs.length ? jobs.join(', ') : '',
      failed.length ? 'failed jobs: ' + failed.join(', ') : ''].filter(Boolean).join('; ');
    return { project, title: ('Pipeline' + id + ' ' + status + ' on ' + ref + sha +
      (details ? '; ' + details : '')).slice(0, 240),pipelineId:Number.isSafeInteger(attrs.id)&&attrs.id>0?attrs.id:null,sha:/^[0-9a-f]{40}$/i.test(rawSha)?rawSha.toLowerCase():null,status,jobs:builds.slice(0,100).map(job=>({id:Number.isSafeInteger(job.id)?job.id:null,name:safe(job.name),status:safe(job.status).slice(0,24),stage:safe(job.stage)})) };
}
export function summarize(kind, body) {
  const project = body.project?.path_with_namespace ?? '';

  if (kind === 'release') return { project, title: `${body.name || body.tag} ${body.action || ''}`.trim(), tag: body.tag };
  if (kind === 'pipeline') return summarizePipeline(body,project);
  if (kind === 'merge_request') {const a=body.object_attributes??{},head=a.last_commit?.id??'';return { project,mrIid:Number.isSafeInteger(a.iid)&&a.iid>0?a.iid:null,sha:/^[a-f0-9]{40}$/i.test(head)&&a.source_project_id===body.project?.id&&a.target_project_id===body.project?.id?head.toLowerCase():null,status:safe(a.state).slice(0,24),updatedAt:Date.parse(a.updated_at)||null, title: `MR !${body.object_attributes?.iid} ${body.object_attributes?.action}: ${body.object_attributes?.title}` };}
  if (kind === 'note') return { project, title: `Comment by ${body.user?.username}` };
  if (kind === 'issue') return { project, title: `Issue #${body.object_attributes?.iid} ${body.object_attributes?.action}: ${body.object_attributes?.title}`.slice(0,400),iid:Number.isSafeInteger(body.object_attributes?.iid)?body.object_attributes.iid:null,action:String(body.object_attributes?.action??'').slice(0,40),labels:(Array.isArray(body.labels)?body.labels:[]).slice(0,50).map(l=>String(l.title??'').slice(0,80)).filter(Boolean) };
  return { project, title: `${kind} to ${body.ref ?? ''}` };
}

const peerRoutes = {
  '/peer/hello': { limit: 16 * 1024, handle: (root, ip, body) => handleHello(root, ip, body) },
  '/peer/pair': { limit: 16 * 1024, handle: (root, ip, body) => handlePair(root, ip, body) },
  '/peer/tools': { limit: 16 * 1024 * 1024, handle: (root, ip, body, authorization) => handleRemoteTools(root, ip, authorization, body) },
  '/peer/installer': { limit: 16 * 1024, handle: (root, ip, body, authorization) => handlePeerInstaller(root, ip, authorization, body) },
};
function sendFile(res, { path, size, from }) {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size - from });
  createReadStream(path, { start: from }).on('error', () => res.destroy()).pipe(res);
}
function jsonRoute(root, req, res, { limit, handle }) {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > limit) req.destroy(); else chunks.push(c); });
  req.on('end', async () => {
    try {
      const remote = req.headers['x-nexus-relay'] === relayProof ? VIA_RELAY : String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      const result = await handle(root, remote, JSON.parse(Buffer.concat(chunks).toString('utf8')), req.headers.authorization);
      if (result.file) return sendFile(res, result.file);
      res.writeHead(result.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result.json));
    } catch { res.writeHead(400).end(); }
  });
}

/** On a Mac the peer port answers on this computer itself and on its Tailscale address, never on the local network. Tailscale can start
 * later than Nexus or change the address, so this keeps looking. */
export function listenOnTailscale(answer, port, { address = async () => (await recentTailscale(10 * 60_000))?.Self?.TailscaleIPs?.find(ip => ip.includes('.')), intervalMs = 30_000 } = {}) {
  let current;
  const here = ip => Object.values(networkInterfaces()).flat().some(i => i.address === ip);
  const stop = periodic(async () => {
    if (current && here(current.ip)) return;
    current?.server.close(); current?.server.closeAllConnections(); current = undefined;
    const ip = await address();
    if (!ip || !here(ip)) return;
    const server = createServer(answer);
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, ip, resolve));
    server.on('error', error => console.error('Peer port: ' + error.message));
    current = { ip, server };
    console.log('Peer port ' + port + ' is open on the Tailscale address.');
  }, intervalMs, error => console.error('Peer port on Tailscale: ' + error.message));
  return { stop: () => { stop(); current?.server.close(); }, address: () => current?.ip };
}

/** A port of its own on this computer for calls from the relay. Another program can hold 127.0.0.1:8770 beside Nexus, and must not get them. */
function relayPort(answer, main) {
  const server = createServer(answer);
  main.once('close', () => server.close());
  return new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
export async function startWebhook(root, options = {}) {
  const secret = Buffer.from(await webhookSecret(root));
  const answer = (req, res) => {
    const done = (status) => { res.writeHead(status).end(); };
    if(req.method==='POST'&&req.url==='/peer/fleet'){
      req.resume();
      peerFleetInventory(root,req.headers.authorization).then(result=>res.writeHead(result.status,{'Content-Type':'application/json'}).end(JSON.stringify(result.json))).catch(()=>done(500));
      return;
    }
    if (req.method === 'POST' && (req.url === '/peer/message'||req.url==='/peer/agent-message')) {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > 180 * 1024) req.destroy(); else chunks.push(c); });
      req.on('end', async () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if(payload.processingReceipt===1){const result=await peerProcessingReceipt(root,req.headers.authorization,payload);res.writeHead(result.status,{'Content-Type':'application/json'}).end(JSON.stringify(result.json??{}));return;}
          if(payload.processingReports===1){const result=await takeReports(root,req.headers.authorization,payload,console.error);res.writeHead(result.status,{'Content-Type':'application/json'}).end(JSON.stringify(result.json??{}));return;}
          if(payload.deliveryProbe===1){const probe=await deliveryCapability(root,req.headers.authorization,payload,req.url==='/peer/agent-message');res.writeHead(probe.status,{'Content-Type':'application/json'}).end(JSON.stringify(probe.json??{}));return;}
          let receipt;const status=await receive(root, req.headers.authorization, payload, async m => {
            notify(`Message from ${m.peer}`, m.subject || m.body, 'inbox/' + encodeURIComponent(m.peer));
            // Minimal payload: the body stays in the mailbox (nexus_mail).
            if(!sharedEventStore(root))await emit(root, { name: 'peer.message', eventId: m.id, deduplicate:true,data: { messageId:m.messageId,recordId:m.id,requestKey:m.requestKey,from:m.peer,kind:m.kind,subject:m.subject??'' } }).catch(() => {});
            Promise.resolve().then(()=>options.onMessage?.(m)).catch(()=>{});
          },{fleet:req.url==='/peer/agent-message',onReceipt:r=>{receipt=r;},recordEvent:true});
          if(status===200&&receipt&&payload.messageVersion===1)res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(receipt));else done(status);
        } catch(error) { done(error instanceof SyntaxError?400:503); }
      });
      return;
    }
    // Pairing: own devices ("hello", trusted by Tailscale account) and one-time codes ("pair"). Tools: remote-host.mjs.
    if (req.method === 'POST' && Object.hasOwn(peerRoutes, req.url)) return jsonRoute(root, req, res, peerRoutes[req.url]);
    if (req.method !== 'POST' || req.url !== '/gitlab-webhook') return done(404);
    const given = Buffer.from(String(req.headers['x-gitlab-token'] ?? ''));
    if (given.length !== secret.length || !timingSafeEqual(given, secret)) return done(401);
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 1024 * 1024) req.destroy(); else chunks.push(c); });
    req.on('end', async () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const kind = String(body.object_kind ?? req.headers['x-gitlab-event'] ?? '').toLowerCase().replace(' hook', '');
        if (!kinds.has(kind)) return done(202);
        const event = { id: randomBytes(4).toString('hex'), at: Date.now(), kind, ...summarize(kind, body) };
        const config = await loadWebhookConfig(root);
        if (!accepts(config, kind, event.project)) return done(202);
        const recorded = await emit(root, { name: 'gitlab.event', eventId: String(req.headers['x-gitlab-event-uuid'] || event.id), data: { kind, project: event.project, title: event.title,...(kind==='issue'?{iid:event.iid,action:event.action,labels:event.labels}:kind==='pipeline'?{pipelineId:event.pipelineId,sha:event.sha,status:event.status,jobs:event.jobs}:kind==='merge_request'?{mrIid:event.mrIid,sha:event.sha,status:event.status,updatedAt:event.updatedAt}:{}) }, deduplicate: true });
        if (!recorded) return done(200);
        events.unshift(event);
        if (config.notify.includes(kind)) notify(event.project || 'GitLab', event.title);
        // Forward a copy to the chosen peers; a peer that is off or offline must not fail GitLab's delivery.
        if (config.forwardEvents.includes(kind)) {
          for (const to of config.forward) sendMessage(root, { to, kind: 'mail', subject: `GitLab: ${event.title}`.slice(0, 200), body: JSON.stringify(event) }).catch(() => {});
        }
        events.length = Math.min(events.length, 50);
        done(200);
      } catch { done(400); }
    });
  };
  const server = createServer(answer), port = options.port ?? webhookPort, tailscaleOnly = process.platform === 'darwin' && !options.host;
  if (tailscaleOnly) listenOnTailscale(answer, port);
  server.on('error', (e) => console.error('Webhook receiver unavailable: ' + e.message));
  server.listen(port, options.host ?? (tailscaleOnly ? '127.0.0.1' : '0.0.0.0'), () => console.log('GitLab webhook receiver on port ' + server.address().port));
  if (options.onRelayPort) options.onRelayPort(await relayPort(answer, server));
  return server;
}
