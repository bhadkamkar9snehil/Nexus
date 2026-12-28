// Fleet profiles and deterministic routing. No model call, secret sharing or execution in this module.
import {peersFolder} from './data-folder.mjs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {serialize,saveJSON} from './coordination-lock.mjs';
import { access, appendFile, mkdir, open, readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { validateAccounts, accountSnapshot, accountExclusions, reportedTokenCount } from './fleet-accounts.mjs';
import { validatePolicy,policyExclusions,validProject } from './fleet-policy.mjs';
import {tags,roleNames,roleExclusions} from './fleet-roles.mjs';
import {resourcePolicy,resourceRequest,resourceView,reserveResources,hostBudget} from './fleet-resources.mjs';

export const runtimes = ['claude','codex','antigravity','hermes'];
// Temporary provider hold: keep old configuration and receipts readable.
export const runtimeSuspension=()=>null; // Antigravity terms updated 2026-12-01: unmodified headless agy is permitted (clause 6)
export const kinds = ['chat','research','plan','implement','test','review','other'];
const idPattern = /^[a-z0-9][a-z0-9_.-]{0,39}$/;
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,119}$/;
const effortValues = ['low','medium','high','max','xhigh'];
const rootDir = root => peersFolder(root);
const configPath = root => join(rootDir(root),'agents.json');
const usagePath = root => join(rootDir(root),'fleet-turns.jsonl');
const active = new Map();
const accountActive = new Map();
const locks = new Map();
const cache = new Map();
const defaults = { schema: 1, revision: 0, defaultAgent: null, autoRoute: false, profiles: [], accounts: [], routingPolicy:{rules:[]} };
const runtimeNames = { claude:['claude.exe','claude'], codex:['codex.exe','codex'], antigravity:['agy.exe','agy'], hermes:['hermes.exe','hermes'] };
export const validAgentId = value => typeof value === 'string' && idPattern.test(value);

