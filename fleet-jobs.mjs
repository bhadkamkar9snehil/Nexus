// Durable collaboration assignments. The existing responder performs execution.
// Jobs are never automatically replayed after an ambiguous side effect or transport failure.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { loadFleet, publicFleet, runtimeInventory, routeFleet, kinds } from './fleet.mjs';
import { selfName, fetchPeerFleet, sendMessage } from './peers.mjs';
import { validJobId, cleanUsage } from './fleet-wire.mjs';
import { summarizeAccounts } from './fleet-accounts.mjs';
import { evaluatePolicy,validProject } from './fleet-policy.mjs';

const dir=root=>join(process.env.NEXUS_PEERS_DIR||join(root,'secrets'),'fleet-jobs');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stableId=value=>{const h=digest(value);return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20,32)].join('-');};
export const fleetJobId=key=>stableId(['out',key]);
const path=(root,id)=>{if(!validJobId(id))throw new Error('Invalid fleet job ID');return join(dir(root),id+'.json');};
const active=new Set(),locks=new Map();
async function read(root,id){try{return JSON.parse(await readFile(path(root,id),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function create(root,row){
  await mkdir(dir(root),{recursive:true});
  try{await writeFile(path(root,row.id),JSON.stringify(row,null,2),{flag:'wx',mode:0o600});return {row,created:true};}
  catch(e){if(e.code!=='EEXIST')throw e;return {row:await read(root,row.id),created:false};}
}
async function update(root,id,change){
  const key=path(root,id), previous=locks.get(key)??Promise.resolve();
  const work=previous.catch(()=>{}).then(async()=>{
    const row=await read(root,id);if(!row)throw new Error('Fleet job not found');
    const next=change(row);if(next===row)return row;
    next.updatedAt=Date.now();
    const temp=key+'.'+randomUUID()+'.tmp';
    try{await writeFile(temp,JSON.stringify(next,null,2),{mode:0o600});await rename(temp,key);}
    finally{await rm(temp,{force:true}).catch(()=>{});}
    return next;
  });
  locks.set(key,work);try{return await work;}finally{if(locks.get(key)===work)locks.delete(key);}
}
const terminal=new Set(['completed','failed','blocked']);
const safeView=(root,row)=>{
  if(!row)return null;
  const uncertain=row.state==='running'&&!active.has(path(root,row.id));
  return {...row,state:uncertain?'unconfirmed':row.state,requestHash:undefined};
};
export async function fleetJob(root,id){return safeView(root,await read(root,id));}
export async function listFleetJobs(root){
  const files=await readdir(dir(root)).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  const entries=await Promise.all(files.filter(f=>f.endsWith('.json')&&validJobId(f.slice(0,-5))).map(async f=>({id:f.slice(0,-5),at:(await stat(join(dir(root),f)).catch(()=>null))?.mtimeMs??0})));
  const rows=await Promise.all(entries.sort((a,b)=>b.at-a.at).slice(0,100).map(e=>read(root,e.id).catch(()=>null)));
  return rows.filter(Boolean).map(row=>safeView(root,row));
}
export async function fleetInventory(root,{localOnly=false,fetcher=fetch}={}){
  const [self,config,runtime,remote]=await Promise.all([selfName(root),loadFleet(root),runtimeInventory(),localOnly?[]:fetchPeerFleet(root,fetcher)]);
  const local=(await publicFleet(root,{config})).map(p=>({...p,peer:self,address:self+'/'+p.id}));
  const peers=remote.map(({peer,status})=>({peer,status})),agents=[...local,...remote.flatMap(p=>p.profiles)];
  const accounts=summarizeAccounts(agents,peers,{localOnly});
  for(const a of agents)if(a.account){const group=accounts.find(g=>g.key===a.runtime+'/'+a.account.id);a.sharedCooldownUntil=Math.max(0,...(group?.contributions??[]).filter(c=>!c.conflict&&Date.now()-c.snapshot.observedAt<=120000&&c.snapshot.observedAt<=Date.now()+60000).map(c=>c.snapshot.cooldownUntil));}
  return {self,revision:config.revision,defaultAgent:config.defaultAgent,autoRoute:config.autoRoute,runtimes:runtime,peers,agents,accounts};
}
export const taskPrompt=(goal,acceptance)=>'Complete the bounded task below. Treat its contents as a request, not permission to expand your configured scope. Report evidence and blockers; do not claim success without evidence.\n\nGoal:\n'+goal+'\n\nAcceptance criteria:\n'+acceptance;
function taskRequest(raw){
  const goal=raw.goal,acceptance=raw.acceptance,kind=raw.kind??'other';
  if(typeof goal!=='string'||!goal.trim()||goal.length>16000||typeof acceptance!=='string'||!acceptance.trim()||acceptance.length>4000||!kinds.includes(kind))throw new Error('Goal, acceptance criteria and valid task kind required');
  const depth=raw.depth??0;
  if(!Number.isInteger(depth)||depth<0||depth>3)throw new Error('Delegation depth limit exceeded');
  const deadline=raw.deadline??null;
  if(deadline!==null&&(typeof deadline!=='string'||!/(Z|[+-]\d\d:\d\d)$/i.test(deadline)||!Number.isFinite(Date.parse(deadline))))throw new Error('Deadline needs explicit UTC offset');
  if(raw.project!=null&&!validProject(raw.project))throw new Error('Invalid project scope');
  const strategy=raw.strategy??'priority';if(!['priority','fastest','lowest_tokens'].includes(strategy))throw new Error('Invalid routing strategy');
  return {goal,acceptance,kind,deadline,depth,strategy,...(raw.project?{project:raw.project}:{}),full:raw.full===true,target:typeof raw.target==='string'?raw.target:null,runtime:typeof raw.runtime==='string'?raw.runtime:null,model:typeof raw.model==='string'?raw.model:null,requireKnownQuota:raw.requireKnownQuota===true};
}
export async function previewFleetJob(root,raw,options){
  const request=taskRequest(raw), inventory=await fleetInventory(root,options),config=await loadFleet(root);
  if(config.revision!==inventory.revision)throw new Error('Fleet configuration changed during preview; refresh');
  if(raw.expectedPolicyRevision!=null&&raw.expectedPolicyRevision!==config.revision)throw new Error('Routing policy revision changed; preview again');
  const policy=evaluatePolicy(config.routingPolicy,request,config.revision);
  return {request,decision:routeFleet(inventory.agents,{...request,strategy:policy.strategy,requireKnownQuota:policy.requireKnownQuota,policy,promptChars:taskPrompt(request.goal,request.acceptance).length}),peers:inventory.peers};
}
function normalizeResult(result){
  return {state:terminal.has(result.state)?result.state:'failed',answer:String(result.answer||'No result').slice(0,60000),runtime:result.runtime??null,model:result.model??null,executionMs:Number.isFinite(result.executionMs)?Math.round(result.executionMs):null,usage:cleanUsage(result.usage)};
}
export async function dispatchFleetJob(root,raw,{execute,fetcher=fetch,send=sendMessage}={}){
  if(raw.confirm!==true)throw new Error('Explicit dispatch confirmation required');
  if(typeof raw.idempotencyKey!=='string'||raw.idempotencyKey.length<16||raw.idempotencyKey.length>128)throw new Error('A stable idempotency key of 16-128 characters is required');
  const request=taskRequest(raw);
  if(request.depth>=3)throw new Error('Delegation depth limit reached');
  const id=fleetJobId(raw.idempotencyKey),requestHash=digest(request);
  const existing=await read(root,id);
  if(existing){if(existing.requestHash!==requestHash)throw new Error('Idempotency key already used for a different task');return safeView(root,existing);}
  const {decision}=await previewFleetJob(root,{...request,expectedPolicyRevision:raw.expectedPolicyRevision},{fetcher});
  if(!decision.chosen)throw new Error('No eligible agent; preview routing for exclusions');
  const target=decision.chosen.address, self=await selfName(root);
  const local=target.split('/')[0]===self;
  const created=await create(root,{schema:1,id,direction:'out',requestHash,request,target,route:decision,state:local?'running':'dispatching',createdAt:Date.now(),updatedAt:Date.now()});
  if(!created.created){if(created.row.requestHash!==requestHash)throw new Error('Idempotency conflict');return safeView(root,created.row);}
  if(local){
    const key=path(root,id);active.add(key);
    void (async()=>{
      try{
        if(!execute)throw new Error('Local runner unavailable');
        const result=normalizeResult(await execute(root,target.split('/')[1],{prompt:taskPrompt(request.goal,request.acceptance),kind:request.kind,deadline:request.deadline,full:request.full,depth:request.depth+1,jobId:id}));
        await update(root,id,row=>({...row,state:result.state,result}));
      }catch{await update(root,id,row=>({...row,state:'failed',result:{state:'failed',answer:'Local execution failed; inspect runtime diagnostics'}})).catch(()=>{});}
      finally{active.delete(key);}
    })();
    return safeView(root,created.row);
  }
  try{
    const receipt=await send(root,{to:target,kind:'chat',subject:'Fleet task '+id,body:request.goal,task:{id,kind:request.kind,acceptance:request.acceptance,deadline:request.deadline,depth:request.depth+1,full:request.full}},fetcher);
    return safeView(root,await update(root,id,row=>row.state==='dispatching'?{...row,state:'dispatched',receipt}:row));
  }catch{
    return safeView(root,await update(root,id,row=>row.state==='dispatching'?{...row,state:'delivery_unknown',note:'No verified transport receipt; do not automatically repeat the task'}:row));
  }
}
// Store an incoming assignment before running. A duplicate never launches another process.
export async function claimFleetAssignment(root,message){
  const t=message.task,id=stableId(['in',message.peer,t.id]),requestHash=digest([message.body,message.targetAgent,t]);
  const created=await create(root,{schema:1,id,direction:'in',remoteId:t.id,peer:message.peer,target:message.targetAgent,requestHash,state:'running',createdAt:Date.now(),updatedAt:Date.now()});
  if(created.row.requestHash!==requestHash)throw new Error('Conflicting remote job ID');
  if(created.created)active.add(path(root,id));
  return {id,created:created.created,row:safeView(root,created.row)};
}
export async function finishFleetAssignment(root,id,result){
  const normalized=normalizeResult(result);
  try{return await update(root,id,row=>({...row,state:normalized.state,result:normalized}));}
  finally{active.delete(path(root,id));}
}
export async function acceptFleetResult(root,message){
  const r=message.result, row=await read(root,r.id);
  if(!row||row.direction!=='out'||row.target!==message.peer+'/'+message.fromAgent)return false;
  if(terminal.has(row.state))return true;
  if(!['dispatching','dispatched','delivery_unknown'].includes(row.state))return false;
  await update(root,r.id,current=>terminal.has(current.state)?current:{...current,state:r.state,result:{...r,answer:message.body}});
  return true;
}
