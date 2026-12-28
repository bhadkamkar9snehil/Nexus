import { choice, noul } from '@typesafe-ai/sdk';
import { jevClient, type JevClient } from './key-routing.js';
import { rankOptions } from './search-ranking.js';
import { FAILURES, LIMITS, THRESHOLDS, VERIFY, WORKFLOWS } from './jev-policy.js';

const text = (value: unknown, name: string, max = 4000): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid ' + name);
  return value;
};
const probability = (answer: any) => {
  if (answer?.type !== 'noul' || !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1) throw new Error('Invalid Jev probability');
  return answer.noul as number;
};
type Usage = (usage: unknown) => void;

async function verify(args: Record<string, unknown>, addUsage: Usage, client: JevClient) {
  const state = { request: text(args.request, 'request'), evidence: text(args.evidence, 'evidence', 16000) };
  const response = await client.systemOne({ state, questions: { shown: noul(VERIFY.instructions, VERIFY.criteria) } });
  addUsage(response.usage);
  const p = probability(response.answers.shown), { yes, no } = THRESHOLDS.evidence;
  return { model: response.model, verdict: p >= yes ? 'satisfied' : p <= no ? 'not_satisfied' : 'uncertain', probability: p,
    limitation: 'Judgment of supplied evidence only; this tool does not independently observe the application.' };
}

async function rank(args: Record<string, unknown>, addUsage: Usage, client: JevClient) {
  const query = text(args.query, 'query');
  if (!Array.isArray(args.candidates) || !args.candidates.length || args.candidates.length > LIMITS.candidates) throw new Error(`Supply 1 to ${LIMITS.candidates} candidates`);
  const candidates: Record<string, string> = Object.create(null);
  for (const value of args.candidates) {
    const id = text(value?.id, 'candidate id', 80);
    if (id in candidates) throw new Error('Duplicate candidate id');
    candidates[id] = text(value?.text, 'candidate text', LIMITS.candidateChars);
  }
  const { model, fit, selected, probabilities } = await rankOptions({ ...candidates }, query, addUsage, client);
  const relevant = fit >= THRESHOLDS.fits;
  return { model, relevant, probability: fit, best_id: relevant ? selected : null,
    ranking: Object.keys(candidates).map(id => ({ id, probability: probabilities[id] ?? 0 })).sort((a, b) => b.probability - a.probability),
    limitation: 'Probabilities compare candidates for the single best result; they are not independent relevance scores.' };
}

async function select(name: string, args: Record<string, unknown>, addUsage: Usage, client: JevClient) {
  const workflow = name === 'jev_select_workflow', policy = workflow ? WORKFLOWS : FAILURES;
  const state = workflow ? { request: text(args.request, 'request'), ...(args.context === undefined ? {} : { context: text(args.context, 'context', 8000) }), options: Object.values(policy.options) }
    : { operation: text(args.operation, 'operation'), evidence: text(args.evidence, 'evidence', 16000) };
  const response = await client.systemOne({ state, questions: { selected: choice(policy.question, policy.options), fits: noul(policy.fits) } });
  addUsage(response.usage);
  const answer = response.answers.selected, fit = probability(response.answers.fits);
  if (answer.type !== 'choice' || !Object.hasOwn(policy.options, answer.choice)) throw new Error('Invalid Jev selection');
  const accepted = fit >= (workflow ? THRESHOLDS.workflow : THRESHOLDS.failure) && answer.choice !== 'unknown';
  const selected = accepted ? answer.choice : null;
  return { model: response.model, selected, probability: fit, probabilities: answer.probabilities,
    ...(workflow ? { executed: false } : { recovery: FAILURES.recovery[selected ?? 'unknown'], retry_executed: false }) };
}

/** One bounded judgment request. These tools never execute a selected workflow or retry. */
export async function decide(name: string, args: Record<string, unknown>, addUsage: Usage, client: JevClient = jevClient()) {
  const started = Date.now();
  const kinds: Record<string, () => Promise<object>> = { jev_verify_result: () => verify(args, addUsage, client), jev_rank_results: () => rank(args, addUsage, client),
    jev_select_workflow: () => select(name, args, addUsage, client), jev_classify_failure: () => select(name, args, addUsage, client) };
  const work = Object.hasOwn(kinds, name) ? kinds[name] : undefined;
  if (!work) throw new Error('Unknown decision tool');
  const result = await work();
  return JSON.stringify({ status: 'done', decisions: 1, steps: 0, elapsed_ms: Date.now() - started, ...result });
}
