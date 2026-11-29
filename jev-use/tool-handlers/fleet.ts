import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';
import {recommendTools} from '../tool-recommendation.js';

// Managed agent project scope is inherited from its assignment, not from a new prompt.
function inheritedProject(project:unknown){
 if(!process.env.NEXUS_FLEET_AGENT)return project;
 const assigned=process.env.NEXUS_FLEET_PROJECT||undefined;
 if(project!=null&&project!==assigned)throw Error('Project outside managed agent assignment');
 return assigned;
}
function checkProject(project:unknown){
 if(process.env.NEXUS_FLEET_AGENT&&(!process.env.NEXUS_FLEET_PROJECT||project!==process.env.NEXUS_FLEET_PROJECT))throw new Error('Project outside managed agent assignment');
}
function jobDetailPath(id:string,action:string){
  return '/api/fleet/jobs/'+encodeURIComponent(id)+(action==='context_refresh'?'?context=refresh':'');
}
export function registerFleetTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('nexus_fleet', async ({args,addUsage})=>{
    const action=args.action??'inventory';
    if(action==='tool_recommend')return JSON.stringify(await recommendTools(args,addUsage));
    const port=Number(process.env.NEXUS_MONITOR_PORT||8769);
    const base='http://127.0.0.1:'+port;
    let path='/api/fleet?public=1',body:Record<string,unknown>|undefined;
    if(action==='jobs')path='/api/fleet/jobs';
    else if(action==='outcomes')path='/api/fleet/outcomes';
    else if(action==='triggers')path='/api/fleet/triggers';
    else if(action==='capacity')path='/api/fleet/capacity';
    else if(action==='policy_replay')path='/api/fleet/policy-replay';
    else if(action==='chat_batches')path='/api/fleet/chat-batches';
    else if(action==='teams')path='/api/fleet/teams';
    else if(action==='knowledge_projects'){
      if(process.env.NEXUS_FLEET_AGENT)throw new Error('Managed agent must query its assigned project directly');
      path='/api/fleet/knowledge';
    }else if(action==='knowledge_search'||action==='knowledge_append'||action==='knowledge_export'){
      checkProject(args.project);
      path='/api/fleet/knowledge/'+(action==='knowledge_search'?'search':action==='knowledge_append'?'append':'export');
      body=action==='knowledge_append'?{project:args.project,kind:args.record_kind,state:args.record_state,title:args.record_title,body:args.record_body,source:args.source,author:process.env.NEXUS_FLEET_AGENT??'local-agent',task:process.env.NEXUS_FLEET_JOB_ID??args.job_id,supersedes:args.supersedes}:{project:args.project,query:args.query,history:args.history,limit:args.limit,recordId:args.record_id};
    }else if(action==='team_preview'||action==='team_submit'){
      const project=inheritedProject(args.project);
      const depth=Number(process.env.NEXUS_FLEET_DEPTH??0);
      if(!Number.isInteger(depth)||depth<0||depth>=3)throw new Error('Delegation depth exceeded');
      path='/api/fleet/team/'+(action==='team_preview'?'preview':'submit');
      body={template:args.template,tasks:args.tasks,title:args.record_title,project,deadline:args.deadline,maxParallel:args.max_parallel,maxTokens:args.max_tokens,maxAddedSteps:args.max_added_steps,allowFullChildren:args.allow_full_children,idempotencyKey:args.idempotency_key,confirm:args.confirm,depth};
    }else if(['status','context_refresh'].includes(String(action))){
      if(typeof args.job_id!=='string')throw new Error('job_id required');
      path=jobDetailPath(args.job_id,String(action));
    }else if(action==='preview'||action==='dispatch'){
      const project=inheritedProject(args.project);
      path='/api/fleet/'+action;
      const inherited=Number(process.env.NEXUS_FLEET_DEPTH??0);
      const depth=Number.isInteger(inherited)&&inherited>=0?inherited:3;
      body={goal:args.goal,acceptance:args.acceptance,kind:args.kind,project,expectedPolicyRevision:args.expected_policy_revision,expectedContextVersion:args.expected_context_version,resumeFrom:args.resume_from,contextFrom:args.context_from,strategy:args.strategy,target:args.target,runtime:args.runtime,model:args.model,effort:args.effort,role:args.role,requiredSkills:args.required_skills,contextChars:args.context_chars,semanticHint:args.semantic_hint,confirmSemanticUpload:args.confirm_semantic_upload,deadline:args.deadline,full:args.full,requireKnownQuota:args.require_known_quota,idempotencyKey:args.idempotency_key,confirm:args.confirm,depth};
    }else if(action!=='inventory')throw new Error('Unsupported fleet action');
    const response=await fetch(base+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Nexus':'1'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(45000)});
    const data=await response.json() as Record<string,unknown>;
    if(!response.ok)throw new Error(String(data.error??'Fleet request failed'));
    if(process.env.NEXUS_FLEET_AGENT){
      const project=process.env.NEXUS_FLEET_PROJECT,agent=process.env.NEXUS_FLEET_AGENT;
      const visible=(row:any)=>row?.context||row?.request?.project||row?.project?Boolean(project)&&(row.context?.project??row.request?.project??row.project)===project:row?.target===agent||row?.target?.endsWith('/'+agent);
      if(action==='jobs'&&Array.isArray(data.jobs))data.jobs=data.jobs.filter(visible);
      if(['status','context_refresh'].includes(String(action))&&!visible(data))throw new Error('Task outside managed agent scope');
    }
    return JSON.stringify(data);
  });
}
