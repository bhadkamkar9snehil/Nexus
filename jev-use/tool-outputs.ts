// The shape of the answers that programs and views read (MCP structured results). Only the fields callers rely on are described;
// an answer may hold more. Every other tool answers with text alone.
const string = { type: 'string' }, number = { type: 'number' }, flag = { type: 'boolean' };
const maybe = (type: string) => ({ type: [type, 'null'] });
const list = (properties: object) => ({ type: 'array', items: { type: 'object', properties } });
const answer = (properties: object) => ({ type: 'object' as const, properties: { status: string, ...properties }, required: ['status'] });
const totals = { calls: number, errors: number, error_percent: maybe('number'), blocked: number, p50_ms: maybe('number'), p95_ms: maybe('number'), answer_tokens: number };

export const OUTPUTS: Record<string, ReturnType<typeof answer>> = {
  nexus_run_script: answer({ session_id: string, outcome: string, ok: flag, exit_code: maybe('number'), duration_ms: maybe('number'), output: string, total_lines: number, omitted_lines: number }),
  find_files: answer({ engine: string, coverage: { type: 'object' }, matches: list({ path: string, name: string, size: maybe('number'), isDirectory: flag }), limited: flag }),
  get_file_info: answer({ path: string, kind: string, bytes: maybe('number'), created_at: maybe('string'), modified_at: maybe('string'), sha256: string }),
  list_directory: answer({ path: string, entries: list({ name: string, kind: string }), total: number, next_offset: maybe('number'), truncated: flag, snapshot: string }),
  list_processes: answer({ count: number, processes: list({ pid: number, name: string, start_identity: maybe('string'), cpu_seconds: maybe('number'), working_set_bytes: maybe('number') }), truncated: flag }),
  nexus_runs: answer({ total: number, runs: list({ id: string, kind: string, outcome: maybe('string'), exit_code: maybe('number'), duration_ms: maybe('number') }) }),
  nexus_get_recent_calls: answer({ rows: list({ id: string, tool: string, status: string, started: maybe('number'), ms: maybe('number'), client: maybe('string'), traceId: maybe('string') }), hasMore: flag, nextCursor: maybe('string') }),
  nexus_review: answer({ scope: string, hours: number, summary: { type: 'object', properties: totals }, findings: list({ id: string, title: string, fix: string, count: number, wasted_calls: number, wasted_ms: number }), clients: list({ name: string, ...totals }), tools: list({ name: string, ...totals }) }),
};

type Result = { isError?: boolean; content?: any[]; structuredContent?: unknown };
/** Gives the answer of a described tool as data too. Clients that read the data skip the text, so tips travel in both. */
export function structured<T extends Result>(name: string, result: T): T {
  if (!OUTPUTS[name] || result.isError || result.structuredContent || result.content?.[0]?.type !== 'text') return result;
  let data: unknown;
  try { data = JSON.parse(result.content[0].text); } catch { data = undefined; }
  // A described tool must answer with data; an answer from an older Nexus on another computer can be plain text.
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof (data as { status?: unknown }).status !== 'string') data = { status: 'done', text: result.content[0].text };
  const tips = result.content.slice(1).filter(part => part.type === 'text').map(part => part.text);
  return { ...result, structuredContent: tips.length ? { ...data as object, tips } : data };
}
