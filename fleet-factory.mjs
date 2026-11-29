// One coordinator; explicit GitLab project and commit-pinned factory source.
// No token in a rule, agent prompt, job ledger or desktop response.
const projectPattern=/^[-\w.]+(?:\/[-\w.]+)+$/;
const shaPattern=/^[a-f0-9]{40}$/;
const pathPattern=/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/;
const bounded=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max;
const safePath=v=>bounded(v,240)&&pathPattern.test(v)&&v.split('/').every(p=>p!=='.'&&p!=='..');
const label=v=>bounded(v,80)&&!/[\r\n,]/.test(v);
export function factorySource(raw){
 if(!raw||!projectPattern.test(raw.project??'')||!shaPattern.test(raw.ref??'')||!safePath(raw.file))throw Error('Factory needs an exact project, full commit SHA and repository file');
 return {project:raw.project,ref:raw.ref,file:raw.file};
}
export function factorySnapshot(raw){
 const source=factorySource(raw.source);
 if(!safePath(raw.instructionsFile)||!label(raw.doingLabel)||!label(raw.handbackLabel)||raw.doingLabel===raw.handbackLabel||!Array.isArray(raw.evaluations)||!raw.evaluations.length||raw.evaluations.length>8||raw.evaluations.some(x=>!bounded(x,300)))throw Error('Factory needs instructions file, distinct labels and 1–8 evaluation criteria');
 return {source,instructionsFile:raw.instructionsFile,doingLabel:raw.doingLabel,handbackLabel:raw.handbackLabel,closeOnSuccess:raw.closeOnSuccess===true,evaluations:raw.evaluations};
}
export function gitlabFactoryClient({base=process.env.NEXUS_FACTORY_GITLAB_URL,token=process.env.NEXUS_FACTORY_GITLAB_TOKEN,fetcher=fetch,timeoutMs=15000}={}){
 if(!base||!token)throw Error('Configure coordinator NEXUS_FACTORY_GITLAB_URL and NEXUS_FACTORY_GITLAB_TOKEN');
 let origin;try{origin=new URL(base)}catch{throw Error('Invalid factory GitLab URL')}
 if(!['https:','http:'].includes(origin.protocol)||origin.username||origin.password||origin.search||origin.hash)throw Error('Invalid factory GitLab URL');
 const prefix=origin.href.replace(/\/+$/,'')+'/api/v4';
 return async function api(project,path,{method='GET',body,textLimit}={}){
  if(!projectPattern.test(project))throw Error('Invalid factory project');
  const response=await fetcher(prefix+'/projects/'+encodeURIComponent(project)+path,{method,headers:{'PRIVATE-TOKEN':token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok)throw Error('GitLab factory '+method+' HTTP '+response.status);
  if(textLimit!==undefined){if(method!=='GET'||!Number.isInteger(textLimit)||textLimit<1||textLimit>65536)throw Error('Invalid bounded GitLab text read');const reader=response.body.getReader(),chunks=[];let size=0;try{while(size<textLimit){const {done,value}=await reader.read();if(done)break;const chunk=value.subarray(0,textLimit-size);chunks.push(Buffer.from(chunk));size+=chunk.length;}}finally{await reader.cancel().catch(()=>{});}return Buffer.concat(chunks).toString('utf8');}
  return response.json();
 };
}
async function file(api,source,path,max){
 const data=await api(source.project,'/repository/files/'+encodeURIComponent(path)+'?ref='+source.ref);
 if(data.commit_id!==source.ref||data.encoding!=='base64'||!Number.isSafeInteger(data.size)||data.size<1||data.size>max||typeof data.content!=='string'||data.content.length>max*2)throw Error('Invalid or oversized pinned factory source');
 const content=Buffer.from(data.content,'base64');if(content.length!==data.size)throw Error('Factory source size mismatch');
 return content.toString('utf8');
}
export async function importFactory(raw,{api=gitlabFactoryClient()}={}){
 const source=factorySource(raw.factorySource);
 if(source.project!==raw.gitlabProject)throw Error('Factory source must be in the triggering project');
 const info=await api(source.project,'');if(info.path_with_namespace!==source.project)throw Error('Factory project identity mismatch');
 const def=JSON.parse(await file(api,source,source.file,16000));
 if(def.schema!==1||!label(def.label)||!bounded(def.acceptance,3000)||!bounded(def.target,130)||!bounded(def.kind,40))throw Error('Invalid factory definition');
 const factory=factorySnapshot({...def,source});
 if([factory.doingLabel,factory.handbackLabel].includes(def.label))throw Error('Trigger and lifecycle labels must be distinct');
 const goal=await file(api,source,factory.instructionsFile,8000);
 return {...raw,type:'gitlab-issue',gitlabProject:source.project,label:def.label,target:def.target,kind:def.kind,goal,acceptance:def.acceptance,full:def.full===true,project:def.project??null,maxPerDay:def.maxPerDay??4,deadlineMinutes:def.deadlineMinutes??60,factory,factorySource:source};
}
const issuePath=run=>'/issues/'+run.event.iid;
async function issue(api,run){
 const data=await api(run.event.project,issuePath(run));
 if(data.iid!==run.event.iid||!Array.isArray(data.labels))throw Error('GitLab issue identity mismatch');
 return data;
}
export async function factoryDoing(api,run,rule){const current=await issue(api,run);return current.labels.includes(rule.factory.doingLabel);}
export async function markFactoryDoing(api,run,rule){
 const current=await issue(api,run);
 if(current.state!=='opened'||!current.labels.includes(rule.label)||current.labels.includes(rule.factory.handbackLabel))throw Error('Issue is no longer eligible');
 // The label PUT is idempotent, including recovery after a lost response.
 if(!current.labels.includes(rule.factory.doingLabel)){const updated=await api(run.event.project,issuePath(run),{method:'PUT',body:{add_labels:rule.factory.doingLabel}});if(updated.iid!==run.event.iid||!updated.labels?.includes(rule.factory.doingLabel))throw Error('Doing label not confirmed');}
}
const secretPattern=/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|api[_ -]?key|access[_ -]?token|authorization|secret)\s*[:=]\s*["']?[^\s,;]{6,}|\b(?:glpat-|gh[pousr]_|sk-)[a-zA-Z0-9_-]{12,}/i;
export function factoryReport(run,rule,job){
 const answer=String(job?.result?.answer??run.reason??'No confirmed execution result').slice(0,10000);
 const redacted=secretPattern.test(answer);
 const completed=job?.state==='completed'&&!redacted&&/\nNEXUS_FACTORY_OUTCOME:\s*complete\s*$/i.test(answer);
 // A model result is evidence reported by the agent, not independent verification.
 const close=Boolean(rule.factory.closeOnSuccess&&completed);
 const marker='<!-- nexus-factory:'+run.key+' -->';
 const body=marker+'\nNexus factory '+rule.id+' / '+String(run.jobState??run.state)+'\nAgent: '+rule.target+'\nFleet job: '+(run.jobId??'Not dispatched')+'\nDefinition: '+rule.factory.source.ref+' / '+rule.factory.source.file+'\n\n'+(redacted?'Result withheld: possible credential content. Review locally.':answer)+'\n\nDisposition: '+(close?'Close under configured factory policy.':'Hand back to project owner.')+'\nAgent-reported result; not independent verification.';
 return {marker,body,close};
}
export async function findFactoryNote(api,run,report){
 for(let page=1;page<=10;page++){
  const rows=await api(run.event.project,issuePath(run)+'/notes?sort=desc&order_by=created_at&per_page=100&page='+page);
  if(!Array.isArray(rows))throw Error('Invalid GitLab notes response');
  const found=rows.find(n=>n.body===report.body&&Number.isSafeInteger(n.id));if(found)return found.id;
  if(rows.length<100)return null;
 }
 throw Error('Factory note history exceeds bounded reconciliation; inspect issue manually');
}
export async function finishFactoryIssue(api,run,rule,close){
 const current=await issue(api,run),body={remove_labels:rule.factory.doingLabel};
 if(close&&current.state==='opened')body.state_event='close';
 else if(!close)body.add_labels=rule.factory.handbackLabel;
 const updated=await api(run.event.project,issuePath(run),{method:'PUT',body});
 if(updated.iid!==run.event.iid||!Array.isArray(updated.labels)||updated.labels.includes(rule.factory.doingLabel)||(close?updated.state!=='closed':!updated.labels.includes(rule.factory.handbackLabel)))throw Error('Factory issue disposition not confirmed');
}
