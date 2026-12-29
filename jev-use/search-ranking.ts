import { choice, noul } from '@typesafe-ai/sdk';
import { basename, win32 } from 'node:path';
import { jevClient, optionalJev, type JevClient } from './key-routing.js';
import { LIMITS, RANK, THRESHOLDS } from './jev-policy.js';

const probability = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const fileName = (path: string) => /^[A-Za-z]:|\\/.test(path) ? win32.basename(path) : basename(path);

/** A readable name for each option, such as `budget.xlsx`, or `notes.md line 12`; repeated names get a number. */
function named<T extends { path: string; line?: number }>(items: T[]) {
  const options: Record<string, T> = {};
  for (const item of items) {
    const name = fileName(item.path) + (item.line === undefined ? '' : ' line ' + item.line);
    let key = name;
    for (let n = 2; Object.hasOwn(options, key); n++) key = `${name} (${n})`;
    options[key] = item;
  }
  return options;
}

export async function rankOptions(options: Record<string, unknown>, request: string, addUsage: (u: unknown) => void, client: JevClient) {
  const names = Object.keys(options), criteria = options as Record<string, string>;
  // One option needs no comparison, only the question whether it fits. The options stand in the state for that question.
  const response: any = await client.systemOne({
    state: { request, results: criteria },
    questions: { fits: noul(RANK.fits.instructions, RANK.fits.criteria), ...(names.length > 1 ? { best: choice(RANK.best, Object.fromEntries(names.map(name => [name, 'The result named `' + name + '` in `results`']))) } : {}) },
  });
  addUsage(response.usage);
  const fit = response.answers.fits?.noul, best = response.answers.best;
  if (!probability(fit)) throw new Error('Invalid Jev probability');
  if (names.length === 1) return { model: response.model as string, fit, selected: names[0]!, confidence: fit, probabilities: { [names[0]!]: 1 } as Record<string, number> };
  if (best?.type !== 'choice' || !Object.hasOwn(options, best.choice) || !Object.values(best.probabilities).every(probability)) throw new Error('Invalid Jev selection');
  return { model: response.model as string, fit, selected: best.choice as string, confidence: best.confidence as number, probabilities: best.probabilities as Record<string, number> };
}

/** Ranks files or text excerpts by what the caller is looking for. Without Jev the local order stays. */
export async function rankSearch<T extends { path: string; line?: number }>(matches: T[], query: string, limit: number, addUsage: (u: unknown) => void, client?: JevClient) {
  const candidates = matches.slice(0, limit), options = named(candidates);
  const ranked = await optionalJev(() => rankOptions(options, query, addUsage, client ?? jevClient()));
  if (ranked.status === 'unavailable') return { best: null, confidence: null, semantic: ranked, ranked: 0, decisions: 0 };
  const { fit, selected, confidence, probabilities, model } = ranked.result, p = probabilities[selected] ?? 0;
  const order = Object.keys(options).map(name => ({ index: candidates.indexOf(options[name]!), probability: probabilities[name] ?? 0 })).sort((a, b) => b.probability - a.probability);
  const best = fit >= THRESHOLDS.fits && p >= THRESHOLDS.best ? options[selected]! : null;
  return { best, confidence, semantic: { status: best ? 'ranked' : 'uncertain', model, fit, probability: p, ranking: order }, ranked: candidates.length, decisions: 1 };
}
