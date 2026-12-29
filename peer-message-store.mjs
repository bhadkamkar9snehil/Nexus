// Local coordination storage: #38 identities, #39 mailbox and event journal.
import {peersFolder} from './data-folder.mjs';
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,statSync,writeFileSync,existsSync,appendFileSync,copyFileSync,readdirSync,openSync,readSync,closeSync,constants} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
const dir=root=>peersFolder(root);
const eventDir=root=>process.env.NEXUS_EVENTS_DIR||dir(root);
const path=root=>join(dir(root),'peer-messages.sqlite');
export const sharedEventStore=root=>resolve(eventDir(root))===resolve(dir(root));
const storageLog=(directory,event,details={})=>{try{appendFileSync(join(directory,'coordination-storage.jsonl'),JSON.stringify({at:new Date().toISOString(),event,...details})+'\n')}catch{}};
export const validMessageId=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
export const validRequestKey=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{16,128}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
export const envelope=(m,fleet)=>({kind:m.kind,subject:m.subject,body:m.body,hop:m.hop,...(m.thread?{thread:m.thread}:{}),...(m.project?{project:m.project}:{}),...(m.senderProfile?{senderProfile:m.senderProfile}:{}),...(fleet?{targetAgent:m.targetAgent,fromAgent:m.fromAgent,task:m.task,result:m.result}:{})});
export class MessageConflict extends Error{constructor(){super('Message identity or request key conflicts with the stored envelope');this.code='MESSAGE_CONFLICT';}}
function transaction(db,fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}
// The stable principal is bound to the authenticated pairing, not a display name or a claimed UUID.
// A domain-separated digest of the high-entropy pairing token is not the bearer token.
export const pairingKey=peer=>{if(typeof peer?.inbound!=='string'||!peer.inbound)throw Error('Missing pairing identity');return hash(['nexus-pairing-v1',peer.inbound])};
function configuredPairs(root){let raw;try{raw=readFileSync(join(dir(root),'peers.json'),'utf8')}catch(e){if(e.code==='ENOENT')return [];throw e}const c=JSON.parse(raw);return Array.isArray(c.peers)?c.peers:[];}
function principal(db,peer,remoteId,activeKeys=[]){
 let p=db.prepare('SELECT * FROM peer_principals WHERE peer=?').get(peer);
 if(!p){p={peer,principal:randomUUID(),remote_id:null};db.prepare('INSERT INTO peer_principals(peer,principal) VALUES(?,?)').run(peer,p.principal);}
 if(remoteId!==undefined){
  if(!uuid(remoteId)||p.remote_id&&p.remote_id!==remoteId)throw new MessageConflict();
  const other=db.prepare('SELECT peer FROM peer_principals WHERE remote_id=?').get(remoteId);
  if(other&&other.peer!==peer){if(activeKeys.includes(other.peer))throw new MessageConflict();db.prepare('UPDATE peer_principals SET remote_id=NULL WHERE peer=?').run(other.peer);}
  if(!p.remote_id){db.prepare('UPDATE peer_principals SET remote_id=? WHERE peer=?').run(remoteId,peer);p.remote_id=remoteId}
 }
 return p;
}
function insertMessage(db,m,read=0){
 db.prepare('INSERT INTO messages(id,box,peer,at,read,record) VALUES(?,?,?,?,?,?)').run(m.id,m.box,m.peer,m.at,read,JSON.stringify(m));
}
function findIdentity(db,box,owner,messageId,requestKey,contentHash,{keyOnly=false}={}){
 const a=messageId?db.prepare('SELECT * FROM message_identities WHERE box=? AND owner=? AND message_id=?').get(box,owner,messageId):null;
 const b=db.prepare('SELECT * FROM message_identities WHERE box=? AND owner=? AND request_key=?').get(box,owner,requestKey);
 if(a&&(!b||a.message_id!==b.message_id)||b&&(b.payload_hash!==contentHash||(!keyOnly&&messageId&&b.message_id!==messageId)))throw new MessageConflict();
 return b??a??null;
}
function legacySource(root,skip){
 const file=join(dir(root),'mailbox.jsonl');if(skip)return {file,size:0,mtime:0};
 try{const s=statSync(file);return {file,size:s.size,mtime:s.mtimeMs}}catch(e){if(e.code==='ENOENT')return {file,size:0,mtime:0};throw e}
}
function readLegacyChunk(source,offset){
 if(offset>=source.size)return Buffer.alloc(0);
 const fd=openSync(source.file,'r');try{
  const buf=Buffer.alloc(Math.min(1024*1024,source.size-offset));const n=readSync(fd,buf,0,buf.length,offset);
  if(n!==buf.length)throw Error('Legacy mailbox changed during migration');
  if(offset+n===source.size)return buf;
  const end=buf.lastIndexOf(10);if(end<0)throw Error('Legacy mailbox record exceeds 1 MiB; preserve source for review');
  return buf.subarray(0,end+1);
 }finally{closeSync(fd)}
}
function importLegacyBatch(db,root,skip){
 const source=legacySource(root,skip);
 const saved=db.prepare("SELECT value FROM metadata WHERE key='legacy_import_pending'").get();
 const state=saved?JSON.parse(saved.value):{size:source.size,mtime:source.mtime,offset:0,line:0,rows:0,duplicates:0,malformed:0,rejectedLines:[],fingerprint:''};
 if(state.size!==source.size||state.mtime!==source.mtime)throw Error('Legacy mailbox changed during migration; stop old writers and recover from backup');
 const chunk=readLegacyChunk(source,state.offset);
 const peers=configuredPairs(root);
 const flag=db.prepare('INSERT OR IGNORE INTO legacy_read_flags(id) VALUES(?)');
 const alias=db.prepare('INSERT OR REPLACE INTO legacy_aliases(id,record_id) VALUES(?,?)');
 const resolveId=db.prepare('SELECT record_id FROM legacy_aliases WHERE id=?');
 const mark=db.prepare('UPDATE messages SET read=1 WHERE id=?');
 const wasRead=db.prepare('SELECT 1 FROM legacy_read_flags WHERE id=?');
 const bad=()=>{state.malformed++;if(state.rejectedLines.length<100)state.rejectedLines.push(state.line)};
 const lines=chunk.toString('utf8').split('\n');if(lines.at(-1)==='')lines.pop();
 for(const line of lines){
  state.line++;if(!line.trim())continue;
  let m;try{m=JSON.parse(line)}catch{bad();continue}
  if(typeof m?.read==='string'){flag.run(m.read);mark.run(resolveId.get(m.read)?.record_id??m.read);continue}
  if(typeof m?.id!=='string'||!['in','out'].includes(m.box)||typeof m.peer!=='string'||!Number.isFinite(m.at)||typeof m.body!=='string'){bad();continue}
  state.rows++;
  const existing=db.prepare('SELECT record FROM messages WHERE id=?').get(m.id);
  if(existing){if(hash(JSON.parse(existing.record))!==hash(m))bad();else state.duplicates++;if(wasRead.get(m.id))mark.run(m.id);continue}
  const fleet=Boolean(m.task||m.result||m.fromAgent||m.targetAgent&&!m.mentionedAgent);
  if(validMessageId(m.messageId)){
   const matched=peers.find(p=>p.name===m.peer);const owner=m.box==='in'?principal(db,matched?.inbound?pairingKey(matched):'legacy:'+hash(m.peer)).principal:'self';
   const contentHash=hash(m.box==='out'?{to:m.peer,fleet,envelope:envelope(m,fleet)}:envelope(m,fleet));
   const old=db.prepare('SELECT * FROM message_identities WHERE box=? AND owner=? AND message_id=?').get(m.box,owner,m.messageId);
   if(old){if(old.payload_hash!==contentHash){bad();continue}state.duplicates++;alias.run(m.id,old.record_id);if(wasRead.get(m.id))mark.run(old.record_id);continue}
   db.prepare('INSERT INTO message_identities(box,owner,message_id,request_key,payload_hash,record_id,state) VALUES(?,?,?,?,?,?,?)').run(m.box,owner,m.messageId,m.messageId,contentHash,m.id,m.box==='in'?'stored':'legacy-http');
  }
  insertMessage(db,m,wasRead.get(m.id)?1:0);
 }
 state.offset+=chunk.length;
 state.fingerprint=hash([state.fingerprint,createHash('sha256').update(chunk).digest('hex')]);
 if(state.offset<source.size){db.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES('legacy_import_pending',?)").run(JSON.stringify(state));return false}
 db.prepare("INSERT INTO metadata(key,value) VALUES('legacy_import',?)").run(JSON.stringify({...state,source:'mailbox.jsonl',at:Date.now()}));
 db.exec("DELETE FROM metadata WHERE key='legacy_import_pending'; DROP TABLE legacy_read_flags; DROP TABLE legacy_aliases; PRAGMA user_version=1;");
 return true;
}

function use(root,fn,{events=false}={}){
 const directory=events?eventDir(root):dir(root);let db;
 try{mkdirSync(directory,{recursive:true});db=new DatabaseSync(join(directory,'peer-messages.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(![0,1,2,3,4].includes(version))throw Error('Unsupported coordination database version');
  if(version===0)transaction(db,()=>{
   if(db.prepare('PRAGMA user_version').get().user_version!==0||db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metadata'").get())return;
   db.exec("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE peer_principals(peer TEXT PRIMARY KEY,principal TEXT NOT NULL UNIQUE,remote_id TEXT UNIQUE); CREATE TABLE messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,box TEXT NOT NULL,peer TEXT NOT NULL,at INTEGER NOT NULL,read INTEGER NOT NULL DEFAULT 0,record TEXT NOT NULL); CREATE INDEX messages_box_peer_seq ON messages(box,peer,seq DESC); CREATE INDEX messages_at ON messages(at); CREATE TABLE message_identities(box TEXT NOT NULL,owner TEXT NOT NULL,message_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,record_id TEXT NOT NULL,state TEXT NOT NULL,wire TEXT,receipt TEXT,PRIMARY KEY(box,owner,message_id),UNIQUE(box,owner,request_key)); CREATE INDEX identity_record ON message_identities(record_id);");
   db.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run('device_id',randomUUID());
   db.exec('CREATE TABLE legacy_read_flags(id TEXT PRIMARY KEY); CREATE TABLE legacy_aliases(id TEXT PRIMARY KEY,record_id TEXT NOT NULL);');
  });
  while(db.prepare('PRAGMA user_version').get().user_version===0){transaction(db,()=>{
   if(db.prepare('PRAGMA user_version').get().user_version===0)importLegacyBatch(db,root,events&&!sharedEventStore(root));
  });}
  if(db.prepare('PRAGMA user_version').get().user_version===1)transaction(db,()=>{
   if(db.prepare('PRAGMA user_version').get().user_version!==1)return;
   db.exec('CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT NOT NULL,name TEXT NOT NULL,timestamp TEXT NOT NULL,data TEXT NOT NULL); CREATE INDEX event_name_seq ON events(name,seq); CREATE TABLE event_keys(name TEXT NOT NULL,event_id TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(name,event_id)); CREATE TABLE event_cursors(id TEXT PRIMARY KEY,state TEXT NOT NULL); CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,record TEXT NOT NULL); CREATE TABLE consumption_checkpoints(agent_id TEXT NOT NULL,stream TEXT NOT NULL,seq INTEGER NOT NULL DEFAULT 0,generation INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(agent_id,stream));');
   importLegacyEvents(db,directory);
   importLegacyCursors(db,directory);
   if(!events||sharedEventStore(root))importLegacySessions(db,root);
   db.exec('PRAGMA user_version=2');
   });
  if(version<2&&db.prepare('PRAGMA user_version').get().user_version===2)storageLog(directory,'schema_ready',{version:2,mail:JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='legacy_import'").get().value),events:JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='event_import'").get().value)});
  if(db.prepare('PRAGMA user_version').get().user_version===2)transaction(db,()=>{
   if(db.prepare('PRAGMA user_version').get().user_version!==2)return;
   db.exec("CREATE TABLE outbox(message_id TEXT PRIMARY KEY,seq INTEGER NOT NULL,peer TEXT NOT NULL,recipient_key TEXT NOT NULL,fleet INTEGER NOT NULL,bytes INTEGER NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,next_attempt INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,last_attempt INTEGER,lease_until INTEGER NOT NULL DEFAULT 0,generation INTEGER NOT NULL DEFAULT 0,mode TEXT NOT NULL DEFAULT 'none',state TEXT NOT NULL DEFAULT 'queued',error TEXT,acknowledged_at INTEGER,task_id TEXT); CREATE INDEX outbox_due ON outbox(state,next_attempt,seq); CREATE INDEX outbox_peer ON outbox(peer,state,seq); CREATE INDEX outbox_task ON outbox(task_id,seq); UPDATE message_identities SET state='uncertain' WHERE box='out' AND state='pending'; PRAGMA user_version=3;");
  });
  if(db.prepare('PRAGMA user_version').get().user_version===3)transaction(db,()=>{if(db.prepare('PRAGMA user_version').get().user_version!==3)return;migrateConsumption(db);db.exec('PRAGMA user_version=4');});
  return fn(db);
 }catch(e){storageLog(directory,'storage_error',{code:String(e.code??e.name).slice(0,60)});throw e}finally{db?.close()}
}
export function reserveOutbound(root,{to,recipientKey,deliveryKey=recipientKey,fleet,payload,requestKey,trace,parentSpanId,now=Date.now()}){
 const key=requestKey??randomBytes(16).toString('hex');if(!validRequestKey(key))throw Error('Invalid request key');
 const contentHash=hash({to,recipientKey,fleet,envelope:payload});
 return use(root,db=>transaction(db,()=>{
  const prior=findIdentity(db,'out','self',null,key,contentHash,{keyOnly:true});
  if(prior){return {...prior,wire:prior.wire?JSON.parse(prior.wire):null,receipt:prior.receipt?JSON.parse(prior.receipt):null}}
  const bytes=Buffer.byteLength(JSON.stringify(payload));
  const cap=db.prepare("SELECT count(*) AS n,coalesce(sum(bytes),0) AS bytes FROM outbox WHERE peer=? AND state IN ('queued','sending')").get(to);
  if(cap.n>=500||cap.bytes+bytes>16*1024*1024)throw Error('Peer outbox full');
  const expires=Math.min(now+7*86400000,payload.task?.deadline?Date.parse(payload.task.deadline):Infinity);
  if(!Number.isFinite(expires)||expires<=now)throw Error('Message deadline expired');
  const messageId=randomBytes(16).toString('hex'),deviceId=db.prepare("SELECT value FROM metadata WHERE key='device_id'").get().value;
  const wire={...payload,messageId,requestKey:key,senderDeviceId:deviceId,messageVersion:1,trace,parentSpanId};
  insertMessage(db,{...payload,id:messageId,box:'out',peer:to,at:now,messageId,requestKey:key,senderDeviceId:deviceId,trace,parentSpanId});
  db.prepare('INSERT INTO message_identities(box,owner,message_id,request_key,payload_hash,record_id,state,wire) VALUES(?,?,?,?,?,?,?,?)').run('out','self',messageId,key,contentHash,messageId,'queued',JSON.stringify(wire));
  const seq=db.prepare('SELECT seq FROM messages WHERE id=?').get(messageId).seq;
  db.prepare('INSERT INTO outbox(message_id,seq,peer,recipient_key,fleet,bytes,created_at,expires_at,next_attempt,task_id,receipt_agent,receipt_kind,receipt_task) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(messageId,seq,to,deliveryKey,Number(fleet),bytes,now,expires,now,payload.task?.id??null,payload.targetAgent??null,payload.kind,payload.task?.id??payload.result?.id??null);
  appendEvent(db,{name:'peer.delivery',data:{messageId,peer:to,state:'queued',attempts:0}});
  return {message_id:messageId,request_key:key,record_id:messageId,state:'queued',wire,receipt:null};
 }));
}
export function lookupInbound(root,{peerKey,messageId,requestKey,remoteId,payload}){
 return use(root,db=>transaction(db,()=>{
  const p=principal(db,peerKey,remoteId,configuredPairs(root).filter(p=>p.inbound).map(pairingKey)),prior=findIdentity(db,'in',p.principal,messageId,requestKey,hash(payload));
  if(!prior)return null;
  return prior.receipt?JSON.parse(prior.receipt):{messageId,requestKey,recordId:prior.record_id,state:'stored'};
 }));
}
export function acceptInbound(root,{peerKey,messageId,requestKey,remoteId,payload,message,recordEvent=false}){
 return use(root,db=>transaction(db,()=>{
  const p=principal(db,peerKey,remoteId,configuredPairs(root).filter(p=>p.inbound).map(pairingKey)),h=hash(payload),prior=findIdentity(db,'in',p.principal,messageId,requestKey,h);
  if(prior)return {created:false,receipt:prior.receipt?JSON.parse(prior.receipt):{messageId,requestKey,recordId:prior.record_id,state:'stored'}};
  const m={...message,id:randomBytes(16).toString('hex'),messageId,requestKey,senderDeviceId:p.remote_id??p.principal,authenticatedSenderId:p.principal};
  const receipt={messageId,requestKey,recordId:m.id,state:'stored'};
  insertMessage(db,m);
  db.prepare('INSERT INTO message_identities(box,owner,message_id,request_key,payload_hash,record_id,state,receipt) VALUES(?,?,?,?,?,?,?,?)').run('in',p.principal,messageId,requestKey,h,m.id,'stored',JSON.stringify(receipt));
  registerArrival(db,m);
  if(recordEvent&&sharedEventStore(root))appendEvent(db,{name:'peer.message',eventId:m.id,deduplicate:true,data:{messageId:m.messageId,recordId:m.id,requestKey:m.requestKey,from:m.peer,kind:m.kind,subject:m.subject??''}});
  return {created:true,message:m,receipt};
 }));
}
export function readMessages(root,{box,peer,unread=false,limit,sinceAt=0,beforeSeq}={}){
 return use(root,db=>{
  const terms=[],args=[];if(box){terms.push('m.box=?');args.push(box)}if(peer){terms.push('m.peer=?');args.push(peer)}if(unread)terms.push('m.read=0');if(sinceAt){terms.push('m.at>=?');args.push(sinceAt)}if(beforeSeq){terms.push('m.seq<?');args.push(beforeSeq)}
  const rows=db.prepare("SELECT m.seq,m.record,m.read,i.state,i.receipt,o.attempts,o.next_attempt,o.error,o.expires_at,coalesce(c.state,rc.state) AS consumption_state,coalesce(c.evidence,json_extract(rc.record,'$.evidence')) AS consumption_evidence FROM messages m LEFT JOIN message_identities i ON i.record_id=m.id LEFT JOIN outbox o ON o.message_id=m.id LEFT JOIN consumption c ON c.record_id=m.id LEFT JOIN remote_consumption rc ON rc.message_id=m.id"+(terms.length?' WHERE '+terms.join(' AND '):'')+' ORDER BY m.seq '+(limit?'DESC LIMIT ?':'ASC')).all(...args,...(limit?[limit]:[]));
  return rows.map(r=>({...JSON.parse(r.record),seq:r.seq,read:Boolean(r.read),...(r.state?{deliveryState:r.state}:{}),...(r.consumption_state?{consumptionState:r.consumption_state,consumptionEvidence:r.consumption_evidence}:{}),...(r.receipt?{confirmation:JSON.parse(r.receipt).confirmation}:{}),...(r.attempts!=null?{attempts:r.attempts,nextAttemptAt:r.next_attempt,lastError:r.error,expiresAt:r.expires_at}:{})}));
 });
}
export function readFlags(root,ids){return use(root,db=>transaction(db,()=>{
 const q=db.prepare('UPDATE messages SET read=1 WHERE id=?');
 for(const id of ids){if(q.run(id).changes)continue;const rows=db.prepare("SELECT record_id FROM message_identities WHERE box='in' AND message_id=? LIMIT 2").all(id);if(rows.length===1)q.run(rows[0].record_id);}
}))}
export function pruneMessages(root,cutoff){return use(root,db=>transaction(db,()=>{
 expireBodies(db,cutoff);
 const r=cutoff?db.prepare("DELETE FROM messages WHERE at<? AND NOT EXISTS(SELECT 1 FROM consumption c WHERE c.record_id=messages.id AND c.state IN ('agent_claimed','uncertain')) AND NOT EXISTS(SELECT 1 FROM message_identities i WHERE i.record_id=messages.id AND i.state IN ('pending','queued','sending','uncertain'))").run(cutoff):{changes:0};
 return {pruned:Number(r.changes),remaining:db.prepare('SELECT count(*) AS n FROM messages').get().n};
}))}
// Operator-only export to a new file. Stop writers before downgrade; never overwrite source history.
export function exportLegacyMailbox(root,destination){
 return use(root,db=>transaction(db,()=>{
  if(db.prepare("SELECT 1 FROM message_identities WHERE box='out' AND state IN ('pending','queued','sending','uncertain') LIMIT 1").get())throw Error('Reconcile pending deliveries before legacy export');
  const rows=db.prepare('SELECT record,read FROM messages ORDER BY seq').all();
  const lines=rows.flatMap(r=>{const m=JSON.parse(r.record);return r.read?[r.record,JSON.stringify({read:m.id})]:[r.record]});
  writeFileSync(destination,lines.length?lines.join('\n')+'\n':'',{flag:'wx',mode:0o600});
  return {messages:rows.length,read:rows.filter(r=>r.read).length,destination};
 }));
}
export function messageStats(root){return use(root,db=>({schemaVersion:db.prepare('PRAGMA user_version').get().user_version,eventMigration:JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='event_import'").get().value),eventCount:db.prepare('SELECT count(*) AS n FROM events').get().n, ...db.prepare('SELECT count(*) AS totalMessages,min(at) AS oldestAt,max(at) AS newestAt FROM messages').get(),fileBytes:statSync(path(root)).size,migration:JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='legacy_import'").get().value)}))}

// The old event log was capped at about 2,000 records. Import it atomically;
// the original file is preserved. Sequence values remain valid across upgrade.
const KEEP_EVENTS=1000,MAX_EVENTS=2000;
const secretPattern=/\b(?:glpat-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|whsec_[A-Za-z0-9+/=]{24,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g;
function redact(value){
 if(typeof value==='string')return value.replace(secretPattern,'[REDACTED]');
 if(Array.isArray(value))return value.map(redact);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>! /^(?:secret|password|authorization|token|credential|api[_-]?key|command|body)$/i.test(k)).map(([k,v])=>[k,redact(v)]));
 return value;
}
function importLegacySessions(db,root){
 const folder=join(process.env.NEXUS_HOOK_STATE||dir(root),'sessions');let names=[];try{names=readdirSync(folder)}catch(e){if(e.code!=='ENOENT')throw e}
 const put=db.prepare('INSERT OR IGNORE INTO agent_sessions(id,record) VALUES(?,?)');let imported=0,malformed=0;
 for(const name of names.filter(n=>n.endsWith('.json'))){let row;try{row=JSON.parse(readFileSync(join(folder,name),'utf8'))}catch{malformed++;continue}if(typeof row?.id!=='string'||!Number.isFinite(row.at)){malformed++;continue}imported+=Number(put.run(row.id,JSON.stringify(row)).changes);}
 db.prepare("INSERT INTO metadata(key,value) VALUES('session_import',?)").run(JSON.stringify({imported,malformed}));
}
function importLegacyEvents(db,directory){
 let raw='';try{raw=readFileSync(join(directory,'events.jsonl'),'utf8')}catch(e){if(e.code!=='ENOENT')throw e}
 let imported=0,duplicates=0,malformed=0,lineNo=0;const rejected=[];
 const put=db.prepare('INSERT OR IGNORE INTO events(seq,event_id,name,timestamp,data) VALUES(?,?,?,?,?)');
 const key=db.prepare('INSERT OR IGNORE INTO event_keys(name,event_id,seq) VALUES(?,?,?)');
 let head=0;
 for(const line of raw.split('\n')){
  lineNo++;if(!line.trim())continue;
  let row;try{row=JSON.parse(line)}catch{}
  if(!row||!Number.isSafeInteger(row.seq)||row.seq<1||typeof row.eventId!=='string'||typeof row.name!=='string'||!Number.isFinite(Date.parse(row.timestamp))||!row.data||typeof row.data!=='object'){malformed++;rejected.push(lineNo);continue}
  head=Math.max(head,row.seq);
  if(put.run(row.seq,row.eventId,row.name,row.timestamp,JSON.stringify(redact(row.data))).changes){key.run(row.name,row.eventId,row.seq);imported++}else{duplicates++;rejected.push(lineNo)}
 }
 // Preserve the source head even when the final source record was a duplicate.
 db.prepare("INSERT INTO metadata(key,value) VALUES('event_head',?)").run(String(head));
 const stats={source:'events.jsonl',imported,duplicates,malformed,rejectedLines:rejected.slice(0,100),head,at:Date.now()};
 db.prepare("INSERT INTO metadata(key,value) VALUES('event_import',?)").run(JSON.stringify(stats));
}
function appendEvent(db,{name,eventId,data,deduplicate=false}){
 if(typeof name!=='string'||!name||name.length>120)throw Error('Invalid event name');
 const id=eventId||randomBytes(8).toString('hex');
 if(deduplicate&&db.prepare('SELECT 1 FROM event_keys WHERE name=? AND event_id=?').get(name,id))return null;
 const seq=Number(db.prepare("SELECT value FROM metadata WHERE key='event_head'").get().value)+1;
 const row={seq,eventId:id,name,timestamp:new Date().toISOString(),data:redact(data??{})};
 db.prepare('INSERT INTO events(seq,event_id,name,timestamp,data) VALUES(?,?,?,?,?)').run(seq,id,name,row.timestamp,JSON.stringify(row.data));
 db.prepare('INSERT OR IGNORE INTO event_keys(name,event_id,seq) VALUES(?,?,?)').run(name,id,seq);
 db.prepare("UPDATE metadata SET value=? WHERE key='event_head'").run(String(seq));
 if(db.prepare('SELECT count(*) AS n FROM events').get().n>MAX_EVENTS)db.prepare('DELETE FROM events WHERE seq<(SELECT seq FROM events ORDER BY seq DESC LIMIT 1 OFFSET ?)').run(KEEP_EVENTS-1);
 return row;
}
export function writeEvent(root,event){return use(root,db=>transaction(db,()=>appendEvent(db,event)),{events:true})}
export function queryEvents(root,{name,afterSeq,match=()=>true}){
 return use(root,db=>{
  // One read transaction keeps head, retention floor and rows in one snapshot.
  db.exec('BEGIN');
  try{
   const head=Number(db.prepare("SELECT value FROM metadata WHERE key='event_head'").get().value);
   const first=db.prepare('SELECT min(seq) AS n FROM events').get().n??head+1;
   const rows=db.prepare('SELECT seq,event_id AS eventId,name,timestamp,data FROM events WHERE name=? AND seq>? ORDER BY seq').all(name,afterSeq).map(r=>({...r,data:JSON.parse(r.data)})).filter(r=>match(r.data));
   return {head,first,rows};
  }finally{db.exec('COMMIT')}
 },{events:true});
}
function importLegacyCursors(db,directory){
 let raw;try{raw=JSON.parse(readFileSync(join(directory,'event-delivery-state.json'),'utf8'))}catch(e){if(e.code==='ENOENT')return;throw e}
 const put=db.prepare('INSERT OR IGNORE INTO event_cursors(id,state) VALUES(?,?)');for(const [id,state] of Object.entries(raw))put.run(id,JSON.stringify(redact(state)));
}
export function readEventCursors(root){return use(root,db=>Object.fromEntries(db.prepare('SELECT id,state FROM event_cursors').all().map(r=>[r.id,JSON.parse(r.state)])),{events:true})}
export function saveEventCursors(root,states){return use(root,db=>transaction(db,()=>{
 const q=db.prepare('INSERT INTO event_cursors(id,state) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state WHERE state<>excluded.state');
 for(const [id,state] of Object.entries(states))q.run(id,JSON.stringify(redact(state)));
}),{events:true})}
// Session records live in the coordination database; existing host discovery remains a projection.
export function getAgentSession(root,id){return use(root,db=>{const r=db.prepare('SELECT record FROM agent_sessions WHERE id=?').get(id);return r?JSON.parse(r.record):null})}
export function putAgentSession(root,id,change){return use(root,db=>transaction(db,()=>{
 const previous=db.prepare('SELECT record FROM agent_sessions WHERE id=?').get(id);
 const record={...(previous?JSON.parse(previous.record):{}),...change,id,at:Date.now()};
 db.prepare('INSERT INTO agent_sessions(id,record) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(id,JSON.stringify(record));return record;
}))}
export function listAgentSessions(root){return use(root,db=>db.prepare('SELECT record FROM agent_sessions').all().map(r=>JSON.parse(r.record)))}
export function storageHealth(root){return use(root,db=>({version:db.prepare('PRAGMA user_version').get().user_version,integrity:db.prepare('PRAGMA quick_check').all().map(r=>r.quick_check),messages:db.prepare('SELECT count(*) AS n FROM messages').get().n,events:db.prepare('SELECT count(*) AS n FROM events').get().n,head:Number(db.prepare("SELECT value FROM metadata WHERE key='event_head'").get().value)}))}
export async function backupCoordination(root,destination){
 const dest=resolve(destination);if(existsSync(dest))throw Error('Backup destination exists');
 use(root,()=>null);const db=new DatabaseSync(path(root),{readOnly:true});
 try{await backup(db,dest)}finally{db.close()}
 const verify=new DatabaseSync(dest,{readOnly:true});
 try{const integrity=verify.prepare('PRAGMA integrity_check').all();if(integrity.some(r=>r.integrity_check!=='ok'))throw Error('Backup integrity check failed')}finally{verify.close()}
 const sha256=createHash('sha256').update(readFileSync(dest)).digest('hex');
 storageLog(dir(root),'backup_created',{sha256});return {sha256,bytes:statSync(dest).size};
}
// Restore is explicitly offline and only into a fresh directory; never replace a live database.
export function restoreCoordination(snapshot,destinationRoot,expectedHash){
 const source=resolve(snapshot),destination=join(resolve(destinationRoot),'secrets','peer-messages.sqlite');
 if(existsSync(destination)||existsSync(destination+'-wal')||existsSync(destination+'-shm'))throw Error('Restore requires an empty destination');
 const digest=createHash('sha256').update(readFileSync(source)).digest('hex');if(digest!==expectedHash)throw Error('Snapshot checksum mismatch');
 const db=new DatabaseSync(source,{readOnly:true});
 try{if(db.prepare('PRAGMA integrity_check').all().some(r=>r.integrity_check!=='ok'))throw Error('Snapshot integrity check failed')}finally{db.close()}
 mkdirSync(dirname(destination),{recursive:true});copyFileSync(source,destination,constants.COPYFILE_EXCL);
 return {sha256:digest,destination};
}
export function exportLegacyEvents(root,destination){return use(root,db=>{
 const rows=db.prepare('SELECT seq,event_id AS eventId,name,timestamp,data FROM events ORDER BY seq').all().map(r=>({...r,data:JSON.parse(r.data)}));
 writeFileSync(destination,rows.map(r=>JSON.stringify(r)+'\n').join(''),{flag:'wx',mode:0o600});return {events:rows.length,head:Number(db.prepare("SELECT value FROM metadata WHERE key='event_head'").get().value)};
},{events:true})}

export function exportLegacyAuxiliary(root,destination){
 const out=resolve(destination);mkdirSync(out,{recursive:false});
 const sessions=listAgentSessions(root),cursors=readEventCursors(root);
 mkdirSync(join(out,'sessions'));
 for(const s of sessions){
  const name=String(s.id).replace(/[^\w-]/g,'_').slice(0,80)+'.json';
  writeFileSync(join(out,'sessions',name),JSON.stringify(s),{flag:'wx',mode:0o600});
 }
 writeFileSync(join(out,'event-delivery-state.json'),JSON.stringify(cursors),{flag:'wx',mode:0o600});
 return {sessions:sessions.length,cursors:Object.keys(cursors).length};
}

const OUTBOX_ACTIVE="('queued','sending')";
const outboxRow=(db,id)=>db.prepare("SELECT o.*,i.request_key,i.wire,i.receipt,rc.state AS consumption_state,json_extract(rc.record,'$.evidence') AS consumption_evidence FROM outbox o JOIN message_identities i ON i.message_id=o.message_id AND i.box='out' AND i.owner='self' LEFT JOIN remote_consumption rc ON rc.message_id=o.message_id WHERE o.message_id=?").get(id);
const deliveryView=r=>r?{id:r.message_id,messageId:r.message_id,requestKey:r.request_key,peer:r.peer,state:r.state,delivered:r.state==='delivered',attempts:r.attempts,createdAt:r.created_at,lastAttemptAt:r.last_attempt,nextAttemptAt:r.state==='queued'?r.next_attempt:null,expiresAt:r.expires_at,lastError:r.error,acknowledgedAt:r.acknowledged_at,...(r.receipt?JSON.parse(r.receipt):{}),...(r.consumption_state?{consumptionState:r.consumption_state,consumptionEvidence:r.consumption_evidence}:{})}:null;
function deliveryEvent(db,r,state,error=null){
 appendEvent(db,{name:'peer.delivery',data:{messageId:r.message_id,peer:r.peer,state,attempts:r.attempts,error}});
}
function transition(db,r,state,{now,error=null,next=now,receipt=null,clear=false}){
 db.prepare('UPDATE outbox SET state=?,error=?,next_attempt=?,lease_until=0,acknowledged_at=? WHERE message_id=?').run(state,error,next,state==='delivered'?now:null,r.message_id);
 db.prepare("UPDATE message_identities SET state=?,receipt=?,wire=CASE WHEN ? THEN NULL ELSE wire END WHERE box='out' AND owner='self' AND message_id=?").run(state,receipt?JSON.stringify(receipt):null,Number(clear),r.message_id);
 deliveryEvent(db,r,state,error);
 return deliveryView(outboxRow(db,r.message_id));
}
function recoverOutbox(db,now){
 const rows=db.prepare("SELECT * FROM outbox WHERE (state='sending' AND (lease_until<=? OR last_attempt>?)) OR (state='queued' AND expires_at<=?)").all(now,now+180000,now);
 db.prepare("UPDATE outbox SET next_attempt=? WHERE state='queued' AND next_attempt>?").run(now,now+3600000);
 for(const r of rows){
  if(r.state==='sending'&&r.mode==='legacy')transition(db,r,'uncertain',{now,error:'Legacy delivery interrupted; no automatic replay'});
  else if(r.expires_at<=now)transition(db,r,r.state==='sending'||r.mode==='modern'?'uncertain':'expired',{now,error:'Delivery deadline elapsed',clear:r.state==='queued'&&r.mode==='none'});
  else transition(db,r,'queued',{now,error:'Recovered interrupted delivery',next:now});
 }
}
export function claimOutbound(root,{id,now=Date.now()}={}){
 return use(root,db=>transaction(db,()=>{
  recoverOutbox(db,now);
  const due=db.prepare("SELECT o.message_id FROM outbox o WHERE o.state='queued' AND (o.next_attempt<=? OR o.last_attempt>?) AND NOT EXISTS(SELECT 1 FROM outbox p WHERE p.peer=o.peer AND p.state IN "+OUTBOX_ACTIVE+" AND (p.seq<o.seq OR p.state='sending'))"+(id?' AND o.message_id=?':'')+" ORDER BY o.seq LIMIT 4").all(now,now+180000,...(id?[id]:[]));
  const claims=[];
  for(const {message_id} of due){
   if(db.prepare("SELECT count(*) AS n FROM outbox WHERE state='sending'").get().n>=4)break;
   db.prepare("UPDATE outbox SET state='sending',attempts=attempts+1,last_attempt=?,lease_until=?,generation=generation+1 WHERE message_id=?").run(now,now+180000,message_id);
   db.prepare("UPDATE message_identities SET state='sending' WHERE box='out' AND owner='self' AND message_id=?").run(message_id);
   const r=outboxRow(db,message_id);deliveryEvent(db,r,'sending');
   claims.push({...r,wire:JSON.parse(r.wire)});
  }
  return claims;
 }));
}
export function setDeliveryMode(root,claim,mode,{now=Date.now()}={}){
 return use(root,db=>transaction(db,()=>{
  const r=outboxRow(db,claim.message_id);
  if(!r||r.state!=='sending'||r.generation!==claim.generation||r.lease_until<=now||r.expires_at<=now)return false;
  if(r.mode==='modern'&&mode==='legacy')return false;
  return Boolean(db.prepare('UPDATE outbox SET mode=? WHERE message_id=?').run(mode,r.message_id).changes);
 }));
}
export function settleOutbound(root,claim,{state,error=null,receipt=null,retryAfter=0,now=Date.now(),random=Math.random}){
 return use(root,db=>transaction(db,()=>{
  const r=outboxRow(db,claim.message_id);
  if(!r||r.state!=='sending'||r.generation!==claim.generation)return deliveryView(r);
  if(state==='retry'){
   if(r.mode==='legacy')state='uncertain';
   else if(r.expires_at<=now)state=r.mode==='modern'?'uncertain':'expired';
   else if(r.attempts>=256)state=r.mode==='modern'?'uncertain':'failed';
   else{
    const delay=Math.max(1000,Math.min(3600000,retryAfter),Math.floor(random()*Math.min(3600000,5000*2**Math.min(r.attempts,12))));
    return transition(db,r,'queued',{now,error,next:Math.min(r.expires_at,now+delay)});
   }
  }
  return transition(db,r,state,{now,error,receipt,clear:['delivered','cancelled','expired'].includes(state)});
 }));
}
export function outboundStatus(root,id){
 return use(root,db=>{
  const match=db.prepare("SELECT message_id FROM message_identities WHERE box='out' AND owner='self' AND (message_id=? OR request_key=?)").get(id,id);
  if(!match)return null;
  id=match.message_id;
  const r=outboxRow(db,id);if(r)return deliveryView(r);
  const old=db.prepare("SELECT record_id,message_id,request_key,state,receipt FROM message_identities WHERE box='out' AND owner='self' AND message_id=?").get(id);
  return old?{id:old.record_id,messageId:old.message_id,requestKey:old.request_key,state:old.state,delivered:['stored','legacy-http'].includes(old.state),...(old.receipt?JSON.parse(old.receipt):{})}:null;
 });
}
export function outboundTaskStatus(root,taskId){
 return use(root,db=>{const r=db.prepare('SELECT message_id FROM outbox WHERE task_id=? ORDER BY seq DESC LIMIT 1').get(taskId);return r?deliveryView(outboxRow(db,r.message_id)):null});
}
export function outboxStatus(root,{peer,limit=100,beforeSeq}={}){
 return use(root,db=>{
  const n=Math.max(1,Math.min(200,Math.trunc(Number(limit))||100)),args=[];const filters=[];if(peer){filters.push('peer=?');args.push(peer)}if(beforeSeq){filters.push('seq<?');args.push(beforeSeq)}
  const rows=db.prepare('SELECT message_id,seq FROM outbox '+(filters.length?'WHERE '+filters.join(' AND ')+' ':'')+'ORDER BY seq DESC LIMIT ?').all(...args,n+1);const page=rows.slice(0,n);
  const old=db.prepare("SELECT message_id FROM message_identities WHERE box='out' AND owner='self' AND state='uncertain' AND NOT EXISTS(SELECT 1 FROM outbox o WHERE o.message_id=message_identities.message_id) LIMIT 100").all();
  const queues=db.prepare("SELECT peer,count(*) AS depth,min(created_at) AS oldestAt,min(next_attempt) AS nextAttemptAt,sum(bytes) AS bytes FROM outbox WHERE state IN "+OUTBOX_ACTIVE+" GROUP BY peer ORDER BY peer").all();
  return {queues:peer?queues.filter(q=>q.peer===peer):queues,nextBefore:rows.length>n?page.at(-1).seq:null,messages:[...page.map(r=>deliveryView(outboxRow(db,r.message_id))),...(!peer&&!beforeSeq?old.map(r=>({id:r.message_id,messageId:r.message_id,state:'uncertain',delivered:false,lastError:'Pre-upgrade delivery was not confirmed'})):[])]};
 });
}
export function retryOutbound(root,id,{now=Date.now()}={}){
 return use(root,db=>transaction(db,()=>{
  const r=outboxRow(db,id);
  if(!r||r.state!=='failed'||r.expires_at<=now||!r.wire)throw Error('Only a failed, unexpired message can be retried');
  const cap=db.prepare("SELECT count(*) AS n,coalesce(sum(bytes),0) AS bytes FROM outbox WHERE peer=? AND state IN ('queued','sending')").get(r.peer);
  if(cap.n>=500||cap.bytes+r.bytes>16*1024*1024)throw Error('Peer outbox full');
  db.prepare("UPDATE outbox SET attempts=0,mode='none' WHERE message_id=?").run(id);
  return transition(db,{...r,attempts:0},'queued',{now});
 }));
}
export function cancelOutbound(root,id,{now=Date.now()}={}){
 return use(root,db=>transaction(db,()=>{
  const r=outboxRow(db,id);if(!r)throw Error('Outbox message not found');
  if(r.state!=='queued')throw Error('Only queued messages can be cancelled; delivery cannot be retracted');
  return transition(db,r,r.mode==='modern'?'uncertain':'cancelled',{now,error:r.mode==='modern'?'Retries cancelled; prior delivery not confirmed':'Cancelled before transmission',clear:r.mode!=='modern'});
 }));
}
/** Whether a message still waits for its computer to come back. */
export function outboundWaiting(root){return use(root,db=>Boolean(db.prepare("SELECT 1 FROM outbox WHERE state='queued' LIMIT 1").get()))}
export const resting=new Map(); // computers that did not take a report about their messages: when to try again
export function wakeOutbound(root,peer,now=Date.now()){
 resting.delete(peer);
 return use(root,db=>db.prepare("UPDATE outbox SET next_attempt=? WHERE peer=? AND state='queued' AND next_attempt>? AND (error IS NULL OR error IN ('Peer unreachable','Network response lost','Recovered interrupted delivery'))").run(now,peer,now).changes);
}

// #41: processing is distinct from transport. SQLite is the durable authority.
const digest=s=>createHash('sha256').update(s).digest('hex');
const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(s);
const settled=new Set(['processed','failed']);
const pending="('stored','agent_notified','agent_claimed','uncertain','gap')";
const leaseMs=90000;
function migrateConsumption(db){
 db.exec("CREATE TABLE agent_consumers(agent TEXT PRIMARY KEY,token_hash TEXT,enabled INTEGER NOT NULL DEFAULT 1,replay_safe INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL); CREATE TABLE consumption(record_id TEXT PRIMARY KEY,message_id TEXT NOT NULL,principal TEXT NOT NULL,peer TEXT NOT NULL,kind TEXT NOT NULL,task_id TEXT,agent TEXT NOT NULL,seq INTEGER NOT NULL,state TEXT NOT NULL,generation INTEGER NOT NULL DEFAULT 0,owner TEXT,pid INTEGER,lease_until INTEGER NOT NULL DEFAULT 0,lease_at INTEGER NOT NULL DEFAULT 0,started INTEGER NOT NULL DEFAULT 0,replay_safe INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL,evidence TEXT,notice_at INTEGER NOT NULL DEFAULT 0); CREATE INDEX consumption_agent ON consumption(agent,seq); CREATE INDEX consumption_pending ON consumption(state,agent,seq); CREATE TABLE consumption_receipts(seq INTEGER PRIMARY KEY AUTOINCREMENT,record_id TEXT NOT NULL,state TEXT NOT NULL,generation INTEGER NOT NULL,at INTEGER NOT NULL,evidence TEXT); CREATE INDEX receipts_record ON consumption_receipts(record_id,seq); CREATE TABLE remote_consumption(message_id TEXT PRIMARY KEY,record_id TEXT NOT NULL,state TEXT NOT NULL,seq INTEGER NOT NULL,record TEXT NOT NULL,checked INTEGER NOT NULL); CREATE TABLE remote_receipts(message_id TEXT NOT NULL,seq INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(message_id,seq)); CREATE TABLE receipt_poll(message_id TEXT PRIMARY KEY,next_at INTEGER NOT NULL);");
 db.exec("ALTER TABLE outbox ADD COLUMN receipt_agent TEXT; ALTER TABLE outbox ADD COLUMN receipt_kind TEXT; ALTER TABLE outbox ADD COLUMN receipt_task TEXT; UPDATE outbox SET receipt_agent=(SELECT json_extract(record,'$.targetAgent') FROM messages WHERE id=message_id),receipt_kind=(SELECT json_extract(record,'$.kind') FROM messages WHERE id=message_id),receipt_task=coalesce(task_id,(SELECT json_extract(record,'$.result.id') FROM messages WHERE id=message_id));");
 // Earlier messages have no processing evidence. Never promote unread historical mail to execution.
 db.prepare("INSERT INTO metadata(key,value) VALUES('consumption_start',?)").run(String(db.prepare('SELECT coalesce(max(seq),0) AS n FROM messages').get().n));
}
function receipt(db,row,state,now,evidence=null){
 db.prepare('INSERT INTO consumption_receipts(record_id,state,generation,at,evidence) VALUES(?,?,?,?,?)').run(row.record_id,state,row.generation,now,evidence);
}
function update(db,row,state,now,evidence=null){
 db.prepare('UPDATE consumption SET state=?,updated=?,evidence=? WHERE record_id=?').run(state,now,evidence,row.record_id);
 receipt(db,row,state,now,evidence);
 return {...row,state,updated:now,evidence};
}
function checkpoint(db,agent){
 // The first non-terminal row fences the stream, even if later work has completed.
 const first=db.prepare("SELECT min(seq) AS n FROM consumption WHERE agent=? AND state IN "+pending).get(agent).n;
 const done=db.prepare("SELECT coalesce(max(seq),0) AS n,coalesce(max(generation),0) AS g FROM consumption WHERE agent=? AND state IN ('processed','failed')"+(first===null?'':' AND seq<?')).get(agent,...(first===null?[]:[first]));
 db.prepare("INSERT INTO consumption_checkpoints(agent_id,stream,seq,generation) VALUES(?,'mail',?,?) ON CONFLICT(agent_id,stream) DO UPDATE SET seq=excluded.seq,generation=max(consumption_checkpoints.generation,excluded.generation)").run(agent,done.n,done.g);
}
function registerArrival(db,m,now=Date.now()){
 const seq=db.prepare('SELECT seq FROM messages WHERE id=?').get(m.id).seq;
 // Addressed work retains the exact recipient. Untargeted mail is available to an explicitly configured inbox consumer.
 const agent=m.result?'@results':m.targetAgent??(m.kind==='chat'?'@responder':'@inbox');
 const row={record_id:m.id,message_id:m.messageId,principal:m.authenticatedSenderId,peer:m.peer,kind:m.kind,task_id:m.task?.id??m.result?.id??null,agent,seq,generation:0};
 db.prepare("INSERT INTO consumption(record_id,message_id,principal,peer,kind,task_id,agent,seq,state,updated) VALUES(?,?,?,?,?,?,?,?,'stored',?)").run(row.record_id,row.message_id,row.principal,row.peer,row.kind,row.task_id,agent,seq,now);
 receipt(db,row,'accepted',now);receipt(db,row,'stored',now);
}
export function consumerConfig(root,{agent,enabled=true,replaySafe=false,rotate=false}){
 if(!identifier(agent)&&agent!=='@inbox')throw Error('Invalid consumer identity');
 return use(root,db=>transaction(db,()=>{
  const existing=db.prepare('SELECT * FROM agent_consumers WHERE agent=?').get(agent);
  const token=!existing?.token_hash||rotate?randomBytes(32).toString('hex'):null;
  db.prepare('INSERT INTO agent_consumers(agent,token_hash,enabled,replay_safe,created) VALUES(?,?,?,?,?) ON CONFLICT(agent) DO UPDATE SET token_hash=excluded.token_hash,enabled=excluded.enabled,replay_safe=excluded.replay_safe').run(agent,token?digest(token):existing.token_hash,Number(enabled),Number(replaySafe),Date.now());
  return {agent,enabled,replaySafe,...(token?{token}:{})};
 }));
}
function profileEnabled(root,agent){if(agent==='@inbox')return true;try{return JSON.parse(readFileSync(join(dir(root),'agents.json'),'utf8')).profiles.some(p=>p.id===agent&&p.enabled);}catch{return false;}}
export function consumerIdentity(root,token){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw Error('Configured consumer credential required');
 return use(root,db=>{const r=db.prepare('SELECT agent,replay_safe FROM agent_consumers WHERE token_hash=? AND enabled=1').get(digest(token));if(!r||!profileEnabled(root,r.agent))throw Error('Consumer credential revoked or unknown');return r;});
}
export function consumerList(root){return use(root,db=>db.prepare('SELECT agent,enabled,replay_safe,created FROM agent_consumers ORDER BY agent').all())}
function alive(pid){if(!pid)return false;try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}}
function handoffEvidence(db,r){
 const m=bodyFor(db,r);if(!m)return null;
 const key=m.task?'fleet-'+digest(JSON.stringify([m.peer,'result-'+m.task.id])):'reply-'+m.id;
 const out=db.prepare("SELECT i.state,m.record FROM message_identities i LEFT JOIN messages m ON m.id=i.record_id WHERE i.box='out' AND i.owner='self' AND i.request_key=?").get(key);
 if(!out||!['queued','sending','delivered','stored','legacy-http'].includes(out.state)||!out.record)return null;
 const reply=JSON.parse(out.record);return {state:reply.result&&reply.result.state!=='completed'?'failed':'processed',evidence:'durable_reply_'+reply.id};
}
function recover(db,now){
 for(const r of db.prepare("SELECT * FROM consumption WHERE state='agent_claimed' AND (lease_until<=? OR lease_at>?)").all(now,now)){
  // Never steal an active process because of a clock jump. An expired live claim requires its owner or explicit reconciliation.
  if(alive(r.pid))continue;
  const evidence=handoffEvidence(db,r),state=evidence?.state??(!r.started||r.replay_safe?'stored':'uncertain');
  update(db,r,state,now,evidence?.evidence??(state==='uncertain'?'interrupted_execution':'recovered_claim'));if(settled.has(state))checkpoint(db,r.agent);
  db.prepare('UPDATE consumption SET owner=NULL,pid=NULL,lease_until=0,started=0 WHERE record_id=?').run(r.record_id);
 }
}
function view(r){return {recordId:r.record_id,messageId:r.message_id,taskId:r.task_id,agent:r.agent,peer:r.peer,state:r.state,sequence:r.seq,generation:r.generation,updatedAt:r.updated,evidence:r.evidence,attempts:r.attempts,leaseUntil:r.lease_until||null}}
function rowFor(db,id){return db.prepare('SELECT * FROM consumption WHERE record_id=?').get(id)}
function nextFor(db,agent){return db.prepare("SELECT * FROM consumption WHERE agent=? AND state IN "+pending+" ORDER BY seq LIMIT 1").get(agent)}
function leased(db,id,agent,owner,generation,now){
 const r=rowFor(db,id);
 if(!r||r.agent!==agent||r.owner!==owner||r.generation!==generation||r.state!=='agent_claimed'||r.pid!==process.pid||r.lease_until<=now||r.lease_at>now)throw Error('Claim is stale or expired');
 return r;
}
/** Fleet jobs (targetAgent/task/result) need the owner's own device or an explicit per-peer allow.fleet grant. */
export const fleetGranted=p=>Boolean(p?.own||p?.allow?.fleet===true);
function peerGrant(root,db,r,m){
 let p;try{p=JSON.parse(readFileSync(join(dir(root),'peers.json'),'utf8')).peers.find(p=>p.name===r.peer)}catch{return false;}
 const principal=p?.inbound?db.prepare('SELECT principal FROM peer_principals WHERE peer=?').get(pairingKey(p))?.principal:null;
 return Boolean(p?.enabled&&p.allow?.[m.kind]&&principal===r.principal&&(!(m.targetAgent||m.task||m.result)||fleetGranted(p)));
}
function bodyFor(db,r){const m=db.prepare('SELECT record FROM messages WHERE id=?').get(r.record_id);return m?JSON.parse(m.record):null}
export function claimMessage(root,{agent,owner,token,managed=false,now=Date.now()}){
 if(!identifier(owner))throw Error('Invalid claim session');
 return use(root,db=>transaction(db,()=>{
  let safe=false;
  if(!managed){
   const auth=db.prepare('SELECT agent,replay_safe FROM agent_consumers WHERE token_hash=? AND enabled=1').get(typeof token==='string'?digest(token):'');
   if(!auth||auth.agent!==agent||!profileEnabled(root,agent))throw Error('Consumer credential revoked or unknown');safe=Boolean(auth.replay_safe);
  }else if(db.prepare('SELECT 1 FROM agent_consumers WHERE agent=?').get(agent))return null;
  recover(db,now);
  const r=nextFor(db,agent);
  if(r?.state==='gap')return {gap:view(r)};
  if(!r||!['stored','agent_notified'].includes(r.state))return null;
  const m=bodyFor(db,r);
  if(m&&!peerGrant(root,db,r,m)){if(!managed)throw Error('Peer grant revoked');update(db,r,'failed',now,'peer_grant_revoked');checkpoint(db,agent);return null;}
  if(!m){update(db,r,'gap',now,'body_missing');checkpoint(db,agent);return {gap:view({...r,state:'gap',evidence:'body_missing'})};}
  if(r.attempts>=8){update(db,r,'failed',now,'claim_attempt_limit');checkpoint(db,agent);return null;}
  r.generation++;r.attempts++;
  db.prepare("UPDATE consumption SET state='agent_claimed',generation=?,owner=?,pid=?,lease_until=?,lease_at=?,started=?,replay_safe=?,attempts=?,updated=?,evidence=NULL WHERE record_id=?").run(r.generation,owner,process.pid,now+leaseMs,now,Number(!managed),Number(safe),r.attempts,now,r.record_id);
  receipt(db,r,'agent_claimed',now);
  return {claim:view(rowFor(db,r.record_id)),message:m};
 }));
}
export function advanceClaim(root,{agent,owner,recordId,generation,action,evidence,token,managed=false,replaySafe=false,now=Date.now()}){
 return use(root,db=>transaction(db,()=>{
  if(!managed&&(!profileEnabled(root,agent)||!db.prepare('SELECT 1 FROM agent_consumers WHERE agent=? AND token_hash=? AND enabled=1').get(agent,typeof token==='string'?digest(token):'')))throw Error('Consumer credential revoked or unknown');
  const r=leased(db,recordId,agent,owner,generation,now);
  if(action==='renew'||action==='start'){
   db.prepare('UPDATE consumption SET lease_until=?,lease_at=?,started=?,replay_safe=? WHERE record_id=?').run(now+leaseMs,now,action==='start'?1:r.started,action==='start'&&managed?Number(replaySafe):r.replay_safe,recordId);
   return view(rowFor(db,recordId));
  }
  // Only a durable outbound reply or an explicit completion record is evidence. This is not a task success assertion.
  if(!['processed','failed','uncertain'].includes(action)||!identifier(evidence))throw Error('Completion requires a bounded evidence identifier');
  const durable=managed&&action==='processed'?handoffEvidence(db,r):null;
  update(db,r,durable?.state??action,now,durable?.evidence??evidence);
  db.prepare('UPDATE consumption SET lease_until=0,owner=NULL,pid=NULL WHERE record_id=?').run(recordId);
  checkpoint(db,agent);
  return view(rowFor(db,recordId));
 }));
}
export function uncertainHandoffs(root){return use(root,db=>db.prepare("SELECT c.*,m.record FROM consumption c JOIN messages m ON m.id=c.record_id WHERE c.state='uncertain' AND c.agent NOT IN (SELECT agent FROM agent_consumers) ORDER BY c.seq LIMIT 100").all().map(r=>({claim:view(r),message:JSON.parse(r.record),allowed:peerGrant(root,db,r,JSON.parse(r.record))})));}
export function pendingAgents(root,now=Date.now()){
 return use(root,db=>transaction(db,()=>{recover(db,now);return db.prepare("SELECT c.agent,c.peer,c.kind FROM consumption c WHERE c.state IN ('stored','agent_notified') AND c.agent!='@inbox' AND (c.kind='chat' OR c.agent='@results') AND c.agent NOT IN (SELECT agent FROM agent_consumers) AND NOT EXISTS(SELECT 1 FROM consumption p WHERE p.agent=c.agent AND p.seq<c.seq AND p.state IN "+pending+") ORDER BY c.seq LIMIT 100").all();}));
}
export function noticeRows(root,agent,now=Date.now()){
 return use(root,db=>db.prepare("SELECT c.*,m.record FROM consumption c JOIN messages m ON m.id=c.record_id WHERE c.agent=? AND c.state IN ('stored','agent_notified') AND c.notice_at<=? ORDER BY c.seq LIMIT 20").all(agent,now-60000).map(r=>({recordId:r.record_id,peer:r.peer,kind:r.kind,messageId:r.message_id,subject:JSON.parse(r.record).subject??''})));
}
export function markNotified(root,agent,ids,now=Date.now()){
 return use(root,db=>transaction(db,()=>{
  for(const id of ids){const r=rowFor(db,id);if(!r||r.agent!==agent||!['stored','agent_notified'].includes(r.state))continue;
   db.prepare('UPDATE consumption SET notice_at=? WHERE record_id=?').run(now,id);
   if(r.state==='stored')update(db,r,'agent_notified',now,'signal_emitted');
  }
 }));
}
function receiptHistory(db,recordId){return db.prepare('SELECT seq,state,generation,at,evidence FROM consumption_receipts WHERE record_id=? ORDER BY seq').all(recordId)}
export function consumptionView(root,{agent,recordId,limit=100,before}={}){
 return use(root,db=>{
  const args=[],where=[];if(agent){where.push('agent=?');args.push(agent)}if(recordId){where.push('record_id=?');args.push(recordId)}if(before){where.push('seq<?');args.push(before)}
  const rows=db.prepare('SELECT * FROM consumption '+(where.length?'WHERE '+where.join(' AND '):'')+' ORDER BY seq DESC LIMIT ?').all(...args,Math.max(1,Math.min(200,Math.trunc(Number(limit))||100)));
  const history=recordId&&rows.length?receiptHistory(db,recordId):undefined;
  const cursors=db.prepare("SELECT agent_id AS agent,seq,generation FROM consumption_checkpoints WHERE stream='mail'"+(agent?' AND agent_id=?':'')).all(...(agent?[agent]:[]));
  return {rows:rows.map(view),history,cursors,legacyHistoryBefore:Number(db.prepare("SELECT value FROM metadata WHERE key='consumption_start'").get().value),nextBefore:rows.at(-1)?.seq??null};
 });
}
// Another computer can ask about hundreds of messages in a row. Opening the database for each one costs far more than the answer,
// so one connection stays open while questions come and closes after two quiet seconds.
const QUIET_MS=2000;let asked;
function closeAsked(){clearTimeout(asked?.timer);asked?.db.close();asked=undefined}
function answer(root,fn){
 const file=path(root);
 if(asked?.file!==file){
  closeAsked();use(root,()=>{}); // creates or upgrades the database first
  asked={file,db:new DatabaseSync(file)};asked.db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;');
 }
 clearTimeout(asked.timer);asked.timer=setTimeout(closeAsked,QUIET_MS);asked.timer.unref();
 try{return fn(asked.db)}catch(e){closeAsked();throw e}
}
// A computer that supports it is told once when the state of one of its messages changes, so it never has to ask again.
// The mark is the last receipt it has confirmed. It lives in the metadata, so a report that could not be sent is not lost.
const reportsKey=principal=>'receipt_reports:'+principal;
const principalOf=(db,peerKey)=>db.prepare('SELECT principal FROM peer_principals WHERE peer=?').get(peerKey)?.principal;
/** From now on this computer hears about every change. An earlier mark stays, because reports may still wait behind it. */
export function startReports(root,peerKey){
 const known=answer(root,db=>{const principal=principalOf(db,peerKey);return !principal||Boolean(db.prepare('SELECT 1 FROM metadata WHERE key=?').get(reportsKey(principal)))});
 if(!known)use(root,db=>db.prepare('INSERT OR IGNORE INTO metadata(key,value) SELECT ?,coalesce(max(seq),0) FROM consumption_receipts').run(reportsKey(principalOf(db,peerKey))));
}
/** What a computer has not heard yet: the full history of up to ten messages. That a message arrived is already in its delivery receipt. */
export function pendingReports(root,peerKeys){
 return use(root,db=>{
  if(!db.prepare("SELECT 1 FROM metadata WHERE key>='receipt_reports:' AND key<'receipt_reports;' LIMIT 1").get())return [];
  return peerKeys.flatMap(peerKey=>{
   const principal=principalOf(db,peerKey),mark=principal&&db.prepare('SELECT value FROM metadata WHERE key=?').get(reportsKey(principal));
   if(!mark)return [];
   const rows=db.prepare("SELECT c.*,min(r.seq) AS first,max(r.seq) AS last FROM consumption_receipts r JOIN consumption c ON c.record_id=r.record_id WHERE r.seq>? AND c.principal=? AND r.state!='accepted' AND NOT (r.state='stored' AND r.generation=0) GROUP BY c.record_id ORDER BY first LIMIT 11").all(Number(mark.value),principal);
   if(!rows.length)return [];
   // Everything before the first message that did not fit has been told.
   const more=rows.length>10?rows.pop():null,upTo=more?more.first-1:Math.max(...rows.map(r=>r.last));
   return [{peerKey,upTo,reports:rows.map(r=>({recordId:r.record_id,messageId:r.message_id,taskId:r.task_id,agent:r.agent,kind:r.kind,history:receiptHistory(db,r.record_id)}))}];
  });
 });
}
export function reportsTold(root,peerKey,upTo){use(root,db=>db.prepare('UPDATE metadata SET value=? WHERE key=? AND CAST(value AS INTEGER)<?').run(String(upTo),reportsKey(principalOf(db,peerKey)),upTo))}
export function receiptForPeer(root,{peerKey,recordId,messageId}){
 return answer(root,db=>{
  const principal=principalOf(db,peerKey),r=rowFor(db,recordId);
  if(!principal||!r||r.principal!==principal||r.message_id!==messageId)return null;
  return {recordId,messageId,taskId:r.task_id,agent:r.agent,kind:r.kind,history:receiptHistory(db,recordId)};
 });
}
function expireBodies(db,cutoff,now=Date.now()){
 if(!cutoff)return;
 for(const r of db.prepare("SELECT c.* FROM consumption c JOIN messages m ON m.id=c.record_id WHERE m.at<? AND c.state IN ('stored','agent_notified')").all(cutoff)){
  update(db,r,'gap',now,'retention_expired');checkpoint(db,r.agent);
 }
}

const allowedTransitions={
 initial:['accepted'],accepted:['stored'],stored:['agent_notified','agent_claimed','gap','failed'],agent_notified:['agent_claimed','gap','failed'],
 agent_claimed:['stored','processed','failed','uncertain'],uncertain:['processed','failed'],processed:[],failed:[],gap:['processed','failed']
};
// Only for a computer with an older Nexus, which does not report changes by itself. Most mail is only stored and never processed, so an old message
// is asked about ever more rarely: after a tenth of its age, at most once in six hours.
const nextReceiptCheck=(created,now)=>now+Math.min(6*3600_000,Math.max(30_000,(now-created)/10));
export function dueReceipts(root,now=Date.now()){
 return use(root,db=>transaction(db,()=>{
  const rows=db.prepare("SELECT o.message_id AS messageId,o.peer,o.recipient_key AS recipientKey,o.fleet,o.receipt_task AS taskId,o.receipt_agent AS expectedAgent,o.receipt_kind AS kind,i.receipt,o.created_at AS created FROM outbox o JOIN message_identities i ON i.box='out' AND i.owner='self' AND i.message_id=o.message_id LEFT JOIN receipt_poll p ON p.message_id=o.message_id LEFT JOIN remote_consumption c ON c.message_id=o.message_id WHERE o.state='delivered' AND json_extract(i.receipt,'$.confirmation')='stored' AND o.receipt_kind IS NOT NULL AND coalesce(p.next_at,0)<=? AND coalesce(c.state,'') NOT IN ('processed','failed') ORDER BY coalesce(p.next_at,0),o.seq LIMIT 4").all(now);
  for(const r of rows)db.prepare('INSERT INTO receipt_poll(message_id,next_at) VALUES(?,?) ON CONFLICT(message_id) DO UPDATE SET next_at=excluded.next_at').run(r.messageId,Math.round(nextReceiptCheck(r.created,now)));
  return rows.map(({created,...r})=>({...r,recordId:JSON.parse(r.receipt).remoteRecordId}));
 }));
}
/** This message's computer reports changes by itself: never ask about it again. */
export function stopAsking(root,messageId){use(root,db=>db.prepare('UPDATE receipt_poll SET next_at=? WHERE message_id=?').run(Number.MAX_SAFE_INTEGER,messageId))}
/** The message of ours that a report is about, only when it went to the computer that reports. */
export function reportedMessage(root,{recipientKey,recordId,messageId}){
 if(!validMessageId(messageId))return null;
 return use(root,db=>{
  const r=db.prepare("SELECT o.message_id AS messageId,o.receipt_task AS taskId,o.receipt_agent AS expectedAgent,o.receipt_kind AS kind,json_extract(i.receipt,'$.remoteRecordId') AS recordId FROM outbox o JOIN message_identities i ON i.box='out' AND i.owner='self' AND i.message_id=o.message_id WHERE o.message_id=? AND o.recipient_key=? AND o.state='delivered' AND o.receipt_kind IS NOT NULL").get(messageId,recipientKey);
  return r&&r.recordId===recordId?r:null;
 });
}
export function importPeerReceipt(root,expected,report,now=Date.now()){
 if(!report||report.recordId!==expected.recordId||report.messageId!==expected.messageId||report.taskId!==(expected.taskId??null)||expected.expectedAgent&&report.agent!==expected.expectedAgent||!Array.isArray(report.history)||report.history.length<2||report.history.length>64)throw Error('Receipt identity mismatch');
 if(expected.kind&&report.kind!==expected.kind)throw Error('Receipt channel mismatch');
 let last={state:'initial',seq:0,generation:0};
 const records=[];
 for(const r of report.history){
  if(!Number.isSafeInteger(r.seq)||!Number.isSafeInteger(r.at)||r.evidence!=null&&!identifier(r.evidence))throw Error('Invalid receipt');
  if(r.seq<=last.seq||!allowedTransitions[last.state].includes(r.state))throw Error('Invalid receipt transition');
  if(r.generation!==last.generation+Number(r.state==='agent_claimed'))throw Error('Invalid receipt generation');
  last=r;
  records.push({seq:r.seq,record:JSON.stringify({seq:r.seq,state:r.state,generation:r.generation,at:r.at,evidence:r.evidence??null})});
 }
 return use(root,db=>transaction(db,()=>{
  const current=db.prepare('SELECT * FROM remote_consumption WHERE message_id=?').get(expected.messageId);
  if(current&&current.record_id!==expected.recordId)throw Error('Remote record changed');
  const existing=db.prepare('SELECT seq,record FROM remote_receipts WHERE message_id=? ORDER BY seq').all(expected.messageId);
  if(existing.length>records.length)throw Error('Receipt history regressed');
  for(const [i,x] of existing.entries()){
   if(x.seq!==records[i].seq||x.record!==records[i].record)throw Error('Receipt history changed');
  }
  if(current&&existing.length===records.length)return current.state; // no news: a write would wake every Nexus process
  const insert=db.prepare('INSERT INTO remote_receipts(message_id,seq,record) VALUES(?,?,?)');
  for(const r of records.slice(existing.length))insert.run(expected.messageId,r.seq,r.record);
  db.prepare('INSERT INTO remote_consumption(message_id,record_id,state,seq,record,checked) VALUES(?,?,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET state=excluded.state,seq=excluded.seq,record=excluded.record,checked=excluded.checked').run(expected.messageId,expected.recordId,last.state,last.seq,JSON.stringify({agent:report.agent,taskId:report.taskId,evidence:last.evidence??null,generation:last.generation}),now);
  return last.state;
 }));
}
export function remoteHistory(root,id){
 return use(root,db=>db.prepare('SELECT record FROM remote_receipts WHERE message_id=? ORDER BY seq').all(id).map(r=>JSON.parse(r.record)));
}
export function resolveConsumption(root,{recordId,state,evidence,now=Date.now()}){
 if(!['processed','failed'].includes(state)||!identifier(evidence))throw Error('Reconciliation needs an evidence reference');
 return use(root,db=>transaction(db,()=>{
  const r=rowFor(db,recordId);
  if(!r||!['uncertain','gap'].includes(r.state)&&!(r.state==='agent_claimed'&&(r.lease_until<=now||r.lease_at>now)))throw Error('Only uncertain, missing or expired work can be reconciled');
  db.prepare('UPDATE consumption SET owner=NULL,pid=NULL,lease_until=0 WHERE record_id=?').run(recordId);
  update(db,r,state,now,evidence);checkpoint(db,r.agent);return view(rowFor(db,recordId));
 }));
}
