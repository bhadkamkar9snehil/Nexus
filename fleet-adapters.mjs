// Fixed native-agent adapters. Credentials stay with their installed CLI.
// No provider/billing fallback; experimental hosts are inventory-only until their contract is verified.
import { resolveRuntime } from './fleet.mjs';
export async function profileCommand(profile,{cwd,full=false}={}){
  const command=await resolveRuntime(profile.runtime,profile.executable);
  if(!command)throw new Error('Runtime executable unavailable');
  if(full&&!profile.allowFull)throw new Error('Profile does not permit full execution');
  const model=profile.model;
  if(profile.runtime==='claude'){
    const args=['-p','--output-format','json'];
    if(full)args.push('--permission-mode','bypassPermissions');
    else args.push('--tools','Read,Grep,Glob','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--setting-sources','local','--disable-slash-commands','--allowedTools','Read,Grep,Glob');
    if(model)args.push('--model',model);
    if(profile.effort)args.push('--effort',profile.effort);
    return {command,args,format:'claude-json'};
  }
  if(profile.runtime==='codex'){
    const args=['exec','--json','--skip-git-repo-check'];
    if(full)args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('--sandbox','read-only','--ignore-user-config','-c','approval_policy="never"');
    if(cwd)args.push('-C',cwd);
    if(model)args.push('-m',model);
    if(profile.effort)args.push('-c','model_reasoning_effort='+JSON.stringify(profile.effort));
    args.push('-');
    return {command,args,format:'codex-jsonl'};
  }
  throw new Error('Runtime adapter is not verified for unattended dispatch');
}
const number=v=>Number.isSafeInteger(v)&&v>=0?v:null;
export function parseAgentOutput(format,raw){
  try{
    if(format==='claude-json'){
      const obj=JSON.parse(raw);
      if(obj.is_error||typeof obj.result!=='string')return {error:'Claude returned no successful result',failure:obj.api_error_status===429||obj.api_error==='usage_limit_reached'?'quota':obj.api_error_status===401?'authentication':'runtime'};
      const u=obj.usage??{};
      return {out:obj.result.trim(),usage:{status:obj.usage?'reported':'unknown',inputTokens:number(u.input_tokens),outputTokens:number(u.output_tokens),cacheReadTokens:number(u.cache_read_input_tokens),cacheCreationTokens:number(u.cache_creation_input_tokens),source:'claude result'}};
    }
    if(format==='codex-jsonl'){
      let out='',usage=null,failed=false,failure='runtime';
      for(const line of raw.split(/\r?\n/)){
        if(!line.trim())continue;
        let row;try{row=JSON.parse(line);}catch{continue;}
        if(row.type==='item.completed'&&row.item?.type==='agent_message')out=String(row.item.text??'');
        if(row.type==='turn.completed')usage=row.usage??null;
        if(row.type==='turn.failed'||row.type==='error'){failed=true;const msg=String(row.error?.message??row.message??'');if(/usage limit|rate.limit|quota|429/i.test(msg))failure='quota';else if(/unauthorized|authentication|401/i.test(msg))failure='authentication';}
      }
      if(failed||!out)return {error:'Codex returned no successful result',failure};
      return {out:out.trim(),usage:{status:usage?'reported':'unknown',inputTokens:number(usage?.input_tokens),outputTokens:number(usage?.output_tokens),cacheReadTokens:number(usage?.cached_input_tokens),source:'codex turn.completed'}};
    }
    return {out:raw.trim(),usage:{status:'unknown'}};
  }catch{return {error:'Agent output did not match its structured response contract'};}
}
