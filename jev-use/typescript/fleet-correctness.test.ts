import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadFleet,saveFleet,runtimes,publicFleet,acquireFleetRun} from '../../fleet.mjs';
import {dispatchFleetJob,claimFleetAssignment,finishFleetAssignment,fleetJob,previewFleetJob} from '../../fleet-jobs.mjs';
import {cleanUsage,validateFleetMeta} from '../../fleet-wire.mjs';
import {parseAgentOutput} from '../../fleet-adapters.mjs';
import {fleetTiming} from '../../fleet-timing.mjs';
import {replayPolicy,policyReport,changePolicy} from '../../fleet-policy-replay.mjs';
import {selfName,addPeer,setPeer,receive,peerFleetInventory} from '../../peers.mjs';
import {createCoreRegistry} from '../tool-handlers/index.js';
import type {ToolInvocation} from '../tool-context.js';
async function fixture(t:any){const root=await mkdtemp(join(tmpdir(),'nexus-correctness-'));t.after(()=>rm(root,{recursive:true,force:true}));const exe=join(root,'claude.exe');await writeFile(exe,'fixture');const c=await saveFleet(root,{...await loadFleet(root),profiles:[{id:'reader',runtime:'claude',enabled:true,executable:exe}]});return {root,exe,c}}
const task={goal:'Read fixture',acceptance:'Return evidence',kind:'research',project:'alpha',confirm:true,idempotencyKey:'correctness-fixture-key-01'};
test('deferred local runtime is absent from configuration and advertised runtime list',async t=>{
 const {root,c}=await fixture(t);assert.deepEqual(runtimes,['claude','codex','antigravity','hermes']);await assert.rejects(saveFleet(root,{...c,profiles:[{id:'local',runtime:'lmstudio',enabled:true}]}),/Invalid agent ID or runtime/);
});
test('concurrent duplicate job submissions have one complete durable record and preserve project without a board',async t=>{
 const {root}=await fixture(t);let calls=0,captured:any;
 const hooks={execute:async(_r:string,_p:string,opts:any)=>{calls++;captured=opts;return {state:'completed',answer:'OK',runtime:'claude'}}};
 const jobs=await Promise.all(Array.from({length:12},()=>dispatchFleetJob(root,task,hooks)));
 assert.equal(new Set(jobs.map(j=>j.id)).size,1);
 for(let i=0;i<50&&(await fleetJob(root,jobs[0].id)).state!=='completed';i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(calls,1);assert.equal(captured.project,'alpha');assert.equal(captured.contextRequired,false);
 assert.equal((await fleetJob(root,jobs[0].id)).state,'completed');
});
test('remote project identity without a board survives dispatch and remote timing uses receiver-local job identity',async t=>{
 const a=await fixture(t),b=await fixture(t);const pa=await addPeer(a.root,{name:'remote',url:'http://127.0.0.1:12345',own:true}),pb=await addPeer(b.root,{name:'origin',url:'http://127.0.0.1:12346',own:true});
 await setPeer(a.root,'remote',{outbound:pb.inbound});await setPeer(b.root,'origin',{outbound:pa.inbound});
 let incoming:any;const fetcher:any=async(url:string,init:any)=>{
  if(url.endsWith('/peer/fleet')){const v=await peerFleetInventory(b.root,init.headers.Authorization);return Response.json(v.json,{status:v.status})}
  return new Response('',{status:await receive(b.root,init.headers.Authorization,JSON.parse(init.body),m=>{incoming=m},{fleet:true})});
 };
 const deadline=new Date(Date.now()+30000).toISOString();
 const j=await dispatchFleetJob(a.root,{...task,target:'remote/reader',deadline},{fetcher});
 assert.equal(j.state,'dispatched');assert.equal(incoming.task.project,'alpha');assert.equal(incoming.task.context,undefined);
 const claims=await Promise.all(Array.from({length:12},()=>claimFleetAssignment(b.root,incoming)));
 assert.equal(claims.filter(c=>c.created).length,1);assert.notEqual(claims[0].id,j.id);
 const v=await fleetTiming(b.root,{jobId:claims[0].id,agent:'reader',project:'alpha'});
 assert.equal(v.remaining.deadline,deadline);await assert.rejects(fleetTiming(b.root,{jobId:claims[0].id,agent:'reader',project:'beta'}),/not found/);
 await finishFleetAssignment(b.root,claims[0].id,{state:'completed',answer:'OK',runtime:'claude',executionMs:7});
 assert.equal((await fleetTiming(b.root,{jobId:claims[0].id,agent:'reader',project:'alpha'})).execution_ms,7);
});
test('incomplete terminal output and incomplete usage never become successful reported results',()=>{
 assert.ok(parseAgentOutput('claude-json','{"result":"  "}').error);
 assert.ok(parseAgentOutput('codex-jsonl',JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Partial'}})).error);
 assert.equal(cleanUsage({status:'reported',inputTokens:7}).status,'unknown');
 assert.equal(cleanUsage({status:'reported',inputTokens:0,outputTokens:0}).status,'reported');
});
test('latest non-quota result does not erase a prior unexpired quota cooldown',async t=>{
 const {root,c}=await fixture(t),now=Date.now();
 await writeFile(join(root,'secrets','fleet-turns.jsonl'),[{id:'quota',agent:'reader',runtime:'claude',state:'blocked',failure:'quota',at:now-5000},{id:'later',agent:'reader',runtime:'claude',state:'failed',failure:'runtime',at:now-1000}].map(x=>JSON.stringify(x)).join('\n')+'\n');
 const [p]=await publicFleet(root);assert.ok(p.cooldownUntil>now);
 await assert.rejects(acquireFleetRun(root,c.profiles[0]),/cooldown/);
});
test('managed MCP delegation inherits project and scoped workflow reads reject foreign project',async()=>{
 const keys=['NEXUS_FLEET_AGENT','NEXUS_FLEET_PROJECT','NEXUS_FLEET_DEPTH','NEXUS_WORKFLOW_ID'];
 const env=Object.fromEntries(keys.map(k=>[k,process.env[k]])),old=globalThis.fetch,calls:any[]=[];
 try{
  Object.assign(process.env,{NEXUS_FLEET_AGENT:'reader',NEXUS_FLEET_PROJECT:'alpha',NEXUS_FLEET_DEPTH:'1',NEXUS_WORKFLOW_ID:'own'});
  globalThis.fetch=(async(u:any,init:any)=>{calls.push(init.body?JSON.parse(init.body):String(u));return Response.json(String(u).endsWith('/api/workflows')?{workflows:[{id:'own',project:'alpha'},{id:'foreign',project:'beta'}]}:String(u).endsWith('/foreign')?{id:'foreign',project:'beta'}:{ok:true})}) as typeof fetch;
  const r=createCoreRegistry(),exec=(name:string,args:any)=>r.execute(name,{args} as ToolInvocation);
  await exec('nexus_fleet',{action:'preview',goal:'Read',acceptance:'Evidence'});assert.equal(calls.at(-1).project,'alpha');
  await exec('nexus_workflow',{action:'preview',title:'Fixture',steps:[]});assert.equal(calls.at(-1).project,'alpha');
  await assert.rejects(exec('nexus_fleet',{action:'dispatch',project:'beta'}),/outside/);
  assert.equal(JSON.parse(await exec('nexus_workflow',{action:'list'})).workflows.length,1);
  await assert.rejects(exec('nexus_workflow',{action:'status',workflow_id:'foreign'}),/outside/);
 }finally{globalThis.fetch=old;for(const k of keys){if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k]}}
});
test('policy replay ignores truncated candidate evidence and preserves historical deadline',()=>{
 const c={address:'pc/a',peer:'pc',runtime:'claude',model:null,enabled:true,available:true,adapter:'supported',capabilities:['research'],priority:80,maxDurationMs:10000,maxPromptChars:1000,maxTurnsPerHour:10,recentTurns:0};
 const now=Date.now(),base={id:'a',kind:'research',targetUsed:'pc/a',state:'accepted',reviewEvidence:'Reviewed',result:{runtime:'claude'},routeEvidence:{request:{kind:'research',observedAt:now,deadline:new Date(now-1).toISOString(),promptChars:10},candidates:[c]}};
 assert.equal(replayPolicy([{id:'x',steps:[base]}],{rules:[]}).groups[0].alternatives[0].unroutable,1);
 assert.equal(replayPolicy([{id:'x',steps:[{...base,routeEvidence:{...base.routeEvidence,truncated:true}}]}],{rules:[]}).groups.length,0);
});

test('host token remainder excludes over-budget prompt before dispatch',async t=>{
 const {root,c}=await fixture(t);await saveFleet(root,{...c,resources:{maxTokensPerHour:10}});
 const p=await previewFleetJob(root,{goal:'This goal is deliberately longer than a ten token budget',acceptance:'Return result',kind:'research'},{localOnly:true});
 assert.equal(p.decision.chosen,null);assert.ok(p.decision.candidates[0].reasons.some(r=>r.includes('host reported token budget')));
});
test('an unconfirmed remote delivery remains uncertain',async t=>{
 const a=await fixture(t),b=await fixture(t);const pa=await addPeer(a.root,{name:'remote',url:'http://127.0.0.1:12345',own:true}),pb=await addPeer(b.root,{name:'origin',url:'http://127.0.0.1:12346',own:true});
 await setPeer(a.root,'remote',{outbound:pb.inbound});await setPeer(b.root,'origin',{outbound:pa.inbound});
 const fetcher:any=async(url:string,init:any)=>{const r=await peerFleetInventory(b.root,init.headers.Authorization);return Response.json(r.json,{status:r.status})};
 const j=await dispatchFleetJob(a.root,{...task,target:'remote/reader'},{fetcher,send:async()=>({delivered:false})});
 assert.equal(j.state,'delivery_unknown');
});
