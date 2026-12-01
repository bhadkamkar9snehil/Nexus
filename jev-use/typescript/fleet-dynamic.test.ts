import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {submitWorkflow,getWorkflow,controlWorkflow,tickWorkflows,validateWorkflow} from '../../fleet-workflows.mjs';
import {fleetJobId,dispatchFleetJob,previewFleetJob,fleetJob} from '../../fleet-jobs.mjs';
import {loadFleet,saveFleet} from '../../fleet.mjs';
import {selfName} from '../../peers.mjs';
import {recordSession,claimSession} from '../../fleet-sessions.mjs';
import {profileCommand,parseAgentOutput} from '../../fleet-adapters.mjs';
import {validateFleetMeta} from '../../fleet-wire.mjs';
import {emit} from '../../events.mjs';
import {summarize} from '../../webhook.mjs';
import {parseHandoff,pipelineEvidence} from '../../fleet-handoff.mjs';

const step=(id:string,extra:any={})=>({id,goal:'Complete '+id,acceptance:'Return evidence for '+id,kind:'research',...extra});
const spec=(steps:any[],extra:any={})=>({title:'Dynamic fixture',deadline:new Date(Date.now()+600000).toISOString(),steps,confirm:true,idempotencyKey:'dynamic-workflow-key-0001',...extra});
const handoff=(nextSteps:any[]=[],ci?:any)=>JSON.stringify({schema:'nexus_handoff_v1',summary:'Observed task outcome',evidence:['fixture test output'],nextSteps,...(ci?{ci}:{})});
async function fixture(t:any){
 const root=await mkdtemp(join(tmpdir(),'nexus-dynamic-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const jobs=new Map<string,any>(),calls:any[]=[];
 const hooks={preview:async (_:any,req:any)=>({decision:{chosen:{address:req.target||'desktop/research'},estimatedInputTokens:20}}),dispatch:async (_:any,req:any)=>{calls.push(req);const id=fleetJobId(req.idempotencyKey);const j={id,target:req.target,state:'dispatched'};jobs.set(id,j);return j;},lookup:async (_:any,id:string)=>jobs.get(id)||null};
 const tick=()=>tickWorkflows(root,hooks);
 const complete=(n:number,answer='Evidence',resumeAvailable=false)=>{const id=fleetJobId(calls[n].idempotencyKey);jobs.set(id,{...jobs.get(id),state:'completed',result:{answer,runtime:'codex',resumeAvailable,usage:{status:'reported',inputTokens:20,outputTokens:10}}});};
 return {root,jobs,calls,tick,complete};
}
test('dynamic children are durable, join downstream dependencies, and do not repeat on later ticks',async t=>{
 const f=await fixture(t);const w=await submitWorkflow(f.root,spec([step('plan'),step('review',{dependsOn:['plan']})],{maxAddedSteps:2}));
 await f.tick();assert.match(f.calls[0].goal,/nexus_handoff_v1/);
 f.complete(0,handoff([step('probe'),step('check',{dependsOn:['probe']})]));
 await f.tick();let r=await getWorkflow(f.root,w.id);assert.equal(r.steps.length,4);assert.equal(r.addedCount,2);
 const a=r.steps.find(s=>s.goal==='Complete probe'),b=r.steps.find(s=>s.goal==='Complete check');
 assert.equal(a.parentStep,'plan');assert.ok(b.dependsOn.includes(a.id));assert.ok(r.steps.find(s=>s.id==='review').dependsOn.includes(b.id));
 assert.match(f.calls[1].goal,/Complete probe/);
 await f.tick();assert.equal(f.calls.length,2);
 f.complete(1);await f.tick();assert.match(f.calls[2].goal,/Complete check/);
 f.complete(2);await f.tick();assert.match(f.calls[3].goal,/Complete review/);
 f.complete(3);await f.tick();r=await getWorkflow(f.root,w.id);assert.equal(r.state,'completed');assert.equal(r.steps.length,4);
});
test('dynamic scope rejects unauthorized Full child, cycles and duplicate IDs',async t=>{
 const f=await fixture(t);const w=await submitWorkflow(f.root,spec([step('parent'),step('later',{dependsOn:['parent']})],{maxAddedSteps:2,allowFullChildren:true}));
 await f.tick();f.complete(0,handoff([step('write',{full:true,resources:['repo:other']})]));
 await f.tick();const r=await getWorkflow(f.root,w.id);assert.equal(r.steps[0].state,'failed');assert.equal(r.steps[1].state,'skipped');assert.equal(r.steps.length,2);assert.equal(f.calls.length,1);
 assert.throws(()=>parseHandoff(JSON.stringify({schema:'nexus_handoff_v1',summary:'No evidence',nextSteps:[]})),/evidence/);
});
test('operator guidance batches at completed-turn boundary and holds the original downstream work',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('a'),step('b',{dependsOn:['a']})],{maxAddedSteps:1}));
 await f.tick();w=await getWorkflow(f.root,w.id);
 w=await controlWorkflow(f.root,w.id,{action:'steer',step:'a',revision:w.revision,evidence:'Check edge case one',confirm:true});
 w=await controlWorkflow(f.root,w.id,{action:'steer',step:'a',revision:w.revision,evidence:'Check edge case two',confirm:true});
 f.complete(0,handoff(),true);await f.tick();w=await getWorkflow(f.root,w.id);
 assert.equal(w.steps.length,3);assert.match(f.calls[1].goal,/Check edge case one/);assert.match(f.calls[1].goal,/Check edge case two/);
 assert.equal(f.calls[1].resumeFrom,fleetJobId(f.calls[0].idempotencyKey));assert.equal(f.calls[1].target,'desktop/research');
 assert.equal(f.calls.length,2);assert.ok(w.steps.find(s=>s.id==='b').dependsOn.includes(w.steps[2].id));
 f.complete(1);await f.tick();assert.match(f.calls[2].goal,/Complete b/);
});
test('cancellation stops downstream work at turn boundary without killing a process',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('a'),step('b',{dependsOn:['a']})]));
 await f.tick();w=await getWorkflow(f.root,w.id);
 w=await controlWorkflow(f.root,w.id,{action:'cancel_step',step:'a',revision:w.revision,confirm:true});
 assert.equal(w.steps[0].state,'running');assert.equal(w.steps[0].cancelAfterTurn,true);
 f.complete(0);await f.tick();w=await getWorkflow(f.root,w.id);
 assert.equal(w.steps[0].state,'cancelled');assert.equal(w.steps[1].state,'skipped');assert.equal(f.calls.length,1);
});
const ci={project:'ssm/fixture',sha:'a'.repeat(40),pipelineId:123};
const pipeline=(reference:any,status:string,jobs:any[]=[{id:77,name:'test',status,stage:'test'}])=>({kind:'pipeline',...reference,status,jobs});
test('CI waits for exact project, full SHA, pipeline and required job; unrelated success cannot release dependents',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('build',{ci:{project:ci.project,requiredJobs:['test']}}),step('review',{dependsOn:['build']})]));
 await f.tick();f.complete(0,handoff([],ci));await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.steps[0].state,'ci_wait');
 await emit(f.root,{name:'gitlab.event',eventId:'wrong',data:pipeline({...ci,sha:'b'.repeat(40)},'success')});await f.tick();assert.equal(f.calls.length,1);
 await emit(f.root,{name:'gitlab.event',eventId:'missing',data:pipeline(ci,'success',[])});await f.tick();assert.equal(f.calls.length,1);
 await emit(f.root,{name:'gitlab.event',eventId:'exact',data:pipeline(ci,'success')});await f.tick();w=await getWorkflow(f.root,w.id);
 assert.equal(w.steps[0].state,'accepted');assert.equal(w.steps[0].ciEvidence.sha,ci.sha);assert.equal(w.steps[0].ciEvidence.jobs[0].id,77);assert.match(f.calls[1].goal,/CI evidence/);
});
test('failed pipeline creates one bounded repair pinned to the original agent; new passing pipeline releases review',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('build',{ci:{project:ci.project,requiredJobs:['test'],repair:true}}),step('review',{dependsOn:['build']})],{maxAddedSteps:1}));
 await f.tick();f.complete(0,handoff([],ci));await f.tick();
 await emit(f.root,{name:'gitlab.event',eventId:'failed',data:pipeline(ci,'failed')});await f.tick();w=await getWorkflow(f.root,w.id);
 assert.equal(w.steps[0].state,'replaced');assert.equal(w.steps[0].ciEvidence.status,'failed');assert.equal(w.steps.length,3);assert.equal(f.calls[1].target,'desktop/research');assert.match(f.calls[1].goal,/123/);
 const next={...ci,pipelineId:124,sha:'b'.repeat(40)};f.complete(1,handoff([],next));await f.tick();assert.equal(f.calls.length,2);
 await emit(f.root,{name:'gitlab.event',eventId:'repair-pass',data:pipeline(next,'success')});await f.tick();assert.match(f.calls[2].goal,/Complete review/);
 f.complete(2);await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.state,'completed');assert.equal(w.steps.length,3);
});
test('pipeline structured webhook summary retains full identity, job IDs and statuses',()=>{
 const x=summarize('pipeline',{project:{path_with_namespace:ci.project},object_attributes:{id:ci.pipelineId,sha:ci.sha,status:'success',ref:'main'},builds:[{id:77,name:'test',status:'success',stage:'test'}]});
 assert.equal(x.pipelineId,123);assert.equal(x.sha,ci.sha);assert.equal(x.jobs[0].id,77);
 assert.equal(pipelineEvidence([{eventId:'x',data:{kind:'pipeline',...x}},{eventId:'y',data:pipeline(ci,'failed')}],ci,{requiredJobs:[]}).state,'conflict');
});
test('managed native continuation is scope-bound, one-shot, and never uses raw external session IDs',async t=>{
 const f=await fixture(t),exe=join(f.root,'claude.exe');await writeFile(exe,'fixture');
 const profile={id:'a',runtime:'claude',executable:exe,model:'fixture',allowFull:false};
 const jobId='00000000-0000-0000-0000-000000000001',next='00000000-0000-0000-0000-000000000002',sessionId='00000000-0000-0000-0000-000000000003';
 assert.equal(await recordSession(f.root,{owner:'local',jobId,profile,cwd:f.root,project:'alpha',sessionId}),true);
 await assert.rejects(claimSession(f.root,{owner:'other',from:jobId,profile,cwd:f.root,project:'alpha',jobId:next}));
 await assert.rejects(claimSession(f.root,{owner:'local',from:jobId,profile,cwd:f.root,project:'beta',jobId:next}),/scope changed/);
 assert.equal(await claimSession(f.root,{owner:'local',from:jobId,profile,cwd:f.root,project:'alpha',jobId:next}),sessionId);
 await assert.rejects(claimSession(f.root,{owner:'local',from:jobId,profile,cwd:f.root,project:'alpha',jobId:next}));
 const cmd=await profileCommand(profile,{cwd:f.root,resumeSession:sessionId});assert.ok(cmd.args.includes('--resume'));assert.ok(cmd.args.includes('--strict-mcp-config'));
 assert.equal(parseAgentOutput('claude-json',JSON.stringify({result:'OK',session_id:sessionId})).sessionId,sessionId);
 const codex=join(f.root,'codex.exe');await writeFile(codex,'fixture');
 const cc=await profileCommand({...profile,runtime:'codex',executable:codex},{cwd:f.root,resumeSession:sessionId});assert.deepEqual(cc.args.slice(0,2),['exec','resume']);assert.ok(cc.args.includes('sandbox_mode="read-only"'));assert.ok(cc.args.includes('approval_policy="never"'));
 assert.equal(parseAgentOutput('codex-jsonl',[{type:'thread.started',thread_id:sessionId},{type:'item.completed',item:{type:'agent_message',text:'OK'}},{type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}].map(x=>JSON.stringify(x)).join('\n')).sessionId,sessionId);
});
test('fleet continuation pins to original completed target and preserves reference across wire',async t=>{
 const f=await fixture(t),exe=join(f.root,'claude.exe');await writeFile(exe,'fixture');
 await saveFleet(f.root,{...await loadFleet(f.root),profiles:[{id:'a',runtime:'claude',enabled:true,executable:exe},{id:'b',runtime:'claude',enabled:true,executable:exe}]});
 const self=await selfName(f.root),first={goal:'Initial task',acceptance:'Evidence',kind:'research',target:self+'/a',confirm:true,idempotencyKey:'first-task-dynamic-001'};
 const job=await dispatchFleetJob(f.root,first,{execute:async()=>({state:'completed',answer:'Done',runtime:'claude',resumeAvailable:true})});
 for(let i=0;i<50&&(await fleetJob(f.root,job.id)).state!=='completed';i++)await new Promise(r=>setTimeout(r,20));
 const req={goal:'Follow-up',acceptance:'Evidence',kind:'research',resumeFrom:job.id};
 const p=await previewFleetJob(f.root,req,{localOnly:true});assert.equal(p.decision.chosen.address,self+'/a');
 await assert.rejects(previewFleetJob(f.root,{...req,target:self+'/b'},{localOnly:true}),/matching managed session/);
 const wire=validateFleetMeta({kind:'chat',targetAgent:'a',task:{id:'00000000-0000-0000-0000-000000000005',kind:'research',acceptance:'Evidence',depth:1,resumeFrom:job.id}});
 assert.equal(wire.task.resumeFrom,job.id);
});

