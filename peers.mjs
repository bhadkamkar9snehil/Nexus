// Peer-to-peer connections between Nexus installations: no hub. Each side keeps the other's token and a per-peer
// switch and permissions. Mail and chat travel over HTTP to the peer's receiver (the webhook port) and are kept in a local mailbox.
import {peersFolder} from './data-folder.mjs';
import {whenChanged} from './coordination-lock.mjs';
import {dueReceipts,receiptForPeer,importPeerReceipt,startReports,pendingReports,reportsTold,resting,nextOutbound,stopAsking,reportedMessage,envelope,validRequestKey,pairingKey,reserveOutbound,claimOutbound,setDeliveryMode,settleOutbound,outboundStatus,wakeOutbound,lookupInbound,acceptInbound,readMessages,readFlags,pruneMessages,messageStats,fleetGranted} from './peer-message-store.mjs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { beginPeerSpan, traceId, validTrace, validSpan, validMessage } from './peer-telemetry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { isRelayAddress, maskAddress, peerFetch, relayAddress, setupRelay } from './relay-client.mjs';
import { candidates, cleanAddresses, routeOf, timeoutFor } from './peer-routes.mjs';
import { loadFleet, publicFleet, validAgentId } from './fleet.mjs';
import { validateFleetMeta, cleanRemoteProfiles } from './fleet-wire.mjs';
import {resolveMention} from './fleet-mentions.mjs';

const kinds = ['mail', 'chat'];
const maxBody = 128 * 1024;
const DEFAULT_MAILBOX_SETTINGS = { retentionDays: 30, maxMessages: 200 };
const folder = (root) => peersFolder(root);
const file = (root, name) => join(folder(root), name);

async function load(root) {
  try { return JSON.parse(await readFile(file(root, 'peers.json'), 'utf8')); } catch { return { peers: [] }; }
}
async function save(root, config) {
  await mkdir(folder(root), { recursive: true });
  await writeFile(file(root, 'peers.json'), JSON.stringify(config, null, 2));
}
const clean = ({ name, url, enabled, allow, outbound, own, responder }) => ({ name, url: maskAddress(url), route: routeOf(url), enabled, allow, paired: Boolean(outbound), own: Boolean(own), responder });

/** The name this installation introduces itself with: the computer name unless `self` is set in peers.json. */
export async function selfName(root) {
  return String((await load(root)).self || hostname().replace(/\.local$/i, '')).toLowerCase().replace(/[^\w.-]/g, '-').slice(0, 40);
}

export async function listPeers(root) { return (await load(root)).peers.map(clean); }
export async function getPeer(root, name) { const p = (await load(root)).peers.find(x => x.name === name); return p ? clean(p) : null; }

/** Adds or updates a peer. `outbound` is the token the peer gave us; the returned `inbound` is what to give the peer. */
export async function addPeer(root, { name, url, outbound, allow, own, autoReply }) {
  if (!/^[\w.-]{1,40}$/.test(name ?? '')) throw new Error('Peer name must be 1-40 letters, digits, dot, dash or underscore');
  if (!/^https?:\/\/[^\s/]+/.test(url ?? '')) throw new Error('Peer url must be http(s)://host:port');
  // Pairing takes two steps: each side adds the other (getting the token to hand over), then each sets the token it received.
  if (outbound !== undefined && (typeof outbound !== 'string' || outbound.length < 16)) throw new Error('outbound token must be the 16+ character token the peer gave you');
  const config = await load(root);
  let peer = config.peers.find(p => p.name === name);
  if (!peer) config.peers.push(peer = { name, enabled: true, allow: { mail: true, chat: true }, inbound: randomBytes(24).toString('hex') });
  Object.assign(peer, { url: url.replace(/\/+$/, ''), ...(outbound === undefined ? {} : { outbound }) });
  peer.urls = [...new Set([...(peer.urls ?? []), peer.url])];
  if (allow) peer.allow = { mail: allow.mail !== false, chat: allow.chat !== false, ...(allow.fleet === true || peer.allow?.fleet === true && allow.fleet !== false ? { fleet: true } : {}) };
  if (own !== undefined) peer.own = own; // a device of the same Tailscale account (the owner's own computer)
  if (typeof autoReply === 'boolean') peer.responder = { ...peer.responder, enabled: autoReply };
  await save(root, config);
  return { ...clean(peer), inbound: peer.inbound };
}

