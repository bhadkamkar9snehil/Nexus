// What Home and Settings read, on top of shared.mjs. All names are made up.
const now = Date.now(), minute = 60_000, hour = 60 * minute;
const finding = (id, title, count, wasted, ms) => ({ id, title, fix: 'Wait once with timeout_ms instead of reading again and again.', count, wasted_calls: wasted, wasted_ms: ms, wasted_tokens: id === 'poll' ? 5200 : 0,
  tools: ['read_process_output', 'start_process'], clients: ['claude-code'], last_at: now - 12 * minute, examples: [{ trace_id: 'a'.repeat(31) + '1', tool: 'read_process_output', at: now - 12 * minute }] });
const totals = (calls, errors, avoid, tokens) => ({ calls, errors, error_percent: errors, blocked: 1, avoidable_calls: 4, avoidable_percent: avoid, p50_ms: 400, p95_ms: 4000, answer_tokens: tokens });
export default {
  'GET /api/review': ({ url }) => ({ status: 'done', hours: Number(url.searchParams.get('hours')), summary: totals(1240, 3.2, 8.4, 182_000), trend: { verdict: 'better', previous: totals(990, 5.1, 12, 201_000) },
    findings: [finding('poll', 'Reading the same output again and again', 14, 11, 92_000), finding('big', 'nexus_run_script failed: timeout', 3, 3, 45_000), finding('write', 'Writing a file and then running it', 5, 5, 8_000)],
    findings_total: 3, clients: [{ name: 'claude-code', calls: 800 }, { name: 'codex-mcp-client', calls: 440 }] }),
  'GET /webhook-events': { port: 8770, events: [{ id: '1', at: now - 4 * minute, title: 'Pipeline 412 passed for sample-app' }, { id: '2', at: now - 40 * minute, title: 'Tag v1.49.0 pushed' }] },
  'GET /api/mail/settings': { settings: { retentionDays: 90, maxMessages: 500 }, stats: { totalMessages: 1842, fileBytes: 2_410_000, oldestAt: now - 80 * 24 * hour } },
  'POST /api/mail/settings': ({ body }) => ({ settings: body, stats: { totalMessages: 1700, fileBytes: 2_100_000, oldestAt: now - 60 * 24 * hour }, pruned: 142 }),
  'POST /api/mail/compact': { settings: { retentionDays: 90, maxMessages: 500 }, stats: { totalMessages: 1842, fileBytes: 2_410_000, oldestAt: now - 80 * 24 * hour }, pruned: 0 },
  'POST /api/peers/code': { code: 'nexus-7F3K-9QPL-22XA', expiresInMinutes: 10 },
};
