import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';
import type { createSafari } from '../safari.js';

let safari: Promise<ReturnType<typeof createSafari>> | undefined;
async function run(kind: 'read' | 'act', args: Record<string, any>) {
  if (process.platform !== 'darwin') throw new Error('Safari is unavailable on this computer: it runs only on a Mac. Use read_browser_tab or browse_website, or pass device for a Mac.');
  safari ??= import('../safari.js').then(module => module.createSafari());
  return JSON.stringify(await (await safari).run(kind, args));
}
export function registerSafariTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('safari_read', ({ args }) => run('read', args));
  registry.bind('safari', ({ args }) => run('act', args));
}
