// What Jev adds to a session by itself, called by nexus-jev-hook.mjs in the background. Jev judges; the rules here decide. Every text the agent gets is fixed text from this code.
import { noul } from '@typesafe-ai/sdk';
import { createHash, randomUUID } from 'node:crypto';
import { appendRun } from '../run-history.mjs';
import { jevClient, withToolKey, type JevClient } from './key-routing.js';
import { LIMITS, REPORT, SESSION, THRESHOLDS, toolQuestion } from './jev-policy.js';
import { ownWords, readTurn, shorten, type Turn } from './session-turn.js';
import { NOT_ON_MAC, ONLY_ON_MAC, tools } from './tool-catalog.js';

type Question = { instructions: string; criteria: { true: string; false: string } };
async function ask(client: JevClient, state: object, questions: Record<string, Question>) {
  const reply = await client.systemOne({ state, questions: Object.fromEntries(Object.entries(questions).map(([name, q]) => [name, noul(q.instructions, q.criteria)])) });
  const answers = Object.fromEntries(Object.keys(questions).map(name => {
    const p = (reply.answers as any)[name]?.noul;
    if (!Number.isFinite(p) || p < 0 || p > 1) throw new Error('Invalid Jev probability');
    return [name, p as number];
  }));
  return { model: reply.model as string, answers, usage: reply.usage as any };
}

/** The newest steps in detail within the size limit; older ones are left out. */
export function stateOf(turn: Turn) {
  const actions: object[] = [];
  let room: number = SESSION.actionChars;
  for (const a of [...turn.actions].reverse()) {
    const step = { tool: a.tool, input: shorten(a.input, 400), output: shorten(a.output, 700), ...(a.failed ? { failed: true } : {}) };
    room -= JSON.stringify(step).length;
    if (room < 0) break;
    actions.unshift(step);
  }
  return { state: { request: shorten(turn.request, 6000), ...(turn.earlier ? { earlier_messages: shorten(turn.earlier, 12_000) } : {}), report: shorten(turn.report, 12_000), actions }, complete: actions.length === turn.actions.length };
}
export type Remark = keyof typeof REPORT.remarks;
/** Which remarks the answers justify. A step that was left out may hold the evidence, so then a missing check is no finding. */
export function remarks(p: Record<string, number>, complete: boolean): Remark[] {
  const { yes, no } = THRESHOLDS.report, clear = (there: string, absent: string) => p[there]! >= yes && p[absent]! <= no;
  const rules: Record<Remark, boolean> = {
    unproven: complete && clear('says_checked', 'check_shown'),
    untold_failure: clear('failure_left', 'failure_told'),
    missing_part: clear('part_missing', 'asks_user') && clear('part_missing', 'failure_told'), // a report that names open points hides nothing
  };
  return (Object.keys(rules) as Remark[]).filter(name => rules[name]);
}
export async function checkReport(turn: Turn, client: JevClient = jevClient(SESSION.reportMs)) {
  if (!turn.request || !turn.report || !turn.actions.length) return;
  const { state, complete } = stateOf(turn), asked = await ask(client, state, REPORT.questions), found = remarks(asked.answers, complete);
  return { ...asked, found, text: found.length ? REPORT.intro + '\n' + found.map(name => '- ' + REPORT.remarks[name]).join('\n') : undefined };
}

/** These can do almost anything, so they fit every request and would hide the tool made for it. */
const GENERAL = new Set(['run_script', 'run_long_task', 'start_process', 'interact_with_process', 'operate_app']);
const offered = () => tools.filter(t => !GENERAL.has(t.name)).filter(t => process.platform === 'darwin' ? !Object.hasOwn(NOT_ON_MAC, t.name) : !ONLY_ON_MAC.has(t.name));
const firstSentence = (text: string) => /^.*?[.](?=\s|$)/s.exec(text)?.[0] ?? text.slice(0, 300);
/** Names up to three Nexus tools for a request, each at most once in a session (`told`). */
export async function suggestTools(prompt: string, told: string[] = [], client: JevClient = jevClient(SESSION.promptMs)) {
  const request = shorten(ownWords(prompt), 6000);
  if (request.length < SESSION.shortestPrompt) return;
  const does = Object.fromEntries(offered().filter(t => !told.includes(t.name)).map(t => [t.name, firstSentence(t.description)]));
  const asked = await ask(client, { request }, Object.fromEntries(Object.entries(does).map(([name, text]) => [name, toolQuestion(name, text)])));
  const found = Object.entries(asked.answers).filter(([, p]) => p >= THRESHOLDS.tool).sort((a, b) => b[1] - a[1]).slice(0, SESSION.tools).map(([name]) => name);
  return { ...asked, found, text: found.length ? 'Nexus tools that may fit this request:\n' + found.map(name => `- ${name}: ${does[name]}`).join('\n') : undefined };
}

/** What the hook keeps of a session: the tools it named, and the request whose report it already remarked on. */
export type Memory = { told?: string[]; remarked?: string };
async function reportOf(input: Record<string, any>, before: Memory) {
  // Work that still runs makes the message an interim one.
  if (input.stop_hook_active || input.background_tasks?.length || !input.transcript_path) return;
  const turn = await readTurn(input.transcript_path), final = input.last_assistant_message;
  const request = createHash('sha256').update(turn.request).digest('hex');
  if (before.remarked === request) return;
  // The app may write the last message to the transcript only after this hook.
  const result = await checkReport(!final || final.trim() === turn.report.trim() ? turn : { ...turn, earlier: (turn.earlier + '\n' + turn.report).trim(), report: final });
  return result && { ...result, remember: result.found.length ? { remarked: request } : {} };
}
async function toolsFor(input: Record<string, any>, { told = [] }: Memory) {
  const result = await suggestTools(String(input.prompt ?? ''), told);
  return result && { ...result, remember: { told: [...told, ...result.found] } };
}
/** Runs one of the two for the hook and logs it like a tool call: names, numbers and times, never text of the session. */
export async function help(root: string, app: string, event: string, input: Record<string, any>, before: Memory = {}) {
  if (process.env.NEXUS_SEMANTIC_OUTBOUND !== '1' || process.env.NEXUS_JEV_SESSIONS !== '1') return;
  const tool = event === 'Stop' ? 'session_report_check' : 'session_tool_hint', started = Date.now();
  const log = (details: object) => appendRun(root, { id: randomUUID(), tool, source: 'hook', client: app, started, at: Date.now(), ms: Date.now() - started, ...details });
  try {
    const result = await withToolKey(tool, async () => event === 'Stop' ? reportOf(input, before) : toolsFor(input, before));
    if (!result) return;
    const inputTokens = result.usage?.input_tokens ?? 0, outputTokens = result.usage?.output_tokens ?? 0;
    log({ status: 'passed', outcome: result.found.join(',') || 'nothing', decisions: 1, jevModel: result.model, inputTokens, outputTokens, usageResponses: 1, estimatedJevUsd: inputTokens * LIMITS.usdPerMillion / 1_000_000 });
    return result;
  } catch (error) {
    log({ status: 'error', errorType: 'jev_unavailable' });
    throw error;
  }
}
