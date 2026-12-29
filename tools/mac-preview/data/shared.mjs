// Computers, calls, messages and checks that several pages show. All names are made up.
const now = Date.now(), minute = 60_000, hour = 60 * minute;
const tools = ['find_files', 'nexus_run_script', 'nexus_read_file', 'visual_ocr', 'jev_browse', 'search_local', 'nexus_mail', 'jev_ask'], clients = ['claude-code', 'codex-mcp-client', 'claude-ai', 'nexus-remote:studio-pc'];
export const runs = Array.from({ length: 220 }, (_, i) => {
  const tool = tools[(i * 5 + (i >> 3)) % tools.length], status = i === 0 ? 'running' : i % 17 === 0 ? 'error' : i % 29 === 0 ? 'blocked' : 'passed', trace = (i >> 2).toString(16).padStart(32, 'a');
  return { id: 'run-' + i, tool, status, started: now - Math.round(i * i * 1.6 * 1000) - 20_000, ...(status === 'running' ? {} : { ms: 40 + (i * 7919) % 9000 }), client: clients[(i >> 4) % clients.length], source: 'mcp', traceId: trace, spanId: 's' + i,
    ...(i % 4 ? { parentSpanId: 's' + (i - i % 4) } : {}), requestBytes: 180 + i, responseBytes: 2400 + i * 13, preparationMs: 4, executionMs: 30 + (i * 7919) % 8000, requestFields: [{ name: 'pattern', type: 'string', bytes: 12 }], responseFields: [{ name: 'files', type: 'array', count: 3 }],
    ...(tool.startsWith('jev') ? { inputTokens: 900 + i * 11, outputTokens: 40 + i, estimatedJevUsd: 0.00031 * (1 + i % 5), decisions: 2, backend: 'jev' } : {}), ...(status === 'error' ? { errorType: 'timeout' } : {}),
    ...(tool.startsWith('visual') ? { visual: { model: 'jev', verdict: 'match', cacheHit: i % 2 === 0, observations: 1 } } : {}) };
});
const peers = [
  { name: 'studio-pc', url: 'http://100.64.0.2:8770', route: 'tailscale', enabled: true, paired: true, own: true, online: true, os: 'windows', allow: { mail: true, chat: true, tools: true }, responder: { enabled: true, agentId: 'builder' } },
  { name: 'home-pc', url: 'http://100.64.0.3:8770', route: 'relay', enabled: true, paired: true, own: true, online: false, os: 'windows', allow: { mail: true, chat: true } },
  { name: 'maria-laptop', url: 'http://100.64.0.4:8770', route: 'lan', enabled: true, paired: true, own: false, online: true, os: 'windows', allow: { mail: true, chat: true } }];
export default {
  'GET /runs': runs,
  'GET /version': { version: '1.48.0', source: 'release', ahead: 0, latest: '1.49.0', newer: true },
  'GET /api/peers': { self: { name: 'my-mac', addresses: ['100.64.0.1'], tailscale: true }, peers, responder: { enabled: true, autonomy: 'safe' } },
  'GET /api/mail?summary=1': { threads: [
    { peer: 'studio-pc', unread: 2, latest: { at: now - 6 * minute, box: 'in', preview: 'The nightly build passed. Shall I publish it?' } },
    { peer: 'maria-laptop', unread: 0, latest: { at: now - 3 * hour, box: 'out', preview: 'Thanks, the drawing is right.' } },
    { peer: 'home-pc', unread: 0, latest: { at: now - 30 * hour, box: 'in', preview: 'GitLab: Pipeline 412 passed for sample-app @1a2b3c4d; 3 jobs' } }] },
  'GET /runtime': { checkedAt: now, agents: [{ name: 'Claude Code', registered: true }, { name: 'Codex', registered: true }], scope: 'local', checks: [
    { id: 'service', name: 'Nexus service', state: 'healthy', summary: 'Running for 3 hours', detail: 'The service answers and records calls.', metrics: [{ label: 'Memory', value: 65, unit: 'MB' }] },
    { id: 'search', name: 'File search', state: 'healthy', summary: 'Spotlight is ready', detail: '', metrics: [] },
    { id: 'desktop', name: 'Desktop control', state: 'attention', summary: 'Screen Recording is not allowed', detail: 'Allow Nexus in System Settings, Privacy & Security.', metrics: [{ label: 'Permissions', value: '1 of 2' }] }] },
};