test('targeted owner chat groups messages into one turn, persists ids, and resumes the next group',async t=>{
 const f=await fixture(t),exe=join(f.root,'claude.exe');await writeFile(exe,'fixture');
 const {addPeer,receive}=await import('../../peers.mjs'),{tickConsumption}=await import('../../agent-responder.mjs');
 const {tickChat,chatView}=await import('../../fleet-chat.mjs');
 const p=await addPeer(f.root,{name:'owner',url:'http://127.0.0.1:12345',own:true});
 await saveFleet(f.root,{...await loadFleet(f.root),profiles:[{id:'reader',runtime:'claude',enabled:true,executable:exe,chatMode:'resume'}]});
 const deliver=async (n:number,callback=true)=>{
  let message:any;const body={kind:'chat',body:'Update '+n,targetAgent:'reader',fromAgent:'sender',messageId:n.toString(16).padStart(32,'0')};
  assert.equal(await receive(f.root,'Bearer '+p.inbound,body,m=>{message=m},{fleet:true}),200);
  if(callback)await Promise.all(await tickConsumption(f.root));
  return message;
 };
 await deliver(1);await deliver(2);await deliver(3,false);
 await Promise.all(await tickConsumption(f.root)); // Durable pending work survives the missed callback.
 await deliver(1); // transport replay
 const calls:any[]=[],sent:any[]=[];
 const hooks={now:Date.now()+6000,responder:{enabled:true,maxHops:6},execute:async(_r:string,_a:string,opts:any)=>{calls.push(opts);return {state:'completed',answer:'Combined result',resumeAvailable:true}},send:async(_r:string,opts:any)=>{sent.push(opts);return {delivered:true}}};
 const first=await tickChat(f.root,hooks);assert.ok(first);assert.equal(calls.length,1);assert.equal(sent.length,1);
 assert.match(calls[0].prompt,/Update 1/);assert.match(calls[0].prompt,/Update 2/);assert.match(calls[0].prompt,/Update 3/);
 assert.equal(chatView(f.root).batches[0].count,3);assert.equal(chatView(f.root).queued,0);
 assert.equal(sent[0].to,'owner/sender');assert.equal(sent[0].hop,1);
 await tickChat(f.root,hooks);assert.equal(calls.length,1);
 await deliver(4);const second=await tickChat(f.root,{...hooks,now:Date.now()+10000});
 assert.ok(second);assert.equal(calls.length,2);assert.equal(calls[1].resumeFrom,first);assert.equal(calls[0].sessionOwner,calls[1].sessionOwner);
});
test('uncertain chat reply never replays and resume mode holds future messages',async t=>{
 const f=await fixture(t),exe=join(f.root,'claude.exe');await writeFile(exe,'fixture');
 const {addPeer,receive}=await import('../../peers.mjs'),{tickChat,chatView}=await import('../../fleet-chat.mjs');
 const {tickConsumption}=await import('../../agent-responder.mjs');
 const p=await addPeer(f.root,{name:'owner',url:'http://127.0.0.1:12345',own:true});
 await saveFleet(f.root,{...await loadFleet(f.root),profiles:[{id:'reader',runtime:'claude',enabled:true,executable:exe,chatMode:'resume'}]});
 const deliver=async (n:number)=>{
  assert.equal(await receive(f.root,'Bearer '+p.inbound,{kind:'chat',body:'Update '+n,targetAgent:'reader',messageId:n.toString(16).padStart(32,'0')},undefined,{fleet:true}),200);
  await Promise.all(await tickConsumption(f.root));
 };
 await deliver(1);let turns=0,sends=0;
 const hooks={now:Date.now()+6000,responder:{enabled:true},execute:async()=>{turns++;return {state:'completed',answer:'Reply',resumeAvailable:true}},send:async()=>{sends++;throw Error('receipt unknown')}};
 await tickChat(f.root,hooks);assert.equal(chatView(f.root).batches[0].state,'uncertain');
 await deliver(2);await tickChat(f.root,{...hooks,now:Date.now()+10000});
 assert.equal(turns,1);assert.equal(sends,1);assert.equal(chatView(f.root).queued,1);
});

