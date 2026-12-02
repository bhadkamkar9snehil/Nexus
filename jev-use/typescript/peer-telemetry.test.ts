import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {addPeer,sendMessage,readMailbox,setPeer} from '../../peers.mjs';
import {peerDelivery} from '../../tests/peer-delivery-fixture.mjs';
import {respondTo} from '../../agent-responder.mjs';
import {loadFleet,publicFleet,routeFleet,saveFleet} from '../../fleet.mjs';
test('acknowledgements, failure notices and duplicate NO_REPLY do not start a responder',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nexus-chat-notice-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await addPeer(root,{name:'teammate',url:'http://peer:8770'});
 await writeFile(join(root,'secrets','agent-responder.json'),JSON.stringify({command:'missing-responder.exe'}));
 const send=async()=>assert.fail('a notice should not generate a reply');
 for(const [subject,body] of [
  ['Ack: tasks in progress','I received the tasks.'],
  ['re: task','Agent execution failed. Check the responder diagnostics on the paired device.'],
  ['re: task','NO_REPLY\nNO_REPLY']
 ]){
  assert.equal(await respondTo(root,{id:'notice',peer:'teammate',kind:'chat',subject,body},{send}),'finished');
 }
});
test('a failed chat responder records its failure without sending a notice',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nexus-chat-error-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await addPeer(root,{name:'teammate',url:'http://peer:8770'});
 await writeFile(join(root,'secrets','agent-responder.json'),JSON.stringify({
  command:process.execPath,args:['-e','process.exitCode=1']
 }));
 assert.equal(await respondTo(root,{id:'fixture',peer:'teammate',kind:'chat',body:'fixture'},{
  send:async()=>assert.fail('a failed responder should not send a notice')
 }),'failed');
});
test('an automatic reply uses the next eligible profile after quota exhaustion',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nexus-quota-fallback-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await addPeer(root,{name:'owner',url:'http://peer:8770',own:true});
 await writeFile(join(root,'secrets','agent-responder.json'),JSON.stringify({
  command:process.execPath,timeoutMs:10000,
  args:['-e','console.log("usage limit reached"); process.exitCode=1']
 }));
 await writeFile(join(root,'exec'),[
  'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"fallback answer"}}));',
  'console.log(JSON.stringify({type:"turn.completed"}));'
 ].join('\n'));
 const executable=join(root,process.platform==='win32'?'codex.exe':'codex');
 await copyFile(process.execPath,executable);
 await saveFleet(root,{...await loadFleet(root),profiles:[
  {id:'alternate',runtime:'codex',enabled:true,executable,workspace:root,maxDurationMs:1000,maxTurnsPerHour:1}
 ]});
 const [alternate]=await publicFleet(root);
 assert.equal(alternate.maxTurnsPerHour,null);
 assert.equal(routeFleet([{...alternate,address:alternate.id,recentTurns:200}],{kind:'chat'}).chosen?.timeLimitMs,null);
 const replies:string[]=[];
 const result=await respondTo(root,{id:'fixture',peer:'owner',kind:'chat',body:'fixture',hop:40},{
  send:async (_root,message)=>{
   assert.equal(message.senderProfile,'alternate');
   assert.equal(message.hop,41);
   replies.push(message.body);
   return {delivered:true};
  }
 });
 assert.equal(result,'replied');
 assert.deepEqual(replies,['fallback answer']);
});
test('quota exhaustion without another profile does not send an error reply',async t=>{
 const root=await mkdtemp(join(tmpdir(),'nexus-quota-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await addPeer(root,{name:'teammate',url:'http://peer:8770'});
 await writeFile(join(root,'secrets','agent-responder.json'),JSON.stringify({
  command:process.execPath,autonomy:'full',timeoutMs:5000,
  args:['-e','console.log("usage limit reached"); process.exitCode=1']
 }));
 const result=await respondTo(root,{id:'fixture',peer:'teammate',kind:'chat',body:'fixture'},{
  send:async()=>assert.fail('a quota error should not be sent to the peer')
 });
 assert.equal(result,'blocked');
});
test('peer trace joins send, receive, responder and reply without logging payloads',async()=>{
 const a=await mkdtemp(join(tmpdir(),'nexus-peer-')),b=await mkdtemp(join(tmpdir(),'nexus-peer-'));
 try{
  const pa=await addPeer(a,{name:'b',url:'http://b:8770'});
  const pb=await addPeer(b,{name:'a',url:'http://a:8770',outbound:pa.inbound});
  await setPeer(a,'b',{outbound:pb.inbound});
  const relay=(root:string)=>async (_url:unknown,init:Parameters<typeof peerDelivery>[1])=>peerDelivery(root,init);
  await sendMessage(a,{to:'b',kind:'chat',body:'private-fixture-body'},relay(b) as unknown as typeof fetch);
  const incoming=(await readMailbox(b))[0] as any;
  await writeFile(join(b,'secrets','agent-responder.json'),JSON.stringify({command:process.execPath,args:['-e','process.stdin.resume();process.stdin.on("end",()=>console.log("fixture-answer"))'],timeoutMs:5000}));
  const outcome=await respondTo(b,incoming,{send:(root,message)=>sendMessage(root,message,relay(a) as unknown as typeof fetch)});
  assert.equal(outcome,'replied');
  const logs=await Promise.all([a,b].map(r=>readFile(join(r,'runs.jsonl'),'utf8')));
  assert.ok(logs.every(l=>!l.includes('private-fixture-body')&&!l.includes('fixture-answer')&&!l.includes(pa.inbound)&&!l.includes(pb.inbound)));
  const rows=logs.flatMap(l=>l.trim().split('\n').map(v=>JSON.parse(v))).filter(r=>r.status==='passed');
  assert.equal(rows.length,5);
  assert.equal(new Set(rows.map(r=>r.traceId)).size,1);
  const first=rows.find(r=>r.tool==='peer_send'&&!r.parentSpanId),recv=rows.find(r=>r.parentSpanId===first.spanId),responder=rows.find(r=>r.tool==='peer_responder');
  assert.equal(recv.messageId,first.messageId);assert.equal(responder.parentSpanId,recv.spanId);
  assert.ok(rows.some(r=>r.tool==='peer_send'&&r.parentSpanId===responder.spanId));assert.ok(responder.queueMs>=0);assert.ok(responder.executionMs>=0);
  await setPeer(b,'a',{enabled:false});
  const refused=await sendMessage(a,{to:'b',body:'refused'},relay(b) as unknown as typeof fetch);
  assert.equal(refused.state,'failed');
  assert.match(refused.lastError??'',/403/);
  assert.ok((await readFile(join(a,'runs.jsonl'),'utf8')).includes('"outcome":"refused"'));
 }finally{await rm(a,{recursive:true,force:true});await rm(b,{recursive:true,force:true});}
});
