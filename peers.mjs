// Peer-to-peer connections between Nexus installations: no hub. Each side keeps the other's token and a per-peer
// switch and permissions. Mail and chat travel over HTTP to the peer's receiver (the webhook port) and are kept in a local mailbox.
import {peersFolder} from './data-folder.mjs';
import {whenChanged} from './coordination-lock.mjs';
import {claimKept,settleKept,nextOutbound,envelope,validRequestKey,validMessageId,pairingKey,reserveOutbound,claimOutbound,setDeliveryMode,settleOutbound,outboundStatus,wakeOutbound,lookupInbound,acceptInbound,readMessages,readFlags,pruneMessages,messageStats,deliverHere} from './peer-message-store.mjs';
import { agentName, publicAgents } from './agents.mjs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { beginPeerSpan, traceId, validTrace, validSpan, validMessage } from './peer-telemetry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { forgetKept, isRelayAddress, keepAtRelay, keptStatus, maskAddress, peerFetch, relayAddress, setupRelay } from './relay-client.mjs';
import { candidates, cleanAddresses, routeOf, timeoutFor } from './peer-routes.mjs';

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
const clean = ({ name, url, enabled, allow, outbound, own }) => ({ name, url: maskAddress(url), route: routeOf(url), enabled, allow: { mail: allow?.mail !== false, chat: allow?.chat !== false, ...(allow?.tools === false ? { tools: false } : {}) }, paired: Boolean(outbound), own: Boolean(own) });

/** The name this installation introduces itself with: the computer name unless `self` is set in peers.json. */
export async function selfName(root) {
  return String((await load(root)).self || hostname().replace(/\.local$/i, '')).toLowerCase().replace(/[^\w.-]/g, '-').slice(0, 40);
}

export async function listPeers(root) { return (await load(root)).peers.map(clean); }
export async function getPeer(root, name) { const p = (await load(root)).peers.find(x => x.name === name); return p ? clean(p) : null; }

/** Adds or updates a peer. `outbound` is the token the peer gave us; the returned `inbound` is what to give the peer. */
export async function addPeer(root, { name, url, outbound, allow, own }) {
  if (!/^[\w.-]{1,40}$/.test(name ?? '')) throw new Error('Peer name must be 1-40 letters, digits, dot, dash or underscore');
  if (!/^https?:\/\/[^\s/]+/.test(url ?? '')) throw new Error('Peer url must be http(s)://host:port');
  // Pairing takes two steps: each side adds the other (getting the token to hand over), then each sets the token it received.
  if (outbound !== undefined && (typeof outbound !== 'string' || outbound.length < 16)) throw new Error('outbound token must be the 16+ character token the peer gave you');
  const config = await load(root);
  let peer = config.peers.find(p => p.name === name);
  if (!peer) config.peers.push(peer = { name, enabled: true, allow: { mail: true, chat: true }, inbound: randomBytes(24).toString('hex') });
  Object.assign(peer, { url: url.replace(/\/+$/, ''), ...(outbound === undefined ? {} : { outbound }) });
  peer.urls = [...new Set([...(peer.urls ?? []), peer.url])];
  if (allow) peer.allow = { mail: allow.mail !== false, chat: allow.chat !== false };
  if (own !== undefined) peer.own = own; // a device of the same Tailscale account (the owner's own computer)
  await save(root, config);
  return { ...clean(peer), inbound: peer.inbound };
}

function setToolsGrant(peer, allow) {
  if (typeof allow?.tools !== 'boolean') return;
  if (allow.tools && !peer.own) throw new Error('Remote tools are only for your own computers');
  if (allow.tools) delete peer.allow.tools; else peer.allow.tools = false;
}

