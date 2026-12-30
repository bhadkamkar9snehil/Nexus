import { open, stat } from 'node:fs/promises';

/** What Jev sees of the turn that is ending: the user's words, what the agent did, and what it reports. */
export type Action = { tool: string; input: string; output: string; failed: boolean };
/** `earlier` is what the agent already told the user in this turn: a turn goes on after a background command, and its last message then only adds to that. */
export type Turn = { request: string; earlier: string; report: string; actions: Action[] };

const TAIL = 24 * 1024 * 1024;
const NAMED = /((?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|credential|authorization)\\?["']?\s*[:=]\s*(?:bearer\s+|basic\s+)?)(\\?"[^"]*"|'[^']*'|[^\s"',;&]+)/gi;
const SHAPED = /\b(?:glpat-|gh[pousr]_|github_pat_|sk-|xox[abprs]-|whsec_|AKIA)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|(?<=:\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g;
/** Covers keys and passwords: by their name, by their shape, and every secret this process itself was given. */
export function withoutSecrets(text: string, env: NodeJS.ProcessEnv = process.env) {
  let safe = text.replace(SHAPED, '[secret]').replace(NAMED, '$1[secret]');
  for (const [name, value] of Object.entries(env)) if (value && value.length >= 6 && /KEY|TOKEN|SECRET|PASS|CREDENTIAL/i.test(name)) safe = safe.replaceAll(value, '[secret]');
  return safe;
}
/** The start and the end: a command's result is usually in its last lines. */
export function shorten(text: string, max: number) {
  const clean = withoutSecrets(text).replace(/[ \t]+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, Math.floor(max / 3)) + ' [...] ' + clean.slice(-Math.floor(max * 2 / 3));
}

const words = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text : words(part?.content)).filter(Boolean).join('\n') : '';
/** What the app adds to a message is not what the user wrote. */
export const ownWords = (text: string) => text.replace(/<(system-reminder|environment_context|user_instructions|ide_[a-z_]+)\b[^>]*>[\s\S]*?<\/\1>/g, '').trim();
const fromApp = (text: string) => /^<[a-z][\w-]*[ >]/i.test(text) || text.startsWith('# AGENTS.md') || text.includes('Nexus: Jev compared') || text.includes('Nexus tools that may fit this request:') || text.startsWith('This session is being continued from a previous conversation') || text.startsWith('[Request interrupted');

type Step = { said?: string; report?: string; call?: { id: string; tool: string; input: string }; result?: { id: string; output: string; failed: boolean } };
const claudeBlock = (b: any): Step => b.type === 'tool_use' ? { call: { id: b.id, tool: b.name, input: JSON.stringify(b.input ?? {}) } } : b.type === 'text' ? { report: b.text } : {};
function claudeSteps(row: any): Step[] {
  const content = row.message?.content;
  if (row.isSidechain || row.isMeta || row.isCompactSummary) return []; // a summary is the app's text: the request before it still counts
  const blocks: any[] = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  if (row.type === 'assistant') return blocks.map(claudeBlock);
  const results = blocks.filter(b => b?.type === 'tool_result');
  return results.length ? results.map(b => ({ result: { id: b.tool_use_id, output: words(b.content), failed: b.is_error === true } })) : [{ said: words(content) }];
}
const codexMessage = (p: any): Step => p.role === 'user' ? { said: words(p.content) } : p.role === 'assistant' ? { report: words(p.content) } : {};
function codexResult(p: any): Step {
  const output = typeof p.output === 'string' ? p.output : words(p.output);
  return { result: { id: p.call_id, output, failed: /(?:exited with code|exit_code"?:) *[1-9]/i.test(output) } };
}
const codexCall = (p: any): Step => ({ call: { id: p.call_id, tool: p.name, input: String(p.arguments ?? p.input ?? '') } });
const CODEX: Record<string, (p: any) => Step> = { message: codexMessage, function_call: codexCall, custom_tool_call: codexCall, function_call_output: codexResult, custom_tool_call_output: codexResult };
function stepsOf(row: any): Step[] {
  if (row.type === 'user' || row.type === 'assistant') return claudeSteps(row);
  const type = row.type === 'response_item' ? row.payload?.type : undefined;
  return typeof type === 'string' && Object.hasOwn(CODEX, type) ? [CODEX[type]!(row.payload)] : [];
}

type Building = { request: string; earlier: string; report: string; actions: (Action & { id: string })[] };
function take(turn: Building, step: Step) {
  const said = ownWords(step.said ?? '');
  if (said && !fromApp(said)) Object.assign(turn, { request: said, earlier: '', report: '', actions: [] });
  if (step.report?.trim()) Object.assign(turn, { earlier: (turn.earlier + '\n' + turn.report).trim(), report: step.report });
  if (step.call) turn.actions.push({ ...step.call, output: '', failed: false });
  if (step.result) Object.assign(turn.actions.find(a => a.id === step.result!.id) ?? {}, step.result);
}
const parsed = (line: string) => { try { return JSON.parse(line) ?? {}; } catch { return {}; } };
/** The last turn in a transcript of Claude Code or Codex. */
export function lastTurn(lines: string[]): Turn {
  const turn: Building = { request: '', earlier: '', report: '', actions: [] };
  for (const line of lines) for (const step of stepsOf(parsed(line))) take(turn, step);
  return { request: turn.request, earlier: turn.earlier, report: turn.report, actions: turn.actions.map(({ tool, input, output, failed }) => ({ tool, input, output, failed })) };
}
export async function readTurn(path: string) {
  const { size } = await stat(path), length = Math.min(size, TAIL), bytes = Buffer.alloc(length), file = await open(path, 'r');
  try { await file.read(bytes, 0, length, size - length); } finally { await file.close(); }
  return lastTurn(bytes.toString('utf8').split('\n'));
}