function setToolsGrant(peer, allow) {
  if (typeof allow?.tools !== 'boolean') return;
  if (allow.tools && !peer.own) throw new Error('Remote tools are only for your own computers');
  if (allow.tools) delete peer.allow.tools; else peer.allow.tools = false;
}

export async function setPeer(root, name, { enabled, allow, outbound, responder }) {
  const config = await load(root);
  const peer = config.peers.find(p => p.name === name);
  if (!peer) throw new Error('Unknown peer');
  if (outbound !== undefined) {
    if (typeof outbound !== 'string' || outbound.length < 16) throw new Error('outbound token must be the 16+ character token the peer gave you');
    peer.outbound = outbound;
  }
  if (typeof enabled === 'boolean') peer.enabled = enabled;
  if (allow) for (const kind of kinds) if (typeof allow[kind] === 'boolean') peer.allow[kind] = allow[kind];
  // allow.fleet: owner grant letting this teammate see our fleet inventory and dispatch jobs; our autonomy policy still applies.
  if (typeof allow?.fleet === 'boolean') { if (allow.fleet) peer.allow.fleet = true; else delete peer.allow.fleet; }
  // allow.tools: the owner's own computers may run our tools remotely unless switched off (jev-use/remote-host.mjs).
  setToolsGrant(peer, allow);
  if (responder) {
    peer.responder ??= {};
    if (typeof responder.enabled === 'boolean') peer.responder.enabled = responder.enabled;
    if (responder.agentId === null) delete peer.responder.agentId;
    else if (responder.agentId !== undefined) {
      if (!validAgentId(responder.agentId)) throw new Error('Invalid agent ID');
      if (!(await loadFleet(root)).profiles.some(p=>p.id===responder.agentId&&p.enabled)) throw new Error('Unknown or disabled agent');
      peer.responder.agentId=responder.agentId;
    }
    if (responder.autonomy === null) delete peer.responder.autonomy;
    if (['safe', 'full'].includes(responder.autonomy)) peer.responder.autonomy = responder.autonomy;
  }
  await save(root, config);
  if(peer.enabled)wakeOutbound(root,name);
  return clean(peer);
}

/** Stores the addresses a paired peer advertises (`addresses`) and the one that last worked (`url`). */
export async function updateRoutes(root, name, { addresses, url } = {}) {
  const config = await load(root);
  const peer = config.peers.find(p => p.name === name);
  if (!peer) return;
  const before = JSON.stringify([peer.url, peer.urls]);
  const advertised = cleanAddresses(addresses);
  if (url) peer.url = url;
  // An advertised list replaces the old one, so stale networks drop out; the address in use is always kept.
  peer.urls = [...new Set([peer.url, ...(advertised.length ? advertised : peer.urls ?? [])])];
  if (JSON.stringify([peer.url, peer.urls]) !== before) {await save(root, config);wakeOutbound(root,name);}
}

let addressCache = { at: 0, list: [] };
/** Where this computer can be reached now. Cached briefly: finding the Tailscale address starts a process. */
export async function ownAddresses(root) {
  if (Date.now() - addressCache.at > 60_000) {
    const { localAddresses } = await import('./peers-auto.mjs');
    addressCache = { at: Date.now(), list: await localAddresses() };
  }
  return [...addressCache.list, ...[await relayAddress(root)].filter(Boolean)];
}

export async function removePeer(root, name) {
  const config = await load(root);
  config.peers = config.peers.filter(p => p.name !== name);
  await save(root, config);
}

// SQLite owns current mailbox state. The legacy JSONL source remains untouched.
async function mailbox(root) {
  return readMessages(root);
}

