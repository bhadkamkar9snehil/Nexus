import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {addPeer,sendMessage,readMailbox,setPeer} from '../../peers.mjs';
import {peerDelivery} from '../../tests/peer-delivery-fixture.mjs';
test('peer trace joins send, receive and reply without logging payloads',async()=>{
 const a=await mkdtemp(join(tmpdir(),'nexus-peer-')),b=await mkdtemp(join(tmpdir(),'nexus-peer-'));
 try{
  const pa=await addPeer(a,{name:'b',url:'http://b:8770'});
  const pb=await addPeer(b,{name:'a',url:'http://a:8770',outbound:pa.inbound});
  await setPeer(a,'b',{outbound:pb.inbound});
  const relay=(root:string)=>async (_url:unknown,init:Parameters<typeof peerDelivery>[1])=>peerDelivery(root,init);
  await sendMessage(a,{to:'b',kind:'chat',body:'private-fixture-body'},relay(b) as unknown as typeof fetch);
  const incoming=(await readMailbox(b))[0] as any;
  await sendMessage(b,{to:'a',kind:'chat',body:'fixture-answer',trace:incoming.trace,parentSpanId:incoming.parentSpanId},relay(a) as unknown as typeof fetch);
  const logs=await Promise.all([a,b].map(r=>readFile(join(r,'runs.jsonl'),'utf8')));
  assert.ok(logs.every(l=>!l.includes('private-fixture-body')&&!l.includes('fixture-answer')&&!l.includes(pa.inbound)&&!l.includes(pb.inbound)));
  const rows=logs.flatMap(l=>l.trim().split('\n').map(v=>JSON.parse(v))).filter(r=>r.status==='passed');
  assert.equal(rows.length,4);
  assert.equal(new Set(rows.map(r=>r.traceId)).size,1);
  const first=rows.find(r=>r.tool==='peer_send'&&!r.parentSpanId),recv=rows.find(r=>r.parentSpanId===first.spanId);
  assert.equal(recv.messageId,first.messageId);
  assert.ok(rows.some(r=>r.tool==='peer_send'&&r.parentSpanId===recv.spanId));
  await setPeer(b,'a',{enabled:false});
  const refused=await sendMessage(a,{to:'b',body:'refused'},relay(b) as unknown as typeof fetch);
  assert.equal(refused.state,'failed');
  assert.match(refused.lastError??'',/403/);
  assert.ok((await readFile(join(a,'runs.jsonl'),'utf8')).includes('"outcome":"refused"'));
 }finally{await rm(a,{recursive:true,force:true});await rm(b,{recursive:true,force:true});}
});