function boundedInt(value, fallback, min, max, field) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid '+field);
  return value;
}
function textValue(value, pattern, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Invalid '+field);
  return value;
}
function profile(value) {
  if (!value || !validAgentId(value.id) || !runtimes.includes(value.runtime)) throw new Error('Invalid agent ID or runtime');
  const runtime = value.runtime;
  const chatMode=value.chatMode??'off';if(!['off','batch','resume'].includes(chatMode)||chatMode!=='off'&&!['claude','codex'].includes(runtime))throw Error('Targeted chat batching requires Claude or Codex');
  const chatSince=Number.isSafeInteger(value.chatSince)&&value.chatSince>0?value.chatSince:0;
  const model = textValue(value.model,modelPattern,'model');
  const resources=resourceRequest(value.resources);
  const roles=tags(value.roles,'roles');if(roles.some(r=>!roleNames.includes(r)))throw new Error('Unknown role');
  const skills=tags(value.skills,'skills');
  const projects=value.projects??[];if(!Array.isArray(projects)||projects.length>24||projects.some(p=>!validProject(p)))throw new Error('Invalid project memberships');
  const aliases=value.aliases??[];
  if(!Array.isArray(aliases)||aliases.length>8||aliases.some(a=>!validAgentId(a)))throw new Error('Invalid agent aliases');
  const provider=textValue(value.provider,/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/,'provider');
  if(provider?.toLowerCase()==='auto')throw new Error('Hermes requires an explicit provider');
  if(provider&&runtime!=='hermes')throw new Error('Provider pin is only supported for Hermes');
  if(runtime==='hermes'&&value.effort&&value.adapterOptIn)throw new Error('Hermes effort mapping is not verified; use runtime configuration');
  if (value.effort && !effortValues.includes(value.effort)) throw new Error('Invalid effort');
  if (value.workspace && (typeof value.workspace !== 'string' || !isAbsolute(value.workspace) || value.workspace.length > 1000)) throw new Error('Invalid workspace');
  if (value.allowFull===true&&!value.workspace) throw new Error('Full execution requires an explicit workspace');
  if (value.workspaceMode!=null&&!['exclusive','worktree'].includes(value.workspaceMode)) throw new Error('Invalid workspace mode');
  if (value.workspaceMode==='worktree'&&!value.workspace) throw new Error('Worktree mode requires an explicit repository');
  if (value.executable && (typeof value.executable !== 'string' || !isAbsolute(value.executable) || !runtimeNames[runtime].includes(basename(value.executable).toLowerCase()))) throw new Error('Invalid runtime executable');
  const capabilities = value.capabilities ?? kinds;
  if (!Array.isArray(capabilities) || !capabilities.length || capabilities.some(k => !kinds.includes(k))) throw new Error('Invalid capabilities');
  return { id:value.id,chatMode,chatSince,resources, roles,skills,projects:[...new Set(projects)].sort(),aliases:[...new Set(aliases)],runtime, model,provider,adapterOptIn:value.adapterOptIn===true, effort:value.effort || null, workspace:value.workspace || null,workspaceMode:value.workspaceMode??'exclusive',
    accountBucket:textValue(value.accountBucket,/^[a-z0-9][a-z0-9_-]{0,39}$/,'account bucket'),
    executable:value.executable || null, enabled:value.enabled === true, allowFull:value.allowFull === true,
    capabilities:[...new Set(capabilities)], priority:boundedInt(value.priority,50,0,100,'priority'),
    maxPromptChars:boundedInt(value.maxPromptChars,12000,200,60000,'prompt limit'),
    maxDurationMs:null,
    maxTurnsPerHour:null,
    maxReportedTokensPerHour:value.maxReportedTokensPerHour==null?null:boundedInt(value.maxReportedTokensPerHour,null,1,100000000,'hourly reported token limit') };
}
export function validateFleet(raw) {
  if (!raw || raw.schema !== 1 || !Array.isArray(raw.profiles) || raw.profiles.length > 24) throw new Error('Invalid fleet configuration');
  const profiles=raw.profiles.map(profile);
  if (new Set(profiles.map(p=>p.id)).size!==profiles.length) throw new Error('Duplicate agent ID');
  const names=profiles.flatMap(p=>[...new Set([p.id,...p.aliases])]);if(new Set(names).size!==names.length)throw new Error('Duplicate agent ID or alias');
  const accounts=validateAccounts(raw.accounts);
  for(const p of profiles)if(p.accountBucket&&!accounts.some(a=>a.id===p.accountBucket&&a.runtime===p.runtime))throw new Error('Profile references missing or incompatible account bucket');
  const defaultAgent=raw.defaultAgent??null;
  if (defaultAgent!==null && !profiles.some(p=>p.id===defaultAgent&&p.enabled)) throw new Error('Default agent must be enabled');
  return {schema:1,revision:boundedInt(raw.revision,0,0,Number.MAX_SAFE_INTEGER,'revision'),defaultAgent,autoRoute:raw.autoRoute===true,profiles,accounts,resources:resourcePolicy(raw.resources),routingPolicy:validatePolicy(raw.routingPolicy)};
}
export async function loadFleet(root) {
  try { return validateFleet(JSON.parse(await readFile(configPath(root),'utf8'))); }
  catch(e) { if(e.code==='ENOENT') return {...defaults,profiles:[],resources:resourcePolicy()}; throw e; }
}
export async function saveFleet(root, raw) {
  const next=validateFleet(raw);
  return serialize(locks,root,async()=>{
    const current=await loadFleet(root);
    if(next.revision!==current.revision) throw new Error('Fleet configuration changed; refresh before saving');
    if([...active.keys()].some(k=>k.startsWith(root+'|')))throw new Error('Fleet configuration cannot change during active execution');
    for(const p of next.profiles){const old=current.profiles.find(x=>x.id===p.id);p.chatSince=p.chatMode==='off'?0:old?.chatMode===p.chatMode&&old.enabled===p.enabled&&old.runtime===p.runtime&&old.chatSince?old.chatSince:Date.now();}
    next.revision++;
    await saveJSON(configPath(root),next);
    cache.clear();
    return next;
  });
}
async function executableFile(path) { try { return (await stat(path)).isFile()?path:null; } catch { return null; } }
const where = name => new Promise(resolve=>execFile(process.platform==='win32'?'where.exe':'which',[name],{windowsHide:true,timeout:2500},(e,out)=>resolve(e?[]:out.trim().split(/\r?\n/).filter(Boolean))));
const locating=new Map();
/** The program behind a runtime, or null. One that was missing is answered from memory while it is looked for again. */
export async function resolveRuntime(runtime, explicit) {
  if(!runtimes.includes(runtime)||runtimeSuspension(runtime))return null;
  if(explicit)return executableFile(explicit);
  const now=Date.now(), cached=cache.get(runtime);
  // Finding a program starts where.exe. One that was found is used again while its file is there.
  if(cached?.path && now-cached.at<600000 && await executableFile(cached.path))return cached.path;
  if(cached && !cached.path && now-cached.at<15000)return null;
  if(!locating.has(runtime))locating.set(runtime,locateRuntime(runtime).finally(()=>locating.delete(runtime)));
  if(cached && !cached.path){locating.get(runtime).catch(()=>{});return null;}
  return locating.get(runtime);
}
// The service starts at login without a shell, so its PATH has none of the usual folders.
export async function macPrograms(name){
  const home=homedir(),command=name==='antigravity'?'agy':name;
  const found=[join(home,'.local','bin'),'/opt/homebrew/bin','/usr/local/bin',join(home,'.npm-global','bin')].map(folder=>join(folder,command));
  if(name==='codex')for(const app of ['Codex','ChatGPT'])found.push(`/Applications/${app}.app/Contents/Resources/codex-cli/bin/codex`,`/Applications/${app}.app/Contents/Resources/codex`);
  if(name==='claude'){ // the copy that the Claude app keeps up to date
    const base=join(home,'Library','Application Support','Claude','claude-code');
    for(const version of (await readdir(base).catch(()=>[])).filter(v=>/^\d/.test(v)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})))
      for(const build of ['',...await readdir(join(base,version)).catch(()=>[])])found.push(join(base,version,build,'claude.app','Contents','MacOS','claude'));
  }
  return found;
}
async function locateRuntime(runtime){
  const home=homedir(), local=process.env.LOCALAPPDATA||join(home,'AppData','Local');
  const choices=await where(runtimeNames[runtime][process.platform==='win32'?0:1]);
  if(runtime==='claude') choices.push(join(home,'.local','bin','claude.exe'),join(local,'Microsoft','WinGet','Links','claude.exe'));
  if(runtime==='codex') {
    const bin=join(local,'OpenAI','Codex','bin');
    const entries=await readdir(bin,{withFileTypes:true}).catch(()=>[]);
    const dated=await Promise.all(entries.filter(e=>e.isDirectory()).map(async e=>({path:join(bin,e.name,'codex.exe'),at:(await stat(join(bin,e.name,'codex.exe')).catch(()=>null))?.mtimeMs||0})));
    choices.push(...dated.sort((a,b)=>b.at-a.at).map(e=>e.path),join(bin,'codex.exe'),join(home,'.codex','.sandbox-bin','codex.exe'));
  }
  if(runtime==='hermes')choices.push(join(local,'hermes','bin','hermes.exe'));
  if(runtime==='antigravity')choices.push(join(local,'agy','bin','agy.exe'),join(home,'.local','bin','agy.exe'),join(home,'.gemini','antigravity-cli','bin','agy.exe'));
  if(process.platform==='darwin')choices.push(...await macPrograms(runtime));
  let path=null;
  for(const choice of choices)if((path=await executableFile(choice)))break;
  cache.set(runtime,{at:Date.now(),path}); return path;
}
export function hostCapabilities(runtime){return {contractVersion:1,headless:!runtimeSuspension(runtime)&&runtimes.includes(runtime),model:true,effort:runtime!=='hermes',resume:['claude','codex'].includes(runtime)?'managed-read-only':false,liveSteer:false,cancel:'process-timeout-only',usage:runtime==='hermes'?'unknown':'structured-result',wake:'new headless turn',safeMode:['claude','codex'].includes(runtime),verification:['claude','codex'].includes(runtime)?'native adapter':'contract implemented; live acceptance pending'};}
export async function runtimeInventory(){
  return Promise.all(runtimes.filter(runtime=>!runtimeSuspension(runtime)).map(async runtime=>({runtime,available:Boolean(await resolveRuntime(runtime)),adapter:['claude','codex'].includes(runtime)?'supported':'experimental',hostCapabilities:hostCapabilities(runtime),modelCatalog:'unknown',quota:'unknown'})));
}
async function recentRows(root){
  let handle;
  try{
    handle=await open(usagePath(root),'r');
    const size=(await handle.stat()).size, length=Math.min(size,1024*1024), bytes=Buffer.alloc(length);
    await handle.read(bytes,0,length,size-length);
    const lines=bytes.toString('utf8').split('\n');if(size>length){lines.shift();let first;try{first=JSON.parse(lines[0]||'{}');}catch{}if(!Number.isFinite(first?.at)||first.at>Date.now()-3600000)throw new Error('Fleet usage window exceeds read limit; execution blocked');}
    return lines.flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
  }catch(e){if(e.code==='ENOENT')return [];throw e;}finally{await handle?.close();}
}
const key=(root,id)=>root+'|'+id;
const bucketKey=(root,id)=>root+'|bucket|'+id;
const bucketRuns=(root,id)=>accountActive.get(bucketKey(root,id))?.size??0;
function snapshots(root,config,rows,now){return new Map(config.accounts.map(a=>[a.id,accountSnapshot(a,config.profiles,rows,{now,activeRuns:bucketRuns(root,a.id)})]));}
function usageSummary(rows,id,since){
  const recent=rows.filter(r=>r.agent===id&&r.at>=since);
  const ends=recent.filter(r=>r.state!=='started');
  const complete=ends.filter(r=>r.state==='completed');
  const cooldownUntil=Math.max(0,...ends.filter(r=>r.failure==='quota'||r.failure==='authentication').map(r=>r.at+(r.failure==='quota'?15:5)*60000))||null;
  const reported=ends.filter(r=>reportedTokenCount(r)!==null);
  const median=values=>{const a=values.sort((x,y)=>x-y);return a.length>=3?a[Math.floor(a.length/2)]:null;};
  return {cooldownUntil, recentTurns:recent.filter(r=>r.state==='started').length,reportedTokens:reported.reduce((n,r)=>n+reportedTokenCount(r),0),unknownUsageTurns:ends.length-reported.length+recent.filter(r=>r.state==='started'&&!ends.some(e=>e.id===r.id)).length,
    durationSamples:complete.length,medianDurationMs:median(complete.map(r=>r.durationMs).filter(Number.isFinite)),medianTokens:median(reported.filter(r=>r.state==='completed').map(reportedTokenCount))};
}
export async function publicFleet(root,{config,own=true}={}){
  config??=await loadFleet(root);
  const rows=await recentRows(root), now=Date.now(), since=now-3600000;
  const accounts=snapshots(root,config,rows,now),capacity=await resourceView(root,config.resources,config.profiles),budget=hostBudget(config.resources,rows,0,now);
  return Promise.all(config.profiles.map(async p=>({
    id:p.id,runtime:p.runtime,model:p.model,effort:p.effort,enabled:p.enabled&&!runtimeSuspension(p.runtime),suspendedReason:runtimeSuspension(p.runtime),roles:p.roles,skills:p.skills,projects:own?p.projects:[],hostCapabilities:hostCapabilities(p.runtime),sessionResume:['claude','codex'].includes(p.runtime),fullOnly:!['claude','codex'].includes(p.runtime),resourceReasons:[...(capacity.profiles[p.id]??[]),...budget.reasons],hostTokensRemaining:budget.remainingReportedTokens,
    available:Boolean(await resolveRuntime(p.runtime,p.executable)),capabilities:p.capabilities,
    priority:p.priority,maxPromptChars:p.maxPromptChars,maxDurationMs:p.maxDurationMs,maxTurnsPerHour:p.maxTurnsPerHour,
    ...usageSummary(rows,p.id,since),maxReportedTokensPerHour:p.maxReportedTokensPerHour,
    account:own&&p.accountBucket?accounts.get(p.accountBucket):null,
    busy:active.has(key(root,p.id)),quota:{status:'unknown',source:'not reported'},
    ...(own?{allowFull:p.allowFull}:{}),
    adapter:runtimeSuspension(p.runtime)?'suspended':['claude','codex'].includes(p.runtime)||(p.adapterOptIn&&p.allowFull&&(p.runtime!=='hermes'||(p.provider&&p.model)))?'supported':'experimental'
  })));
}
// Estimated tokens are advisory, not a provider quota or measured consumption.
const candidateTimeLimitMs = (maxDurationMs, deadline, now) => (
  deadline === null ? (maxDurationMs ?? null) : Math.max(0, Math.min(maxDurationMs ?? Infinity, deadline - now))
);

