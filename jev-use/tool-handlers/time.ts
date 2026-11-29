import { getNexusTime } from '../time.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

export function registerTimeTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('nexus_time', async ({ args }) => {
    const base=await getNexusTime({
      timezone: args.timezone,
      since: args.since,
      deadline: args.deadline,
      task_id: args.task_id,
      milestone: args.milestone,
      quota_reset: args.quota_reset,
    });
    if(args.fleet_job_id!==undefined||args.workflow_id!==undefined){
      if(process.env.NEXUS_FLEET_AGENT&&args.fleet_job_id!==undefined&&args.fleet_job_id!==process.env.NEXUS_FLEET_JOB_ID)throw Error('Fleet job outside managed assignment');
      if(process.env.NEXUS_FLEET_AGENT&&args.workflow_id!==undefined&&args.workflow_id!==process.env.NEXUS_WORKFLOW_ID)throw Error('Workflow outside managed assignment');
      const r=await fetch('http://127.0.0.1:'+Number(process.env.NEXUS_MONITOR_PORT||8769)+'/api/fleet/time',{method:'POST',headers:{'Content-Type':'application/json','X-Nexus':'1'},body:JSON.stringify({jobId:args.fleet_job_id,workflowId:args.workflow_id,stepId:args.step_id??(args.workflow_id!==undefined?args.milestone:undefined),agent:process.env.NEXUS_FLEET_AGENT,project:process.env.NEXUS_FLEET_PROJECT}),signal:AbortSignal.timeout(5000)});
      if(!r.ok)throw Error('Fleet task timing unavailable');
      const fleet=await r.json();
      return JSON.stringify({...base,fleet,...(args.milestone&&args.workflow_id?{milestone:{name:args.milestone,status:fleet.remaining.status,remaining_ms:fleet.remaining.remaining_ms,source:'workflow deadline and step state',state:fleet.state}}:{})});
    }
    return JSON.stringify(base);
  });
}
