import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {roles,compileTeam,roleRequirements} from '../../fleet-roles.mjs';
import {configureProject,appendKnowledge,searchKnowledge,buildContext,exportKnowledge} from '../../fleet-knowledge.mjs';
import {semanticRoute} from '../../fleet-intelligence.mjs';
import {loadFleet,saveFleet,publicFleet,routeFleet} from '../../fleet.mjs';
import {previewFleetJob,dispatchFleetJob,fleetJob,taskPrompt} from '../../fleet-jobs.mjs';
import {validateFleetMeta,cleanRemoteProfiles} from '../../fleet-wire.mjs';
import {validateWorkflow} from '../../fleet-workflows.mjs';
import {selfName} from '../../peers.mjs';

async function fixture(t:any){const root=await mkdtemp(join(tmpdir(),'nexus-intelligence-'));t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));const exe=join(root,'claude.exe');await writeFile(exe,'fixture only');return {root,exe}}
const board=(root:string,id='alpha',sharePeers:string[]=[])=>configureProject(root,{id,revision:0,contextChars:4000,sharePeers});
const record=(project='alpha',kind='decision',state='verified',title='Use SQLite',body='Use SQLite for durable project decisions')=>({project,kind,state,title,body,source:'GitLab issue #71'});
test('team template compiles a provider-independent dependency graph and mandatory role skills',()=>{
 const tasks=Object.fromEntries(['plan','implement','test','review'].map(id=>[id,{goal:'Work '+id,acceptance:'Return evidence'}]));
 const spec=validateWorkflow(compileTeam({template:'delivery',title:'Delivery',deadline:new Date(Date.now()+60000).toISOString(),tasks}));
 assert.deepEqual(spec.order,['plan','implement','test','review']);
 assert.equal(spec.steps[2].role,'tester');assert.deepEqual(spec.steps[2].requiredSkills,['testing']);
 assert.deepEqual(roleRequirements({role:'developer',kind:'implement',requiredSkills:['sql']}),{role:'developer',requiredSkills:['coding','sql']});
 assert.throws(()=>roleRequirements({role:'tester',kind:'chat'}),/does not match/);
});
test('SQLite project journal preserves evidence, contradictions, supersession and scoped search',async t=>{
 const {root}=await fixture(t);board(root);board(root,'beta');
 const old=appendKnowledge(root,record(),{operator:true});
 appendKnowledge(root,record('alpha','decision','proposal','Use PostgreSQL','Consider PostgreSQL instead'));
 const newRecord=appendKnowledge(root,{...record('alpha','decision','verified','Keep SQLite','SQLite was selected'),supersedes:old.id},{operator:true});
 appendKnowledge(root,record('beta','decision','verified','Beta private','Private unrelated context'),{operator:true});
 assert.equal(searchKnowledge(root,{project:'alpha',history:true}).length,3);
 const current=searchKnowledge(root,{project:'alpha'});assert.equal(current.length,2);assert.ok(current.some(r=>r.id===newRecord.id));
 assert.ok(searchKnowledge(root,{project:'alpha',query:'PostgreSQL'}).some(r=>r.state==='proposal'));
 assert.throws(()=>appendKnowledge(root,{...record('beta'),supersedes:old.id},{operator:true}),/belong to this project/);
 assert.throws(()=>appendKnowledge(root,record()),/Only operator/);
 assert.throws(()=>appendKnowledge(root,{...record('alpha','fact','proposal'),body:'password=verySecret123'}),/credentials/);
 assert.ok(!exportKnowledge(root,'alpha').markdown.includes('Beta private'));
});
test('context prioritizes mandatory constraints, stays within budget, and snapshots revisions',async t=>{
 const {root}=await fixture(t);board(root);board(root,'beta');
 const constraint=appendKnowledge(root,record('alpha','constraint','verified','No Docker','Never use Docker'),{operator:true});
 const relevant=appendKnowledge(root,record('alpha','decision','verified','SQLite','Use SQLite for journal'),{operator:true});
 appendKnowledge(root,record('beta','constraint','verified','Beta only','Unrelated secret business context'),{operator:true});
 const pack=buildContext(root,{project:'alpha',goal:'SQLite journal',acceptance:'Record decisions',maxChars:1200});
 assert.ok(pack.recordIds.includes(constraint.id));assert.ok(pack.recordIds.includes(relevant.id));assert.ok(pack.chars<=1200);
 assert.ok(!pack.text.includes('Beta only'));assert.equal(pack.version,buildContext(root,{project:'alpha',goal:'SQLite journal',acceptance:'Record decisions',maxChars:1200}).version);
 configureProject(root,{id:'alpha',revision:1,contextChars:4000,sharePeers:['pc']});
 assert.notEqual(pack.version,buildContext(root,{project:'alpha',goal:'SQLite journal',acceptance:'Record decisions',maxChars:1200}).version);
 appendKnowledge(root,record('alpha','constraint','verified','Large mandatory','x'.repeat(1000)),{operator:true});
 assert.throws(()=>buildContext(root,{project:'alpha',goal:'SQLite',maxChars:500}),/Cannot fit|cannot fit/);
});
test('role and context membership exclude incompatible candidates even when pinned',async t=>{
 const {root,exe}=await fixture(t);board(root);
 await saveFleet(root,{...await loadFleet(root),profiles:[
 {id:'good',runtime:'claude',enabled:true,executable:exe,roles:['tester'],skills:['testing'],projects:['alpha']},
 {id:'wrong-role',runtime:'claude',enabled:true,executable:exe,roles:['developer'],skills:['coding'],projects:['alpha']},
 {id:'wrong-project',runtime:'claude',enabled:true,executable:exe,roles:['tester'],skills:['testing'],projects:['beta']},
 {id:'missing-skill',runtime:'claude',enabled:true,executable:exe,roles:['tester'],skills:[],projects:['alpha']}
 ]});
 const request={goal:'Test the journal',acceptance:'Return evidence',kind:'test',role:'tester',project:'alpha'};
 const preview=await previewFleetJob(root,request,{localOnly:true});
 assert.equal(preview.decision.chosen.address,(await selfName(root))+'/good');
 assert.equal(preview.decision.candidates.filter(c=>c.eligible).length,1);
 assert.equal((await previewFleetJob(root,{...request,target:(await selfName(root))+'/wrong-project'},{localOnly:true})).decision.chosen,null);
 assert.ok(preview.context);
});
test('exact context preview is persisted and passed to the local executor; revision mismatch blocks dispatch',async t=>{
 const {root,exe}=await fixture(t);board(root);
 await saveFleet(root,{...await loadFleet(root),profiles:[{id:'reader',runtime:'claude',enabled:true,executable:exe,projects:['alpha']}]});
 appendKnowledge(root,record('alpha','decision','verified','SQLite','Use SQLite'),{operator:true});
 const request={goal:'Inspect SQLite',acceptance:'Return evidence',kind:'research',project:'alpha',confirm:true,idempotencyKey:'context-fixture-0001'};
 const p=await previewFleetJob(root,request,{localOnly:true});
 await assert.rejects(dispatchFleetJob(root,{...request,expectedContextVersion:'invalid'}),/context changed/);
 let captured:any;
 const job=await dispatchFleetJob(root,{...request,expectedContextVersion:p.context.version},{execute:async(_r:string,_id:string,opts:any)=>{captured=opts;return {state:'completed',answer:'OK',runtime:'claude'}}});
 for(let i=0;i<50&&!captured;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(captured.prompt,p.prompt);assert.equal(captured.project,'alpha');assert.equal(captured.contextRequired,true);
 const row=await fleetJob(root,job.id);assert.equal(row.context.version,p.context.version);
});
test('Jev ranks only eligible metadata and uses confidence margin, no private prompt or fallback provider',async()=>{
 const previous=process.env.NEXUS_SEMANTIC_OUTBOUND;process.env.NEXUS_SEMANTIC_OUTBOUND='1';
 try{
 const agents=[{address:'pc/a',runtime:'claude',model:'model-a',skills:['coding']},{address:'pc/b',runtime:'codex',model:'model-b',skills:['coding']},{address:'pc/no',runtime:'hermes',model:'model-no'}];
 const decision={chosen:{address:'pc/a',eligible:true},candidates:[{address:'pc/a',eligible:true},{address:'pc/b',eligible:true},{address:'pc/no',eligible:false}]};
 const request={goal:'PRIVATE GOAL',project:'private-project',semanticHint:'Choose strong coding agent',confirmSemanticUpload:true};
 const result=await semanticRoute('',decision,agents,request,{judge:async(_r:string,args:any)=>{
  assert.equal(args.candidates.length,2);const sent=JSON.stringify(args);assert.ok(!sent.includes('PRIVATE GOAL')&&!sent.includes('private-project')&&!sent.includes('pc/a')&&!sent.includes('model-no'));
  return {status:'done',model:'fixture',judgments:[{id:'candidate-0',probability:0.5},{id:'candidate-1',probability:0.94}]};
 }});
 assert.equal(result.chosen.address,'pc/b');assert.equal(result.semantic.status,'selected');
 const unsure=await semanticRoute('',decision,agents,request,{judge:async()=>({status:'done',judgments:[{id:'candidate-0',probability:0.82},{id:'candidate-1',probability:0.85}]})});
 assert.equal(unsure.chosen.address,'pc/a');
 const declined=await semanticRoute('',decision,agents,{...request,confirmSemanticUpload:false},{judge:async()=>{throw Error('must not call')}});
 assert.equal(declined.semantic.status,'fallback');
 }finally{if(previous===undefined)delete process.env.NEXUS_SEMANTIC_OUTBOUND;else process.env.NEXUS_SEMANTIC_OUTBOUND=previous}
});
test('wire preserves role and bounded context and rejects mismatched project',()=>{
 const task={id:'00000000-0000-0000-0000-000000000001',kind:'test',acceptance:'Evidence',depth:1,role:'tester',requiredSkills:['testing'],project:'alpha',context:{project:'alpha',text:'Fixture context',version:'a'.repeat(64)}};
 const wire=validateFleetMeta({kind:'chat',targetAgent:'reviewer',task});assert.equal(wire.task.role,'tester');assert.equal(wire.task.context.text,'Fixture context');
 assert.throws(()=>validateFleetMeta({kind:'chat',targetAgent:'reviewer',task:{...task,context:{...task.context,project:'beta'}}}),/Invalid task context/);
});

test('tool selection uses real registered descriptions, restricts candidates, and optionally uses Jev',async()=>{
 const {recommendTools}=await import('../tool-recommendation.ts');
 const a=await recommendTools({query:'find files by path and name',allowed_tools:['find_files','jev_desktop','network_probe']},()=>{});
 assert.equal(a.selected[0],'find_files');assert.equal(a.executed,false);
 const old=process.env.NEXUS_SEMANTIC_OUTBOUND;process.env.NEXUS_SEMANTIC_OUTBOUND='1';
 try{
  const r=await recommendTools({query:'find files by path and name',allowed_tools:['find_files','jev_desktop'],semantic_hint:'Locate a file by name',confirm_semantic_upload:true},()=>{},(async(args:any)=>{
   assert.equal(args.mode,'tool_selection');assert.ok(args.candidates.every((c:any)=>['find_files','jev_desktop'].includes(c.id)));
   return {judgments:args.candidates.map((c:any)=>({id:c.id,probability:c.id==='find_files'?0.98:0.1}))};
  }) as any);
  assert.deepEqual(r.selected,['find_files']);assert.equal(r.semantic.status,'selected');
 }finally{if(old===undefined)delete process.env.NEXUS_SEMANTIC_OUTBOUND;else process.env.NEXUS_SEMANTIC_OUTBOUND=old}
});
test('remote project context uses explicit peer sharing and receiving profile membership',async t=>{
 const {root:a,exe:ae}=await fixture(t),{root:b,exe:be}=await fixture(t);
 const {addPeer,setPeer,peerFleetInventory,receive,deliveryCapability}=await import('../../peers.mjs');
 await saveFleet(a,{...await loadFleet(a),profiles:[{id:'local',runtime:'claude',enabled:true,executable:ae,projects:['alpha']}]});
 await saveFleet(b,{...await loadFleet(b),profiles:[{id:'tester',runtime:'claude',enabled:true,executable:be,roles:['tester'],skills:['testing'],projects:['alpha']}]});
 const pa=await addPeer(a,{name:'remote',url:'http://127.0.0.1:12345',own:true}),pb=await addPeer(b,{name:'origin',url:'http://127.0.0.1:12346',own:true});
 await setPeer(a,'remote',{outbound:pb.inbound});await setPeer(b,'origin',{outbound:pa.inbound});
 board(a);const r=appendKnowledge(a,record('alpha','constraint','verified','No Docker','Use native tools'),{operator:true});
 const request={goal:'Test native tools',acceptance:'Return evidence',role:'tester',project:'alpha',target:'remote/tester',confirm:true,idempotencyKey:'remote-context-00001'};
 let inbound:any,transmissions=0;
 const fetcher:any=async(url:string,init:any)=>{
  if(url.endsWith('/peer/fleet')){const response=await peerFleetInventory(b,init.headers.Authorization);return Response.json(response.json,{status:response.status})}
  assert.ok(url.endsWith('/peer/agent-message'));const payload=JSON.parse(init.body);
  if(payload.deliveryProbe===1){const probe=await deliveryCapability(b,init.headers.Authorization,payload,true);return Response.json(probe.json??{},{status:probe.status});}
  transmissions++;let receipt;const status=await receive(b,init.headers.Authorization,payload,m=>{inbound=m;},{fleet:true,onReceipt:r=>{receipt=r;}});return Response.json(receipt??{},{status});
 };
 assert.equal((await previewFleetJob(a,request,{fetcher})).decision.chosen,null);assert.equal(transmissions,0);
 configureProject(a,{id:'alpha',revision:1,contextChars:4000,sharePeers:['remote']});
 const p=await previewFleetJob(a,request,{fetcher});assert.equal(p.decision.chosen.address,'remote/tester');assert.ok(p.context.recordIds.includes(r.id));
 const job=await dispatchFleetJob(a,{...request,expectedContextVersion:p.context.version},{fetcher});
 assert.equal(job.state,'dispatched');assert.equal(transmissions,1);assert.equal(inbound.task.context.version,p.context.version);assert.equal(taskPrompt(inbound.body,inbound.task.acceptance,inbound.task.context,inbound.task.role),p.prompt);
 const config=await loadFleet(b);await saveFleet(b,{...config,profiles:config.profiles.map(p=>({...p,projects:[]}))});
 assert.equal(await receive(b,'Bearer '+pb.inbound,{kind:'chat',body:'new',targetAgent:'tester',task:{...inbound.task,id:'00000000-0000-0000-0000-000000000001'}},undefined,{fleet:true}),403);
 const exportResult=exportKnowledge(a,'alpha',r.id);assert.equal(exportResult.gbrain_written,false);assert.ok(exportResult.agent_gbrain_payload.content.includes('GitLab issue #71'));
});