const turnLimitReached = (c) => c.maxTurnsPerHour != null && c.recentTurns >= c.maxTurnsPerHour;

export function routeFleet(candidates,request={},now=Date.now()){
  const kind=request.kind??'chat';
  if(!kinds.includes(kind))throw new Error('Invalid task kind');
  const chars=request.promptChars??0;
  if(!Number.isInteger(chars)||chars<0||chars>60000)throw new Error('Invalid prompt size');
  const deadline=request.deadline===undefined||request.deadline===null?null:Date.parse(request.deadline);
  if(deadline!==null&&(!Number.isFinite(deadline)||typeof request.deadline!=='string'||!/(Z|[+-]\d\d:\d\d)$/i.test(request.deadline)))throw new Error('Deadline needs an ISO timestamp with offset');
  const strategy=request.strategy??'priority';if(!['priority','fastest','lowest_tokens'].includes(strategy))throw new Error('Invalid routing strategy');
  const decisions=candidates.map(c=>{
    const reasons=[...policyExclusions(request.policy,c,request),...roleExclusions(c,request),...(c.resourceReasons??[])];
    if(request.contextPeers&&!request.contextPeers.includes(c.peer))reasons.push('project context not authorized for peer');
    if(runtimeSuspension(c.runtime))reasons.push(runtimeSuspension(c.runtime));
    if(request.target && c.address!==request.target)reasons.push('not pinned target');
    if(request.runtime&&c.runtime!==request.runtime)reasons.push('runtime mismatch');
    if(request.model&&c.model!==request.model)reasons.push('model mismatch');
    if(!c.enabled)reasons.push('disabled');
    if(!c.available)reasons.push('runtime unavailable');
    if(c.adapter!=='supported')reasons.push('adapter not verified');
    if(request.full&&!c.allowFull)reasons.push('full execution not permitted');
    if(request.resumeFrom&&c.sessionResume!==true)reasons.push('managed session continuation unsupported');
    if(!request.full&&c.fullOnly)reasons.push('runtime requires explicit Full profile and task');
    if(!c.capabilities?.includes(kind))reasons.push('capability mismatch');
    if(c.busy)reasons.push('agent busy');
    if(c.cooldownUntil>now)reasons.push('recent provider block; local cooldown active');
    if(c.accountInvalid)reasons.push('account observation invalid');
    reasons.push(...accountExclusions(c.account,chars,now));
    if(c.sharedCooldownUntil>now)reasons.push('owner-peer shared account cooldown');
    if(turnLimitReached(c))reasons.push('hourly Nexus turn limit');
    if(chars>c.maxPromptChars)reasons.push('prompt exceeds configured limit');
    if(c.hostTokensRemaining!=null&&Math.ceil(chars/3)>c.hostTokensRemaining)reasons.push('estimated prompt exceeds host reported token budget');
    if(c.maxReportedTokensPerHour!=null){if(c.unknownUsageTurns>0)reasons.push('hourly token accounting incomplete');if((c.reportedTokens??0)+Math.ceil(chars/3)>c.maxReportedTokensPerHour)reasons.push('hourly reported token budget');}
    if(c.quota?.status==='reported'&&c.quota.remaining===0)reasons.push('provider quota exhausted');
    if(request.requireKnownQuota){if(c.quota?.status!=='reported')reasons.push('provider quota unknown');else if(!Number.isFinite(c.quota.observedAt)||c.quota.observedAt>now+60000||now-c.quota.observedAt>120000)reasons.push('provider quota observation stale');}
    if(deadline!==null&&(deadline<=now||deadline-now<1000))reasons.push('deadline expired');
    const timeLimitMs=candidateTimeLimitMs(c.maxDurationMs,deadline,now);
    return {address:c.address,runtime:c.runtime,model:c.model,eligible:reasons.length===0,reasons,score:c.priority??0,timeLimitMs,medianDurationMs:c.medianDurationMs??null,medianTokens:c.medianTokens??null,quota:c.quota??{status:'unknown'}};
  }).sort((a,b)=>Number(b.eligible)-Number(a.eligible)||(strategy==='fastest'?(a.medianDurationMs??Infinity)-(b.medianDurationMs??Infinity):strategy==='lowest_tokens'?(a.medianTokens??Infinity)-(b.medianTokens??Infinity):0)||b.score-a.score||a.address.localeCompare(b.address));
  const preferred=request.target??request.policy?.preferredTarget??null;
  const unavailable=request.policy?.onUnavailable??'wait';
  const preferredEligible=preferred&&decisions.some(d=>d.address===preferred&&d.eligible);
  const fallbackAllowed=!request.target&&unavailable==='fallback';
  if(preferred&&(preferredEligible||!fallbackAllowed))for(const d of decisions)if(d.address!==preferred&&d.eligible){d.eligible=false;d.reasons.push(preferredEligible?'preferred agent available':'preferred agent unavailable; fallback not authorized');}
  const chosen=decisions.find(d=>d.eligible)??null;
  const disposition=chosen?'selected':unavailable==='escalate'?'escalate':'waiting';
  const routeReason=chosen?(preferred&&chosen.address!==preferred?'Policy-authorized fallback':preferred?'Selected pinned/preferred agent':'Selected eligible agent by '+strategy):(disposition==='escalate'?'No eligible agent; operator decision required':'No eligible agent; wait for eligibility');
  return {preferredTarget:preferred,disposition,routeReason,policy:'fleet-v1',...(request.policy?{policyDecision:request.policy}:{}),strategy,chosen,candidates:decisions,estimatedInputTokens:Math.ceil(chars/3),estimateBasis:'characters / 3; excludes agent context and output',providerUsage:'unknown unless reported by adapter'};
}
export async function acquireFleetRun(root,p,{promptChars,timeoutMs}={}){
  if(runtimeSuspension(p.runtime))throw Error(runtimeSuspension(p.runtime));
  const k=key(root,p.id);
  if(active.has(k))throw new Error('Agent busy');
  const id=randomUUID(), start=Date.now(), t=performance.now();
  active.set(k,id);
  let reserved=null,releaseResources=null;
  const previous=locks.get(root)??Promise.resolve();
  const admission=previous.catch(()=>{}).then(async()=>{
    const config=await loadFleet(root);
    const current=config.profiles.find(x=>x.id===p.id);
    if(!current||JSON.stringify(current)!==JSON.stringify(p))throw new Error('Agent profile changed; route again');
    const rows=await recentRows(root);
    const budget=hostBudget(config.resources,rows,promptChars??0);if(budget.reasons.length)throw Error(budget.reasons.join('; '));
    releaseResources=await reserveResources(root,id,p,config.resources);
    if(p.accountBucket){
      const a=snapshots(root,config,rows,Date.now()).get(p.accountBucket);
      if(!a)throw new Error('Account bucket unavailable');
      const reasons=accountExclusions(a,promptChars??0);if(reasons.length)throw new Error(reasons.join('; '));
      reserved=bucketKey(root,p.accountBucket);if(!accountActive.has(reserved))accountActive.set(reserved,new Set());accountActive.get(reserved).add(id);
    }
    const usage=usageSummary(rows,p.id,start-3600000);
    if(usage.cooldownUntil>start)throw new Error('Recent provider block; local cooldown active');
    if(p.maxReportedTokensPerHour!=null&&(usage.unknownUsageTurns>0||usage.reportedTokens+Math.ceil((promptChars??0)/3)>p.maxReportedTokensPerHour))throw new Error('Hourly token budget unavailable or exceeded');
    await mkdir(rootDir(root),{recursive:true});
    await appendFile(usagePath(root),JSON.stringify({id,agent:p.id,runtime:p.runtime,model:p.model,bucket:p.accountBucket??null,state:'started',at:start,promptChars,timeoutMs})+'\n');
  });
  locks.set(root,admission);
  const release=()=>{releaseResources?.();if(active.get(k)===id)active.delete(k);if(reserved){const s=accountActive.get(reserved);s?.delete(id);if(s?.size===0)accountActive.delete(reserved);}};
  try{await admission;}catch(e){release();throw e;}finally{if(locks.get(root)===admission)locks.delete(root);}
  let finished=false;
  return {id,async finish(state,usage,failure){
    if(finished)return;finished=true;
    try{await appendFile(usagePath(root),JSON.stringify({id,agent:p.id,runtime:p.runtime,model:p.model,bucket:p.accountBucket??null,state,at:Date.now(),durationMs:Math.round(performance.now()-t),usage:usage??{status:'unknown'},failure:['quota','authentication','timeout','runtime'].includes(failure)?failure:undefined})+'\n');}
    finally{release();}
  }};
}
export async function hostCapacity(root){const config=await loadFleet(root);return {...await resourceView(root,config.resources,config.profiles),budget:hostBudget(config.resources,await recentRows(root),0)};}
export async function fleetHistory(root){return (await recentRows(root)).slice(-100).reverse();}
