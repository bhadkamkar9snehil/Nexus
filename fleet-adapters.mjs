// Fixed native-agent adapters. Credentials stay with their installed CLI.
// No Nexus-selected provider/billing fallback. New native adapters require explicit profile opt-in and Full scope.
import { resolveRuntime,runtimeSuspension } from './fleet.mjs';
import {validSessionId} from './fleet-sessions.mjs';
export async function profileCommand(profile,{cwd,full=false,promptFile,resumeSession}={}){
  if(runtimeSuspension(profile.runtime))throw Error(runtimeSuspension(profile.runtime));
  const command=await resolveRuntime(profile.runtime,profile.executable);
  if(!command)throw new Error('Runtime executable unavailable');
  if(full&&!profile.allowFull)throw new Error('Profile does not permit full execution');
  if(resumeSession&&(!validSessionId(resumeSession)||full||!['claude','codex'].includes(profile.runtime)))throw Error('Invalid session continuation');
  const model=profile.model;
  if(profile.runtime==='claude'){
    const args=['-p','--output-format','json'];if(resumeSession)args.push('--resume',resumeSession);
    if(full)args.push('--permission-mode','bypassPermissions');
    else args.push('--tools','Read,Grep,Glob','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--setting-sources','local','--disable-slash-commands','--allowedTools','Read,Grep,Glob');
    if(model)args.push('--model',model);
    if(profile.effort)args.push('--effort',profile.effort);
    return {command,args,format:'claude-json'};
  }
  if(profile.runtime==='codex'){
    const args=resumeSession?['exec','resume','--json','--skip-git-repo-check']:['exec','--json','--skip-git-repo-check'];
    if(full)args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push(...(resumeSession?['-c','sandbox_mode="read-only"']:['--sandbox','read-only']),'--ignore-user-config','-c','approval_policy="never"');
    if(cwd&&!resumeSession)args.push('-C',cwd);
    if(model)args.push('-m',model);
    if(profile.effort)args.push('-c','model_reasoning_effort='+JSON.stringify(profile.effort));
    if(resumeSession)args.push(resumeSession);args.push('-');
    return {command,args,format:'codex-jsonl'};
  }
  if(profile.runtime==='antigravity'){
    if(!full||!profile.adapterOptIn)throw new Error('Antigravity requires explicit Full profile and task');
    const args=['--input-format','stream-json','--output-format','stream-json','--dangerously-skip-permissions'];
    if(model)args.push('--model',model);if(profile.effort)args.push('--effort',profile.effort);
    return {command,args,format:'agy-jsonl',input:'agy-stream'};
  }
  if(profile.runtime==='hermes'){
    if(!full||!profile.adapterOptIn||!profile.provider||!model||!promptFile)throw new Error('Hermes requires Full, explicit provider/model and query file');
    return {command,args:['chat','--oneshot','--quiet','--query-file',promptFile,'--provider',profile.provider,'--model',model],format:'hermes-text',input:'none'};
  }
  throw new Error('Runtime adapter is not verified for unattended dispatch');
}
const number=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const reportedCost=v=>Number.isFinite(v)&&v>=0&&v<=1000000?{reportedCostUsd:v}:{};
export function parseAgentOutput(format,raw){
  try{
    if(format==='claude-json'){
      const obj=JSON.parse(raw);
      if(obj.is_error||typeof obj.result!=='string'||!obj.result.trim())return {error:'Claude returned no successful result',failure:obj.api_error_status===429||obj.api_error==='usage_limit_reached'?'quota':obj.api_error_status===401?'authentication':'runtime'};
      const u=obj.usage??{};
      return {out:obj.result.trim(),sessionId:validSessionId(obj.session_id)?obj.session_id:null,usage:{status:obj.usage?'reported':'unknown',inputTokens:number(u.input_tokens),outputTokens:number(u.output_tokens),cacheReadTokens:number(u.cache_read_input_tokens),cacheCreationTokens:number(u.cache_creation_input_tokens),source:'claude result',...reportedCost(obj.total_cost_usd)}};
    }
    if(format==='codex-jsonl'){
      let out='',usage=null,sessionId=null,completed=false,failed=false,failure='runtime';
      for(const line of raw.split(/\r?\n/)){
        if(!line.trim())continue;
        let row;try{row=JSON.parse(line);}catch{continue;}
        if(row.type==='thread.started'&&validSessionId(row.thread_id))sessionId=row.thread_id;
        if(row.type==='item.completed'&&row.item?.type==='agent_message')out=String(row.item.text??'');
        if(row.type==='turn.completed'){completed=true;usage=row.usage??null;}
        if(row.type==='turn.failed'||row.type==='error'){failed=true;const msg=String(row.error?.message??row.message??'');if(/usage limit|rate.limit|quota|429/i.test(msg))failure='quota';else if(/unauthorized|authentication|401/i.test(msg))failure='authentication';}
      }
      if(failed||!completed||!out.trim())return {error:'Codex returned no successful result',failure};
      return {out:out.trim(),sessionId,usage:{status:usage?'reported':'unknown',inputTokens:number(usage?.input_tokens),outputTokens:number(usage?.output_tokens),cacheReadTokens:number(usage?.cached_input_tokens),source:'codex turn.completed'}};
    }
    if(format==='agy-jsonl'){
      let result=null;for(const line of raw.split(/\r?\n/)){if(!line.trim())continue;const row=JSON.parse(line);if(row.event==='result')result=row.result;}
      if(result?.status!=='SUCCESS'||typeof result.response!=='string'||!result.response.trim()){const msg=String(result?.error??'');return {error:'Antigravity returned no successful result',failure:/quota|rate.limit|429|RESOURCE_EXHAUSTED/i.test(msg)?'quota':/authentication|unauthorized|401/i.test(msg)?'authentication':'runtime'};}
      const u=result.usage;return {out:result.response.trim(),usage:{status:u?'reported':'unknown',inputTokens:number(u?.input_tokens),outputTokens:number(u?.output_tokens),cacheReadTokens:number(u?.cache_read_tokens),source:'antigravity result'}};
    }
    if(format==='hermes-text')return raw.trim()?{out:raw.trim(),usage:{status:'unknown'}}:{error:'Hermes returned no answer',failure:'runtime'};
    return {error:'Unsupported agent output format',failure:'runtime'};
  }catch{return {error:'Agent output did not match its structured response contract'};}
}