export async function loadMailboxSettings(root) {
  let raw = {};
  try { raw = JSON.parse(await readFile(file(root, 'mailbox-settings.json'), 'utf8')); } catch { /* defaults */ }
  const retentionDays = Number.isInteger(raw.retentionDays) && raw.retentionDays >= 0 && raw.retentionDays <= 3650 ? raw.retentionDays : DEFAULT_MAILBOX_SETTINGS.retentionDays;
  const maxMessages = Number.isInteger(raw.maxMessages) && raw.maxMessages >= 50 && raw.maxMessages <= 2000 ? raw.maxMessages : DEFAULT_MAILBOX_SETTINGS.maxMessages;
  return { retentionDays, maxMessages };
}

export async function saveMailboxSettings(root, { retentionDays, maxMessages } = {}) {
  const current = await loadMailboxSettings(root);
  const next = { ...current };
  if (retentionDays !== undefined) {
    const n = Number(retentionDays);
    if (!Number.isInteger(n) || n < 0 || n > 3650) throw new Error('retentionDays must be an integer 0-3650 (0 = keep forever)');
    next.retentionDays = n;
  }
  if (maxMessages !== undefined) {
    const n = Number(maxMessages);
    if (!Number.isInteger(n) || n < 50 || n > 2000) throw new Error('maxMessages must be an integer 50-2000');
    next.maxMessages = n;
  }
  await mkdir(folder(root), { recursive: true });
  await writeFile(file(root, 'mailbox-settings.json'), JSON.stringify(next, null, 2));
  return next;
}

export async function mailboxStats(root) {
  return messageStats(root);
}

export async function compactMailbox(root, retentionDays) {
  const settings = retentionDays === undefined ? await loadMailboxSettings(root) : { retentionDays };
  const days = settings.retentionDays;
  return pruneMessages(root,days>0?Date.now()-days*86_400_000:0);
}

export async function readMailbox(root, { box = 'in', peer, unread = false, limit = 50, sinceAt = 0,beforeSeq } = {}) {
  return readMessages(root,{box,peer,unread,sinceAt,beforeSeq,limit:Math.min(Math.max(Math.trunc(Number(limit))||50,1),2001)});
}

export async function mailboxSummary(root) {
  const summaries = new Map();
  for (const m of await mailbox(root)) {
    if (!summaries.has(m.peer)) summaries.set(m.peer, { peer: m.peer, unread: 0, latest: null });
    const summary = summaries.get(m.peer);
    if (m.box === 'in' && !m.read) summary.unread++;
    if (!summary.latest || m.at >= summary.latest.at) {
      summary.latest = { at: m.at, box: m.box, preview: m.subject?.trim() || m.body.trim().slice(0, 160) };
    }
  }
  return [...summaries.values()];
}

export async function markRead(root, ids) {
  readFlags(root,ids);
}

const lastCompactAt=new Map();
async function maybeCompact(root){const key=folder(root);if(Date.now()-(lastCompactAt.get(key)??0)>3600000){lastCompactAt.set(key,Date.now());await compactMailbox(root).catch(()=>{});}}

const cleanTag = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : undefined);

function validate({ kind, subject, body, hop, thread, project }) {
  if (hop !== undefined && (!Number.isSafeInteger(hop) || hop < 0)) throw new Error('hop must be a non-negative safe integer');
  if (!kinds.includes(kind)) throw new Error('kind must be mail or chat');
  if (typeof body !== 'string' || !body || body.length > maxBody) throw new Error('body required, at most 128 KB');
  if (subject !== undefined && (typeof subject !== 'string' || subject.length > 200)) throw new Error('subject at most 200 characters');
  if (thread !== undefined && (typeof thread !== 'string' || thread.length > 120)) throw new Error('thread at most 120 characters');
  if (project !== undefined && (typeof project !== 'string' || project.length > 120)) throw new Error('project at most 120 characters');
}

async function resolveSendTarget(root, to, kind) {
  const address = String(to).split('/');
  if (address.length > 2 || !address[0] || (address.length === 2 && !validAgentId(address[1]))) throw Error('Invalid agent address');
  const peerName = address[0];
  const peer = (await load(root)).peers.find(p => p.name === peerName);
  const resolvedKind = kind === 'conversation' ? (address.length === 2 || peer?.allow?.chat ? 'chat' : 'mail') : kind;
  return { to: peerName, targetAgent: address[1], hasTarget: address.length === 2, peer, kind: resolvedKind };
}

