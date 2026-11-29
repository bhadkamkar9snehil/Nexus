import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadFleet,saveFleet,acquireFleetRun,hostCapacity,publicFleet,routeFleet} from '../../fleet.mjs';
import {resourcePolicy,resourceRequest,resourceReasons,hostBudget} from '../../fleet-resources.mjs';
import {replayPolicy,changePolicy,policyReport} from '../../fleet-policy-replay.mjs';
import {fleetTiming} from '../../fleet-timing.mjs';
import {submitWorkflow,tickWorkflows,getWorkflow,controlWorkflow} from '../../fleet-workflows.mjs';
import {fleetJobId,dispatchFleetJob,fleetJob} from '../../fleet-jobs.mjs';

async function fixture(t:any){const root=await mkdtemp(join(tmpdir(),'nexus-local-routing-'));t.after(()=>rm(root,{recursive:true,force:true}));const exe=join(root,'claude.exe');await writeFile(exe,'fixture');return {root,exe}}
test('resource admission checks exact GPU index, RAM, CPU and exclusive reservations',()=>{
 const p=resourcePolicy({maxConcurrent:2,maxCpuPercent:80,minFreeRamMiB:1000});
 const req=resourceRequest({ramMiB:1024,gpuMiB:2000,gpuIndex:1,exclusive:['desktop']});
 const observed={cpuPercent:20,freeRamMiB:8000,gpus:[{index:0,freeMiB:8000},{index:1,freeMiB:3000}]};
 assert.deepEqual(resourceReasons(p,req,observed,[]),[]);
 const reasons=resourceReasons(p,req,{...observed,cpuPercent:95},[{...req,ramMiB:7000,gpuMiB:1500}]);
 for(const reason of ['CPU','RAM','GPU','exclusive'])assert.ok(reasons.some(x=>x.includes(reason)));
 assert.ok(resourceReasons(p,req,{...observed,gpus:[]},[]).some(x=>x.includes('GPU')));
});
test('actual fleet admission enforces per-device cap and releases it after execution',async t=>{
 const {root,exe}=await fixture(t);
 const c=await saveFleet(root,{...await loadFleet(root),resources:{maxConcurrent:1},profiles:['a','b'].map(id=>({id,runtime:'claude',executable:exe,enabled:true}))});
 const attempts=await Promise.allSettled(c.profiles.map(p=>acquireFleetRun(root,p,{promptChars:12})));
 assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
 const a=attempts.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<any>;
 assert.equal((await hostCapacity(root)).reservations.length,1);
 await a.value.finish('completed',{status:'reported',inputTokens:10,outputTokens:2});
 assert.equal((await hostCapacity(root)).reservations.length,0);
 const b=await acquireFleetRun(root,c.profiles[1],{promptChars:12});await b.finish('completed',{status:'reported',inputTokens:1,outputTokens:2});
});
test('host budget preserves unknown usage and resets after rolling window',()=>{
 const now=Date.now(),p=resourcePolicy({maxTurnsPerHour:1,maxTokensPerHour:100});
 const rows=[{id:'a',state:'started',at:now-100},{id:'a',state:'failed',at:now,usage:{status:'unknown'}}];
 const v=hostBudget(p,rows,12,now);assert.equal(v.turns,1);assert.equal(v.unknownUsage,1);assert.equal(v.providerCost,'unknown');assert.equal(v.reasons.length,2);
 assert.equal(hostBudget(p,rows,12,now+3601000).reasons.length,0);
});
const candidate=(address:string,priority:number,medianDurationMs:number)=>({address,peer:'pc',runtime:'claude',model:'fixture',enabled:true,available:true,adapter:'supported',capabilities:['research'],priority,medianDurationMs,medianTokens:100,maxDurationMs:10000,maxPromptChars:1000,maxTurnsPerHour:10,recentTurns:0,quota:{status:'unknown'}});
test('replay uses observed overlap, refuses sparse recommendations, and supports policy promotion and rollback',async t=>{
 const {root}=await fixture(t),now=Date.now(),cs=[candidate('pc/a',80,2000),candidate('pc/b',50,1000)];
 const workflows=[{id:'example',steps:Array.from({length:10},(_,i)=>({id:'s'+i,kind:'research',targetUsed:i<5?'pc/a':'pc/b',state:i<5?'rejected':'accepted',reviewEvidence:'independent test',result:{runtime:'claude',model:'fixture'},routeEvidence:{request:{kind:'research',strategy:'priority',promptChars:30,observedAt:now},candidates:cs}}))}];
 const base={rules:[]};assert.equal(replayPolicy(workflows,base).groups[0].recommendation,'fastest');
 assert.equal(replayPolicy([{...workflows[0],steps:workflows[0].steps.slice(0,3)}],base).groups[0].recommendation,null);
 // Exercise the persisted policy revision path with the same reviewed ledger shape.
 const dir=join(root,'secrets');const {mkdir}=await import('node:fs/promises');await mkdir(dir,{recursive:true});
 await writeFile(join(dir,'fleet-workflows.json'),JSON.stringify({schema:1,workflows:workflows.map(w=>({...w,createdAt:now,updatedAt:now,revision:1,deadline:new Date(now+10000).toISOString()}))}));
 const r=await policyReport(root);assert.equal(r.groups[0].recommendation,'fastest');
 const saved=await changePolicy(root,{action:'promote',kind:'research',strategy:'fastest',revision:r.revision,evidenceHash:r.evidenceHash,confirm:true});
 assert.equal(saved.policy.rules[0].strategy,'fastest');
 await assert.rejects(changePolicy(root,{action:'rollback',revision:r.revision,confirm:true}),/revision changed/);
 const rolled=await changePolicy(root,{action:'rollback',revision:saved.revision,confirm:true});assert.deepEqual(rolled.policy.rules,[]);
});
test('fleet timing exposes durable deadline and measured execution duration only in assigned scope',async t=>{
 const {root,exe}=await fixture(t);
 await saveFleet(root,{...await loadFleet(root),profiles:[{id:'a',runtime:'claude',enabled:true,executable:exe}]});
 const deadline=new Date(Date.now()+60000).toISOString();
 const j=await dispatchFleetJob(root,{goal:'Fixture',acceptance:'Observed result',kind:'research',deadline,project:'alpha',idempotencyKey:'time-test-fleet-0001',confirm:true},{execute:async()=>({state:'completed',answer:'Done',runtime:'claude',executionMs:12})});
 for(let i=0;i<60&&(await fleetJob(root,j.id)).state!=='completed';i++)await new Promise(r=>setTimeout(r,20));
 const v=await fleetTiming(root,{jobId:j.id,agent:'a',project:'alpha'});
 assert.equal(v.remaining.status,'known');assert.equal(v.execution_ms,12);assert.equal(v.quota_reset.status,'unknown');
 await assert.rejects(fleetTiming(root,{jobId:j.id,agent:'a',project:'other'}),/not found/);
 const w=await submitWorkflow(root,{title:'Timing',project:'alpha',deadline,steps:[{id:'a',goal:'Fixture',acceptance:'Evidence'}],confirm:true,idempotencyKey:'timing-workflow-0001'});
 const wm=await fleetTiming(root,{workflowId:w.id,stepId:'a',agent:'a',project:'alpha'});assert.equal(wm.elapsed_ms,null);assert.equal(wm.remaining.status,'known');
});
