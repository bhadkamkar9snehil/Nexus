// Versioned fleet metadata on a separate peer endpoint. Older receivers refuse it.
import { kinds, runtimes, validAgentId } from './fleet.mjs';
import {cleanAccountSnapshot} from './fleet-accounts.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const validJobId=v=>typeof v==='string'&&uuid.test(v);
const shortModel=v=>v===null||(typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,119}$/.test(v));
const duration=v=>Number.isSafeInteger(v)&&v>=0&&v<=3600000?v:null;
export function cleanUsage(u){
  const n=v=>Number.isSafeInteger(v)&&v>=0?v:null;
  return {status:u?.status==='reported'?'reported':'unknown',inputTokens:n(u?.inputTokens),outputTokens:n(u?.outputTokens),cacheReadTokens:n(u?.cacheReadTokens),cacheCreationTokens:n(u?.cacheCreationTokens)};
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
    task={id:t.id,kind:t.kind,acceptance:t.acceptance,deadline:t.deadline??null,depth:t.depth,full:t.full===true};
  }
  if(raw.result!==undefined){
    const r=raw.result;
    if(!r||!validJobId(r.id)||!['completed','failed','blocked'].includes(r.state)||!fromAgent||raw.kind!=='mail'||!runtimes.includes(r.runtime)||!shortModel(r.model??null))throw new Error('Invalid task result');
    result={id:r.id,state:r.state,runtime:r.runtime,model:r.model??null,executionMs:duration(r.executionMs),usage:cleanUsage(r.usage)};
  }
  if(task&&result)throw new Error('Task and result cannot share a message');
  if(!targetAgent&&!fromAgent&&!result)throw new Error('Missing fleet address');
  return {...(targetAgent?{targetAgent}:{}),...(fromAgent?{fromAgent}:{}),...(task?{task}:{}),...(result?{result}:{})};
}
export function cleanRemoteProfiles(rows,peer){
  if(!Array.isArray(rows))return [];
  const result=[];
  for(const r of rows.slice(0,24)){
    if(!r||!validAgentId(r.id)||!runtimes.includes(r.runtime)||!shortModel(r.model??null))continue;
    const clamp=(x,min,max,fallback)=>Number.isInteger(x)&&x>=min&&x<=max?x:fallback;
    const account=cleanAccountSnapshot(r.account);
    result.push({account:account?.runtime===r.runtime?account:null,accountInvalid:r.account!=null&&account?.runtime!==r.runtime,address:peer+'/'+r.id,peer,id:r.id,runtime:r.runtime,model:r.model??null,effort:typeof r.effort==='string'?r.effort.slice(0,20):null,
      available:r.available===true,enabled:r.enabled===true,adapter:r.adapter==='supported'?'supported':'experimental',busy:r.busy===true,
      capabilities:Array.isArray(r.capabilities)?r.capabilities.filter(x=>kinds.includes(x)):[],
      priority:clamp(r.priority,0,100,0),maxPromptChars:clamp(r.maxPromptChars,200,60000,200),maxDurationMs:clamp(r.maxDurationMs,1000,900000,1000),
      maxTurnsPerHour:clamp(r.maxTurnsPerHour,1,100,1),recentTurns:clamp(r.recentTurns,0,100000,100000),allowFull:r.allowFull===true,
      cooldownUntil:Number.isSafeInteger(r.cooldownUntil)?r.cooldownUntil:null,maxReportedTokensPerHour:r.maxReportedTokensPerHour==null?null:clamp(r.maxReportedTokensPerHour,1,100000000,1),reportedTokens:clamp(r.reportedTokens,0,Number.MAX_SAFE_INTEGER,0),unknownUsageTurns:clamp(r.unknownUsageTurns,0,100000,100000),medianDurationMs:duration(r.medianDurationMs),medianTokens:r.medianTokens==null?null:clamp(r.medianTokens,0,Number.MAX_SAFE_INTEGER,0),
      quota:{status:'unknown',source:'remote provider quota not reported'}});
  }
  return result;
}