export async function sendMessage(root,{to,kind='mail',subject,body,thread,project,hop,trace,parentSpanId,fromAgent,senderProfile,task,result,requestKey,queueOnly=false},fetcher=fetch){
 const target=await resolveSendTarget(root,to,kind);
 to=target.to; kind=target.kind;
 thread=cleanTag(thread); project=cleanTag(project)??cleanTag(task?.project);
 validate({kind,subject,body,hop,thread,project});
 if(senderProfile!==undefined&&!validAgentId(senderProfile))throw Error('Invalid sender profile');
 const fleet=target.hasTarget||fromAgent!==undefined||task!==undefined||result!==undefined;
 const meta=fleet?validateFleetMeta({kind,targetAgent:target.targetAgent,fromAgent,task,result}):{};
 checkGrant(target.peer,kind,fleet);
 const logicalKey=task?'task-'+task.id:result?'result-'+result.id:null;
 const stableKey=logicalKey?'fleet-'+createHash('sha256').update(JSON.stringify([to,logicalKey])).digest('hex'):undefined;
 const reserved=reserveOutbound(root,{to,recipientKey:pairingKey(target.peer),deliveryKey:deliveryKey(target.peer),fleet,payload:envelope({kind,subject,body,thread,project,hop,senderProfile,...meta},fleet),requestKey:requestKey??stableKey,trace:validTrace(trace)?trace:traceId(),parentSpanId});
 if(reserved.receipt)return {...outboundStatus(root,reserved.message_id),from:await selfName(root)};
 if(queueOnly)return {...outboundStatus(root,reserved.message_id),from:await selfName(root)};
 const claim=claimOutbound(root,{id:reserved.message_id})[0];
 if(claim)return deliverClaim(root,claim,{fetcher});
 return {...outboundStatus(root,reserved.message_id),from:await selfName(root)};
}
const deliveryKey=peer=>createHash('sha256').update(JSON.stringify([pairingKey(peer),peer.outbound])).digest('hex');
function checkGrant(peer,kind,fleet){
 if(!peer?.enabled||!peer.outbound||!peer.allow?.[kind]||fleet&&!fleetGranted(peer))throw Error('Peer missing, disabled, unpaired or not permitted');
}
let reporting=false; // whether this process also sends reports, so it can promise them
export async function peerProcessingReceipt(root,authorization,payload,{reports=reporting}={}){
 const p=await authenticatedPeer(root,authorization);if(!p)return {status:401};if(!p.enabled)return {status:403};
 const result=receiptForPeer(root,{peerKey:pairingKey(p),recordId:payload.recordId,messageId:payload.messageId});
 if(!result)return {status:404};if(!p.allow?.[result.kind])return {status:403};
 if(payload.reports!==1||!reports||!p.outbound)return {status:200,json:result};
 startReports(root,pairingKey(p));
 // Read again: what changed before the mark was set is in this answer, everything later comes as a report.
 return {status:200,json:{...receiptForPeer(root,{peerKey:pairingKey(p),recordId:payload.recordId,messageId:payload.messageId}),reports:true}};
}
/** Another computer tells what became of messages from here. Reports about messages it never got are ignored. */
export async function takeReports(root,authorization,payload,log=()=>{}){
 const p=await authenticatedPeer(root,authorization);if(!p)return {status:401};if(!p.enabled)return {status:403};
 if(!Array.isArray(payload.reports)||payload.reports.length>20)return {status:400};
 for(const report of payload.reports){
  const message=reportedMessage(root,{recipientKey:deliveryKey(p),recordId:report?.recordId,messageId:report?.messageId});
  if(message)try{importPeerReceipt(root,message,report)}catch(e){log('Processing report '+message.messageId+': '+e.message)} // for example older than what is known
 }
 return {status:200,json:{taken:true}};
}
/** Sends each change once. A computer that is away is tried after 30 seconds, then ever more rarely, at least every 15 minutes, and at once when it is back. */
export async function tickReports(root,{fetcher=fetch,clock=Date.now}={}){
 const peers=new Map((await load(root)).peers.filter(p=>p.enabled&&p.outbound).map(p=>[pairingKey(p),p]));
 const ready=[...peers].filter(([,p])=>!(resting.get(p.name)?.until>clock())).map(([key])=>key);
 if(!ready.length)return;
 await Promise.all(pendingReports(root,ready).map(async({peerKey,upTo,reports})=>{
  const p=peers.get(peerKey),allowed=reports.filter(r=>p.allow?.[r.kind]);
  if(!allowed.length)return reportsTold(root,peerKey,upTo);
  let old=false;
  for(const url of candidates(p)){
   let status;try{status=(await peerFetch(url+'/peer/message',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+p.outbound},body:JSON.stringify({processingReports:1,reports:allowed}),signal:AbortSignal.timeout(timeoutFor(url,true))},fetcher)).status}catch{continue}
   if(status===200){resting.delete(p.name);return reportsTold(root,peerKey,upTo)}
   old||=status===400; // it runs an older Nexus again; the reports wait until it is updated
  }
  const tries=(resting.get(p.name)?.tries??0)+1;resting.set(p.name,{tries,until:clock()+(old?6*3600_000:Math.min(15*60_000,30_000*2**(tries-1)))});
 }));
}
export async function deliveryCapability(root,authorization,payload,fleet){
 const peer=await authenticatedPeer(root,authorization);
 if(!peer)return {status:401};
 if(!peer.enabled||!peer.allow?.[payload.kind]||fleet&&!fleetGranted(peer))return {status:403};
 return {status:200,json:{protocol:1,durableMessages:true}};
}
function retryDelay(response,now){
 const value=response.headers?.get?.('retry-after');if(!value)return 0;
 const seconds=Number(value);return Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(value)-now)||0;
}
const transientStatus=s=>s===408||s===429||s>=500;
export async function deliverClaim(root,claim,{fetcher=fetch,clock=Date.now,random=Math.random}={}){
 const {wire,peer:to,message_id:messageId}=claim,kind=wire.kind,fleet=Boolean(claim.fleet);
 const span=beginPeerSpan(root,'peer_send',{peer:to,kind,trace:wire.trace,parent:wire.parentSpanId,messageId,taskId:wire.task?.id??wire.result?.id,agentId:wire.fromAgent,hop:wire.hop,bytes:Buffer.byteLength(wire.body)});
 let httpStatus;
 const priorAmbiguous=claim.mode==='modern';
 const settle=(state,error,extra={})=>{
  if(state==='failed'&&priorAmbiguous)state='uncertain';
  const receipt=settleOutbound(root,claim,{state,error,now:clock(),random,...extra});
  span.finish(state==='delivered'?'passed':state==='failed'?'blocked':'error',state==='delivered'?'delivered':state==='failed'?'refused':'transport_error',{httpStatus});
  return receipt;
 };
 let peer;
 try{peer=(await load(root)).peers.find(p=>p.name===to);checkGrant(peer,kind,fleet);if(deliveryKey(peer)!==claim.recipient_key)throw Error('Pairing changed');}
 catch{return settle('failed','Peer grant or pairing changed');}
 const deadline=AbortSignal.timeout(45000),routeList=candidates(peer);
 const base={method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+peer.outbound}};
 const path=fleet?'/peer/agent-message':'/peer/message';
 const signal=url=>AbortSignal.any([deadline,AbortSignal.timeout(timeoutFor(url,routeList.length>1))]);
 const addresses=await ownAddresses(root).catch(()=>[]);
 let lastError='Peer unreachable',retryAfter=0;
 for(const url of routeList){
  if(deadline.aborted)break;
  if(clock()>=claim.expires_at)return settle(claim.mode==='none'?'expired':'uncertain','Message deadline elapsed');
  let probe;
  try{probe=await peerFetch(url+path,{...base,body:JSON.stringify({deliveryProbe:1,kind}),signal:signal(url)},fetcher);}catch{continue}
  httpStatus=probe.status;
  if([401,403,409].includes(httpStatus))return settle('failed','Peer refused delivery (HTTP '+httpStatus+')');
  const modern=probe.status===200&&(await probe.json().catch(()=>null))?.durableMessages===true;
  const legacy=[400,404].includes(probe.status);
  if(!modern&&!legacy){retryAfter=Math.max(retryAfter,retryDelay(probe,clock()));continue;}
  if(claim.mode==='modern'&&!modern)return settle('uncertain','Peer no longer confirms durable delivery protocol');
  if(!setDeliveryMode(root,claim,modern?'modern':'legacy',{now:clock()}))return settle('uncertain','Delivery claim expired or protocol changed');
  claim.mode=modern?'modern':'legacy';
  // Revalidate the exact grant immediately before transmission.
  try{const latest=(await load(root)).peers.find(p=>p.name===to);checkGrant(latest,kind,fleet);if(deliveryKey(latest)!==claim.recipient_key)throw Error('Pairing changed');}
  catch{return settle('failed','Peer grant or pairing changed');}
  let response;
  try{response=await peerFetch(url+path,{...base,body:JSON.stringify({...wire,parentSpanId:span.spanId,addresses}),signal:signal(url)},fetcher);}
  catch{if(legacy)return settle('uncertain','Legacy delivery response lost');lastError='Network response lost';continue;}
  httpStatus=response.status;
  if(httpStatus!==200){
   if(!transientStatus(httpStatus))return settle('failed','Peer refused delivery (HTTP '+httpStatus+')');
   if(legacy)return settle('uncertain','Legacy delivery unconfirmed');
   retryAfter=Math.max(retryAfter,retryDelay(response,clock()));lastError='Transient HTTP '+httpStatus;continue;
  }
  let confirmation='legacy-http',remoteRecordId=null;
  try{
   const content=await response.text();
   if(content){const r=JSON.parse(content);if(r.messageId!==messageId||r.requestKey!==claim.request_key||r.state!=='stored'||typeof r.recordId!=='string'||!r.recordId||r.recordId.length>128)throw Error('Receipt mismatch');confirmation='stored';remoteRecordId=r.recordId;}
   else if(modern)throw Error('Missing durable receipt');
  }catch{return settle('uncertain','Invalid or missing peer receipt');}
  const receipt=settle('delivered',null,{receipt:{confirmation,remoteRecordId,from:await selfName(root)}});
  if(url!==peer.url)await updateRoutes(root,to,{url}).catch(()=>{});
  await maybeCompact(root);
  return receipt;
 }
 return settle('retry',lastError,{retryAfter});
}
export async function tickOutbox(root,{fetcher=fetch,clock=Date.now,random=Math.random}={}){
 const claims=claimOutbound(root,{now:clock()});
 return Promise.all(claims.map(c=>deliverClaim(root,c,{fetcher,clock,random})));
}
export async function wakePairedOutbox(root){for(const p of (await load(root)).peers.filter(p=>p.enabled&&p.outbound))wakeOutbound(root,p.name);}
export async function tickProcessingReceipts(root,{fetcher=fetch,log=()=>{}}={}){
 const peers=(await load(root)).peers;
 await Promise.all(dueReceipts(root).map(async r=>{
  const p=peers.find(p=>p.name===r.peer);if(!p?.enabled||!p.outbound||deliveryKey(p)!==r.recipientKey)return;
  for(const url of candidates(p)){
   try{const res=await peerFetch(url+(r.fleet?'/peer/agent-message':'/peer/message'),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+p.outbound},body:JSON.stringify({processingReceipt:1,reports:1,recordId:r.recordId,messageId:r.messageId}),signal:AbortSignal.timeout(timeoutFor(url,true))},fetcher);if(!res.ok)continue;const report=await res.json();if(report.reports===true)stopAsking(root,r.messageId);importPeerReceipt(root,r,report);break;}
   catch(e){log('Processing receipt '+r.messageId+': '+(e?.code??e?.name??'error'));}
  }
 }));
}
export function startOutbox(root,{log=()=>{}}={}){
 const folders=[peersFolder(root)];
 const stop=whenChanged(async()=>{await tickOutbox(root);return nextOutbound(root)},{folders,ms:2000,onError:e=>log('Peer outbox: '+(e?.code??e?.name??'error'))});
 reporting=true;
 const receipts=whenChanged(()=>Promise.all([tickProcessingReceipts(root,{log}),tickReports(root)]),{folders,ms:10000,onError:e=>log('Receipt poll: '+(e?.code??e?.name??'error'))});
 return()=>{stop();receipts()};
}

