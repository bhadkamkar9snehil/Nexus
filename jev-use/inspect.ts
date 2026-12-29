// Read-only observations the monitor needs, without starting an MCP server for each one.
import { searchStatus } from './find-files.js';
import { listSessions } from './terminal-sessions.js';

export const observations: Record<string, () => Promise<unknown>> = {
  file_index_status: async () => JSON.parse(await searchStatus()),
  list_sessions: listSessions,
};
