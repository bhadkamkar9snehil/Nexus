// Read-only, exact-reference reconciliation. No CI creation or MR mutation.
import {gitlabFactoryClient} from './fleet-factory.mjs';
const finals=['success','failed','canceled','skipped'];
const positive=v=>Number.isSafeInteger(v)&&v>0;
const clean=v=>String(v??'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,120);
const sensitive=/password|passwd|secret|token|authorization|api[-_ ]?key|private[-_ ]?key|glpat-|gh[pousr]_|sk-[a-z0-9_-]{12,}|https?:\/\/[^\s/@]+:[^\s/@]+@/i;
export function failureExcerpt(text){
 return String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/).filter(line=>!sensitive.test(line)&&/\b(error|fail(?:ed|ure)?|exception|fatal|assertion)\b/i.test(line)).slice(-16).map(line=>clean(line)).join('\n').slice(0,1600);
}
export function ciReader({base=process.env.NEXUS_CI_GITLAB_URL,token=process.env.NEXUS_CI_GITLAB_TOKEN,fetcher=fetch}={}){
 if(!base||!token)return null;
 return gitlabFactoryClient({base,token,fetcher,timeoutMs:4000});
}
export async function readCI(api,reference,policy,{now=Date.now()}={}){
 if(!api||reference.project!==policy.project)return [];
 const project=reference.project, pipeline=await api(project,'/pipelines/'+reference.pipelineId);
 if(pipeline.id!==reference.pipelineId||pipeline.sha!==reference.sha||!positive(pipeline.project_id))throw Error('GitLab pipeline identity mismatch');
 const events=[];
 if(finals.includes(pipeline.status)){
  const jobs=[];
  for(let page=1;page<=3;page++){
   const rows=await api(project,'/pipelines/'+reference.pipelineId+'/jobs?include_retried=false&per_page=100&page='+page);
   if(!Array.isArray(rows)||rows.length>100)throw Error('Invalid GitLab jobs response');
   for(const j of rows){
    if(!positive(j.id)||!j.name||j.commit?.id!==reference.sha||j.pipeline?.id!==reference.pipelineId)throw Error('GitLab job identity mismatch');
    jobs.push({id:j.id,name:clean(j.name),status:clean(j.status),stage:clean(j.stage),duration:Number.isFinite(j.duration)?j.duration:null,artifacts:(Array.isArray(j.artifacts)?j.artifacts:[]).slice(0,8).map(a=>({type:clean(a.file_type),filename:sensitive.test(String(a.filename??''))?'Withheld':clean(a.filename),size:Number.isSafeInteger(a.size)?a.size:null}))});
   }
   if(rows.length<100)break;
   if(page===3)throw Error('GitLab job evidence exceeds bounded lookup');
  }
  if(policy.failureLogs&&pipeline.status==='failed'){
   for(const j of jobs.filter(x=>x.status==='failed').slice(0,2)){
    try{j.failureExcerpt=failureExcerpt(await api(project,'/jobs/'+j.id+'/trace',{textLimit:65536}));}catch{j.failureExcerpt='Failure log unavailable';}
   }
  }
  events.push({eventId:'api-pipeline-'+pipeline.id+'-'+now,timestamp:new Date(now).toISOString(),data:{kind:'pipeline',project,pipelineId:pipeline.id,sha:pipeline.sha,status:pipeline.status,jobs,source:'gitlab-api'}});
 }
 if(reference.mrIid){
  const mr=await api(project,'/merge_requests/'+reference.mrIid);
  if(mr.iid!==reference.mrIid||mr.sha!==reference.sha||!positive(mr.source_project_id)||mr.source_project_id!==mr.target_project_id||mr.source_project_id!==pipeline.project_id)throw Error('GitLab merge request identity mismatch');
  events.push({eventId:'api-mr-'+mr.iid+'-'+now,timestamp:new Date(now).toISOString(),data:{kind:'merge_request',project,mrIid:mr.iid,sha:mr.sha,status:clean(mr.state),updatedAt:Date.parse(mr.updated_at)||null,source:'gitlab-api'}});
 }
 return events;
}
