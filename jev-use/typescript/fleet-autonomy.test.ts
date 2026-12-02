import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mentionNames,resolveMention} from '../../fleet-mentions.mjs';
import {loadFleet,saveFleet,publicFleet,routeFleet,hostCapabilities} from '../../fleet.mjs';
import {profileCommand,parseAgentOutput} from '../../fleet-adapters.mjs';
import {addPeer,setPeer,receive,readMailbox} from '../../peers.mjs';
import {cronMatch,configureTriggers,tickTriggers,triggerView} from '../../fleet-triggers.mjs';
import {emit,readEvents} from '../../events.mjs';
import {summarize} from '../../webhook.mjs';
import {fleetJobId} from '../../fleet-jobs.mjs';

async function temp(t:any){const root=await mkdtemp(join(tmpdir(),'nexus-autonomy-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
test('mention parsing ignores email, paths, escaped mentions and code, resolves a stable alias',()=>{
 const codeFence=String.fromCharCode(96).repeat(3);
 assert.deepEqual(mentionNames('a@b.com pkg/@scope C:/@path \\@escaped '+String.fromCharCode(96)+'@inline'+String.fromCharCode(96)+'\n'+codeFence+'js\n@hidden\n'+codeFence+'\n@Reviewer. and @reviewer'),['reviewer']);
 const profiles=[{id:'reviewer',aliases:['old-review'],enabled:true},{id:'writer',enabled:true},{id:'off',enabled:false}];
 assert.deepEqual(resolveMention('@old-review',profiles),{status:'resolved',agent:'reviewer'});
 assert.equal(resolveMention('@reviewer @writer',profiles).status,'ambiguous');
 assert.equal(resolveMention('@missing',profiles).status,'unresolved');
 assert.equal(resolveMention('@off',profiles).status,'disabled');
});
test('new native adapters require explicit local grants and return structured terminal output',async t=>{
 const root=await temp(t);const agy=join(root,'agy.exe'),hermes=join(root,'hermes.exe');await writeFile(agy,'fixture');await writeFile(hermes,'fixture');
 const saved=await saveFleet(root,{...await loadFleet(root),profiles:[
 {id:'agy',runtime:'antigravity',model:'gemini-fixture',effort:'high',enabled:true,allowFull:true,workspace:root,adapterOptIn:true,executable:agy},
 {id:'hermes',runtime:'hermes',model:'fixture-model',provider:'custom-local',enabled:true,allowFull:true,workspace:root,adapterOptIn:true,executable:hermes}
 ]});
 const [a,h]=saved.profiles;
 const ac=await profileCommand(a,{full:true});assert.equal(ac.format,'agy-jsonl');assert.ok(ac.args.includes('--dangerously-skip-permissions'));assert.ok(!ac.args.includes('--mode'));
 await assert.rejects(profileCommand(a),/explicit Full/);
 await assert.rejects(profileCommand(h,{full:true}),/query file/);
 const hc=await profileCommand(h,{full:true,promptFile:join(root,'query.txt')});assert.ok(hc.args.includes('--query-file'));assert.ok(hc.args.includes('custom-local'));assert.ok(!hc.args.includes('--yolo'));
 assert.equal(parseAgentOutput('agy-jsonl',JSON.stringify({event:'result',result:{status:'SUCCESS',response:'OK',usage:{input_tokens:12,output_tokens:3}}})).out,'OK');
 assert.equal(parseAgentOutput('agy-jsonl',JSON.stringify({event:'result',result:{status:'ERROR',error:'429'}})).failure,'quota');
 assert.ok(parseAgentOutput('agy-jsonl',JSON.stringify({event:'step_update',step_update:{text_delta:'partial'}})).error);
 assert.equal(parseAgentOutput('hermes-text','OK').usage.status,'unknown');
 assert.equal(hostCapabilities('hermes').resume,false);
 const inv=(await publicFleet(root)).map(p=>({...p,address:'pc/'+p.id}));
 assert.equal(routeFleet(inv,{kind:'research'}).chosen,null);
 assert.equal(routeFleet(inv,{kind:'research',full:true,target:'pc/agy'}).chosen.address,'pc/agy');
 assert.equal(routeFleet(inv,{kind:'research',full:true,target:'pc/hermes'}).chosen.address,'pc/hermes');
 await assert.rejects(saveFleet(root,{...saved,profiles:[{...a,aliases:['hermes']},h]}),/Duplicate agent ID or alias/);
});
test('cron uses local timezone, ranges, steps and explicit weekday',()=>{
 const at=Date.parse('2026-11-28T03:30:00Z'); // Saturday 09:00 IST
 assert.equal(cronMatch('0 9 * * 6','Asia/Kolkata',at),'2026-11-28-09-00');
 assert.equal(cronMatch('0 9 * * 1-5','Asia/Kolkata',at),null);
 assert.equal(cronMatch('*/15 9 * * *','Asia/Kolkata',at+15*60000),'2026-11-28-09-15');
 assert.throws(()=>cronMatch('60 9 * * *','Asia/Kolkata',at),/bounds/);
});
const rule=(id:string,type='schedule',mode='active')=>({id,type,mode,target:'pc/agent',kind:'research',goal:'Return test evidence',acceptance:'Return OK',full:false,maxPerDay:2,deadlineMinutes:30,cron:'0 9 * * *',timezone:'Asia/Kolkata',gitlabProject:'ssm/fixture',label:'nexus:auto'});
test('issue factory consumes only new matching open events and schedule creates one durable job per occurrence',async t=>{
 const root=await temp(t),now=Date.parse('2026-11-28T03:30:00Z');
 const issue=(iid:number,project='ssm/fixture',labels=['nexus:auto'],action='open')=>({kind:'issue',project,iid,title:'fixture',action,labels});
 await emit(root,{name:'gitlab.event',eventId:'old',data:issue(1)});
 await configureTriggers(root,{revision:0,rules:[rule('issue','gitlab-issue'),rule('schedule'),rule('shadow','gitlab-issue','shadow')]});
 await emit(root,{name:'gitlab.event',eventId:'wrong-project',data:issue(2,'ssm/wrong')});
 await emit(root,{name:'gitlab.event',eventId:'wrong-label',data:issue(3,'ssm/fixture',['other'])});
 await emit(root,{name:'gitlab.event',eventId:'update',data:issue(4,'ssm/fixture',['nexus:auto'],'update')});
 await emit(root,{name:'gitlab.event',eventId:'new',data:issue(5)});
 await emit(root,{name:'gitlab.event',eventId:'duplicate',data:issue(5)});
 const jobs=new Map(),requests:any[]=[];
 const hooks={now,preview:async()=>({decision:{chosen:{address:'pc/agent'}}}),lookup:async(_r:string,id:string)=>jobs.get(id)??null,dispatch:async(_r:string,q:any)=>{requests.push(q);const job={id:fleetJobId(q.idempotencyKey),state:'completed'};jobs.set(job.id,job);return job}};
 for(let i=0;i<4;i++)await tickTriggers(root,hooks);
 const v=await triggerView(root);
 assert.equal(v.runs.length,3);assert.equal(requests.length,2);assert.ok(requests.some(q=>q.goal.includes('ssm/fixture #5')));
 assert.equal(v.runs.filter(r=>r.state==='shadow').length,1);assert.equal(v.runs.filter(r=>r.state==='completed').length,2);
 assert.equal((await readEvents(root,{name:'schedule.fired',afterSeq:0})).rows.length,1);
 const summary=summarize('issue',{project:{path_with_namespace:'ssm/fixture'},object_attributes:{iid:5,action:'open',title:'test'},labels:[{title:'nexus:auto'}]});
 assert.equal(summary.iid,5);assert.deepEqual(summary.labels,['nexus:auto']);
});
test('queued trigger waits for eligibility and disabled rule prevents new dispatch',async t=>{
 const root=await temp(t),now=Date.parse('2026-11-28T03:30:00Z');
 const saved=await configureTriggers(root,{revision:0,rules:[rule('schedule')]});
 let count=0;const hooks={now,lookup:async()=>null,preview:async()=>({decision:{chosen:null}}),dispatch:async()=>{count++;throw Error('unexpected')}};
 await tickTriggers(root,hooks);assert.equal((await triggerView(root)).runs[0].state,'queued');
 await configureTriggers(root,{revision:saved.revision,rules:[rule('schedule','schedule','disabled')]});
 await tickTriggers(root,hooks);assert.equal((await triggerView(root)).runs[0].state,'blocked');assert.equal(count,0);
});


test('owner-peer mentions persist exactly one resolved target; non-owner text cannot address a fleet profile',async t=>{
 const root=await temp(t),exe=join(root,'claude.exe');await writeFile(exe,'fixture');
 await saveFleet(root,{...await loadFleet(root),profiles:[{id:'reviewer',aliases:['old-review'],enabled:true,runtime:'claude',executable:exe}]});
 const own=await addPeer(root,{name:'owner-pc',url:'http://127.0.0.1:12347',own:true});
 const guest=await addPeer(root,{name:'guest-pc',url:'http://127.0.0.1:12348',own:false});
 let count=0,message:any;
 const handle=(m:any)=>{count++;message=m};
 const payload={kind:'chat',body:'@old-review please check',messageId:'a'.repeat(32)};
 assert.equal(await receive(root,'Bearer '+own.inbound,payload,handle),200);assert.equal(message.targetAgent,'reviewer');assert.equal(message.mentionedAgent,'reviewer');
 assert.equal(await receive(root,'Bearer '+own.inbound,payload,handle),200);assert.equal(count,1);
 assert.equal(await receive(root,'Bearer '+own.inbound,{kind:'chat',body:'@unknown'},handle),200);assert.equal(message.mentionStatus,'unresolved');assert.equal(message.targetAgent,undefined);
 assert.equal(await receive(root,'Bearer '+guest.inbound,{kind:'chat',body:'@reviewer'},handle),200);assert.equal(message.targetAgent,undefined);
 const rows=await readMailbox(root,{box:'in',limit:10});assert.ok(rows.some((m:any)=>m.mentionedAgent==='reviewer'));
});
test('authenticated GitLab HTTP issue event wakes configured factory without real GitLab writes',async t=>{
 const root=await temp(t);const {startWebhook,webhookSecret}=await import('../../webhook.mjs');
 await configureTriggers(root,{revision:0,rules:[rule('http-factory','gitlab-issue')]});
 const secret=await webhookSecret(root),server=await startWebhook(root,{port:0,host:'127.0.0.1'});
 t.after(()=>new Promise<void>(r=>server.close(()=>r())));
 if(!server.listening)await new Promise<void>(r=>server.once('listening',r));
 const url='http://127.0.0.1:'+(server.address() as any).port+'/gitlab-webhook';
 const body=JSON.stringify({object_kind:'issue',project:{path_with_namespace:'ssm/fixture'},object_attributes:{iid:11,action:'open',title:'Synthetic issue'},labels:[{title:'nexus:auto'}]});
 const send=(token:string)=>fetch(url,{method:'POST',headers:{'x-gitlab-token':token,'x-gitlab-event-uuid':'fixture-event-11','content-type':'application/json'},body});
 assert.equal((await send('wrong')).status,401);
 assert.equal((await send(secret)).status,200);assert.equal((await send(secret)).status,200);
 assert.equal((await readEvents(root,{name:'gitlab.event',afterSeq:0})).rows.length,1);
 await tickTriggers(root,{preview:async()=>({decision:{chosen:null}}),lookup:async()=>null});
 const v=await triggerView(root);assert.equal(v.runs.length,1);assert.equal(v.runs[0].event.iid,11);assert.equal(v.runs[0].state,'queued');
});
