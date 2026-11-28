import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

export function registerWorkflowTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('nexus_workflow',async ({args})=>{
    const action=args.action??'list';
    const port=Number(process.env.NEXUS_MONITOR_PORT||8769);
    let path='/api/workflows',body:Record<string,unknown>|undefined;
    if(action==='status'){
      if(typeof args.workflow_id!=='string')throw new Error('workflow_id required');
      path+='/'+encodeURIComponent(args.workflow_id);
    }else if(action==='preview'||action==='submit'){
      const depth=Number(process.env.NEXUS_FLEET_DEPTH??0);
      if(!Number.isInteger(depth)||depth<0||depth>=3)throw new Error('Workflow delegation depth exceeded');
      path+='/'+action;
      body={title:args.title,project:args.project,deadline:args.deadline,maxParallel:args.max_parallel,maxTokens:args.max_tokens,idempotencyKey:args.idempotency_key,confirm:args.confirm,steps:args.steps,depth};
    }else if(action!=='list')throw new Error('Unknown workflow action');
    const response=await fetch('http://127.0.0.1:'+port+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Nexus':'1'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(45000)});
    const data=await response.json() as Record<string,unknown>;
    if(!response.ok)throw new Error(String(data.error??'Workflow request failed'));
    return JSON.stringify(data);
  });
}
