// The final answer is a typed handoff, not a command. The existing coordinator owns all dispatch.
export const handoffMarker='nexus_handoff_v1';
const id=/^[a-z][a-z0-9_-]{0,39}$/;
const sha=/^[0-9a-f]{40}$/;
const project=/^[\w.-]+(?:\/[\w.-]+)+$/;
const string=(v,max,label)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('Invalid '+label);return v.trim()};
export function ciPolicy(raw){
 if(raw==null)return null;
 if(!raw||typeof raw!=='object'||typeof raw.project!=='string'||!project.test(raw.project)||raw.project.length>200)throw Error('CI requires exact GitLab project path');
 const jobs=raw.requiredJobs??[];
 if(!Array.isArray(jobs)||jobs.length>12||jobs.some(x=>typeof x!=='string'||!x.trim()||x.length>80)||new Set(jobs).size!==jobs.length)throw Error('Invalid required CI jobs');
 return {project:raw.project,requiredJobs:jobs,repair:raw.repair===true,...(raw.requireMergeRequest===true?{requireMergeRequest:true}:{}),...(raw.apiRead===true?{apiRead:true,failureLogs:raw.failureLogs===true}:{})};
}
export function handoffInstructions({expand=false,ci=null}={}){
 if(!expand&&!ci)return '';
 return '\n\nReturn ONLY a JSON object with schema "'+handoffMarker+'", summary (string), evidence (array of strings with exact references), and nextSteps (array). Evidence must describe observed results. '+(expand?'You may propose up to four additional tasks as nextSteps with id, goal, acceptance, kind, optional role, requiredSkills, dependsOn (sibling IDs only), resources, full, review. New tasks run after this step. Existing downstream steps wait for them. Do not include new authorization. ':'Set nextSteps to []. ')+(ci?'Include ci: {project, sha, pipelineId} for the exact commit and pipeline you actually initiated or observed, in project '+ci.project+'. Nexus checks independent GitLab evidence, not your assertion. '+(ci.requireMergeRequest?'Include ci.mrIid for the matching merge request in the same project. ':'')+'Do not merge, force push, publish or deploy as part of this CI handoff. ':'Omit ci.')+'\nDo not put other text outside the JSON object.';
}
function parseCI(h){
 let ci=null;
 if(h.ci!=null){
  const c=h.ci;if(!c||typeof c.project!=='string'||!project.test(c.project)||!sha.test(c.sha??'')||!Number.isSafeInteger(c.pipelineId)||c.pipelineId<1)throw Error('Invalid CI reference');
  if(c.mrIid!=null&&(!Number.isSafeInteger(c.mrIid)||c.mrIid<1))throw Error('Invalid merge request IID');
  ci={project:c.project,sha:c.sha,pipelineId:c.pipelineId,...(c.mrIid?{mrIid:c.mrIid}:{})};
 }
 return ci;
}
export function parseHandoff(answer){
 if(typeof answer!=='string'||answer.length>60000)throw Error('Invalid handoff length');
 // Native adapters may append a workspace note; accept only that exact footer, not arbitrary extra prose.
 const raw=answer.replace(/\n\nNexus workspace record: [a-f0-9-]{36}(?: \(branch nexus\/fleet\/[a-f0-9-]{36}\))?$/,'').trim();
 const clean=raw.replace(/^`{3}json\s*\r?\n([\s\S]*?)\r?\n`{3}$/i,'$1');
 let h;try{h=JSON.parse(clean)}catch{throw Error('Expected structured JSON handoff')}
 if(h?.schema!==handoffMarker)throw Error('Unknown handoff schema');
 const summary=string(h.summary,8000,'summary');
 if(!Array.isArray(h.evidence)||h.evidence.length<1||h.evidence.length>12)throw Error('Handoff requires evidence references');
 const evidence=h.evidence.map(v=>string(v,1000,'evidence'));
 const next=h.nextSteps??[];
 if(!Array.isArray(next)||next.length>4)throw Error('Maximum four children per handoff');
 const nextSteps=next.map(s=>{
  if(!s||!id.test(s.id??''))throw Error('Invalid child ID');
  const deps=s.dependsOn??[];
  if(!Array.isArray(deps)||deps.length>3||deps.some(d=>!id.test(d))||new Set(deps).size!==deps.length)throw Error('Invalid child dependencies');
  return {id:s.id,goal:string(s.goal,6000,'child goal'),acceptance:string(s.acceptance,2000,'child acceptance'),kind:s.kind,role:s.role,requiredSkills:s.requiredSkills,dependsOn:deps,resources:s.resources??[],full:s.full===true,review:s.review===true};
 });
 const ci=parseCI(h);
 return {schema:handoffMarker,summary,evidence,nextSteps,ci};
}
export function pipelineEvidence(events,reference,policy){
 const matching=events.filter(e=>e.data?.kind==='pipeline'&&e.data.project===reference.project&&e.data.pipelineId===reference.pipelineId&&e.data.sha===reference.sha);
 // Only final status observations count; contradictory terminal observations are not silently resolved.
 const final=matching.filter(e=>['success','failed','canceled','skipped'].includes(e.data.status));
 if(!final.length)return {state:'waiting',reason:'Awaiting exact GitLab pipeline terminal event'};
 const states=new Set(final.map(e=>e.data.status));
 if(states.size!==1)return {state:'conflict',reason:'Conflicting terminal pipeline evidence'};
 const event=final.findLast(e=>e.data.source==='gitlab-api')??final.at(-1),data=event.data,jobs=data.jobs??[];
 const evidence={...reference,status:data.status,eventId:event.eventId,observedAt:event.timestamp,source:data.source??'webhook',jobs};
 if(data.status!=='success')return {state:'failed',evidence,reason:'Pipeline '+data.status};
 if(policy.requiredJobs.some(name=>!jobs.some(j=>j.name===name)||jobs.some(j=>j.name===name&&j.status!=='success')))return {state:'waiting',evidence,reason:'Required successful CI job evidence missing'};
 if(policy.requireMergeRequest&&!reference.mrIid)return {state:'failed',evidence,reason:'Required merge request reference missing'};
 if(reference.mrIid){const mr=events.filter(e=>e.data?.kind==='merge_request'&&e.data.project===reference.project&&e.data.mrIid===reference.mrIid).sort((a,b)=>(a.data.updatedAt??0)-(b.data.updatedAt??0)).at(-1);if(!mr||mr.data.sha!==reference.sha)return {state:'waiting',evidence,reason:'Awaiting exact merge request evidence'};evidence.mergeRequest={iid:reference.mrIid,sha:reference.sha,status:mr.data.status,eventId:mr.eventId,source:mr.data.source??'webhook'};if(mr.data.status!=='opened')return {state:'waiting',evidence,reason:'Merge request is not open for review'};}
 return {state:'passed',evidence,reason:'Exact pipeline and configured jobs passed'};
}