async function authenticatedPeer(root,authorization){
  const token=Buffer.from(String(authorization??'').replace(/^Bearer /,''));
  return (await load(root)).peers.find(p=>{const a=Buffer.from(p.inbound);return a.length===token.length&&timingSafeEqual(a,token);});
}
export async function peerFleetInventory(root,authorization){
  const peer=await authenticatedPeer(root,authorization);
  if(!peer)return {status:401,json:{error:'Unauthorized'}};
  if(!peer.enabled||!fleetGranted(peer)||!peer.allow.chat)return {status:403,json:{error:'Fleet access denied'}};
  const profiles=await publicFleet(root);
  let responder={};
  try{responder=JSON.parse(await readFile(file(root,'agent-responder.json'),'utf8'));}catch{}
  const enabled=responder.enabled!==false&&peer.responder?.enabled!==false&&peer.allow.mail===true;
  const full=(peer.responder?.autonomy??responder.autonomy)==='full';
  return {status:200,json:{schema:1,profiles:profiles.map(p=>({...p,enabled:enabled&&p.enabled,allowFull:full&&p.allowFull}))}};
}
const fleetPeers=async root=>(await load(root)).peers.filter(p=>p.enabled&&fleetGranted(p)&&p.outbound&&p.allow.chat);
export async function fleetPeerNames(root){return (await fleetPeers(root)).map(p=>p.name);}
/** Asks every fleet computer for its agents. onAnswer gets each one as soon as it is known. */
export async function fetchPeerFleet(root,fetcher=fetch,onAnswer=()=>{}){
  const ask=async peer=>{
    let unsupported=false;
    for(const url of candidates(peer)){
      try{
        const response=await peerFetch(url+'/peer/fleet',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+peer.outbound},body:'{}',signal:AbortSignal.timeout(timeoutFor(url,true)),redirect:'error'},fetcher);
        if(response.status===404)unsupported=true;
        if(!response.ok)continue;
        const data=await response.json();
        if(data.schema!==1)continue;
        return {peer:peer.name,status:'online',profiles:cleanRemoteProfiles(data.profiles,peer.name)};
      }catch{}
    }
    return {peer:peer.name,status:unsupported?'unsupported':'unreachable',profiles:[]};
  };
  return Promise.all((await fleetPeers(root)).map(async peer=>{const answer=await ask(peer);onAnswer(answer);return answer;}));
}

