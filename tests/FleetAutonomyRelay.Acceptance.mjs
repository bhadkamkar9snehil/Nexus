// Run on both owner devices with the same unique seed. Uses no real model or production configuration writes.
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {loadFleet,saveFleet} from '../fleet.mjs';
import {receive,peerFleetInventory,fetchPeerFleet,sendMessage} from '../peers.mjs';
import {claimFleetAssignment,finishFleetAssignment,acceptFleetResult} from '../fleet-jobs.mjs';
import {configureTriggers,tickTriggers,triggerView} from '../fleet-triggers.mjs';
import {emit,readEvents} from '../events.mjs';
import {startRelay} from '../relay-client.mjs';
import {summarize} from '../webhook.mjs';
const [installed,self,other,seed]=process.argv.slice(2);
if(!installed||!self||!other||self===other||!seed||seed.length<24||process.env.NEXUS_PEERS_DIR||process.env.NEXUS_EVENTS_DIR)throw Error('Isolated acceptance arguments required');
const {url}=JSON.parse(await readFile(join(installed,'secrets','relay.json'),'utf8'));
const root=await mkdtemp(join(tmpdir(),'nexus-autonomy-relay-'));
const hash=(label,encoding='base64url')=>createHash('sha256').update(seed+'|'+label).digest(encoding);
const config=name=>({url,secret:hash(name+'-box'),key:hash(name+'-key')});
const address=name=>url+'/box/'+createHash('sha256').update(config(name).secret).digest('hex')+'/k/'+config(name).key;
const token=(from,to)=>hash(from+'-to-'+to,'hex');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const fetcher=async(u,init)=>{if(!String(u).startsWith(url+'/box/'))throw Error('Relay only');return fetch(u,init)};
let server,stop;
try{
 await mkdir(join(root,'secrets'),{recursive:true});
 await writeFile(join(root,'secrets','relay.json'),JSON.stringify(config(self)));
 await writeFile(join(root,'secrets','peers.json'),JSON.stringify({self,peers:[{name:other,url:address(other),urls:[address(other)],inbound:token(other,self),outbound:token(self,other),enabled:true,own:true,allow:{chat:true,mail:true},responder:{autonomy:'full'}}]}));
 const exe=join(root,'claude.exe'),agy=join(root,'agy.exe'),hermes=join(root,'hermes.exe');
 for(const x of [exe,agy,hermes])await writeFile(x,'fixture; not an actual runtime');
 await saveFleet(root,{...await loadFleet(root),profiles:[
 {id:'reviewer',aliases:['old-reviewer'],runtime:'claude',enabled:true,executable:exe},
 {id:'agy',runtime:'antigravity',enabled:true,allowFull:true,workspace:root,adapterOptIn:true,model:'fixture-agy',executable:agy},
 {id:'hermes',runtime:'hermes',enabled:true,allowFull:true,workspace:root,adapterOptIn:true,model:'fixture-hermes',provider:'fixture',executable:hermes}
 ]});
 let failure,mentions=0,assignments=0;const received=[];
 const handle=async m=>{
  if(m.result){assert.equal(await acceptFleetResult(root,m),true);return}
  if(!m.task){assert.equal(m.mentionedAgent,'reviewer');assert.equal(m.targetAgent,'reviewer');mentions++;return}
  const claim=await claimFleetAssignment(root,m);if(!claim.created)return;
  const runtime=m.targetAgent==='agy'?'antigravity':'hermes';assert.ok(['agy','hermes'].includes(m.targetAgent));
  assert.equal(m.task.full,true);
  if(m.targetAgent==='agy')assert.ok(m.body.includes('GitLab issue ssm/fixture #7'));else assert.ok(m.body.includes('Scheduled trigger'));
  const result={state:'completed',answer:'Fixture '+m.targetAgent+' '+self,runtime,model:null,executionMs:1,usage:{status:'reported',inputTokens:5,outputTokens:2}};
  await finishFleetAssignment(root,claim.id,result);
  await sendMessage(root,{to:m.peer,kind:'mail',body:result.answer,fromAgent:m.targetAgent,result:{id:m.task.id,...result}},fetcher);
  assignments++;received.push(m.targetAgent);
 };
 server=createServer(async(req,res)=>{try{
  if(req.url==='/peer/fleet'){req.resume();const r=await peerFleetInventory(root,req.headers.authorization);res.writeHead(r.status,{'Content-Type':'application/json'}).end(JSON.stringify(r.json));return}
  if(!['/peer/message','/peer/agent-message'].includes(req.url)){res.writeHead(404).end();return}
  const chunks=[];for await(const c of req)chunks.push(c);
  const code=await receive(root,req.headers.authorization,JSON.parse(Buffer.concat(chunks).toString()),m=>void handle(m).catch(e=>{failure=e}),{fleet:req.url==='/peer/agent-message'});res.writeHead(code).end();
 }catch(e){failure=e;res.writeHead(500).end()}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));process.env.NEXUS_WEBHOOK_PORT=String(server.address().port);
 let connected=false;stop=startRelay(root,{port:server.address().port,log:m=>{if(m==='Internet relay connected.')connected=true}});
 const end=Date.now()+120000;
 let remote;
 while(Date.now()<end){if(connected){remote=(await fetchPeerFleet(root,fetcher)).find(p=>p.peer===other&&p.status==='online');if(remote)break}await delay(500)}
 assert.ok(remote);assert.equal(remote.profiles.length,3);
 assert.equal(remote.profiles.find(p=>p.id==='agy').adapter,'supported');
 assert.equal(remote.profiles.find(p=>p.id==='hermes').fullOnly,true);
 await sendMessage(root,{to:other,kind:'chat',body:'@old-reviewer check this fixture.'},fetcher);
 const base={mode:'active',kind:'research',goal:'Fixture work',acceptance:'Return evidence',full:true,maxPerDay:1,deadlineMinutes:30};
 await configureTriggers(root,{revision:0,rules:[{...base,id:'issue-fixture',type:'gitlab-issue',target:other+'/agy',gitlabProject:'ssm/fixture',label:'nexus:auto'},{...base,id:'schedule-fixture',type:'schedule',target:other+'/hermes',cron:'* * * * *',timezone:'UTC'}]});
 const issue=summarize('issue',{project:{path_with_namespace:'ssm/fixture'},object_attributes:{iid:7,action:'open',title:'Fixture issue'},labels:[{title:'nexus:auto'}]});
 await emit(root,{name:'gitlab.event',eventId:'fixture-issue-'+seed,data:{kind:'issue',...issue}});
 const now=Date.now();let view;
 while(Date.now()<end){
  if(failure)throw failure;
  await tickTriggers(root,{now,fetcher});view=await triggerView(root);
  if(view.runs.length===2&&view.runs.every(r=>r.state==='completed')&&mentions===1&&assignments===2)break;
  await delay(500);
 }
 assert.equal(mentions,1);assert.equal(assignments,2);assert.deepEqual(received.sort(),['agy','hermes']);
 assert.equal(view.runs.length,2);assert.ok(view.runs.every(r=>r.state==='completed'));
 assert.equal((await readEvents(root,{name:'schedule.fired',afterSeq:0})).rows.length,1);
 console.log(JSON.stringify({status:'PASS',self,other,transport:'Cloudflare relay only',mentions,assignments,triggers:view.runs.map(r=>({rule:r.rule,state:r.state})),runtimes:received,model:'deterministic fixture; no model call'}));
}finally{stop?.();if(server)await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true})}
