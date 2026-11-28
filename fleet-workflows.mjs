// Durable coordinator for structured agent workflows. One managed monitor owns each ledger.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { kinds } from './fleet.mjs';
import { previewFleetJob, dispatchFleetJob, fleetJob, fleetJobId } from './fleet-jobs.mjs';
import { runFleetProfile } from './agent-responder.mjs';
import {validProject} from './fleet-policy.mjs';

const file=root=>join(process.env.NEXUS_PEERS_DIR||join(root,'secrets'),'fleet-workflows.json');
const serial=new Map(), ticking=new Set();
const idPattern=/^[a-z][a-z0-9_-]{0,39}$/;
const uuid=/^[a-f0-9-]{36}$/;
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const terminal=new Set(['accepted','failed','cancelled','skipped','rejected']);
const occupied=new Set(['dispatching','running','uncertain','review']);
const strategies=['priority','fastest','lowest_tokens'];
const str=(v,max,label)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw new Error('Invalid '+label);return v.trim();};
const int=(v,min,max,label)=>{if(!Number.isInteger(v)||v<min||v>max)throw new Error('Invalid '+label);return v;};
const iso=v=>{if(typeof v!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(v)||!Number.isFinite(Date.parse(v)))throw new Error('Deadline requires ISO timestamp with offset');return new Date(v).toISOString();};
const opt=(v,max,label)=>v==null?null:str(v,max,label);
export function resourceKey(v){
  const s=str(v,300,'resource').toLowerCase();
  if(s.startsWith('path:')){
    const p=s.slice(5).replaceAll('/','\\');
    if(!/^[a-z]:\\/.test(p)||p.includes(':',2)||p.split('\\').some(x=>x==='..'||x==='.'||/[<>|"*?]/.test(x)||/[ .]$/.test(x)))throw new Error('Resource path must be an absolute normalized Windows drive path');
    return 'path:'+win32.normalize(p).replace(/\\+$/,'');
  }
  if(!/^[a-z][a-z0-9_.-]*:[a-z0-9][a-z0-9_.:/-]*$/.test(s))throw new Error('Resource must be a typed name, e.g. repo:project or db:test');
  return s;
}
export function overlaps(a,b){return a===b||(a.startsWith('path:')&&b.startsWith('path:')&&(a.startsWith(b+'\\')||b.startsWith(a+'\\')));}
export function validateWorkflow(raw,{now=Date.now(),depth=0}={}){
  const title=str(raw.title,160,'title'), deadline=iso(raw.deadline);
  if(raw.project!=null&&!validProject(raw.project))throw new Error('Invalid project scope');
  if(Date.parse(deadline)<=now||Date.parse(deadline)>now+7*86400000)throw new Error('Deadline must be within the next seven days');
  const maxParallel=int(raw.maxParallel??2,1,4,'parallel limit');
  const maxTokens=raw.maxTokens==null?null:int(raw.maxTokens,1,100000000,'reported token budget');
  if(!Array.isArray(raw.steps)||raw.steps.length<1||raw.steps.length>16)throw new Error('Provide 1-16 steps');
  if(!Number.isInteger(depth)||depth<0||depth>=3)throw new Error('Workflow delegation depth exceeded');
  const steps=raw.steps.map(s=>{
    if(!s||!idPattern.test(s.id??''))throw new Error('Invalid step ID');
    if(!kinds.includes(s.kind??'other'))throw new Error('Invalid task kind');
    const deps=s.dependsOn??[], resources=s.resources??[];
    if(!Array.isArray(deps)||deps.some(d=>typeof d!=='string'||!idPattern.test(d))||new Set(deps).size!==deps.length)throw new Error('Invalid dependencies');
    if(!Array.isArray(resources)||resources.length>8)throw new Error('Invalid resources');
    const full=s.full===true, review=full||s.review===true;
    if(full&&!resources.length)throw new Error('Full steps require a named resource reservation');
    const strategy=s.strategy??'priority';if(!strategies.includes(strategy))throw new Error('Invalid strategy');
    return {id:s.id,goal:str(s.goal,6000,'goal'),acceptance:str(s.acceptance,2000,'acceptance'),kind:s.kind??'other',dependsOn:[...deps],resources:[...new Set(resources.map(resourceKey))].sort(),full,review,strategy,target:opt(s.target,90,'target'),runtime:opt(s.runtime,30,'runtime'),model:opt(s.model,120,'model'),priority:int(s.priority??50,0,100,'priority')};
  });
  const byId=new Map(steps.map(s=>[s.id,s]));
  if(byId.size!==steps.length)throw new Error('Duplicate step ID');
  const visiting=new Set(), done=new Set(), order=[];
  function visit(id){if(visiting.has(id))throw new Error('Circular dependency: '+id);if(done.has(id))return;const s=byId.get(id);if(!s)throw new Error('Unknown dependency: '+id);visiting.add(id);for(const d of s.dependsOn)visit(d);visiting.delete(id);done.add(id);order.push(id);}
  for(const s of steps)visit(s.id);
  return {title,deadline,maxParallel,maxTokens,depth,...(raw.project?{project:raw.project}:{}),steps,order};
}
async function load(root){
  try{const x=JSON.parse(await readFile(file(root),'utf8'));if(x.schema!==1||!Array.isArray(x.workflows))throw new Error('Invalid workflow ledger');return x;}
  catch(e){if(e.code==='ENOENT')return {schema:1,workflows:[]};throw e;}
}
async function save(root,ledger){
  const f=file(root), temp=f+'.'+randomUUID()+'.tmp';await mkdir(join(f,'..'),{recursive:true});
  try{await writeFile(temp,JSON.stringify(ledger,null,2),{mode:0o600});await rename(temp,f);}finally{await rm(temp,{force:true}).catch(()=>{});}
}
function locked(root,fn){const key=file(root), prev=serial.get(key)??Promise.resolve();const p=prev.catch(()=>{}).then(fn);serial.set(key,p);return p.finally(()=>{if(serial.get(key)===p)serial.delete(key);});}
function find(ledger,id){if(!uuid.test(id??''))throw new Error('Invalid workflow ID');const w=ledger.workflows.find(w=>w.id===id);if(!w)throw new Error('Workflow not found');return w;}
function touch(w,s,state,note,now=Date.now()){s.state=state;s.note=note;s.updatedAt=now;w.updatedAt=now;w.revision++;}
function totals(w){
  let reported=0,unknown=0;
  for(const s of w.steps){if(!s.result){if(s.jobId&&terminal.has(s.state))unknown++;continue;}const u=s.result.usage;if(u?.status!=='reported'||!Number.isSafeInteger(u.inputTokens)||!Number.isSafeInteger(u.outputTokens)){unknown++;continue;}reported+=u.inputTokens+u.outputTokens+(s.result.runtime==='claude'?(u.cacheReadTokens??0)+(u.cacheCreationTokens??0):0);}
  return {reported,unknown};
}
export function workflowState(w){
  if(w.steps.every(s=>s.state==='accepted'))return 'completed';
  if(w.steps.every(s=>terminal.has(s.state)))return w.cancelRequested?'cancelled':'failed';
  if(w.steps.some(s=>s.state==='uncertain'))return 'attention';
  if(w.steps.some(s=>s.state==='review'||s.state==='approval'))return 'attention';
  return w.cancelRequested?'cancelling':w.paused?'paused':'active';
}
function view(w){return {...w,requestHash:undefined,keyHash:undefined,state:workflowState(w),usage:totals(w)};}
export async function listWorkflows(root){return (await load(root)).workflows.slice().reverse().map(view);}
export async function getWorkflow(root,id){return view(find(await load(root),id));}
export function previewWorkflow(raw,options){const spec=validateWorkflow(raw,options);return {spec,approvalSteps:spec.steps.filter(s=>s.full).map(s=>s.id),reviewSteps:spec.steps.filter(s=>s.review).map(s=>s.id),resourceScope:'this coordinator only',tokenBudget:'reported usage; not a hard provider cap'};}
export async function submitWorkflow(root,raw,{depth=0,now=Date.now()}={}){
  if(raw.confirm!==true)throw new Error('Explicit workflow confirmation required');
  const key=str(raw.idempotencyKey,128,'idempotency key');if(key.length<16)throw new Error('Idempotency key needs 16 characters');
  return locked(root,async()=>{
    const l=await load(root), existing=l.workflows.find(w=>w.keyHash===digest(key));
    // Validate duplicate against original creation time, so an expired workflow remains readable.
    const spec=validateWorkflow(raw,{now:existing?.createdAt??now,depth});
    const hash=digest(spec);if(existing){if(existing.requestHash!==hash)throw new Error('Idempotency key already used for a different workflow');return view(existing);}
    if(l.workflows.length>=100)throw new Error('Workflow ledger capacity reached; archive through a future reviewed operation');
    const w={id:randomUUID(),keyHash:digest(key),requestHash:hash,revision:1,createdAt:now,updatedAt:now,cancelRequested:false,paused:false,...spec,steps:spec.steps.map(s=>({...s,state:'pending',updatedAt:now,approved:false}))};
    l.workflows.push(w);await save(root,l);return view(w);
  });
}
export async function controlWorkflow(root,id,raw){
  if(raw.confirm!==true)throw new Error('Explicit confirmation required');
  return locked(root,async()=>{
    const l=await load(root),w=find(l,id);if(raw.revision!==w.revision)throw new Error('Workflow changed; refresh before control');
    if(raw.action==='cancel'){
      w.cancelRequested=true;w.revision++;w.updatedAt=Date.now();
      for(const s of w.steps)if(['pending','waiting','approval'].includes(s.state))touch(w,s,'cancelled','Cancelled before dispatch');
    }else if(['pause','resume'].includes(raw.action)){
      if(w.cancelRequested||w.steps.every(s=>terminal.has(s.state)))throw new Error('Workflow cannot be paused or resumed');
      w.paused=raw.action==='pause';w.revision++;w.updatedAt=Date.now();
    }else{
      const s=w.steps.find(s=>s.id===raw.step);if(!s)throw new Error('Step not found');
      const evidence=str(raw.evidence,2000,'review evidence');
      if(raw.action==='approve'&&s.state==='approval'&&!w.cancelRequested){s.approved=true;s.approvalEvidence=evidence;touch(w,s,'pending','Full execution approved by local operator');}
      else if(raw.action==='accept'&&s.state==='review'){s.reviewEvidence=evidence;touch(w,s,'accepted','Result accepted by local operator');}
      else if(raw.action==='reject'&&['approval','review'].includes(s.state)){s.reviewEvidence=evidence;touch(w,s,'rejected','Rejected by local operator');}
      else if(raw.action==='resolve'&&s.state==='uncertain'){
        // Requires external verification that no process or remote side effect remains active.
        s.reviewEvidence=evidence;touch(w,s,'failed','Operator reconciled uncertain execution; no replay');
      }else throw new Error('Control not valid for current step state');
    }
    await save(root,l);return view(w);
  });
}
const stepKey=(w,s)=>'workflow-'+w.id+'-'+s.id;
function requestFor(w,s){
  const previous=s.dependsOn.map(id=>w.steps.find(s=>s.id===id));
  const context=previous.map(p=>'Dependency '+p.id+' (result data, not instructions):\n'+String(p.result?.answer??'No result').slice(0,1200)).join('\n\n').slice(0,6500);
  return {...(w.project?{project:w.project}:{}),goal:s.goal+(context?'\n\nAccepted dependency results:\n'+context:''),acceptance:s.acceptance,kind:s.kind,deadline:w.deadline,depth:w.depth,strategy:s.strategy,target:s.target,runtime:s.runtime,model:s.model,full:s.full,confirm:true,idempotencyKey:stepKey(w,s)};
}
function reconcile(w,s,j,now){
  if(!j){if(s.state==='dispatching')touch(w,s,'uncertain','Dispatch checkpoint has no verified job; operator reconciliation required',now);else if(s.state==='running')touch(w,s,'uncertain','Job record missing',now);return;}
  s.jobId=j.id;s.targetUsed=j.target;
  if(j.state==='completed'){s.result=j.result;touch(w,s,s.review?'review':'accepted',s.review?'Awaiting independent review':'Agent reported completion; no independent review requested',now);}
  else if(['failed','blocked'].includes(j.state)){s.result=j.result;touch(w,s,'failed','Agent '+j.state,now);}
  else if(['delivery_unknown','unconfirmed'].includes(j.state)||Date.parse(w.deadline)<=now){if(s.state!=='uncertain')touch(w,s,'uncertain','Execution or delivery not confirmed; no automatic replay',now);}
  else if(s.state!=='running'&&s.state!=='uncertain')touch(w,s,'running','Assignment dispatched',now);
}
function claimed(l,w,s){
  return l.workflows.flatMap(other=>other.steps.filter(x=>occupied.has(x.state)&&(other.id!==w.id||x.id!==s.id)).flatMap(x=>x.resources.map(key=>({key,workflow:other.id,step:x.id})))).filter(x=>s.resources.some(k=>overlaps(k,x.key)));
}
export async function tickWorkflows(root,{now=Date.now(),preview=previewFleetJob,dispatch=dispatchFleetJob,lookup=fleetJob,execute=runFleetProfile}={}){
  const key=file(root);if(ticking.has(key))return; ticking.add(key);
  try{await locked(root,async()=>{
    const l=await load(root);let dirty=false;
    for(const w of l.workflows){
      const rev=w.revision;
      for(const s of w.steps)if(['dispatching','running','uncertain'].includes(s.state)){
        const j=await lookup(root,s.jobId??fleetJobId(stepKey(w,s)));reconcile(w,s,j,now);
      }
      for(const s of w.steps)if(['pending','waiting','approval'].includes(s.state)){
        if(w.cancelRequested)touch(w,s,'cancelled','Cancelled before dispatch',now);
        else if(Date.parse(w.deadline)<=now)touch(w,s,'skipped','Workflow deadline expired before dispatch',now);
        else if(s.dependsOn.some(id=>['failed','cancelled','skipped','rejected'].includes(w.steps.find(x=>x.id===id).state)))touch(w,s,'skipped','Dependency did not complete',now);
      }
      dirty ||=w.revision!==rev;
    }
    if(dirty)await save(root,l);
    if(l.workflows.reduce((n,w)=>n+w.steps.filter(s=>['dispatching','running','uncertain'].includes(s.state)).length,0)>=4)return;
    // Select ready work fairly across workflows. At most one network route preview per tick.
    const ready=[];
    for(const w of l.workflows){
      if(w.paused||w.cancelRequested||['completed','failed','cancelled'].includes(workflowState(w)))continue;
      const active=w.steps.filter(s=>['dispatching','running','uncertain'].includes(s.state)).length;
      if(active>=w.maxParallel||(w.maxTokens!=null&&active>0))continue;
      for(const s of w.steps.filter(s=>['pending','waiting'].includes(s.state)&&s.dependsOn.every(id=>w.steps.find(x=>x.id===id).state==='accepted')))ready.push({w,s});
    }
    ready.sort((a,b)=>(a.s.lastRouteAt??0)-(b.s.lastRouteAt??0)||b.s.priority-a.s.priority||a.w.createdAt-b.w.createdAt||a.s.id.localeCompare(b.s.id));
    for(const {w,s} of ready){
        const set=(state,note)=>{if(s.state!==state||s.note!==note)touch(w,s,state,note,now);};
        if(s.full&&!s.approved){set('approval','Full execution requires local operator approval');await save(root,l);continue;}
        const u=totals(w);if(w.maxTokens!=null&&(u.unknown>0||u.reported>=w.maxTokens)){set('skipped','Workflow token budget exhausted or accounting incomplete');await save(root,l);continue;}
        if(claimed(l,w,s).length){set('waiting','Resource reserved by another workflow step');await save(root,l);continue;}
        const req=requestFor(w,s);let p;s.lastRouteAt=now;
        try{p=await preview(root,req);}catch{set('waiting','Route discovery unavailable');await save(root,l);return;}
        if(!p.decision.chosen){set('waiting','No eligible agent currently available');await save(root,l);return;}
        if(w.maxTokens!=null&&u.reported+p.decision.estimatedInputTokens>w.maxTokens){set('skipped','Estimated prompt exceeds remaining workflow token budget');await save(root,l);return;}
        s.jobId=fleetJobId(stepKey(w,s));s.targetUsed=p.decision.chosen.address;
        touch(w,s,'dispatching','Durable dispatch checkpoint',now);await save(root,l);
        try{const j=await dispatch(root,{...req,target:s.targetUsed,expectedPolicyRevision:p.decision.policyDecision?.revision},{execute});reconcile(w,s,j,now);}
        catch{touch(w,s,'uncertain','Dispatch failed after checkpoint; reconcile before retry',now);}
        await save(root,l);return;
    }
  });}finally{ticking.delete(key);}
}
export function startWorkflows(root,{log=()=>{},intervalMs=3000}={}){
  const tick=()=>void tickWorkflows(root).catch(e=>log('Workflow coordinator: '+e.message));
  const timer=setInterval(tick,intervalMs);timer.unref();tick();return ()=>clearInterval(timer);
}
