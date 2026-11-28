import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

// The desktop monitor is the single executor and ledger owner. MCP clients do not start another scheduler.
export function registerFleetTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('nexus_fleet', async ({args})=>{
    const action=args.action??'inventory';
    const port=Number(process.env.NEXUS_MONITOR_PORT||8769);
    const base='http://127.0.0.1:'+port;
    let path='/api/fleet?public=1',body:Record<string,unknown>|undefined;
    if(action==='jobs')path='/api/fleet/jobs';
    else if(action==='outcomes')path='/api/fleet/outcomes';
    else if(action==='status'){
      if(typeof args.job_id!=='string')throw new Error('job_id required');
      path='/api/fleet/jobs/'+encodeURIComponent(args.job_id);
    }else if(action==='preview'||action==='dispatch'){
      path='/api/fleet/'+action;
      const inherited=Number(process.env.NEXUS_FLEET_DEPTH??0);
      const depth=Number.isInteger(inherited)&&inherited>=0?inherited:3;
      body={goal:args.goal,acceptance:args.acceptance,kind:args.kind,project:args.project,expectedPolicyRevision:args.expected_policy_revision,strategy:args.strategy,target:args.target,runtime:args.runtime,model:args.model,deadline:args.deadline,full:args.full,requireKnownQuota:args.require_known_quota,idempotencyKey:args.idempotency_key,confirm:args.confirm,depth};
    }else if(action!=='inventory')throw new Error('Unsupported fleet action');
    const response=await fetch(base+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Nexus':'1'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(45000)});
    const data=await response.json() as Record<string,unknown>;
    if(!response.ok)throw new Error(String(data.error??'Fleet request failed'));
    return JSON.stringify(data);
  });
}
