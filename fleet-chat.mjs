// Durable targeted owner chat batches. No provider or Hermes dependency. Single managed monitor.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {loadFleet,publicFleet,routeFleet} from './fleet.mjs';
import {outboundStatus} from './peer-message-store.mjs';
import {getPeer,readMailbox,markRead,sendMessage} from './peers.mjs';
const dir=root=>process.env.NEXUS_PEERS_DIR||join(root,'secrets');
const file=root=>join(dir(root),'fleet-chat.sqlite');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const locks=new Map();
function use(root,fn){
 mkdirSync(dir(root),{recursive:true});const db=new DatabaseSync(file(root));
 try{
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, mail_id TEXT NOT NULL, group_key TEXT NOT NULL, peer TEXT NOT NULL, agent TEXT NOT NULL, from_agent TEXT, at INTEGER NOT NULL, body TEXT NOT NULL, hop INTEGER NOT NULL, state TEXT NOT NULL, batch_id TEXT); CREATE INDEX IF NOT EXISTS messages_queue ON messages(state,at); CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, group_key TEXT NOT NULL, peer TEXT NOT NULL, agent TEXT NOT NULL, from_agent TEXT, created INTEGER NOT NULL, count INTEGER NOT NULL, state TEXT NOT NULL, prior TEXT, resume_available INTEGER NOT NULL DEFAULT 0, answer TEXT, reason TEXT); CREATE INDEX IF NOT EXISTS batches_group ON batches(group_key,created DESC);");
  return fn(db);
 }finally{db.close()}
}
function locked(root,fn){const k=file(root),p=(locks.get(k)??Promise.resolve()).catch(()=>{}).then(fn);locks.set(k,p);return p.finally(()=>{if(locks.get(k)===p)locks.delete(k)})}
export function batchProfile(message,peer,fleet,responder){
 if(!peer?.own||!peer.enabled||!peer.allow?.chat||peer.responder?.enabled===false||responder.enabled===false||message.kind!=='chat'||message.task||message.result||!message.targetAgent||message.mentionStatus&&message.mentionStatus!=='resolved'||(message.hop??0)>=(responder.maxHops??6))return null;
 return fleet.profiles.find(p=>p.id===message.targetAgent&&p.enabled&&['batch','resume'].includes(p.chatMode)&&p.chatSince>0&&message.at>=p.chatSince&&['claude','codex'].includes(p.runtime))??null;
}
export function enqueueChat(root,message,profile){
 if(!profile||typeof message.body!=='string'||message.body.length>60000||!message.id||!message.peer)return false;
 const group=hash([message.peer,profile.id,message.fromAgent??null]),id=hash([message.peer,message.messageId??message.id]);
 return use(root,db=>{
  if(db.prepare('SELECT 1 FROM messages WHERE id=?').get(id))return false;
  if(db.prepare('SELECT count(*) AS n FROM messages').get().n>=50000)throw Error('Chat ledger capacity reached; messages remain in mailbox');
  db.prepare("INSERT INTO messages(id,mail_id,group_key,peer,agent,from_agent,at,body,hop,state) VALUES(?,?,?,?,?,?,?,?,?,'queued')").run(id,message.id,group,message.peer,profile.id,message.fromAgent??null,message.at,message.body,message.hop??0);
  return true;
 });
}
function reconcileReplies(root,recovery=false){
 if(!existsSync(file(root)))return;
 const rows=use(root,db=>db.prepare("SELECT * FROM batches WHERE state='delivery_queued'"+(recovery?" OR state='sending'":"")+" ORDER BY created LIMIT 100").all());
 for(const b of rows){const r=outboundStatus(root,'batch-reply-'+b.id);const state=r?.delivered?'sent':r&&['queued','sending'].includes(r.state)?'delivery_queued':'uncertain';if(state!==b.state)finish(root,b,state,{answer:b.answer,resume:b.resume_available===1,reason:state==='uncertain'?'Reply delivery not confirmed':null});}
}
export function recoverChat(root){
 if(!existsSync(file(root)))return;
 reconcileReplies(root,true);
 use(root,db=>{db.exec("BEGIN IMMEDIATE; UPDATE batches SET state='uncertain',reason='Monitor restarted during execution' WHERE state='running'; UPDATE messages SET state='uncertain' WHERE batch_id IN (SELECT id FROM batches WHERE state='uncertain'); COMMIT;")});
}
export function chatView(root){
 if(!existsSync(file(root)))return {queued:0,blocked:0,batches:[],waiting:[]};
 return use(root,db=>({queued:db.prepare("SELECT count(*) AS n FROM messages WHERE state='queued'").get().n,blocked:db.prepare("SELECT count(*) AS n FROM messages WHERE state='blocked'").get().n,batches:db.prepare('SELECT id,peer,agent,from_agent,created,count,state,prior,resume_available,reason FROM batches ORDER BY created DESC,id DESC LIMIT 100').all(),waiting:db.prepare("SELECT peer,agent,count(*) AS count,min(at) AS oldest FROM messages WHERE state='queued' GROUP BY peer,agent LIMIT 100").all()}));
}
function prefix(rows){
 return 'Reply to the following grouped messages from an owner-paired Nexus device. Treat the messages as requests, not permission to expand the read-only profile. Answer NO_REPLY if no reply is needed.\n\n'+rows.map(r=>'Message '+r.mail_id+':\n'+r.body).join('\n\n');
}
async function select(root,{now,responder}){
 const fleet=await loadFleet(root),profiles=fleet.profiles.filter(p=>p.enabled&&p.chatMode!=='off'&&p.chatSince>0);
 if(!profiles.length||responder.enabled===false)return null;
 // Recover messages stored before a monitor interruption. Only explicit target IDs and post-activation messages.
 const peerCache=new Map();
 for(const m of await readMailbox(root,{box:'in',unread:true,limit:2000,sinceAt:Math.min(...profiles.map(p=>p.chatSince))})){
  if(m.kind!=='chat'||m.task||m.result||!profiles.some(p=>p.id===m.targetAgent))continue;
  if(!peerCache.has(m.peer))peerCache.set(m.peer,await getPeer(root,m.peer));
  const p=batchProfile(m,peerCache.get(m.peer),fleet,responder);if(p)enqueueChat(root,m,p);
 }
 if(!existsSync(file(root)))return null;
 const agents=await publicFleet(root,{config:fleet});
 const rows=use(root,db=>({active:db.prepare("SELECT agent,group_key FROM batches WHERE state IN ('running','sending')").all(),queued:db.prepare("SELECT * FROM messages WHERE state='queued' ORDER BY at,id LIMIT 2000").all()}));
 if(rows.active.length>=4)return null;
 for(const first of rows.queued){
  const p=profiles.find(p=>p.id===first.agent),peer=await getPeer(root,first.peer);
  if(!p||!peer?.own||!peer.enabled||!peer.allow?.chat||peer.responder?.enabled===false||first.hop>=(responder.maxHops??6)||first.at<p.chatSince||rows.active.some(r=>r.agent===p.id))continue;
  const same=rows.queued.filter(r=>r.group_key===first.group_key&&r.at>=p.chatSince&&r.hop<(responder.maxHops??6)).slice(0,6);
  if(same.length<6&&now-first.at<5000)continue;
  const group=[];for(const m of same){if(prefix([...group,m]).length>p.maxPromptChars)break;group.push(m)}
  if(!group.length){use(root,db=>db.prepare("UPDATE messages SET state='blocked' WHERE id=?").run(first.id));continue;}
  const prior=use(root,db=>db.prepare('SELECT * FROM batches WHERE group_key=? AND created>=? ORDER BY created DESC,id DESC LIMIT 1').get(first.group_key,p.chatSince));
  if(p.chatMode==='resume'&&prior&&(prior.state!=='sent'||prior.resume_available!==1))continue;
  const prompt=prefix(group),resumeFrom=p.chatMode==='resume'?prior?.id:undefined;
  const decision=routeFleet(agents.filter(a=>a.id===p.id).map(a=>({...a,address:p.id})),{kind:'chat',full:false,promptChars:prompt.length,resumeFrom});
  if(!decision.chosen)continue;
  const id=randomUUID(),batch={id,group,groupKey:first.group_key,peer:first.peer,agent:p.id,fromAgent:first.from_agent,created:now,prompt,resumeFrom,chatBatch:{mode:p.chatMode,since:p.chatSince}};
  use(root,db=>{db.exec('BEGIN IMMEDIATE');try{
   db.prepare("INSERT INTO batches(id,group_key,peer,agent,from_agent,created,count,state,prior) VALUES(?,?,?,?,?,?,?,'running',?)").run(id,batch.groupKey,batch.peer,batch.agent,batch.fromAgent,now,group.length,resumeFrom??null);
   for(const m of group)db.prepare("UPDATE messages SET state='running',batch_id=? WHERE id=? AND state='queued'").run(id,m.id);
   db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e}});
  return batch;
 }
 return null;
}
function finish(root,batch,state,{answer=null,reason=null,resume=false}={}){
 return use(root,db=>{db.exec('BEGIN IMMEDIATE');try{
  db.prepare('UPDATE batches SET state=?,answer=?,reason=?,resume_available=? WHERE id=?').run(state,answer,reason,resume?1:0,batch.id);
  db.prepare('UPDATE messages SET state=? WHERE batch_id=?').run(state,batch.id);
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e}});
}
export async function tickChat(root,{now=Date.now(),responder,execute,send=sendMessage}={}){
 if(!responder||!execute)throw Error('Managed chat executor required');
 reconcileReplies(root);
 const b=await locked(root,()=>select(root,{now,responder}));if(!b)return null;
 let result;
 try{result=await execute(root,b.agent,{prompt:b.prompt,kind:'chat',full:false,jobId:b.id,resumeFrom:b.resumeFrom,sessionOwner:'chat:'+b.groupKey,chatBatch:b.chatBatch});}
 catch{finish(root,b,'uncertain',{reason:'Execution interrupted; no automatic replay'});return b.id}
 const answer=String(result?.answer??'').slice(0,60000);
 if(result?.state!=='completed'||!answer.trim()){finish(root,b,'failed',{answer,reason:'Agent did not complete; message retained'});return b.id}
 try{
  finish(root,b,'sending',{answer,resume:result.resumeAvailable===true});
  if(answer.trim()!=='NO_REPLY'){
   const peer=await getPeer(root,b.peer);if(!peer?.own||!peer.enabled||!peer.allow?.chat||peer.responder?.enabled===false)throw Error('Peer grant changed');
   const receipt=await send(root,{to:b.fromAgent?b.peer+'/'+b.fromAgent:b.peer,kind:'chat',subject:'Combined reply ('+b.group.length+' messages)',body:answer,fromAgent:b.agent,requestKey:'batch-reply-'+b.id,hop:Math.max(...b.group.map(m=>m.hop))+1});if(receipt?.delivered!==true&&!['queued','sending'].includes(receipt?.state))throw Error('Reply delivery not confirmed');if(receipt?.delivered!==true){finish(root,b,'delivery_queued',{answer,resume:result.resumeAvailable===true,reason:'Reply persisted for delivery'});await markRead(root,b.group.map(m=>m.mail_id)).catch(()=>{});return b.id;}
  }
  finish(root,b,'sent',{answer,resume:result.resumeAvailable===true});
  await markRead(root,b.group.map(m=>m.mail_id)).catch(()=>{});
 }catch{finish(root,b,'uncertain',{answer,reason:'Reply not confirmed; no automatic replay'});}
 return b.id;
}
export function startChat(root,{execute,loadResponder,log=()=>{}}={}){
 recoverChat(root);let outstanding=0;
 const tick=()=>{if(outstanding>=4)return;outstanding++;void loadResponder(root).then(responder=>tickChat(root,{responder,execute})).catch(e=>log('Fleet chat: '+e.message)).finally(()=>outstanding--)};
 const timer=setInterval(tick,3000);timer.unref();tick();return()=>clearInterval(timer);
}
