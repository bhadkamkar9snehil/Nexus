// Owner-assigned, opaque billing groups. These are Nexus observations, not provider allowances.
const providers=['claude','codex','antigravity','hermes'];
const bucketId=/^[a-z0-9][a-z0-9_-]{0,39}$/;
const cap=(v,min,max,name)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw new Error('Invalid '+name);return v;};
export function validateAccounts(raw=[]){
  if(!Array.isArray(raw)||raw.length>24)throw new Error('Invalid account buckets');
  const groups=raw.map(x=>{
    if(!x||!bucketId.test(x.id??'')||!providers.includes(x.runtime))throw new Error('Invalid account bucket ID or runtime');
    return {id:x.id,runtime:x.runtime,maxConcurrent:cap(x.maxConcurrent??1,1,4,'account concurrent runs'),maxTurnsPerHour:x.maxTurnsPerHour==null?null:cap(x.maxTurnsPerHour,1,1000,'account turn budget'),maxTokensPerHour:x.maxTokensPerHour==null?null:cap(x.maxTokensPerHour,1,100000000,'account token budget')};
  });
  if(new Set(groups.map(x=>x.id)).size!==groups.length)throw new Error('Duplicate account bucket');
  return groups;
}
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
export function reportedTokenCount(r){
  const u=r.usage;if(u?.status!=='reported'||count(u.inputTokens)===null||count(u.outputTokens)===null)return null;
  return u.inputTokens+u.outputTokens+(r.runtime==='claude'?(count(u.cacheReadTokens)??0)+(count(u.cacheCreationTokens)??0):0);
}
export function accountSnapshot(bucket,profiles,rows,{now=Date.now(),activeRuns=0}={}){
  const since=now-3600000;
  const matching=rows.filter(r=>r.bucket===bucket.id&&r.runtime===bucket.runtime);
  const legacy=rows.filter(r=>!r.bucket&&r.at>=since&&profiles.some(p=>p.accountBucket===bucket.id&&p.id===r.agent));
  const recent=matching.filter(r=>r.at>=since);
  const endById=new Map(matching.filter(r=>r.state!=='started').map(r=>[r.id,r]));
  const starts=recent.filter(r=>r.state==='started');
  const ends=recent.filter(r=>r.state!=='started');
  const failures=ends.filter(r=>r.failure==='quota'||r.failure==='authentication');
  const cooldownUntil=Math.max(0,...failures.map(r=>r.at+(r.failure==='quota'?15:5)*60000));
  let reportedTokens=0,unknownUsage=0;
  for(const r of ends){const n=reportedTokenCount(r);if(n===null)unknownUsage++;else reportedTokens+=n;}
  const unfinished=starts.filter(r=>!endById.has(r.id)).length;
  // A current run is separately counted as active. Unattributed/uncertain work is never treated as zero.
  unknownUsage+=Math.max(0,unfinished-activeRuns)+legacy.length;
  return {id:bucket.id,runtime:bucket.runtime,observedAt:now,windowMs:3600000,source:'Nexus local turn ledger',status:'observed',providerQuota:{status:'unknown',resetAt:null},activeRuns,unfinished,turns:starts.length,reportedTokens,unknownUsage,cooldownUntil,...bucket};
}
export function accountExclusions(a,promptChars,now=Date.now()){
  if(!a)return [];
  const reasons=[];
  if(!Number.isFinite(a.observedAt)||a.observedAt>now+60000||now-a.observedAt>120000)return ['account observation stale or unavailable'];
  if(a.activeRuns>=a.maxConcurrent)reasons.push('account concurrency limit');
  if(a.unfinished>a.activeRuns)reasons.push('unconfirmed account execution');
  if(a.cooldownUntil>now)reasons.push('shared account provider cooldown');
  if(a.maxTurnsPerHour!=null&&a.turns>=a.maxTurnsPerHour)reasons.push('account hourly turn limit');
  if(a.maxTokensPerHour!=null){
    if(a.unknownUsage>0||a.unfinished>0)reasons.push('account token accounting incomplete or pending');
    if(a.reportedTokens+Math.ceil(promptChars/3)>a.maxTokensPerHour)reasons.push('account hourly reported token budget');
  }
  return reasons;
}
export function cleanAccountSnapshot(a){
  if(!a||!bucketId.test(a.id??'')||!providers.includes(a.runtime))return null;
  const fields=['observedAt','activeRuns','unfinished','turns','reportedTokens','unknownUsage','cooldownUntil','maxConcurrent'];
  if(fields.some(k=>count(a[k])===null)||a.maxConcurrent<1||a.maxConcurrent>4)return null;
  for(const k of ['maxTurnsPerHour','maxTokensPerHour'])if(a[k]!==null&&(count(a[k])===null||a[k]<1))return null;
  return {id:a.id,runtime:a.runtime,windowMs:3600000,source:'owner-peer Nexus turn ledger',status:'observed',providerQuota:{status:'unknown',resetAt:null},...Object.fromEntries(fields.map(k=>[k,a[k]])),maxTurnsPerHour:a.maxTurnsPerHour,maxTokensPerHour:a.maxTokensPerHour};
}
// Same bucket may appear in multiple profiles on one peer. Count its snapshot once, then sum observed peer contributions.
export function summarizeAccounts(agents,peers,{now=Date.now(),localOnly=false}={}){
  const map=new Map();
  for(const a of agents){
    const v=cleanAccountSnapshot(a.account);if(!v||v.runtime!==a.runtime)continue;
    const key=v.runtime+'/'+v.id;
    if(!map.has(key))map.set(key,new Map());
    const entries=map.get(key);const previous=entries.get(a.peer);
    const comparable=x=>JSON.stringify([x.observedAt,x.turns,x.reportedTokens,x.activeRuns,x.unknownUsage,x.unfinished,x.cooldownUntil,x.maxConcurrent,x.maxTurnsPerHour,x.maxTokensPerHour]);
    if(previous){if(comparable(previous.snapshot)!==comparable(v))previous.conflict=true;}
    else entries.set(a.peer,{peer:a.peer,snapshot:v,conflict:false});
  }
  return [...map].map(([key,entries])=>{
    const contributions=[...entries.values()], valid=contributions.filter(x=>!x.conflict&&now-x.snapshot.observedAt<=120000&&x.snapshot.observedAt<=now+60000);
    const missing=peers.filter(p=>p.status!=='online').map(p=>p.peer);
    return {key,id:contributions[0].snapshot.id,runtime:contributions[0].snapshot.runtime,observedTokens:valid.reduce((n,x)=>n+x.snapshot.reportedTokens,0),observedTurns:valid.reduce((n,x)=>n+x.snapshot.turns,0),activeRuns:valid.reduce((n,x)=>n+x.snapshot.activeRuns,0),unknownUsage:valid.reduce((n,x)=>n+x.snapshot.unknownUsage+x.snapshot.unfinished,0),contributions,unreachablePeers:missing,coverage:localOnly?'local only':missing.length||valid.length!==contributions.length?'partial':'observed peers only',providerQuota:{status:'unknown',resetAt:null},enforcement:'local per device; no distributed admission lock'};
  }).sort((a,b)=>a.key.localeCompare(b.key));
}