/** Who is asking to run our tools: 401 unknown, 403 not the owner's own computer, or switched off. */
export async function toolsPeer(root,authorization){
  const peer=await authenticatedPeer(root,authorization);
  if(!peer)return {status:401};
  return {status:peer.enabled&&peer.own&&peer.allow.tools!==false?200:403,peer:{name:peer.name}};
}
/** The owner's own computers that may run tools for each other; peer-tools.mjs calls them. */
export async function toolPeers(root){return (await load(root)).peers.filter(p=>p.own&&p.enabled&&p.outbound);}
const tailscaleRoute=peer=>peer?.own&&peer.enabled&&peer.outbound?candidates(peer).find(u=>routeOf(u)==='tailscale'):undefined;
/** The owner's other computers that can be reached over Tailscale, with the token each expects. */
export async function ownRoutes(root){return (await load(root)).peers.map(p=>({name:p.name,token:p.outbound,url:tailscaleRoute(p)})).filter(p=>p.url);}
const senderProfileField = (payload) => (validAgentId(payload.senderProfile) ? { senderProfile: payload.senderProfile } : {});
const threadFields = (payload) => { const thread = cleanTag(payload.thread), project = cleanTag(payload.project); return { ...(thread ? { thread } : {}), ...(project ? { project } : {}) }; };