export async function setPeer(root, name, { enabled, allow, outbound }) {
  const config = await load(root);
  const peer = config.peers.find(p => p.name === name);
  if (!peer) throw new Error('Unknown peer');
  if (outbound !== undefined) {
    if (typeof outbound !== 'string' || outbound.length < 16) throw new Error('outbound token must be the 16+ character token the peer gave you');
    peer.outbound = outbound;
  }
  if (typeof enabled === 'boolean') peer.enabled = enabled;
  if (allow) for (const kind of kinds) if (typeof allow[kind] === 'boolean') peer.allow[kind] = allow[kind];
  // allow.tools: the owner's own computers may run our tools remotely unless switched off (jev-use/remote-host.mjs).
  setToolsGrant(peer, allow);
  await save(root, config);
  if(peer.enabled)wakeOutbound(root,name,Date.now(),{seen:false});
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
    const isNew = m.box === 'in' && !m.read;
    // Next to "1 new message" stands that message, not a later one the owner wrote.
    if (isNew ? !summary.unread++ || m.at >= summary.latest.at : !summary.unread && (!summary.latest || m.at >= summary.latest.at)) {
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

function validate({ kind, subject, body, thread, project }) {
  if (!kinds.includes(kind)) throw new Error('kind must be mail or chat');
  if (typeof body !== 'string' || !body || body.length > maxBody) throw new Error('body required, at most 128 KB');
  if (subject !== undefined && (typeof subject !== 'string' || subject.length > 200)) throw new Error('subject at most 200 characters');
  if (thread !== undefined && (typeof thread !== 'string' || thread.length > 120)) throw new Error('thread at most 120 characters');
  if (project !== undefined && (typeof project !== 'string' || project.length > 120)) throw new Error('project at most 120 characters');
}

/** `computer`, `computer/app` or `computer/app-id`; `app` or `app-id` alone is an agent on this computer. */
async function resolveSendTarget(root, to, kind) {
  const parts = String(to ?? '').split('/'), self = await selfName(root), { peers } = await load(root);
  if (parts.length > 2 || !parts[0]) throw Error('Invalid address');
  if (parts.length === 1 && parts[0] !== self && !peers.some(p => p.name === parts[0]) && agentName(parts[0]) && publicAgents(root).some(a => [a.agent, a.app].includes(parts[0]))) parts.unshift(self);
  const [name, toAgent] = parts;
  if (toAgent !== undefined && !agentName(toAgent)) throw Error('Invalid agent address');
  const peer = peers.find(p => p.name === name);
  if (!peer && name !== self) throw Error('Unknown computer: ' + name);
  return { name, self, toAgent, peer, kind: kind === 'conversation' ? (!peer || peer.allow?.chat ? 'chat' : 'mail') : kind };
}

export async function sendMessage(root,{to,kind='mail',subject,body,thread,project,trace,parentSpanId,fromAgent,inReplyTo,by,requestKey,queueOnly=false},fetcher=fetch){
 const target=await resolveSendTarget(root,to,kind),{name,self,peer}=target;
 kind=target.kind;thread=cleanTag(thread);project=cleanTag(project);
 validate({kind,subject,body,thread,project});
 if(inReplyTo!==undefined&&!validMessageId(inReplyTo))throw Error('Invalid message id');
 const payload=envelope({kind,subject,body,thread,project,toAgent:target.toAgent,fromAgent:agentName(fromAgent),inReplyTo,by});
 trace=validTrace(trace)?trace:traceId();
 if(!peer){const sent=deliverHere(root,{self,payload,requestKey,trace,parentSpanId});return {...outboundStatus(root,sent.messageId),from:self};}
 checkGrant(peer,kind);
 const reserved=reserveOutbound(root,{to:name,recipientKey:pairingKey(peer),deliveryKey:deliveryKey(peer),payload,requestKey,trace,parentSpanId});
 if(!reserved.receipt&&!queueOnly){const claim=claimOutbound(root,{id:reserved.message_id})[0];if(claim)return deliverClaim(root,claim,{fetcher});}
 return {...outboundStatus(root,reserved.message_id),from:self};
}
const deliveryKey=peer=>createHash('sha256').update(JSON.stringify([pairingKey(peer),peer.outbound])).digest('hex');
function checkGrant(peer,kind){
 if(!peer?.enabled||!peer.outbound||!peer.allow?.[kind])throw Error('Peer missing, disabled, unpaired or not permitted');
}
export async function deliveryCapability(root,authorization,payload){
 const peer=await authenticatedPeer(root,authorization);
 if(!peer)return {status:401};
 if(!peer.enabled||!peer.allow?.[payload.kind])return {status:403};
 return {status:200,json:{protocol:1,durableMessages:true}};
}
function retryDelay(response,now){
 const value=response.headers?.get?.('retry-after');if(!value)return 0;
 const seconds=Number(value);return Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(value)-now)||0;
}
const transientStatus=s=>s===408||s===429||s>=500;
function peerErrorType(state,error,httpStatus){
 if(state==='delivered'||state==='kept')return undefined;
 const text=String(error??'');
 if(/deadline|timed? ?out/i.test(text)||httpStatus===408)return 'timeout';
 if(/unreachable|network response lost/i.test(text))return 'connection';
 if(/receipt/i.test(text))return 'receipt_invalid';
 if(/protocol|claim expired/i.test(text))return 'protocol_error';
 if(/grant|pairing|older Nexus/i.test(text))return 'policy_refused';
 if(Number.isInteger(httpStatus)&&httpStatus>=500)return 'http_server_error';
 if(Number.isInteger(httpStatus)&&httpStatus>=400)return 'http_refused';
 return state==='failed'?'refused':'transport_error';
}
export async function deliverClaim(root,claim,{fetcher=fetch,clock=Date.now,random=Math.random}={}){
 const {wire,peer:to,message_id:messageId}=claim,kind=wire.kind;
 const span=beginPeerSpan(root,'peer_send',{peer:to,kind,trace:wire.trace,parent:wire.parentSpanId,messageId,agentId:wire.fromAgent,bytes:Buffer.byteLength(wire.body)});
 let httpStatus;
 const priorAmbiguous=claim.mode==='modern';
 const settle=(state,error,extra={})=>{
  if(state==='failed'&&priorAmbiguous)state='uncertain';
  const receipt=settleOutbound(root,claim,{state,error,now:clock(),random,...extra});
  const [status,outcome]={delivered:['passed','delivered'],kept:['passed','queued'],failed:['blocked','refused']}[state]??['error','transport_error'];
  span.finish(status,outcome,{httpStatus,errorType:peerErrorType(state,error,httpStatus)});
  return receipt;
 };
 if(claim.fleet)return settle('failed','Written by an older Nexus for its agent jobs');
 let peer;
 try{peer=(await load(root)).peers.find(p=>p.name===to);checkGrant(peer,kind);if(deliveryKey(peer)!==claim.recipient_key)throw Error('Pairing changed');}
 catch{return settle('failed','Peer grant or pairing changed');}
 const deadline=AbortSignal.timeout(45000),routeList=candidates(peer);
 const base={method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+peer.outbound}};
 const path='/peer/message';
 const signal=url=>AbortSignal.any([deadline,AbortSignal.timeout(timeoutFor(url,routeList.length>1))]);
 const addresses=await ownAddresses(root).catch(()=>[]);
 let lastError='Peer unreachable',retryAfter=0;
 // The relay, when it could not reach that computer: it can then keep the message until that computer connects.
 let away;
 const missed=(url,status)=>{if(isRelayAddress(url)&&(status===undefined||status===503||status===504))away=url;};
 for(const url of routeList){
  if(deadline.aborted)break;
  if(clock()>=claim.expires_at)return settle(claim.mode==='none'?'expired':'uncertain','Message deadline elapsed');
  let probe;
  try{probe=await peerFetch(url+path,{...base,body:JSON.stringify({deliveryProbe:1,kind}),signal:signal(url)},fetcher);}catch{missed(url);continue}
  httpStatus=probe.status;
  missed(url,httpStatus);
  if([401,403,409].includes(httpStatus))return settle('failed','Peer refused delivery (HTTP '+httpStatus+')');
  const modern=probe.status===200&&(await probe.json().catch(()=>null))?.durableMessages===true;
  const legacy=[400,404].includes(probe.status);
  if(!modern&&!legacy){retryAfter=Math.max(retryAfter,retryDelay(probe,clock()));continue;}
  if(claim.mode==='modern'&&!modern)return settle('uncertain','Peer no longer confirms durable delivery protocol');
  if(!setDeliveryMode(root,claim,modern?'modern':'legacy',{now:clock()}))return settle('uncertain','Delivery claim expired or protocol changed');
  claim.mode=modern?'modern':'legacy';
  // Revalidate the exact grant immediately before transmission.
  try{const latest=(await load(root)).peers.find(p=>p.name===to);checkGrant(latest,kind);if(deliveryKey(latest)!==claim.recipient_key)throw Error('Pairing changed');}
  catch{return settle('failed','Peer grant or pairing changed');}
  let response;
  try{response=await peerFetch(url+path,{...base,body:JSON.stringify({...wire,parentSpanId:span.spanId,addresses}),signal:signal(url)},fetcher);}
  catch{if(legacy)return settle('uncertain','Legacy delivery response lost');missed(url);lastError='Network response lost';continue;}
  httpStatus=response.status;
  if(httpStatus!==200){
   missed(url,httpStatus);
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
  await forgetCopy(priorAmbiguous,routeList,messageId,fetcher);
  if(url!==peer.url)await updateRoutes(root,to,{url}).catch(()=>{});
  await maybeCompact(root);
  return receipt;
 }
 const next=await keepForLater(root,claim,{url:away,base,fetcher,clock,lastError});
 return settle(next.state,next.error,{retryAfter});
}
/** The relay may hold a copy from an earlier attempt: delivered, so it can go. */
async function forgetCopy(tried,routes,messageId,fetcher){
 const url=tried&&routes.find(isRelayAddress);
 if(url)await forgetKept(url,messageId,{signal:AbortSignal.timeout(timeoutFor(url,true)),fetcher}).catch(()=>{});
}
/** Nobody answered: leave the message at the relay, if it can be left there, or try again later as before. */
async function keepForLater(root,claim,{url,base,fetcher,clock,lastError}){
 const retry={state:'retry',error:lastError};
 if(!url||claim.mode==='legacy')return retry;
 try{
  const latest=(await load(root)).peers.find(p=>p.name===claim.peer);checkGrant(latest,claim.wire.kind);if(deliveryKey(latest)!==claim.recipient_key)return retry;
  // Without addresses: old ones must not replace newer ones when the message arrives late.
  const outcome=await keepAtRelay(url,{...base,body:JSON.stringify(claim.wire),signal:AbortSignal.timeout(timeoutFor(url,true))},{messageId:claim.message_id,until:claim.expires_at,fetcher});
  // From here on it may arrive, so it can no longer count as never sent.
  if(outcome==='kept')return setDeliveryMode(root,claim,'modern',{now:clock()})?{state:'kept',error:null}:retry;
  return outcome==='full'?{state:'retry',error:'Relay mailbox full'}:retry;
 }catch{return retry;}
}
/** What the receiver's answer to a kept message means. Delivered only with its own receipt for this message. */
function keptOutcome(claim,answer){
 if(answer.status!==200)return {state:'failed',error:'Peer refused delivery (HTTP '+answer.status+')'};
 try{
  const r=JSON.parse(answer.body);
  if(r.messageId===claim.message_id&&r.requestKey===claim.request_key&&r.state==='stored'&&typeof r.recordId==='string'&&r.recordId&&r.recordId.length<=128)return {state:'delivered',recordId:r.recordId};
 }catch{}
 return {state:'uncertain',error:'Invalid or missing peer receipt'};
}
/** Asks the relay what became of a kept message. */
export async function checkKept(root,claim,{fetcher=fetch,clock=Date.now}={}){
 const messageId=claim.message_id,to=claim.peer,late=()=>clock()>=claim.expires_at;
 const settle=(state,error=null,receipt=null)=>settleKept(root,messageId,{state,error,receipt,now:clock()});
 let peer,url;
 try{peer=(await load(root)).peers.find(p=>p.name===to);checkGrant(peer,JSON.parse(claim.wire).kind);if(deliveryKey(peer)!==claim.recipient_key)throw Error('Pairing changed');url=candidates(peer).find(isRelayAddress);if(!url)throw Error('No relay');}
 catch{return settle('uncertain','Peer grant or pairing changed');}
 const signal=AbortSignal.timeout(timeoutFor(url,true));
 let found={state:'unknown'};
 try{found=await keptStatus(url,messageId,{signal,fetcher});}catch{/* the relay or the network is away: ask again later */}
 if(found.state==='waiting'||found.state==='unknown')return late()?settle('uncertain','Delivery deadline elapsed'):undefined;
 // The relay no longer has it: send it again as before. The receiver stores a repeated message once.
 if(found.state==='gone')return late()?settle('uncertain','Delivery deadline elapsed'):settle('queued','Peer unreachable');
 let result;
 if(found.state==='refused')result=settle('uncertain','Peer could not open the kept message');
 else{
  const outcome=keptOutcome(claim,found);
  result=outcome.state==='delivered'?settle('delivered',null,{confirmation:'stored',remoteRecordId:outcome.recordId,from:await selfName(root)}):settle(outcome.state,outcome.error);
 }
 await forgetKept(url,messageId,{signal,fetcher}).catch(()=>{});
 return result;
}
export async function tickOutbox(root,{fetcher=fetch,clock=Date.now,random=Math.random}={}){
 const claims=claimOutbound(root,{now:clock()});
 const sent=Promise.all(claims.map(c=>deliverClaim(root,c,{fetcher,clock,random})));
 await Promise.all(claimKept(root,{now:clock()}).map(c=>checkKept(root,c,{fetcher,clock})));
 return sent;
}
export async function wakePairedOutbox(root){for(const p of (await load(root)).peers.filter(p=>p.enabled&&p.outbound))wakeOutbound(root,p.name,Date.now(),{seen:false});}
export function startOutbox(root,{log=()=>{}}={}){
 return whenChanged(async()=>{await tickOutbox(root);return nextOutbound(root)},{folders:[peersFolder(root)],ms:2000,onError:e=>log('Peer outbox: '+(e?.code??e?.name??'error'))});
}

async function authenticatedPeer(root,authorization){
  const token=Buffer.from(String(authorization??'').replace(/^Bearer /,''));
  return (await load(root)).peers.find(p=>{const a=Buffer.from(p.inbound);return a.length===token.length&&timingSafeEqual(a,token);});
}
/** Which agents a paired computer can write to here. Folder names are for the owner's own computers only. */
export async function agentsForPeer(root,authorization){
 const peer=await authenticatedPeer(root,authorization);
 if(!peer)return {status:401,json:{error:'Unauthorized'}};
 if(!peer.enabled||!peer.allow.mail&&!peer.allow.chat)return {status:403,json:{error:'Messages are switched off'}};
 return {status:200,json:{agents:publicAgents(root).map(({agent,app,folder,at})=>({agent,app,at,...(peer.own?{folder}:{})}))}};
}
/** The connected agents of this computer and of every paired one. An older Nexus cannot tell. */
export async function allAgents(root,fetcher=fetch){
 const self=await selfName(root),address=computer=>a=>({address:computer+'/'+a.agent,app:a.app,...(a.folder?{folder:a.folder}:{}),last_active:new Date(a.at).toISOString()});
 const ask=async peer=>{
  for(const url of candidates(peer)){
   try{
    const response=await peerFetch(url+'/peer/agents',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+peer.outbound},body:'{}',signal:AbortSignal.timeout(timeoutFor(url,true))},fetcher);
    if(response.status===404)return {computer:peer.name,online:true,agents:[],note:'Its Nexus is older than 3.0; write to '+peer.name};
    if(!response.ok)continue;
    const {agents}=await response.json();
    return {computer:peer.name,online:true,agents:agents.slice(0,100).filter(a=>agentName(a?.agent)&&agentName(a.app)&&Number.isFinite(a.at)).map(a=>address(peer.name)({agent:a.agent,app:a.app,at:a.at,folder:typeof a.folder==='string'?a.folder.slice(0,80):''}))};
   }catch{}
  }
  return {computer:peer.name,online:false,agents:[]};
 };
 const peers=(await load(root)).peers.filter(p=>p.enabled&&p.outbound&&(p.allow.mail||p.allow.chat));
 return [{computer:self,this_computer:true,online:true,agents:publicAgents(root).map(address(self))},...await Promise.all(peers.map(ask))];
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
const threadFields = (payload) => { const thread = cleanTag(payload.thread), project = cleanTag(payload.project); return { ...(thread ? { thread } : {}), ...(project ? { project } : {}) }; };

