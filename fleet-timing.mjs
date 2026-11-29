// Task timing from local durable records only. No peer timestamps treated as local clocks.
import {fleetJob} from './fleet-jobs.mjs';
import {getWorkflow} from './fleet-workflows.mjs';
const remaining=(at,now)=>Number.isFinite(at)?{status:'known',deadline:new Date(at).toISOString(),remaining_ms:at-now,expired:at<=now,source:'local persisted deadline'}:{status:'unknown',remaining_ms:null};
export async function fleetTiming(root,{jobId,workflowId,stepId,project,agent,now=Date.now()}={}){
 if(Boolean(jobId)===Boolean(workflowId))throw Error('Specify one fleet job or workflow');
 let row,deadline,start,finish,state,executionMs;
 if(jobId){
  row=await fleetJob(root,jobId);if(!row)throw Error('Task not found');
  const p=row.request?.project??row.project??null;
  if(agent&&(p?project!==p:row.target!==agent&&!row.target?.endsWith('/'+agent)))throw Error('Task not found');
  deadline=Date.parse(row.request?.deadline??row.deadline??'');start=row.createdAt;state=row.state;
  finish=['completed','failed','blocked'].includes(state)?row.updatedAt:null;executionMs=row.result?.executionMs;
 }else{
  row=await getWorkflow(root,workflowId);if(agent&&(row.project??null)!==(project||null))throw Error('Workflow not found');
  const s=stepId?row.steps.find(x=>x.id===stepId):null;if(stepId&&!s)throw Error('Step not found');
  deadline=Date.parse(row.deadline);start=s?.startedAt??(s?null:row.createdAt);state=s?.state??row.state;
  finish=(s?['accepted','failed','cancelled','skipped','rejected','replaced'].includes(state):['completed','failed','cancelled'].includes(state))?(s?.updatedAt??row.updatedAt):null;executionMs=s?.result?.executionMs;
 }
 return {job_id:jobId??null,workflow_id:workflowId??null,step_id:stepId??null,state,created_at:Number.isFinite(start)?new Date(start).toISOString():null,elapsed_ms:Number.isFinite(start)?(finish??now)-start:null,execution_ms:Number.isFinite(executionMs)?executionMs:null,execution_source:Number.isFinite(executionMs)?'executor monotonic duration, reported by executing host':'unknown',remaining:remaining(deadline,now),source:'coordinator local wall clock',uncertainty:'Elapsed and remaining may change with local OS clock adjustment; remote clock skew is unknown. Execution duration is independent of cross-host timestamps.',quota_reset:{status:'unknown',remaining_ms:null,reset_at:null,reason:'No provider reset timestamp reported'}};
}
