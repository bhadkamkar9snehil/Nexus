// MCP Apps (io.modelcontextprotocol/ui): a client that shows views gets a picture of the calls instead of a page of JSON.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';

export const APPS = 'io.modelcontextprotocol/ui', APP_TYPE = 'text/html;profile=mcp-app';
const ACTIVITY = 'ui://nexus/activity.html';
const VIEWS: Record<string, string> = { nexus_review: ACTIVITY, nexus_get_recent_calls: ACTIVITY };

export const showsApps = (capabilities: Record<string, any>) => capabilities.extensions?.[APPS]?.mimeTypes?.includes?.(APP_TYPE) === true;
export const viewOf = (tool: string) => VIEWS[tool] && { ui: { resourceUri: VIEWS[tool] } };
export function attachApps(mcp: McpServer) {
  mcp.registerResource('Nexus activity', ACTIVITY, { mimeType: APP_TYPE, description: 'Picture of the Nexus calls in a tool answer' }, async uri =>
    ({ contents: [{ uri: uri.href, mimeType: APP_TYPE, text: await readFile(join(import.meta.dirname, 'apps', 'activity.html'), 'utf8'), _meta: { ui: { prefersBorder: true } } }] }));
}