test('Full CI gate requires the observed clean workspace commit; lineage survives child dispatch',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('build',{full:true,resources:['repo:fixture'],ci:{project:ci.project}}),step('review',{dependsOn:['build']})]));
 await f.tick();w=await getWorkflow(f.root,w.id);w=await controlWorkflow(f.root,w.id,{action:'approve',step:'build',revision:w.revision,evidence:'Approved fixture',confirm:true});
 await f.tick();assert.equal(f.calls[0].lineage.workflowId,w.id);assert.equal(f.calls[0].lineage.stepId,'build');
 f.complete(0,handoff([],ci));const job=f.jobs.get(fleetJobId(f.calls[0].idempotencyKey));job.result.workspaceEvidence={recordId:'00000000-0000-0000-0000-000000000001',head:'b'.repeat(40),dirty:false};
 await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.steps[0].state,'failed');assert.match(w.steps[0].note,/workspace HEAD/);assert.equal(w.steps[1].state,'skipped');
 const lineage={workflowId:w.id,stepId:'child',parentStep:'build',parentJobId:job.id,generation:1};
 const wire=validateFleetMeta({kind:'chat',targetAgent:'a',task:{id:'00000000-0000-0000-0000-000000000005',kind:'research',acceptance:'Evidence',depth:1,lineage}});
 assert.deepEqual(wire.task.lineage,lineage);
});
