import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateWorkflow,resourceKey,overlaps,submitWorkflow,getWorkflow,controlWorkflow,tickWorkflows} from '../../fleet-workflows.mjs';
import {fleetJobId} from '../../fleet-jobs.mjs';

const step=(id:string,extra:any={})=>({id,goal:'Complete '+id,acceptance:'Return evidence for '+id,kind:'research',...extra});
const spec=(steps:any[],extra:any={})=>({title:'Fixture',deadline:new Date(Date.now()+600000).toISOString(),steps,confirm:true,idempotencyKey:'test-workflow-key-0001',...extra});
async function fixture(t:any){
 const root=await mkdtemp(join(tmpdir(),'nexus-workflow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const jobs=new Map<string,any>();const calls:any[]=[];
 const hooks={preview:async (_:any,req:any)=>({decision:{chosen:{address:req.target||'desktop/research'},estimatedInputTokens:20}}),dispatch:async (_:any,req:any)=>{calls.push(req);const id=fleetJobId(req.idempotencyKey);const j={id,target:req.target,state:'dispatched'};jobs.set(id,j);return j;},lookup:async (_:any,id:string)=>jobs.get(id)||null};
 const tick=()=>tickWorkflows(root,hooks);
 const complete=(n:number,usage:any={status:'reported',inputTokens:20,outputTokens:10})=>{const id=fleetJobId(calls[n].idempotencyKey);jobs.set(id,{...jobs.get(id),state:'completed',result:{answer:'Evidence '+n,runtime:'codex',usage}});};
 return {root,jobs,calls,hooks,tick,complete};
}
test('validates topological order, cycles, missing edges, duplicate IDs, deadline and Full resource gate',()=>{
 assert.deepEqual(validateWorkflow(spec([step('c',{dependsOn:['a','b']}),step('b'),step('a')])).order,['a','b','c']);
 assert.throws(()=>validateWorkflow(spec([step('a',{dependsOn:['b']}),step('b',{dependsOn:['a']})])),/Circular/);
 assert.throws(()=>validateWorkflow(spec([step('a',{dependsOn:['missing']})])),/Unknown dependency/);
 assert.throws(()=>validateWorkflow(spec([step('a'),step('a')])),/Duplicate/);
 assert.throws(()=>validateWorkflow(spec([step('a',{full:true})])),/resource/);
 assert.throws(()=>validateWorkflow(spec([step('a')],{deadline:'2020-01-01T00:00:00Z'})),/Deadline/);
 assert.throws(()=>validateWorkflow(spec([step('a')]),{depth:3}),/depth/);
});
test('Windows path claims are case insensitive with component boundaries',()=>{
 const a=resourceKey('path:C:\\Repo'),b=resourceKey('path:c:/repo/src');
 assert.equal(overlaps(a,b),true);assert.equal(overlaps(a,resourceKey('path:C:\\Repo2')),false);
 assert.throws(()=>resourceKey('path:C:\\repo\\..\\other'),/normalized/);
 assert.equal(overlaps(resourceKey('db:TEST'),resourceKey('db:test')),true);
});
test('parallel independent steps, dependency gating, evidence handoff and idempotent submission',async t=>{
 const f=await fixture(t);const raw=spec([step('a'),step('b'),step('c',{dependsOn:['a','b']})]);
 const w=await submitWorkflow(f.root,raw);assert.equal((await submitWorkflow(f.root,raw)).id,w.id);
 await assert.rejects(submitWorkflow(f.root,{...raw,title:'Different'}),/different workflow/);
 await f.tick();await f.tick();await f.tick();assert.equal(f.calls.length,2);
 f.complete(0);await f.tick();assert.equal(f.calls.length,2);
 f.complete(1);await f.tick();assert.equal(f.calls.length,3);assert.match(f.calls[2].goal,/Evidence 0/);assert.match(f.calls[2].goal,/Evidence 1/);
 f.complete(2);await f.tick();const r=await getWorkflow(f.root,w.id);assert.equal(r.state,'completed');assert.equal(r.usage.reported,90);
});
test('Full requires local approval and independent result review before dependents',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('a',{full:true,resources:['repo:test']}),step('b',{dependsOn:['a']})]));
 await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.steps[0].state,'approval');assert.equal(f.calls.length,0);
 await assert.rejects(controlWorkflow(f.root,w.id,{action:'approve',step:'a',revision:w.revision-1,evidence:'approved',confirm:true}),/changed/);
 await controlWorkflow(f.root,w.id,{action:'approve',step:'a',revision:w.revision,evidence:'Verified scope',confirm:true});
 await f.tick();assert.equal(f.calls[0].full,true);f.complete(0);await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.steps[0].state,'review');assert.equal(f.calls.length,1);
 await controlWorkflow(f.root,w.id,{action:'accept',step:'a',revision:w.revision,evidence:'Verified diff and tests',confirm:true});
 await f.tick();assert.equal(f.calls.length,2);
});
test('confirmed initial Full steps can run without a second approval or result review',async t=>{
 const f=await fixture(t);
 const w=await submitWorkflow(f.root,spec([step('a',{full:true,review:false,resources:['repo:test']}),step('b',{dependsOn:['a']})],{preapproveFull:true}));
 await f.tick();assert.equal(f.calls[0].full,true);
 f.complete(0);await f.tick();
 assert.equal((await getWorkflow(f.root,w.id)).steps[0].state,'accepted');
 assert.equal(f.calls.length,2);
});
test('resource claims serialize conflicting workflows, while unrelated work proceeds',async t=>{
 const f=await fixture(t);
 const a=await submitWorkflow(f.root,spec([step('a',{resources:['path:C:\\Repo']})]));
 const b=await submitWorkflow(f.root,spec([step('b',{resources:['path:c:\\repo\\src']}),step('c',{resources:['db:test']})],{idempotencyKey:'test-workflow-key-0002'}));
 await f.tick();await f.tick();assert.equal(f.calls.length,2);assert.match(f.calls[1].goal,/Complete c/);
 let v=await getWorkflow(f.root,b.id);assert.equal(v.steps[0].state,'waiting');
 f.complete(0);await f.tick();assert.equal(f.calls.length,3);assert.match(f.calls[2].goal,/Complete b/);
 assert.equal((await getWorkflow(f.root,a.id)).state,'completed');
});
test('uncertain execution holds reservation and never replays, then cancellation skips dependent work',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('a',{resources:['db:test']}),step('b',{dependsOn:['a']})]));
 await f.tick();const id=fleetJobId(f.calls[0].idempotencyKey);f.jobs.set(id,{...f.jobs.get(id),state:'delivery_unknown'});
 await f.tick();await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.steps[0].state,'uncertain');assert.equal(f.calls.length,1);
 await controlWorkflow(f.root,w.id,{action:'cancel',revision:w.revision,confirm:true});w=await getWorkflow(f.root,w.id);assert.equal(w.steps[1].state,'cancelled');
 await controlWorkflow(f.root,w.id,{action:'resolve',step:'a',revision:w.revision,evidence:'Verified no process remains',confirm:true});assert.equal((await getWorkflow(f.root,w.id)).state,'cancelled');
});
test('reported budget serializes execution and unknown usage blocks subsequent dispatch',async t=>{
 const f=await fixture(t);const w=await submitWorkflow(f.root,spec([step('a'),step('b')],{maxTokens:100}));
 await f.tick();await f.tick();assert.equal(f.calls.length,1);f.complete(0,{status:'unknown'});await f.tick();
 const v=await getWorkflow(f.root,w.id);assert.equal(v.steps[1].state,'skipped');assert.equal(v.usage.unknown,1);
});
test('failed dispatch checkpoint persists and is not automatically replayed',async t=>{
 const f=await fixture(t);const w=await submitWorkflow(f.root,spec([step('a')]));
 let attempts=0;const hooks={...f.hooks,dispatch:async()=>{attempts++;throw new Error('connection lost')}};
 await tickWorkflows(f.root,hooks);await tickWorkflows(f.root,hooks);
 assert.equal(attempts,1);assert.equal((await getWorkflow(f.root,w.id)).steps[0].state,'uncertain');
});

