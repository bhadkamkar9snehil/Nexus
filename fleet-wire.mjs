// Versioned fleet metadata on a separate peer endpoint. Older receivers refuse it.
import { kinds, runtimes, validAgentId,runtimeSuspension } from './fleet.mjs';
import {cleanAccountSnapshot} from './fleet-accounts.mjs';
import {roleRequirements,tags,roleNames} from './fleet-roles.mjs';
import {validProject} from './fleet-policy.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const validJobId=v=>typeof v==='string'&&uuid.test(v);
const shortModel=v=>v===null||(typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,119}$/.test(v));
const duration=v=>Number.isSafeInteger(v)&&v>=0&&v<=3600000?v:null;
export function cleanWorkspaceEvidence(w){
  if(!w||!validJobId(w.recordId))return null;
  return {recordId:w.recordId,head:typeof w.head==='string'&&/^[a-f0-9]{40}$/.test(w.head)?w.head:null,dirty:w.dirty!==false,branch:typeof w.branch==='string'&&w.branch.length<=200&&!/[\r\n\t]/.test(w.branch)?w.branch:null};
}
export function cleanLineage(x){
  if(x==null)return null;
  const step=v=>typeof v==='string'&&/^[a-z][a-z0-9_-]{0,39}$/.test(v);
  if(!validJobId(x.workflowId)||!step(x.stepId)||x.parentStep!=null&&!step(x.parentStep)||x.parentJobId!=null&&!validJobId(x.parentJobId)||!Number.isInteger(x.generation)||x.generation<0||x.generation>2)throw Error('Invalid workflow lineage');
  return {workflowId:x.workflowId,stepId:x.stepId,parentStep:x.parentStep??null,parentJobId:x.parentJobId??null,generation:x.generation};
}
export function cleanUsage(u){
  const n=v=>Number.isSafeInteger(v)&&v>=0?v:null;
  return {status:u?.status==='reported'&&n(u?.inputTokens)!==null&&n(u?.outputTokens)!==null?'reported':'unknown',inputTokens:n(u?.inputTokens),outputTokens:n(u?.outputTokens),cacheReadTokens:n(u?.cacheReadTokens),cacheCreationTokens:n(u?.cacheCreationTokens),...(Number.isFinite(u?.reportedCostUsd)&&u.reportedCostUsd>=0&&u.reportedCostUsd<=1000000?{reportedCostUsd:u.reportedCostUsd}:{})};
}
export function validateFleetMeta(raw){
  const targetAgent=raw.targetAgent,fromAgent=raw.fromAgent;
  if(targetAgent!==undefined&&!validAgentId(targetAgent))throw new Error('Invalid target agent');
  if(fromAgent!==undefined&&!validAgentId(fromAgent))throw new Error('Invalid source agent');
  let task,result;
  if(raw.task!==undefined){
    const t=raw.task;
    if(!t||!validJobId(t.id)||!kinds.includes(t.kind)||!targetAgent||raw.kind!=='chat'||typeof t.acceptance!=='string'||t.acceptance.length>4000||!t.acceptance.trim())throw new Error('Invalid task assignment');
    if(t.deadline!==null&&t.deadline!==undefined&&(typeof t.deadline!=='string'||!/(Z|[+-]\d\d:\d\d)$/i.test(t.deadline)||!Number.isFinite(Date.parse(t.deadline))))throw new Error('Invalid task deadline');
    if(!Number.isInteger(t.depth)||t.depth<0||t.depth>3)throw new Error('Invalid task depth');
    const role=roleRequirements(t),lineage=cleanLineage(t.lineage);
    if(t.project!=null&&!validProject(t.project))throw new Error('Invalid task project');
    if(t.effort!=null&&!['low','medium','high','max','xhigh'].includes(t.effort))throw new Error('Invalid task effort');
    if(t.resumeFrom!=null&&(!validJobId(t.resumeFrom)||t.full))throw Error('Invalid continuation reference');
    let context;
    if(t.context!=null){const c=t.context;if(!t.project||c.project!==t.project||typeof c.text!=='string'||c.text.length>10000||typeof c.version!=='string'||!/^[a-f0-9]{64}$/.test(c.version))throw new Error('Invalid task context');context={project:c.project,text:c.text,version:c.version};}
    task={id:t.id,kind:t.kind,acceptance:t.acceptance,deadline:t.deadline??null,depth:t.depth,full:t.full===true,...(lineage?{lineage}:{}),...(t.resumeFrom?{resumeFrom:t.resumeFrom}:{}),...(role.role?{role:role.role}:{}),...(role.requiredSkills.length?{requiredSkills:role.requiredSkills}:{}),...(t.project?{project:t.project}:{}),...(t.effort?{effort:t.effort}:{}),...(context?{context}:{})};
  }
  if(raw.result!==undefined){
    const r=raw.result;
    if(!r||!validJobId(r.id)||!['completed','failed','blocked'].includes(r.state)||!fromAgent||raw.kind!=='mail'||!runtimes.includes(r.runtime)||!shortModel(r.model??null))throw new Error('Invalid task result');
    result={id:r.id,state:r.state,runtime:r.runtime,model:r.model??null,executionMs:duration(r.executionMs),usage:cleanUsage(r.usage),...(cleanWorkspaceEvidence(r.workspaceEvidence)?{workspaceEvidence:cleanWorkspaceEvidence(r.workspaceEvidence)}:{}),...(r.resumeAvailable===true?{resumeAvailable:true}:{})};
  }
  if(task&&result)throw new Error('Task and result cannot share a message');
  if(!targetAgent&&!fromAgent&&!result)throw new Error('Missing fleet address');
  return {...(targetAgent?{targetAgent}:{}),...(fromAgent?{fromAgent}:{}),...(task?{task}:{}),...(result?{result}:{})};
}
const nullableClamp=(x,min,max,fallback)=>x===null?null:(Number.isInteger(x)&&x>=min&&x<=max?x:fallback);
export function cleanRemoteProfiles(rows,peer){
  if(!Array.isArray(rows))return [];
  const result=[];
  for(const r of rows.slice(0,24)){
    if(!r||!validAgentId(r.id)||!runtimes.includes(r.runtime)||!shortModel(r.model??null))continue;
    const clamp=(x,min,max,fallback)=>Number.isInteger(x)&&x>=min&&x<=max?x:fallback;
    const account=cleanAccountSnapshot(r.account);
    result.push({account:account?.runtime===r.runtime?account:null,accountInvalid:r.account!=null&&account?.runtime!==r.runtime,address:peer+'/'+r.id,peer,id:r.id,runtime:r.runtime,model:r.model??null,effort:typeof r.effort==='string'?r.effort.slice(0,20):null,
      roles:Array.isArray(r.roles)?r.roles.filter(v=>roleNames.includes(v)).slice(0,6):[],skills:Array.isArray(r.skills)?r.skills.filter(v=>typeof v==='string'&&/^[a-z][a-z0-9_.-]{0,39}$/.test(v)).slice(0,24):[],projects:Array.isArray(r.projects)?r.projects.filter(validProject).slice(0,24):[],available:!runtimeSuspension(r.runtime)&&r.available===true,enabled:!runtimeSuspension(r.runtime)&&r.enabled===true,suspendedReason:runtimeSuspension(r.runtime),sessionResume:r.sessionResume===true,resourceReasons:Array.isArray(r.resourceReasons)?r.resourceReasons.filter(x=>typeof x==='string').slice(0,8).map(x=>x.slice(0,120)):[],hostTokensRemaining:r.hostTokensRemaining==null?null:clamp(r.hostTokensRemaining,0,100000000,0),fullOnly:r.fullOnly===true,adapter:runtimeSuspension(r.runtime)?'suspended':r.adapter==='supported'?'supported':'experimental',busy:r.busy===true,
      capabilities:Array.isArray(r.capabilities)?r.capabilities.filter(x=>kinds.includes(x)):[],
      priority:clamp(r.priority,0,100,0),maxPromptChars:clamp(r.maxPromptChars,200,60000,200),maxDurationMs:nullableClamp(r.maxDurationMs,1000,900000,1000),
      maxTurnsPerHour:nullableClamp(r.maxTurnsPerHour,1,100,1),recentTurns:clamp(r.recentTurns,0,100000,100000),allowFull:r.allowFull===true,
      cooldownUntil:Number.isSafeInteger(r.cooldownUntil)?r.cooldownUntil:null,maxReportedTokensPerHour:r.maxReportedTokensPerHour==null?null:clamp(r.maxReportedTokensPerHour,1,100000000,1),reportedTokens:clamp(r.reportedTokens,0,Number.MAX_SAFE_INTEGER,0),unknownUsageTurns:clamp(r.unknownUsageTurns,0,100000,100000),medianDurationMs:duration(r.medianDurationMs),medianTokens:r.medianTokens==null?null:clamp(r.medianTokens,0,Number.MAX_SAFE_INTEGER,0),
      quota:{status:'unknown',source:'remote provider quota not reported'}});
  }
  return result;
}
export const richReplyGuidance = 'Write the complete reply as Markdown. Lead with the outcome, then use short headings and bullets where they help. Link evidence with descriptive labels. Use language-tagged fences for code, tables for comparisons, and fenced mermaid source with a short caption for diagrams. Keep one-line replies plain and do not wrap the whole reply in a code fence.';
