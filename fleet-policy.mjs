import {reportedTokenCount} from './fleet-accounts.mjs';
// Deterministic coordinator routing policy. Rules restrict, never grant execution permissions.
const kinds=['chat','research','plan','implement','test','review','other'];
const runtimes=['claude','codex','antigravity','hermes'];
const strategies=['priority','fastest','lowest_tokens'];
const dispositions=['wait','fallback','escalate'];
const address=/^[a-zA-Z0-9_.-]{1,80}\/[a-z0-9][a-z0-9_.-]{0,39}$/;
const model=/^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,119}$/;
const efforts=['low','medium','high','max','xhigh'];
const name=/^[a-z0-9][a-z0-9_.-]{0,79}$/;
export const validProject=v=>typeof v==='string'&&name.test(v);
function subset(raw,valid,label){
  if(raw==null)return null;
  if(!Array.isArray(raw)||raw.length>24||raw.some(x=>!valid(x)))throw new Error('Invalid '+label);
  return [...new Set(raw)].sort();
}
export function validatePolicy(raw){
  raw??={rules:[]};
  if(!raw||!Array.isArray(raw.rules)||raw.rules.length>32)throw new Error('Invalid routing policy');
  const rules=raw.rules.map(r=>{
    if(!r||typeof r!=='object')throw new Error('Invalid routing rule');
    const project=r.project??null,kind=r.kind??null;
    if(project!==null&&!validProject(project))throw new Error('Invalid project scope');
    if(kind!==null&&!kinds.includes(kind))throw new Error('Invalid task kind scope');
    if(r.strategy!=null&&!strategies.includes(r.strategy))throw new Error('Invalid policy strategy');
    if(r.requireKnownQuota!=null&&typeof r.requireKnownQuota!=='boolean')throw new Error('Invalid quota policy');
    if(r.denyFull!=null&&typeof r.denyFull!=='boolean')throw new Error('Invalid Full policy');
    if(r.preferredTarget!=null&&(typeof r.preferredTarget!=='string'||!address.test(r.preferredTarget)))throw Error('Invalid preferred agent address');
    if(r.onUnavailable!=null&&!dispositions.includes(r.onUnavailable))throw Error('Invalid unavailable policy');
    for(const key of ['localOnly','requireProjectMembership'])if(r[key]!=null&&typeof r[key]!=='boolean')throw Error('Invalid '+key);
    return {project,kind,strategy:r.strategy??null,preferredTarget:r.preferredTarget??null,onUnavailable:r.onUnavailable??null,localOnly:r.localOnly===true,requireProjectMembership:r.requireProjectMembership===true,allowedModels:subset(r.allowedModels,v=>typeof v==='string'&&model.test(v),'allowed models'),allowedEfforts:subset(r.allowedEfforts,v=>efforts.includes(v),'allowed efforts'),allowedRuntimes:subset(r.allowedRuntimes,v=>runtimes.includes(v),'allowed runtimes'),allowedPeers:subset(r.allowedPeers,v=>typeof v==='string'&&/^[a-zA-Z0-9_.-]{1,80}$/.test(v),'allowed peers'),requireKnownQuota:r.requireKnownQuota===true,denyFull:r.denyFull===true};
  });
  if(new Set(rules.map(r=>JSON.stringify([r.project,r.kind]))).size!==rules.length)throw new Error('Duplicate routing rule scope');
  return {rules};
}
const scope=r=>[r.project,r.kind].filter(Boolean).length+(r.project?0.5:0);
export function evaluatePolicy(policy,request,revision=0){
  const rules=validatePolicy(policy).rules.filter(r=>(r.project===null||r.project===request.project)&&(r.kind===null||r.kind===request.kind)).sort((a,b)=>scope(a)-scope(b));
  let strategy=request.strategy??'priority',requireKnownQuota=request.requireKnownQuota===true,denyFull=false,allowedRuntimes=null,allowedPeers=null,allowedModels=null,allowedEfforts=null,localOnly=false,requireProjectMembership=false,preferredTarget=null,onUnavailable='wait';
  const intersect=(a,b)=>a===null?b:b===null?a:a.filter(x=>b.includes(x));
  for(const r of rules){
    if(r.strategy)strategy=r.strategy;
    if(r.preferredTarget)preferredTarget=r.preferredTarget;
    if(r.onUnavailable)onUnavailable=r.onUnavailable;
    localOnly||=r.localOnly;requireProjectMembership||=r.requireProjectMembership;
    allowedModels=intersect(allowedModels,r.allowedModels);allowedEfforts=intersect(allowedEfforts,r.allowedEfforts);
    requireKnownQuota||=r.requireKnownQuota;denyFull||=r.denyFull;
    allowedRuntimes=intersect(allowedRuntimes,r.allowedRuntimes);
    allowedPeers=intersect(allowedPeers,r.allowedPeers);
  }
  return {revision,project:request.project??null,kind:request.kind,strategy,requireKnownQuota,denyFull,allowedRuntimes,allowedPeers,allowedModels,allowedEfforts,localOnly,requireProjectMembership,preferredTarget,onUnavailable,matchedScopes:rules.map(r=>({project:r.project,kind:r.kind})),scope:'originating coordinator; project label selects rules, not a permission grant'};
}
export function policyExclusions(policy,candidate,request){
  if(!policy)return [];
  const reasons=[];
  if(policy.denyFull&&request.full)reasons.push('coordinator policy disallows Full');
  if(policy.allowedRuntimes!=null&&!policy.allowedRuntimes.includes(candidate.runtime))reasons.push('runtime excluded by coordinator policy');
  if(policy.allowedPeers!=null&&!policy.allowedPeers.includes(candidate.peer))reasons.push('peer excluded by coordinator policy');
  if(policy.allowedModels!=null&&!policy.allowedModels.includes(candidate.model))reasons.push('model excluded by coordinator policy');
  if(policy.allowedEfforts!=null&&!policy.allowedEfforts.includes(candidate.effort))reasons.push('effort excluded by coordinator policy');
  if(policy.localOnly&&(!request.coordinatorPeer||candidate.peer!==request.coordinatorPeer))reasons.push('local-only data policy');
  if(policy.requireProjectMembership&&(!request.project||!candidate.projects?.includes(request.project)))reasons.push('required project membership missing');
  return reasons;
}
// Use existing workflow records; do not infer outcomes from agent success or missing evidence.
const knownNumber=v=>Number.isFinite(v)&&v>=0?v:null;
const reviewed=s=>Boolean(s.reviewEvidence)&&['accepted','rejected'].includes(s.state);
function usageTokens(result){
  const u=result.usage;
  if(u?.status!=='reported'||!Number.isSafeInteger(u.inputTokens)||!Number.isSafeInteger(u.outputTokens)||u.inputTokens<0||u.outputTokens<0)return null;
  return u.inputTokens+u.outputTokens+(result.runtime==='claude'?(u.cacheReadTokens??0)+(u.cacheCreationTokens??0):0);
}
function routeOverride(s){
  const e=s.routeEvidence,selection=e?.selection;
  if(!e?.request)return 'unknown';
  if(e.request.resumeFrom)return 'continuation';
  if(e.request.target)return 'explicit_pin';
  if(!selection||selection.target!==s.targetUsed)return 'unknown';
  if(selection.semantic)return 'semantic';
  if(selection.preferredTarget&&selection.preferredTarget!==s.targetUsed)return 'policy_fallback';
  return 'none';
}
export function outcomeSamples(workflows){
  return workflows.flatMap(w=>{
    const steps=w.steps??[];
    const repairs=new Set(steps.flatMap(s=>[s.replaces,s.reworkOf].filter(Boolean)));
    return steps.filter(s=>s.targetUsed&&s.result).map(s=>{
      const e=s.routeEvidence,request=e?.request;
      const candidate=Array.isArray(e?.candidates)?e.candidates.find(c=>c.address===s.targetUsed):null;
      const rework=repairs.has(s.id)||Boolean(s.boundaryGuidanceApplied?.length);
      return {workflow:w.id,step:s.id,project:w.project??null,kind:s.kind,target:s.targetUsed,
        runtime:s.result.runtime??'unknown',model:s.result.model??'runtime-default',
        effort:request?.effort??s.effort??candidate?.effort??null,
        connector:request?.coordinatorPeer?s.targetUsed.split('/')[0]===request.coordinatorPeer?'local':'paired-peer':'unknown',
        accepted:reviewed(s)?s.state==='accepted':null,ci:s.ciEvidence?.status??null,
        durationMs:knownNumber(s.result.executionMs),tokens:usageTokens(s.result),
        reportedCostUsd:knownNumber(s.result.usage?.reportedCostUsd),
        rework,steered:Boolean(s.steering?.length||s.boundaryGuidanceApplied?.length),override:routeOverride(s),request,candidates:e?.candidates,truncated:e?.truncated===true};
    });
  });
}
export function measureOutcomes(rows){
  const values=key=>rows.map(s=>s[key]).filter(v=>v!==null&&v!==undefined);
  const median=a=>{const sorted=[...a].sort((a,b)=>a-b);return sorted.length?sorted[Math.floor(sorted.length/2)]:null;};
  const decisions=values('accepted'),durations=values('durationMs'),tokens=values('tokens'),costs=values('reportedCostUsd');
  const accepted=decisions.filter(Boolean).length;
  const counts=key=>Object.fromEntries([...new Set(values(key))].map(x=>[x,rows.filter(s=>s[key]===x).length]));
  return {samples:rows.length,reviewSamples:decisions.length,accepted,rejected:decisions.length-accepted,
    acceptanceRate:decisions.length?accepted/decisions.length:null,medianDurationMs:median(durations),durationSamples:durations.length,
    medianTokens:median(tokens),tokenSamples:tokens.length,medianReportedCostUsd:median(costs),costSamples:costs.length,
    reportedCostUsd:costs.length?costs.reduce((a,b)=>a+b,0):null,ci:counts('ci'),ciSamples:values('ci').length,
    reworkSamples:rows.filter(s=>s.rework).length,steeredSamples:rows.filter(s=>s.steered).length,overrides:counts('override')};
}
function groupedOutcomes(samples){
  const groups=new Map();
  for(const s of samples){
    const dimensions={kind:s.kind,target:s.target,runtime:s.runtime,model:s.model,effort:s.effort,connector:s.connector};
    const key=JSON.stringify(dimensions);
    if(!groups.has(key))groups.set(key,{dimensions,rows:[]});
    groups.get(key).rows.push(s);
  }
  return [...groups.values()].map(g=>({...g.dimensions,...measureOutcomes(g.rows)}));
}
// Only independent reviews qualify for acceptance recommendations. Other executions remain operational evidence.
export function outcomeReport(workflows,{minSamples=5}={}){
  const samples=outcomeSamples(workflows);
  const rows=groupedOutcomes(samples.filter(s=>s.accepted!==null));
  const recommendations=kinds.map(kind=>{
    const comparable=rows.filter(r=>r.kind===kind&&r.samples>=minSamples);
    if(comparable.length<2)return {kind,status:'insufficient evidence',recommendation:null};
    comparable.sort((a,b)=>b.acceptanceRate-a.acceptanceRate||(a.medianDurationMs??Infinity)-(b.medianDurationMs??Infinity)||a.target.localeCompare(b.target));
    const best=comparable[0];
    if(best.acceptanceRate<=comparable[1].acceptanceRate)return {kind,status:'no observed acceptance advantage',recommendation:null};
    return {kind,status:'advisory only',recommendation:best.target,runtime:best.runtime,model:best.model,effort:best.effort,connector:best.connector,reason:'Higher observed independent acceptance rate; not causal',samples:best.samples};
  });
  return {source:'local workflow execution and review records',minSamples,rows,executionRows:groupedOutcomes(samples),coverage:measureOutcomes(samples),recommendations,
    limitations:'Observational, not workload-adjusted. Unreviewed results do not count as acceptance. Cost is adapter-reported USD, not verified subscription spend. Rework counts recorded repair/steering links only; Explicit pins are requested routing constraints, not proof of human intervention. Steering counts recorded operator guidance. Missing override evidence is unknown.'};
}
