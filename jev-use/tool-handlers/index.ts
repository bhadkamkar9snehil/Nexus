import { tools } from '../tool-catalog.js';
import { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';
import { registerDecisionsTools } from './decisions.js';
import { registerBrowserTools } from './browser.js';
import { registerSafariTools } from './safari.js';
import { registerSearchTools } from './search.js';
import { registerTerminalTools } from './terminal.js';
import { registerCollaborationTools } from './collaboration.js';
import { registerNetworkTools } from './network.js';
import { registerDesktopTools } from './desktop.js';
import { registerVisualTools } from './visual.js';

import { registerTimeTools } from './time.js';
import {registerDataTools} from './data.js';
import {registerWorkTools} from './work.js';
import {registerHistoryTools} from './history.js';

export function createCoreRegistry() {
  const registry = new ToolRegistry<ToolInvocation>(tools);
  registerDecisionsTools(registry);
  registerBrowserTools(registry);
  registerSafariTools(registry);
  registerSearchTools(registry);
  registerTerminalTools(registry);
  registerCollaborationTools(registry);
  registerNetworkTools(registry);
  registerDesktopTools(registry);
  registerVisualTools(registry);
  registerTimeTools(registry);
  registerHistoryTools(registry);
  registerDataTools(registry);
  registerWorkTools(registry);
  registry.assertReady();
  return registry;
}
