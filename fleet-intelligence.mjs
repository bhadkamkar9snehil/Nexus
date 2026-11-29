// Jev is optional. It ranks only the deterministic eligible set and never grants authority.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exec=promisify(execFile);
export async function jevRank(root,args){
 const dir=await mkdtemp(join(tmpdir(),'nexus-jev-route-'));
 try{
  const path=join(dir,'args.json');await writeFile(path,JSON.stringify(args),{mode:0o600});
  const {stdout}=await exec(process.execPath,[join(root,'jev-use','fleet-jev-worker.mjs'),path],{cwd:root,windowsHide:true,timeout:20000,maxBuffer:256*1024});
  return JSON.parse(stdout);
 }finally{await rm(dir,{recursive:true,force:true}).catch(()=>{})}
}
export async function semanticRoute(root,decision,agents,request,{judge=jevRank}={}){
 if(!request.semanticHint)return decision;
 const baseline=decision.chosen,eligible=decision.candidates.filter(c=>c.eligible).slice(0,12);
 const fallback=reason=>({...decision,semantic:{status:'fallback',reason,baseline:baseline?.address??null,selected:baseline?.address??null}});
 if(request.target||decision.preferredTarget===baseline?.address)return fallback('Pinned or preferred target takes precedence');
 if(eligible.length<2)return fallback('Fewer than two eligible agents');
 if(process.env.NEXUS_SEMANTIC_OUTBOUND!=='1'||!request.confirmSemanticUpload)return fallback('External semantic inference not authorized');
 // Only the explicitly approved task hint and configured capability metadata leave this device.
 // Never send goal, project, paths, prompts, knowledge records, addresses, credentials or account IDs.
 const byId=new Map();
 const candidates=eligible.map((c,i)=>{
  const id='candidate-'+i,a=agents.find(x=>x.address===c.address);byId.set(id,c);
  return {id,text:JSON.stringify({runtime:a?.runtime,model:a?.model,effort:a?.effort,roles:a?.roles??[],skills:a?.skills??[],capabilities:a?.capabilities??[],medianDurationMs:c.medianDurationMs,medianTokens:c.medianTokens})};
 });
 try{
  const answer=await judge(root,{mode:'feature_discovery',query:request.semanticHint,candidates,threshold:0.8,confirm_upload:true});
  if(answer?.status!=='done'||!Array.isArray(answer.judgments)||answer.judgments.length!==eligible.length)return fallback('Invalid semantic result');
  const seen=new Set(),judgments=[];
  for(const j of answer.judgments){if(!byId.has(j.id)||seen.has(j.id)||!Number.isFinite(j.probability)||j.probability<0||j.probability>1)return fallback('Invalid semantic candidate');seen.add(j.id);judgments.push({id:j.id,address:byId.get(j.id).address,probability:j.probability});}
  judgments.sort((a,b)=>b.probability-a.probability);
  const first=judgments[0],second=judgments[1];
  if(first.probability<0.8||first.probability-second.probability<0.1)return {...fallback('Insufficient confidence or separation'),semantic:{...fallback('Insufficient confidence or separation').semantic,judgments}};
  const chosen=byId.get(first.id);
  return {...decision,chosen,routeReason:'Jev-ranked eligible candidate (deterministic policy preserved)',semantic:{status:'selected',baseline:baseline.address,selected:chosen.address,model:typeof answer.model==='string'?answer.model.slice(0,80):null,judgments,scope:'eligible candidates only; approved hint and capability metadata'}};
 }catch{return fallback('Semantic service unavailable or malformed response')}
}
