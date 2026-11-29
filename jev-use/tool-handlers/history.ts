import {queryRunHistory} from '../../run-history.mjs';
import {listTaskViews,validTaskId} from '../task-state.mjs';
import {tools} from '../tool-catalog.js';
import type {ToolRegistry} from '../tool-registry.js';
import type {ToolInvocation} from '../tool-context.js';

const knownTools=tools.map(t=>t.name);
function assignmentScope(){
  const agentId=process.env.NEXUS_FLEET_AGENT;
  return agentId?{agentId,jobId:process.env.NEXUS_FLEET_JOB_ID??null}:null;
}
type TaskView={taskId?:string;traceId?:string;state?:string;createdAt?:number;updatedAt?:number;exitCode?:number};
const numeric=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
const taskState=(v:unknown)=>['working','completed','cancelled','error','unconfirmed'].includes(String(v))?v:'unknown';
async function traceTasks(traceId:string,allowed:Set<string>|null){
  try{
    const tasks=(await listTaskViews() as TaskView[]).filter(t=>t.traceId===traceId&&validTaskId(t.taskId)&&(!allowed||allowed.has(t.taskId!)));
    return {tasks:tasks.slice(0,100).map(t=>({taskId:t.taskId,traceId,state:taskState(t.state),createdAt:numeric(t.createdAt),updatedAt:numeric(t.updatedAt),exitCode:numeric(t.exitCode)})),taskCoverage:'bounded local task registry; missing records remain unknown',tasksTruncated:tasks.length>100};
  }catch{return {tasks:[],taskCoverage:'unavailable',tasksTruncated:false}}
}
export function registerHistoryTools(registry:ToolRegistry<ToolInvocation>){
  registry.bind('nexus_get_recent_calls',async({root,args})=>
    JSON.stringify(await queryRunHistory(root,{source:'mcp',...args},{tools:knownTools,scope:assignmentScope()})));
  registry.bind('nexus_get_trace',async({root,args,required})=>{
    const traceId=required('trace_id',32),scope=assignmentScope();
    const result=await queryRunHistory(root,{...args,trace_id:traceId},{tools:knownTools,scope});
    const ids=new Set(result.rows.flatMap(r=>r.taskId?[r.taskId]:[]));
    const tasks=await traceTasks(traceId,scope?ids:null);
    return JSON.stringify({...result,traceId,...tasks});
  });
}