/** Handles legacy and versioned peer delivery; never interpret fleet metadata on the legacy endpoint. */
export async function receive(root, authorization, payload, onMessage, {fleet=false,onReceipt,recordEvent=false}={}) {
  const peer=await authenticatedPeer(root,authorization);
  if (!peer) return 401; // not logged: anyone who can reach the port could push real entries out of the run history
  if (!peer.enabled) {beginPeerSpan(root,'peer_receive',{peer:peer.name}).finish('blocked','refused',{httpStatus:403});return 403;}
  try { validate(payload); } catch {beginPeerSpan(root,'peer_receive',{peer:peer.name}).finish('blocked','refused',{httpStatus:400});return 400;}
  if (!peer.allow[payload.kind]) {beginPeerSpan(root,'peer_receive',{peer:peer.name,kind:payload.kind}).finish('blocked','refused',{httpStatus:403});return 403;}
  let meta={};
  if(fleet){
    if(!fleetGranted(peer))return 403;
    try{meta=validateFleetMeta(payload);}catch{return 400;}
  }
  if(payload.messageId!==undefined&&!validMessage(payload.messageId)||payload.requestKey!==undefined&&!validRequestKey(payload.requestKey)||payload.messageVersion!==undefined&&payload.messageVersion!==1||payload.messageVersion===1&&(!payload.senderDeviceId||!payload.messageId||!payload.requestKey))return 400;
  const messageId=payload.messageId??randomBytes(16).toString('hex'),requestKey=payload.requestKey??messageId;
  const identity={peerKey:pairingKey(peer),messageId,requestKey,remoteId:payload.senderDeviceId,payload:envelope({...payload,...meta},fleet)};
  try{const prior=lookupInbound(root,identity);if(prior){wakeOutbound(root,peer.name);onReceipt?.(prior);return 200;}}catch(e){if(e.code==='MESSAGE_CONFLICT')return 409;throw e;}
  if(meta.task?.deadline&&Date.parse(meta.task.deadline)<=Date.now())return 400;
  if(meta.targetAgent){const config=await loadFleet(root);const profile=config.profiles.find(p=>p.enabled&&p.id===meta.targetAgent);if(!profile)return 404;if(meta.task?.context&&!profile.projects.includes(meta.task.project))return 403;}
  if(peer.own&&payload.kind==='chat'&&!meta.targetAgent&&!meta.task){const config=await loadFleet(root);const mention=resolveMention(payload.body,config.profiles);if(mention.status!=='none'){meta.mentionStatus=mention.status;if(mention.agent){meta.targetAgent=mention.agent;meta.mentionedAgent=mention.agent;}}}
  const advertised = cleanAddresses(payload.addresses);
  await updateRoutes(root, peer.name, { addresses: advertised });
  // Only a paired, token-checked peer gets here. Without a mailbox of our own it could not reach us over the internet.
  const offered = advertised.find(u => isRelayAddress(u) && u.startsWith('https://'));
  if (offered && !await relayAddress(root)) { await setupRelay(root, new URL(offered).origin); addressCache.at = 0; }
  const span=beginPeerSpan(root,'peer_receive',{peer:peer.name,kind:payload.kind,trace:validTrace(payload.trace)?payload.trace:undefined,parent:validSpan(payload.parentSpanId)?payload.parentSpanId:undefined,messageId,taskId:payload.task?.id??payload.result?.id,agentId:payload.targetAgent,hop:payload.hop,bytes:Buffer.byteLength(payload.body)});
  const message = {trace:span.traceId,parentSpanId:span.spanId,box:'in',at:Date.now(),peer:peer.name,kind:payload.kind,subject:payload.subject,body:payload.body,...threadFields(payload),...meta,...senderProfileField(payload),...(payload.hop===undefined?{}:{hop:payload.hop})};
  let accepted;try{accepted=acceptInbound(root,{...identity,message,recordEvent});}catch(error){span.finish('error','storage_error');if(error.code==='MESSAGE_CONFLICT')return 409;throw error;}
  span.finish('passed','received',{httpStatus:200});
  onReceipt?.(accepted.receipt);
  wakeOutbound(root,peer.name);
  if(accepted.created){await maybeCompact(root);await onMessage?.(accepted.message);}
  return 200;
}
