import {queryRunHistory} from '../../run-history.mjs';
import {reviewRuns} from '../../agent-review.mjs';
import {listTaskViews,validTaskId} from '../task-state.mjs';
import {tools} from '../tool-catalog.js';
import type {ToolRegistry} from '../tool-registry.js';
import type {ToolInvocation} from '../tool-context.js';

const knownTools=tools.map(t=>t.name);
type TaskView={taskId?:string;traceId?:string;state?:string;createdAt?:number;updatedAt?:number;exitCode?:number};
const numeric=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
const taskState=(v:unknown)=>['working','completed','cancelled','error','unconfirmed'].includes(String(v))?v:'unknown';
async function traceTasks(traceId:string){
  try{
    const tasks=(await listTaskViews() as TaskView[]).filter(t=>t.traceId===traceId&&validTaskId(t.taskId));
    return {tasks:tasks.slice(0,100).map(t=>({taskId:t.taskId,traceId,state:taskState(t.state),createdAt:numeric(t.createdAt),updatedAt:numeric(t.updatedAt),exitCode:numeric(t.exitCode)})),taskCoverage:'bounded local task registry; missing records remain unknown',tasksTruncated:tasks.length>100};
  }catch{return {tasks:[],taskCoverage:'unavailable',tasksTruncated:false}}
}
const SCOPES=['session','client','all'];
async function reviewCalls({root,args,client,connection}:ToolInvocation){
  const {hours=24,limit=8,scope=args.client?'client':'all'}=args as {hours?:number;limit?:number;scope?:string};
  if(!Number.isInteger(hours)||hours<1||hours>720)throw Error('hours must be 1-720');
  if(!Number.isInteger(limit)||limit<1||limit>30)throw Error('limit must be 1-30');
  if(!SCOPES.includes(scope))throw Error('scope must be session, client or all');
  return JSON.stringify(await reviewRuns(root,{hours,limit,scope,client:args.client?String(args.client):scope==='client'?client:undefined,connection}));
}
export function registerHistoryTools(registry:ToolRegistry<ToolInvocation>){
  registry.bind('nexus_review',reviewCalls);
  registry.bind('nexus_get_recent_calls',async({root,args})=>
    JSON.stringify(await queryRunHistory(root,{source:'mcp',...args},{tools:knownTools})));
  registry.bind('nexus_get_trace',async({root,args,required})=>{
    const traceId=required('trace_id',32);
    const result=await queryRunHistory(root,{...args,trace_id:traceId},{tools:knownTools});
    const tasks=await traceTasks(traceId);
    return JSON.stringify({...result,traceId,...tasks});
  });
}
