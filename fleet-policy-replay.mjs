// Evidence-based shadow replay with revision-bound promotion and rollback.
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {loadFleet,saveFleet,routeFleet} from './fleet.mjs';
import {listWorkflows} from './fleet-workflows.mjs';
import {evaluatePolicy,validatePolicy} from './fleet-policy.mjs';
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const dir=root=>process.env.NEXUS_PEERS_DIR||join(root,'secrets');
const file=root=>join(dir(root),'fleet-policy-revisions.json');
const locks=new Map();
function lock(root,fn){const p=(locks.get(root)??Promise.resolve()).catch(()=>{}).then(fn);locks.set(root,p);return p.finally(()=>{if(locks.get(root)===p)locks.delete(root)})}
async function read(root){try{const rows=JSON.parse(await readFile(file(root),'utf8'));if(!Array.isArray(rows))throw Error('Invalid policy ledger');return rows}catch(e){if(e.code==='ENOENT')return [];throw e}}
async function write(root,rows){await mkdir(dir(root),{recursive:true});const tmp=file(root)+'.'+randomUUID();try{await writeFile(tmp,JSON.stringify(rows),{mode:0o600});await rename(tmp,file(root))}finally{await rm(tmp,{force:true}).catch(()=>{})}}
function proposedPolicy(policy,kind,strategy){const rules=validatePolicy(policy).rules.map(r=>({...r})),existing=rules.find(r=>r.project===null&&r.kind===kind);if(existing)existing.strategy=strategy;else rules.push({project:null,kind,strategy});return validatePolicy({rules});}
export function replayPolicy(workflows,policy,{minSamples=5}={}){
 const samples=[];
 for(const w of workflows)for(const s of w.steps??[]){
  if(!s.reviewEvidence||!['accepted','rejected'].includes(s.state)||!s.result||!s.routeEvidence||!s.targetUsed)continue;
  const e=s.routeEvidence;
  if(e.truncated||!Array.isArray(e.candidates)||!e.candidates.length)continue;
  samples.push({workflow:w.id,step:s.id,project:w.project??null,kind:s.kind,target:s.targetUsed,accepted:s.state==='accepted',runtime:s.result.runtime,model:s.result.model,effort:s.effort??null,durationMs:s.result.executionMs??null,usage:s.result.usage??null,ci:s.ciEvidence?.status??null,request:e.request,candidates:e.candidates});
 }
 const groups=[];
 for(const kind of new Set(samples.map(s=>s.kind))){
  const rows=samples.filter(s=>s.kind===kind),evalStrategy=(strategy,proposal)=>{
   const chosen=rows.map(s=>{
    const p=evaluatePolicy(proposal,s.request,0);
    // Simulate the exact proposed policy; project overrides retain precedence.
    const d=routeFleet(s.candidates,{...s.request,strategy:p.strategy,requireKnownQuota:p.requireKnownQuota,policy:p},s.request.observedAt);
    return {recorded:s.target,chosen:d.chosen?.address??null,accepted:s.accepted};
   });
   const matched=chosen.filter(r=>r.chosen===r.recorded);
   return {strategy,matched:matched.length,changed:chosen.filter(r=>r.chosen&&r.chosen!==r.recorded).length,unroutable:chosen.filter(r=>!r.chosen).length,accepted:matched.filter(r=>r.accepted).length,acceptanceRate:matched.length?matched.filter(r=>r.accepted).length/matched.length:null};
  };
  const current=rows.map(s=>evaluatePolicy(policy,s.request,0).strategy),baseline=current.every(x=>x===current[0])?current[0]:null;
  const base=evalStrategy(baseline??'mixed',policy),alternatives=['priority','fastest','lowest_tokens'].map(strategy=>evalStrategy(strategy,proposedPolicy(policy,kind,strategy)));
  // Counterfactual outcomes are unknown. Recommend only if both observed overlap samples qualify.
  const best=alternatives.filter(x=>x.strategy!==baseline&&x.matched>=minSamples&&base&&base.matched>=minSamples&&x.acceptanceRate>base.acceptanceRate&&x.unroutable===0).sort((a,b)=>b.acceptanceRate-a.acceptanceRate||b.matched-a.matched)[0];
  groups.push({kind,samples:rows.length,baseline,baselineReplay:base,alternatives,recommendation:best?.strategy??null,reason:best?'Higher acceptance among matched historical assignments; not causal':'Insufficient comparative evidence or no observed improvement'});
 }
 return {groups,minSamples,evidenceHash:digest(samples),limitations:'Only matched historical assignments have outcomes. Changed selections are unknown; no randomized comparison, no fabricated cost or acceptance.'};
}
export async function policyReport(root){
 const config=await loadFleet(root),report=replayPolicy(await listWorkflows(root),config.routingPolicy);
 return {...report,revision:config.revision,history:(await read(root)).slice(-20).reverse()};
}
export async function changePolicy(root,raw){
 if(raw.confirm!==true)throw Error('Explicit operator confirmation required');
 return lock(root,async()=>{
  const current=await loadFleet(root),rows=await read(root);
  const pending=rows.at(-1);if(pending?.state==='pending'){
   if(current.revision===pending.appliedRevision&&digest(current.routingPolicy)===digest(pending.after))pending.state='applied';
   else if(current.revision===pending.baseRevision&&digest(current.routingPolicy)===digest(pending.before))pending.state='not_applied';
   else throw Error('Unconfirmed policy revision; reconcile configuration');
   await write(root,rows);
  }
  if(raw.revision!==current.revision)throw Error('Policy revision changed');
  if(rows.length>=200)throw Error('Policy revision ledger capacity reached');
  let next,reason;
  if(raw.action==='promote'){
   const report=replayPolicy(await listWorkflows(root),current.routingPolicy);
   const g=report.groups.find(g=>g.kind===raw.kind);
   if(raw.evidenceHash!==report.evidenceHash||!g?.recommendation||g.recommendation!==raw.strategy)throw Error('No current evidence-backed proposal');
   next=proposedPolicy(current.routingPolicy,g.kind,g.recommendation);reason='Evidence-backed kind strategy promotion';
  }else if(raw.action==='rollback'){
   const last=rows.findLast(x=>x.state==='applied');if(!last||digest(current.routingPolicy)!==digest(last.after)||current.revision!==last.appliedRevision)throw Error('Current policy is not the latest recorded revision; rollback refused');
   next=validatePolicy(last.before);reason='Restore previous routing policy';
  }else throw Error('Unknown policy action');
  const row={id:randomUUID(),at:Date.now(),action:raw.action,before:current.routingPolicy,after:next,baseRevision:current.revision,appliedRevision:current.revision+1,state:'pending',reason};
  rows.push(row);await write(root,rows);
  let saved;try{saved=await saveFleet(root,{...current,routingPolicy:next});}catch(e){const actual=await loadFleet(root);if(actual.revision===current.revision&&digest(actual.routingPolicy)===digest(current.routingPolicy)){row.state='not_applied';await write(root,rows);}throw e;}
  row.state='applied';await write(root,rows);return {revision:saved.revision,policy:saved.routingPolicy,change:row};
 });
}
