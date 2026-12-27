import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { loadFleet, saveFleet, publicFleet, routeFleet, acquireFleetRun } from '../../fleet.mjs';
import { parseAgentOutput, profileCommand } from '../../fleet-adapters.mjs';
import { validateFleetMeta } from '../../fleet-wire.mjs';
import { dispatchFleetJob, fleetJob, claimFleetAssignment, finishFleetAssignment, acceptFleetResult } from '../../fleet-jobs.mjs';
import { addPeer, setPeer, selfName, peerFleetInventory, sendMessage, receive } from '../../peers.mjs';

const setup=async(t:any)=>{
  const root=await mkdtemp(join(tmpdir(),'nexus-fleet-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const executable=join(root,'claude.exe');
  await writeFile(executable,'fixture');
  const profile={id:'reviewer',runtime:'claude',enabled:true,executable,capabilities:['review','chat'],maxTurnsPerHour:1};
  return {root,profile};
};
test('profiles persist with revision and no executable or workspace in public inventory',async t=>{
  const {root,profile}=await setup(t);
  const initial=await loadFleet(root);
  const saved=await saveFleet(root,{...initial,profiles:[profile],defaultAgent:'reviewer'});
  assert.equal(saved.revision,1);
  await assert.rejects(saveFleet(root,{...initial,profiles:[profile]}),/changed/);
  await assert.rejects(saveFleet(root,{...saved,profiles:[profile,profile]}),/Duplicate/);
  const [pub]=await publicFleet(root);
  assert.equal(pub.available,true);
  assert.equal('executable' in pub,false);
  assert.equal('workspace' in pub,false);
  const slot=await acquireFleetRun(root,saved.profiles[0]);
  await assert.rejects(acquireFleetRun(root,saved.profiles[0]),/busy/);
  await slot.finish('completed',{status:'reported',inputTokens:20,outputTokens:5});
  assert.equal(saved.profiles[0].maxTurnsPerHour,null); // there is no hourly limit: a finished run frees the agent
  await (await acquireFleetRun(root,saved.profiles[0])).finish('completed',{status:'reported'});
});
test('routing filters permissions, capability, time, availability and quota, then ranks deterministically',()=>{
  const c={address:'pc/a',runtime:'claude',model:'sonnet',enabled:true,available:true,adapter:'supported',allowFull:false,capabilities:['review'],busy:false,recentTurns:0,maxTurnsPerHour:2,maxPromptChars:500,maxDurationMs:30000,priority:50,quota:{status:'unknown'}};
  assert.equal(routeFleet([c,{...c,address:'pc/b',priority:60}],{kind:'review'}).chosen?.address,'pc/b');
  for(const request of [{full:true},{kind:'implement'},{promptChars:501},{requireKnownQuota:true},{deadline:'2000-01-01T00:00:00Z'}])assert.equal(routeFleet([c],{kind:'review',...request}).chosen,null);
  assert.equal(routeFleet([{...c,busy:true}],{kind:'review'}).chosen,null);
  assert.equal(routeFleet([c],{kind:'review',deadline:'2026-01-01T00:00:10Z'},Date.parse('2026-01-01T00:00:00Z')).chosen?.timeLimitMs,10000);
});
test('native adapter separates final answer and reported usage; safe profiles refuse full',async t=>{
  const {profile}=await setup(t);
  await assert.rejects(profileCommand(profile,{full:true}),/not permit/);
  const c=await profileCommand(profile);
  assert.ok(c.args.includes('--strict-mcp-config'));
  assert.equal(parseAgentOutput('claude-json',JSON.stringify({result:'OK',usage:{input_tokens:20,output_tokens:2}})).usage?.inputTokens,20);
  const rows=[{type:'item.completed',item:{type:'command_execution',text:'private output'}},{type:'item.completed',item:{type:'agent_message',text:'OK'}},{type:'turn.completed',usage:{input_tokens:15,output_tokens:2}}];
  assert.equal(parseAgentOutput('codex-jsonl',rows.map(x=>JSON.stringify(x)).join('\n')).out,'OK');
  assert.ok(parseAgentOutput('claude-json','bad').error);
});
test('local dispatch is idempotent, durable, and cannot reuse a key for different work',async t=>{
  const {root,profile}=await setup(t);
  await saveFleet(root,{...(await loadFleet(root)),profiles:[profile]});
  let calls=0;
  const execute=async()=>{calls++;return {state:'completed',answer:'OK',runtime:'claude',usage:{status:'reported',inputTokens:8,outputTokens:1}};};
  const request={goal:'Review fixture',acceptance:'Return OK',kind:'review',target:(await selfName(root))+'/reviewer',confirm:true,idempotencyKey:'stable-fixture-key-0001'};
  const job=await dispatchFleetJob(root,request,{execute});
  for(let i=0;i<50&&(await fleetJob(root,job.id)).state!=='completed';i++)await new Promise(r=>setTimeout(r,20));
  assert.equal((await fleetJob(root,job.id)).result.answer,'OK');
  assert.equal((await dispatchFleetJob(root,request,{execute})).id,job.id);
  assert.equal(calls,1);
  await assert.rejects(dispatchFleetJob(root,{...request,goal:'Different'},{execute}),/different task/);
});
test('owner-only versioned peer delivery and matching result; legacy metadata is ignored',async t=>{
  const a=await setup(t), b=await setup(t);
  await saveFleet(b.root,{...(await loadFleet(b.root)),profiles:[b.profile]});
  const pa=await addPeer(a.root,{name:'remote',url:'http://127.0.0.1:12345',own:true});
  const pb=await addPeer(b.root,{name:'origin',url:'http://127.0.0.1:12346',own:true});
  await setPeer(a.root,'remote',{outbound:pb.inbound});
  await setPeer(b.root,'origin',{outbound:pa.inbound});
  let inbound:any;
  const fetcher:any=async(url:string,init:any)=>{
    if(url.endsWith('/peer/fleet')){const r=await peerFleetInventory(b.root,init.headers.Authorization);return Response.json(r.json,{status:r.status});}
    assert.ok(url.endsWith('/peer/agent-message'));
    const status=await receive(b.root,init.headers.Authorization,JSON.parse(init.body),m=>{inbound=m;},{fleet:true});
    return new Response('',{status});
  };
  const job=await dispatchFleetJob(a.root,{goal:'Review fixture',acceptance:'Return OK',kind:'review',target:'remote/reviewer',confirm:true,idempotencyKey:'remote-fixture-key-01'},{fetcher});
  assert.equal(job.state,'dispatched');
  assert.equal(inbound.targetAgent,'reviewer');
  const claim=await claimFleetAssignment(b.root,inbound);
  assert.equal(claim.created,true);
  assert.equal((await claimFleetAssignment(b.root,inbound)).created,false);
  await finishFleetAssignment(b.root,claim.id,{state:'completed',answer:'OK',runtime:'claude'});
  const result={peer:'remote',fromAgent:'reviewer',body:'OK',result:{id:job.id,state:'completed',runtime:'claude',usage:{status:'unknown'}}};
  assert.equal(await acceptFleetResult(a.root,{...result,fromAgent:'wrong'}),false);
  assert.equal(await acceptFleetResult(a.root,result),true);
  assert.equal((await fleetJob(a.root,job.id)).state,'completed');
  const stranger=await addPeer(b.root,{name:'stranger',url:'http://127.0.0.1:12347',own:false});
  assert.equal((await peerFleetInventory(b.root,'Bearer '+stranger.inbound)).status,403);
  assert.equal(await receive(b.root,'Bearer '+stranger.inbound,{kind:'chat',body:'hello',targetAgent:'reviewer'},undefined,{fleet:true}),403);
  let legacy:any;
  assert.equal(await receive(b.root,'Bearer '+pb.inbound,{kind:'chat',body:'legacy',targetAgent:'reviewer'},m=>{legacy=m;}),200);
  assert.equal(legacy.targetAgent,undefined);
  assert.throws(()=>validateFleetMeta({kind:'chat',targetAgent:'../bad'}),/Invalid/);
});
test('teammate peer with allow.fleet on both sides sees inventory, dispatches and gets the result; revoking blocks it',async t=>{
  const a=await setup(t), b=await setup(t);
  await saveFleet(b.root,{...(await loadFleet(b.root)),profiles:[b.profile]});
  const pa=await addPeer(a.root,{name:'mate',url:'http://127.0.0.1:12345',own:false});
  const pb=await addPeer(b.root,{name:'lead',url:'http://127.0.0.1:12346',own:false});
  await setPeer(a.root,'mate',{outbound:pb.inbound});
  await setPeer(b.root,'lead',{outbound:pa.inbound});
  assert.equal((await peerFleetInventory(b.root,'Bearer '+pb.inbound)).status,403);
  assert.equal((await setPeer(a.root,'mate',{allow:{fleet:true}})).allow.fleet,true);
  await setPeer(b.root,'lead',{allow:{fleet:true}});
  let inbound:any;
  const fetcher:any=async(url:string,init:any)=>{
    if(url.endsWith('/peer/fleet')){const r=await peerFleetInventory(b.root,init.headers.Authorization);return Response.json(r.json,{status:r.status});}
    const status=await receive(b.root,init.headers.Authorization,JSON.parse(init.body),m=>{inbound=m;},{fleet:true});
    return new Response('',{status});
  };
  const job=await dispatchFleetJob(a.root,{goal:'Review fixture',acceptance:'Return OK',kind:'review',target:'mate/reviewer',confirm:true,idempotencyKey:'teammate-fixture-key-01'},{fetcher});
  assert.equal(job.state,'dispatched');
  assert.equal(inbound.targetAgent,'reviewer');
  const claim=await claimFleetAssignment(b.root,inbound);
  await finishFleetAssignment(b.root,claim.id,{state:'completed',answer:'OK',runtime:'claude'});
  assert.equal(await acceptFleetResult(a.root,{peer:'mate',fromAgent:'reviewer',body:'OK',result:{id:job.id,state:'completed',runtime:'claude',usage:{status:'unknown'}}}),true);
  assert.equal((await fleetJob(a.root,job.id)).state,'completed');
  assert.equal((await setPeer(b.root,'lead',{allow:{fleet:false}})).allow.fleet,undefined);
  assert.equal(await receive(b.root,'Bearer '+pb.inbound,{kind:'chat',body:'again',targetAgent:'reviewer'},undefined,{fleet:true}),403);
});

test('observed strategy, budget, and provider cooldown are explicit routing gates',()=>{
 const a={address:'pc/a',runtime:'claude',enabled:true,available:true,adapter:'supported',capabilities:['chat'],busy:false,recentTurns:0,maxTurnsPerHour:12,maxPromptChars:12000,maxDurationMs:30000,priority:90,quota:{status:'unknown'},medianDurationMs:5000,medianTokens:800};
 const b={...a,address:'pc/b',priority:10,medianDurationMs:2000,medianTokens:300};
 assert.equal(routeFleet([a,b],{}).chosen.address,'pc/a');
 assert.equal(routeFleet([a,b],{strategy:'fastest'}).chosen.address,'pc/b');
 assert.equal(routeFleet([a,b],{strategy:'lowest_tokens'}).chosen.address,'pc/b');
 assert.equal(routeFleet([{...a,maxReportedTokensPerHour:100,reportedTokens:90}],{promptChars:60}).chosen,null);
 assert.equal(routeFleet([{...a,maxReportedTokensPerHour:100,unknownUsageTurns:1}],{}).chosen,null);
 assert.equal(routeFleet([{...a,cooldownUntil:Date.now()+1000}],{}).chosen,null);
 assert.equal(parseAgentOutput('claude-json',JSON.stringify({is_error:true,api_error_status:429,result:'limit'})).failure,'quota');
 assert.equal(parseAgentOutput('codex-jsonl',JSON.stringify({type:'error',message:'usage limit reached'})).failure,'quota');
});
