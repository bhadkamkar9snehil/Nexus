// Deterministic coordinator routing policy. Rules restrict, never grant execution permissions.
const kinds=['chat','research','plan','implement','test','review','other'];
const runtimes=['claude','codex','antigravity','hermes'];
const strategies=['priority','fastest','lowest_tokens'];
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
    return {project,kind,strategy:r.strategy??null,allowedRuntimes:subset(r.allowedRuntimes,v=>runtimes.includes(v),'allowed runtimes'),allowedPeers:subset(r.allowedPeers,v=>typeof v==='string'&&/^[a-zA-Z0-9_.-]{1,80}$/.test(v),'allowed peers'),requireKnownQuota:r.requireKnownQuota===true,denyFull:r.denyFull===true};
  });
  if(new Set(rules.map(r=>JSON.stringify([r.project,r.kind]))).size!==rules.length)throw new Error('Duplicate routing rule scope');
  return {rules};
}
const scope=r=>[r.project,r.kind].filter(Boolean).length+(r.project?0.5:0);
export function evaluatePolicy(policy,request,revision=0){
  const rules=validatePolicy(policy).rules.filter(r=>(r.project===null||r.project===request.project)&&(r.kind===null||r.kind===request.kind)).sort((a,b)=>scope(a)-scope(b));
  let strategy=request.strategy??'priority',requireKnownQuota=request.requireKnownQuota===true,denyFull=false,allowedRuntimes=null,allowedPeers=null;
  const intersect=(a,b)=>a===null?b:b===null?a:a.filter(x=>b.includes(x));
  for(const r of rules){
    if(r.strategy)strategy=r.strategy;
    requireKnownQuota||=r.requireKnownQuota;denyFull||=r.denyFull;
    allowedRuntimes=intersect(allowedRuntimes,r.allowedRuntimes);
    allowedPeers=intersect(allowedPeers,r.allowedPeers);
  }
  return {revision,project:request.project??null,kind:request.kind,strategy,requireKnownQuota,denyFull,allowedRuntimes,allowedPeers,matchedScopes:rules.map(r=>({project:r.project,kind:r.kind})),scope:'originating coordinator; project label selects rules, not a permission grant'};
}
export function policyExclusions(policy,candidate,request){
  if(!policy)return [];
  const reasons=[];
  if(policy.denyFull&&request.full)reasons.push('coordinator policy disallows Full');
  if(policy.allowedRuntimes!==null&&!policy.allowedRuntimes.includes(candidate.runtime))reasons.push('runtime excluded by coordinator policy');
  if(policy.allowedPeers!==null&&!policy.allowedPeers.includes(candidate.peer))reasons.push('peer excluded by coordinator policy');
  return reasons;
}
// Recommendations use independent human review evidence only. No policy promotion or external inference.
export function outcomeReport(workflows,{minSamples=5}={}){
  const groups=new Map();
  for(const w of workflows)for(const s of w.steps??[]){
    if(!s.reviewEvidence||!['accepted','rejected'].includes(s.state)||!s.targetUsed||!s.result)continue;
    const runtime=s.result.runtime??'unknown',model=s.result.model??'runtime-default';
    const key=JSON.stringify([s.kind,s.targetUsed,runtime,model]);
    if(!groups.has(key))groups.set(key,{kind:s.kind,target:s.targetUsed,runtime,model,samples:0,accepted:0,rejected:0,durations:[],tokenSamples:[]});
    const g=groups.get(key);g.samples++;g[s.state]++;
    if(Number.isFinite(s.result.executionMs)&&s.result.executionMs>=0)g.durations.push(s.result.executionMs);
    const u=s.result.usage;if(u?.status==='reported'&&Number.isSafeInteger(u.inputTokens)&&Number.isSafeInteger(u.outputTokens))g.tokenSamples.push(u.inputTokens+u.outputTokens+(runtime==='claude'?(u.cacheReadTokens??0)+(u.cacheCreationTokens??0):0));
  }
  const median=a=>a.length?a.sort((a,b)=>a-b)[Math.floor(a.length/2)]:null;
  const rows=[...groups.values()].map(({durations,tokenSamples,...g})=>({...g,acceptanceRate:g.accepted/g.samples,medianDurationMs:median(durations),durationSamples:durations.length,medianTokens:median(tokenSamples),tokenSamples:tokenSamples.length}));
  const recommendations=[];
  for(const kind of kinds){
    const comparable=rows.filter(r=>r.kind===kind&&r.samples>=minSamples&&r.accepted>0);
    if(comparable.length<2){recommendations.push({kind,status:'insufficient evidence',recommendation:null});continue;}
    comparable.sort((a,b)=>b.acceptanceRate-a.acceptanceRate||(a.medianDurationMs??Infinity)-(b.medianDurationMs??Infinity)||a.target.localeCompare(b.target));
    const best=comparable[0];recommendations.push({kind,status:'advisory only',recommendation:best.target,reason:'highest observed independent acceptance rate, then median duration',samples:best.samples});
  }
  return {source:'local workflow review records',minSamples,rows,recommendations,limitations:'Not randomized or workload-adjusted; no automatic policy changes. Unreviewed completions are excluded.'};
}