/** What the sender says about itself and the message, without anything invalid. */
const senderFields = payload => ({toAgent:agentName(payload.toAgent)??null,...(agentName(payload.fromAgent)?{fromAgent:payload.fromAgent}:{}),...(validMessageId(payload.inReplyTo)?{inReplyTo:payload.inReplyTo}:{}),...(['user','nexus'].includes(payload.by)?{by:payload.by}:{})});

/** Handles legacy and versioned peer delivery. */
export async function receive(root, authorization, payload, onMessage, {onReceipt,recordEvent=false}={}) {
  const peer=await authenticatedPeer(root,authorization);
  if (!peer) return 401; // not logged: anyone who can reach the port could push real entries out of the run history
  if (!peer.enabled) {beginPeerSpan(root,'peer_receive',{peer:peer.name}).finish('blocked','refused',{httpStatus:403});return 403;}
  try { validate(payload); } catch {beginPeerSpan(root,'peer_receive',{peer:peer.name}).finish('blocked','refused',{httpStatus:400});return 400;}
  if (!peer.allow[payload.kind]) {beginPeerSpan(root,'peer_receive',{peer:peer.name,kind:payload.kind}).finish('blocked','refused',{httpStatus:403});return 403;}
  const meta=senderFields(payload);
  if(payload.messageId!==undefined&&!validMessage(payload.messageId)||payload.requestKey!==undefined&&!validRequestKey(payload.requestKey)||payload.messageVersion!==undefined&&payload.messageVersion!==1||payload.messageVersion===1&&(!payload.senderDeviceId||!payload.messageId||!payload.requestKey))return 400;
  const messageId=payload.messageId??randomBytes(16).toString('hex'),requestKey=payload.requestKey??messageId;
  const identity={peerKey:pairingKey(peer),messageId,requestKey,remoteId:payload.senderDeviceId,payload:envelope({...payload,fromAgent:undefined,inReplyTo:undefined,by:undefined,...meta})};
  // A live delivery carries the sender's addresses. One the relay kept does not: its sender may well be off by now.
  const heard=()=>wakeOutbound(root,peer.name,Date.now(),{seen:payload.addresses!==undefined});
  try{const prior=lookupInbound(root,identity);if(prior){heard();onReceipt?.(prior);return 200;}}catch(e){if(e.code==='MESSAGE_CONFLICT')return 409;throw e;}
  const advertised = cleanAddresses(payload.addresses);
  await updateRoutes(root, peer.name, { addresses: advertised });
  // Only a paired, token-checked peer gets here. Without a mailbox of our own it could not reach us over the internet.
  const offered = advertised.find(u => isRelayAddress(u) && u.startsWith('https://'));
  if (offered && !await relayAddress(root)) { await setupRelay(root, new URL(offered).origin); addressCache.at = 0; }
  const span=beginPeerSpan(root,'peer_receive',{peer:peer.name,kind:payload.kind,trace:validTrace(payload.trace)?payload.trace:undefined,parent:validSpan(payload.parentSpanId)?payload.parentSpanId:undefined,messageId,agentId:meta.fromAgent,bytes:Buffer.byteLength(payload.body)});
  const message = {trace:span.traceId,parentSpanId:span.spanId,box:'in',at:Date.now(),peer:peer.name,kind:payload.kind,subject:payload.subject,body:payload.body,own:peer.own===true,...threadFields(payload),...meta};
  let accepted;try{accepted=acceptInbound(root,{...identity,message,recordEvent});}catch(error){span.finish('error','storage_error');if(error.code==='MESSAGE_CONFLICT')return 409;throw error;}
  span.finish('passed','received',{httpStatus:200});
  onReceipt?.(accepted.receipt);
  heard();
  if(accepted.created){await maybeCompact(root);await onMessage?.(accepted.message);}
  return 200;
}
