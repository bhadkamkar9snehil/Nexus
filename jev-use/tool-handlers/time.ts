import { getNexusTime } from '../time.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

export function registerTimeTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('nexus_time', async ({ args }) => {
    return JSON.stringify(await getNexusTime({
      timezone: args.timezone,
      since: args.since,
      deadline: args.deadline,
      task_id: args.task_id,
      milestone: args.milestone,
      quota_reset: args.quota_reset,
    }));
  });
}