test('pause and resume preserve running assignments and prevent new dispatches',async t=>{
 const f=await fixture(t);let w=await submitWorkflow(f.root,spec([step('a'),step('b')]));
 await f.tick();w=await getWorkflow(f.root,w.id);
 await controlWorkflow(f.root,w.id,{action:'pause',revision:w.revision,confirm:true});
 f.complete(0);await f.tick();w=await getWorkflow(f.root,w.id);assert.equal(w.state,'paused');assert.equal(f.calls.length,1);
 await controlWorkflow(f.root,w.id,{action:'resume',revision:w.revision,confirm:true});
 await f.tick();assert.equal(f.calls.length,2);
});
test('unavailable early workflow does not starve another eligible workflow',async t=>{
 const f=await fixture(t);
 await submitWorkflow(f.root,spec([step('a')],{idempotencyKey:'test-workflow-fair-0001'}));
 await submitWorkflow(f.root,spec([step('b')],{idempotencyKey:'test-workflow-fair-0002'}));
 const hooks={...f.hooks,preview:async (_:any,r:any)=>r.goal.startsWith('Complete a')?{decision:{chosen:null,estimatedInputTokens:20}}:f.hooks.preview(_,r)};
 await tickWorkflows(f.root,hooks);assert.equal(f.calls.length,0);
 await tickWorkflows(f.root,hooks);assert.equal(f.calls.length,1);assert.match(f.calls[0].goal,/Complete b/);
});
