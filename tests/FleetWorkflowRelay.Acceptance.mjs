// Two-device acceptance test: run on both owner devices with the same fresh random seed.
// Usage: node tests/FleetWorkflowRelay.Acceptance.mjs <installed-root> <self> <other> <seed>
// Uses disposable roots and deterministic agents; never executes a model or changes installed profiles.
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {loadFleet,saveFleet,acquireFleetRun} from '../fleet.mjs';
import {receive,peerFleetInventory,fetchPeerFleet,sendMessage} from '../peers.mjs';
import {fleetInventory,previewFleetJob,dispatchFleetJob,claimFleetAssignment,finishFleetAssignment,acceptFleetResult} from '../fleet-jobs.mjs';
import {submitWorkflow,getWorkflow,controlWorkflow,tickWorkflows} from '../fleet-workflows.mjs';
import {startRelay} from '../relay-client.mjs';

const [installed,self,other,seed]=process.argv.slice(2);
if(!installed||!self||!other||self===other||!seed||seed.length<24)throw new Error('Installed root, distinct fixture names and a fresh random seed required');
if(process.env.NEXUS_PEERS_DIR)throw new Error('Unset NEXUS_PEERS_DIR for isolated acceptance');
const {url}=JSON.parse(await readFile(join(installed,'secrets','relay.json'),'utf8'));
const root=await mkdtemp(join(tmpdir(),'nexus-workflow-relay-test-'));
const hash=(label,encoding='base64url')=>createHash('sha256').update(seed+'|'+label).digest(encoding);
const config=name=>({url,secret:hash(name+'-box'),key:hash(name+'-key')});
const address=name=>url+'/box/'+createHash('sha256').update(config(name).secret).digest('hex')+'/k/'+config(name).key;
const token=(from,to)=>hash(from+'-to-'+to,'hex');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const fetcher=async(u,init)=>{if(!String(u).startsWith(url+'/box/'))throw new Error('Test permits only relay transport');return fetch(u,init);};
let server,stop;
try{
 await mkdir(join(root,'secrets'),{recursive:true});
 await writeFile(join(root,'secrets','relay.json'),JSON.stringify(config(self)));
 await writeFile(join(root,'secrets','peers.json'),JSON.stringify({self,peers:[{name:other,url:address(other),urls:[address(other)],inbound:token(other,self),outbound:token(self,other),enabled:true,own:true,allow:{chat:true,mail:true}}]}));
 const exe=join(root,'claude.exe');await writeFile(exe,'fixture; never executed');
 const saved=await saveFleet(root,{...await loadFleet(root),accounts:[{id:'relay-fixture-shared',runtime:'claude',maxConcurrent:1,maxTokensPerHour:10000}],routingPolicy:{rules:[{allowedRuntimes:['claude']},{project:'relay-fixture',allowedPeers:[self,other]},{project:'relay-fixture',kind:'review',strategy:'fastest'}]},profiles:['reviewer','builder'].map(id=>({id,runtime:'claude',enabled:true,executable:exe,workspace:root,accountBucket:'relay-fixture-shared',capabilities:['review','implement','chat']}))});
 const slot=await acquireFleetRun(root,saved.profiles[0],{promptChars:12});
 await assert.rejects(acquireFleetRun(root,saved.profiles[1],{promptChars:12}),/concurrency/);
 await slot.finish('completed',{status:'reported',inputTokens:12,outputTokens:3});
 let answered=0,failure,localCalls=0;
 const handle=async m=>{
   if(m.result){assert.equal(await acceptFleetResult(root,m),true);return;}
   if(!m.task)return;
   const claim=await claimFleetAssignment(root,m);if(!claim.created)return;
   assert.equal(m.targetAgent,'reviewer');
   assert.ok(m.body.includes('LOCAL-EVIDENCE '+other),'Remote dependency evidence missing');
   const result={state:'completed',answer:'REMOTE-REVIEW '+self,runtime:'claude',model:null,executionMs:1,usage:{status:'reported',inputTokens:12,outputTokens:3}};
   await finishFleetAssignment(root,claim.id,result);
   await sendMessage(root,{to:m.peer,kind:'mail',body:result.answer,fromAgent:m.targetAgent,result:{id:m.task.id,...result}},fetcher);answered++;
 };
 server=createServer(async(req,res)=>{
   try{
     if(req.url==='/peer/fleet'){req.resume();const r=await peerFleetInventory(root,req.headers.authorization);res.writeHead(r.status,{'Content-Type':'application/json'}).end(JSON.stringify(r.json));return;}
     const chunks=[];for await(const c of req)chunks.push(c);
     if(req.url!=='/peer/agent-message'){res.writeHead(404).end();return;}
     const status=await receive(root,req.headers.authorization,JSON.parse(Buffer.concat(chunks).toString()),m=>void handle(m).catch(e=>{failure=e}),{fleet:true});res.writeHead(status).end();
   }catch(e){failure=e;res.writeHead(500).end();}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));process.env.NEXUS_WEBHOOK_PORT=String(server.address().port);
 let connected=false;
 stop=startRelay(root,{port:server.address().port,log:m=>{if(m==='Internet relay connected.')connected=true;}});
 const end=Date.now()+120000;
 let remote;
 while(Date.now()<end){if(connected){const peers=await fetchPeerFleet(root,fetcher);remote=peers.find(p=>p.peer===other&&p.status==='online');if(remote)break;}await delay(500);}
 assert.ok(remote,'Remote fleet unavailable');assert.equal(remote.profiles.length,2);
 const inventory=await fleetInventory(root,{fetcher});
 assert.equal(inventory.accounts.length,1);assert.equal(inventory.accounts[0].observedTokens,30);assert.equal(inventory.accounts[0].contributions.length,2);assert.equal(inventory.accounts[0].providerQuota.status,'unknown');
 const decision=await previewFleetJob(root,{goal:'Review fixture',acceptance:'Return evidence',kind:'review',project:'relay-fixture',target:other+'/reviewer'},{fetcher});
 assert.equal(decision.decision.chosen.address,other+'/reviewer');assert.equal(decision.decision.strategy,'fastest');assert.equal(decision.decision.policyDecision.matchedScopes.length,3);
 const raw={title:'Relay dependency acceptance',project:'relay-fixture',deadline:new Date(end).toISOString(),maxParallel:2,maxTokens:10000,confirm:true,idempotencyKey:'relay-workflow-'+seed,steps:[
  {id:'prepare',goal:'Prepare fixture',acceptance:'Return local evidence',kind:'implement',target:self+'/builder'},
  {id:'review',goal:'Review fixture',acceptance:'Return review evidence',kind:'review',dependsOn:['prepare'],target:other+'/reviewer',review:true},
  {id:'finish',goal:'Conclude fixture',acceptance:'Use reviewed evidence',kind:'chat',dependsOn:['review'],target:self+'/builder'}]};
 const w=await submitWorkflow(root,raw);assert.equal((await submitWorkflow(root,raw)).id,w.id);
 const hooks={preview:(r,q)=>previewFleetJob(r,q,{fetcher}),dispatch:(r,q,o)=>dispatchFleetJob(r,q,{...o,fetcher}),execute:async(r,agent,opts)=>{
   localCalls++;assert.equal(agent,'builder');
   if(localCalls===2)assert.ok(opts.prompt.includes('REMOTE-REVIEW '+other),'Accepted reviewer evidence missing');
   return {state:'completed',answer:localCalls===1?'LOCAL-EVIDENCE '+self:'FINAL-EVIDENCE '+self,runtime:'claude',usage:{status:'reported',inputTokens:10,outputTokens:5}};
 }};
 let current;
 while(Date.now()<end){
  if(failure)throw failure;
  await tickWorkflows(root,hooks);current=await getWorkflow(root,w.id);
  const review=current.steps.find(s=>s.id==='review');
  if(review.state==='review'){
   assert.equal(localCalls,1,'Dependent ran before review');
   await controlWorkflow(root,w.id,{action:'accept',step:'review',revision:current.revision,confirm:true,evidence:'Fixture result verified'});
  }
  if(current.state==='completed'&&answered===1)break;
  await delay(500);
 }
 current=await getWorkflow(root,w.id);
 assert.equal(current.state,'completed');assert.equal(current.usage.reported,45);assert.equal(current.usage.unknown,0);assert.equal(localCalls,2);assert.equal(answered,1);
 assert.equal(current.steps[2].result.answer,'FINAL-EVIDENCE '+self);
 console.log(JSON.stringify({status:'PASS',self,other,transport:'Cloudflare relay only',steps:current.steps.map(s=>({id:s.id,state:s.state,target:s.targetUsed})),reportedTokens:current.usage.reported,sharedBucketObservedTokens:inventory.accounts[0].observedTokens,sharedBucketContributions:inventory.accounts[0].contributions.length,policyStrategy:decision.decision.strategy,reviewGate:'passed',provider:'deterministic fixture; no model call'}));
}finally{stop?.();if(server)await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});}
