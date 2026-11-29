// #41: processing is distinct from transport. SQLite is the durable authority.
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {use,pairingKey} from './peer-message-store.mjs';
const digest=s=>createHash('sha256').update(s).digest('hex');
const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(s);
const settled=new Set(['processed','failed']);
const pending="('stored','agent_notified','agent_claimed','uncertain','gap')";
const leaseMs=90000;
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}};
export function migrateConsumption(db){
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
export function registerArrival(db,m,now=Date.now()){
 const seq=db.prepare('SELECT seq FROM messages WHERE id=?').get(m.id).seq;
 // Addressed work retains the exact recipient. Untargeted mail is available to an explicitly configured inbox consumer.
 const agent=m.result?'@results':m.targetAgent??(m.kind==='chat'?'@responder':'@inbox');
 const row={record_id:m.id,message_id:m.messageId,principal:m.authenticatedSenderId,peer:m.peer,kind:m.kind,task_id:m.task?.id??m.result?.id??null,agent,seq,generation:0};
 db.prepare("INSERT INTO consumption(record_id,message_id,principal,peer,kind,task_id,agent,seq,state,updated) VALUES(?,?,?,?,?,?,?,?,'stored',?)").run(row.record_id,row.message_id,row.principal,row.peer,row.kind,row.task_id,agent,seq,now);
 receipt(db,row,'accepted',now);receipt(db,row,'stored',now);
}
export function consumerConfig(root,{agent,enabled=true,replaySafe=false,rotate=false}){
 if(!identifier(agent)&&agent!=='@inbox')throw Error('Invalid consumer identity');
 return use(root,db=>tx(db,()=>{
  const existing=db.prepare('SELECT * FROM agent_consumers WHERE agent=?').get(agent);
  const token=!existing?.token_hash||rotate?randomBytes(32).toString('hex'):null;
  db.prepare('INSERT INTO agent_consumers(agent,token_hash,enabled,replay_safe,created) VALUES(?,?,?,?,?) ON CONFLICT(agent) DO UPDATE SET token_hash=excluded.token_hash,enabled=excluded.enabled,replay_safe=excluded.replay_safe').run(agent,token?digest(token):existing.token_hash,Number(enabled),Number(replaySafe),Date.now());
  return {agent,enabled,replaySafe,...(token?{token}:{})};
 }));
}
function profileEnabled(root,agent){if(agent==='@inbox')return true;try{return JSON.parse(readFileSync(join(process.env.NEXUS_PEERS_DIR||join(root,'secrets'),'agents.json'),'utf8')).profiles.some(p=>p.id===agent&&p.enabled);}catch{return false;}}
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
function peerGrant(root,db,r,m){
 let p;try{p=JSON.parse(readFileSync(join(process.env.NEXUS_PEERS_DIR||join(root,'secrets'),'peers.json'),'utf8')).peers.find(p=>p.name===r.peer)}catch{return false;}
 const principal=p?.inbound?db.prepare('SELECT principal FROM peer_principals WHERE peer=?').get(pairingKey(p))?.principal:null;
 return Boolean(p?.enabled&&p.allow?.[m.kind]&&principal===r.principal&&(!(m.targetAgent||m.task||m.result)||p.own));
}
function bodyFor(db,r){const m=db.prepare('SELECT record FROM messages WHERE id=?').get(r.record_id);return m?JSON.parse(m.record):null}
export function claimMessage(root,{agent,owner,token,managed=false,now=Date.now()}){
 if(!identifier(owner))throw Error('Invalid claim session');
 return use(root,db=>tx(db,()=>{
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
  db.prepare("UPDATE consumption SET state='agent_claimed',generation=?,owner=?,pid=?,lease_until=?,lease_at=?,started=0,replay_safe=?,attempts=?,updated=?,evidence=NULL WHERE record_id=?").run(r.generation,owner,process.pid,now+leaseMs,now,Number(safe),r.attempts,now,r.record_id);
  if(!managed)db.prepare('UPDATE consumption SET started=1 WHERE record_id=?').run(r.record_id);
  receipt(db,r,'agent_claimed',now);
  return {claim:view(rowFor(db,r.record_id)),message:m};
 }));
}
export function advanceClaim(root,{agent,owner,recordId,generation,action,evidence,token,managed=false,replaySafe=false,now=Date.now()}){
 return use(root,db=>tx(db,()=>{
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
 return use(root,db=>tx(db,()=>{recover(db,now);return db.prepare("SELECT c.agent,c.peer,c.kind FROM consumption c WHERE c.state IN ('stored','agent_notified') AND c.agent!='@inbox' AND (c.kind='chat' OR c.agent='@results') AND c.agent NOT IN (SELECT agent FROM agent_consumers) AND NOT EXISTS(SELECT 1 FROM consumption p WHERE p.agent=c.agent AND p.seq<c.seq AND p.state IN "+pending+") ORDER BY c.seq LIMIT 100").all();}));
}
export function noticeRows(root,agent,now=Date.now()){
 return use(root,db=>db.prepare("SELECT c.*,m.record FROM consumption c JOIN messages m ON m.id=c.record_id WHERE c.agent=? AND c.state IN ('stored','agent_notified') AND c.notice_at<=? ORDER BY c.seq LIMIT 20").all(agent,now-60000).map(r=>({recordId:r.record_id,peer:r.peer,kind:r.kind,messageId:r.message_id,subject:JSON.parse(r.record).subject??''})));
}
export function markNotified(root,agent,ids,now=Date.now()){
 return use(root,db=>tx(db,()=>{
  for(const id of ids){const r=rowFor(db,id);if(!r||r.agent!==agent||!['stored','agent_notified'].includes(r.state))continue;
   db.prepare('UPDATE consumption SET notice_at=? WHERE record_id=?').run(now,id);
   if(r.state==='stored')update(db,r,'agent_notified',now,'signal_emitted');
  }
 }));
}
export function consumptionView(root,{agent,recordId,limit=100,before}={}){
 return use(root,db=>{
  const args=[],where=[];if(agent){where.push('agent=?');args.push(agent)}if(recordId){where.push('record_id=?');args.push(recordId)}if(before){where.push('seq<?');args.push(before)}
  const rows=db.prepare('SELECT * FROM consumption '+(where.length?'WHERE '+where.join(' AND '):'')+' ORDER BY seq DESC LIMIT ?').all(...args,Math.max(1,Math.min(200,Math.trunc(Number(limit))||100)));
  const history=recordId&&rows.length?db.prepare('SELECT seq,state,generation,at,evidence FROM consumption_receipts WHERE record_id=? ORDER BY seq').all(recordId):undefined;
  const cursors=db.prepare("SELECT agent_id AS agent,seq,generation FROM consumption_checkpoints WHERE stream='mail'"+(agent?' AND agent_id=?':'')).all(...(agent?[agent]:[]));
  return {rows:rows.map(view),history,cursors,legacyHistoryBefore:Number(db.prepare("SELECT value FROM metadata WHERE key='consumption_start'").get().value),nextBefore:rows.at(-1)?.seq??null};
 });
}
export function receiptForPeer(root,{principal,recordId,messageId}){
 return use(root,db=>{
  const r=rowFor(db,recordId);if(!r||r.principal!==principal||r.message_id!==messageId)return null;
  return {recordId,messageId,taskId:r.task_id,agent:r.agent,kind:r.kind,history:db.prepare('SELECT seq,state,generation,at,evidence FROM consumption_receipts WHERE record_id=? ORDER BY seq').all(recordId)};
 });
}
export function expireBodies(db,cutoff,now=Date.now()){
 if(!cutoff)return;
 for(const r of db.prepare("SELECT c.* FROM consumption c JOIN messages m ON m.id=c.record_id WHERE m.at<? AND c.state IN ('stored','agent_notified')").all(cutoff)){
  update(db,r,'gap',now,'retention_expired');checkpoint(db,r.agent);
 }
}

const validReceiptStates=new Set(['accepted','stored','agent_notified','agent_claimed','processed','failed','uncertain','gap']);
const allowedTransitions={
 accepted:['stored'],stored:['agent_notified','agent_claimed','gap','failed'],agent_notified:['agent_claimed','gap','failed'],
 agent_claimed:['stored','processed','failed','uncertain'],uncertain:['processed','failed'],processed:[],failed:[],gap:['processed','failed']
};
export function dueReceipts(root,now=Date.now()){
 return use(root,db=>tx(db,()=>{
  const rows=db.prepare("SELECT o.message_id AS messageId,o.peer,o.recipient_key AS recipientKey,o.fleet,o.receipt_task AS taskId,o.receipt_agent AS expectedAgent,o.receipt_kind AS kind,i.receipt FROM outbox o JOIN message_identities i ON i.box='out' AND i.owner='self' AND i.message_id=o.message_id LEFT JOIN receipt_poll p ON p.message_id=o.message_id LEFT JOIN remote_consumption c ON c.message_id=o.message_id WHERE o.state='delivered' AND json_extract(i.receipt,'$.confirmation')='stored' AND o.receipt_kind IS NOT NULL AND coalesce(p.next_at,0)<=? AND coalesce(c.state,'') NOT IN ('processed','failed') ORDER BY coalesce(p.next_at,0),o.seq LIMIT 4").all(now);
  for(const r of rows)db.prepare('INSERT INTO receipt_poll(message_id,next_at) VALUES(?,?) ON CONFLICT(message_id) DO UPDATE SET next_at=excluded.next_at').run(r.messageId,now+30000);
  return rows.map(r=>({...r,recordId:JSON.parse(r.receipt).remoteRecordId}));
 }));
}
export function importPeerReceipt(root,expected,report,now=Date.now()){
 if(!report||report.recordId!==expected.recordId||report.messageId!==expected.messageId||report.taskId!==(expected.taskId??null)||expected.expectedAgent&&report.agent!==expected.expectedAgent||!Array.isArray(report.history)||report.history.length<2||report.history.length>64)throw Error('Receipt identity mismatch');
 if(expected.kind&&report.kind!==expected.kind)throw Error('Receipt channel mismatch');
 let last=null;
 for(const r of report.history){
  if(!validReceiptStates.has(r.state)||!Number.isSafeInteger(r.seq)||r.seq<=0||!Number.isSafeInteger(r.generation)||r.generation<0||!Number.isSafeInteger(r.at)||r.evidence!=null&&!identifier(r.evidence))throw Error('Invalid receipt');
  if(!last&&(r.state!=='accepted'||r.generation!==0)||last&&(r.seq<=last.seq||r.generation<last.generation||!allowedTransitions[last.state].includes(r.state)))throw Error('Invalid receipt transition');
  if(r.state==='agent_claimed'&&r.generation!==(last?.generation??0)+1||r.state!=='agent_claimed'&&last&&r.generation!==last.generation)throw Error('Invalid receipt generation');
  last=r;
 }
 return use(root,db=>tx(db,()=>{
  const current=db.prepare('SELECT * FROM remote_consumption WHERE message_id=?').get(expected.messageId);
  if(current&&current.record_id!==expected.recordId)throw Error('Remote record changed');
  const existing=db.prepare('SELECT seq,record FROM remote_receipts WHERE message_id=? ORDER BY seq').all(expected.messageId);
  if(existing.length>report.history.length)throw Error('Receipt history regressed');
  for(let i=0;i<existing.length;i++){const x=existing[i],r=report.history[i];if(x.seq!==r.seq||x.record!==JSON.stringify({seq:r.seq,state:r.state,generation:r.generation,at:r.at,evidence:r.evidence??null}))throw Error('Receipt history changed');}
  for(const r of report.history.slice(existing.length))db.prepare('INSERT INTO remote_receipts(message_id,seq,record) VALUES(?,?,?)').run(expected.messageId,r.seq,JSON.stringify({seq:r.seq,state:r.state,generation:r.generation,at:r.at,evidence:r.evidence??null}));
  db.prepare('INSERT INTO remote_consumption(message_id,record_id,state,seq,record,checked) VALUES(?,?,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET state=excluded.state,seq=excluded.seq,record=excluded.record,checked=excluded.checked').run(expected.messageId,expected.recordId,last.state,last.seq,JSON.stringify({agent:report.agent,taskId:report.taskId,evidence:last.evidence??null,generation:last.generation}),now);
  return last.state;
 }));
}
export function remoteHistory(root,id){
 return use(root,db=>db.prepare('SELECT record FROM remote_receipts WHERE message_id=? ORDER BY seq').all(id).map(r=>JSON.parse(r.record)));
}
export function resolveConsumption(root,{recordId,state,evidence,now=Date.now()}){
 if(!['processed','failed'].includes(state)||!identifier(evidence))throw Error('Reconciliation needs an evidence reference');
 return use(root,db=>tx(db,()=>{
  const r=rowFor(db,recordId);
  if(!r||!['uncertain','gap'].includes(r.state)&&!(r.state==='agent_claimed'&&(r.lease_until<=now||r.lease_at>now)))throw Error('Only uncertain, missing or expired work can be reconciled');
  db.prepare('UPDATE consumption SET owner=NULL,pid=NULL,lease_until=0 WHERE record_id=?').run(recordId);
  update(db,r,state,now,evidence);checkpoint(db,r.agent);return view(rowFor(db,recordId));
 }));
}
