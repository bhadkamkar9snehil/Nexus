// Measures a Jev version on the made-up cases, through the same functions the tools use. The service runs it once for every new version.
import sharp from 'sharp';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { readVersions, writeVersions } from '../jev-version.mjs';
import { decide } from './decisions.js';
import { CASES, type Case, type Screen } from './jev-quality-cases.js';
import { askJevImages } from './jev-questions.js';
import { withModel } from './key-routing.js';
import { decodeVisual } from './visual-intelligence.js';

const root = join(import.meta.dirname, '..'), AT_ONCE = 6;
type Outcome = { answer: unknown; model: string };
type Usage = (usage: any) => void;

const COLORS = { button: ['#e5e7eb', '#111827'], primary: ['#1d4ed8', '#ffffff'], disabled: ['#f3f4f6', '#9ca3af'], field: ['#ffffff', '#111827'], text: ['none', '#111827'], error: ['none', '#b91c1c'] };
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
export async function drawScreen({ title, items }: Screen) {
  const drawn = items.map(({ text, x, y, w, h, look = 'text' }) => {
    const [fill, ink] = COLORS[look], centred = ['button', 'primary', 'disabled'].includes(look);
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${fill}" stroke="${fill === 'none' ? 'none' : '#9ca3af'}"/><text x="${centred ? x + w / 2 : x + 8}" y="${y + h / 2 + 6}" ${centred ? 'text-anchor="middle"' : ''} fill="${ink}" font-size="18" font-family="Arial, Helvetica, sans-serif">${escape(text)}</text>`;
  });
  return decodeVisual(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="#ffffff"/><text x="40" y="48" font-size="24" font-weight="bold" font-family="Arial, Helvetica, sans-serif">${escape(title)}</text>${drawn.join('')}</svg>`)).png().toBuffer());
}
const parsed = async (name: string, args: Record<string, unknown>, usage: Usage) => JSON.parse(await decide(name, args, usage));
async function look(screen: Screen, question: Record<string, unknown>, usage: Usage) {
  const reply = await askJevImages([await drawScreen(screen)], { image_0: '[[image:0]]' }, { asked: question }, usage);
  return { model: reply.model, answer: reply.answers.asked as any };
}
/** The item whose middle lies in the box Jev drew. */
function itemAt(screen: Screen, box: { left: number; top: number; width: number; height: number } | null) {
  if (!box) return null;
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  return screen.items.find(item => x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h)?.id ?? 'elsewhere';
}
async function rank(item: Extract<Case, { kind: 'files' | 'content' }>, usage: Usage, reversed: boolean): Promise<Outcome> {
  const options = Object.entries(item.options).map(([id, text]) => ({ id, text }));
  const reply = await parsed('jev_rank_results', { query: item.query, candidates: reversed ? options.reverse() : options }, usage);
  return { model: reply.model, answer: reply.best_id };
}
/** What the tool would tell an agent. `undefined` means uncertain. */
async function run(item: Case, usage: Usage, reversed = false): Promise<Outcome> {
  switch (item.kind) {
    case 'files': case 'content': return rank(item, usage, reversed);
    case 'failure': { const reply = await parsed('jev_classify_failure', { operation: item.operation, evidence: item.evidence }, usage); return { model: reply.model, answer: reply.selected }; }
    case 'tool': { const reply = await parsed('jev_select_workflow', { request: item.request }, usage); return { model: reply.model, answer: reply.selected }; }
    case 'result': { const reply = await parsed('jev_verify_result', { request: item.request, evidence: item.evidence }, usage); return { model: reply.model, answer: reply.verdict === 'uncertain' ? undefined : reply.verdict }; }
    case 'visible': { const reply = await look(item.screen, { type: 'noul', instructions: `Does \`image_0\` show this? ${item.question}` }, usage); return { model: reply.model, answer: { yes: true, no: false }[reply.answer.verdict as string] }; }
    case 'locate': { const reply = await look(item.screen, { type: 'box', instructions: item.target, image_index: 0 }, usage); return { model: reply.model, answer: reply.answer.verdict === 'uncertain' ? undefined : itemAt(item.screen, reply.answer.box) }; }
  }
}
/** Selecting nothing although something fits is a miss, not a confident mistake. */
const confidentMistake = (item: Case, answer: unknown) => answer !== undefined && answer !== null && answer !== item.answer || (answer === null && item.kind === 'locate' && item.answer !== null);

export async function measure(model?: string) {
  const work = [...CASES.map(item => ({ item, reversed: false })), ...CASES.filter(item => item.kind === 'files' || item.kind === 'content').map(item => ({ item, reversed: true }))];
  const rows: { item: Case; reversed: boolean; answer: unknown; ms: number; model?: string; error?: string }[] = [], tokens = { input: 0, output: 0 };
  let next = 0;
  const worker = async () => { for (let i; (i = next++) < work.length;) {
    const { item, reversed } = work[i]!, start = performance.now();
    const usage: Usage = used => { if (!reversed) { tokens.input += used?.input_tokens ?? 0; tokens.output += used?.output_tokens ?? 0; } };
    const task = () => run(item, usage, reversed);
    const outcome = await (model ? withModel(model, task) : task()).catch(error => ({ error: String(error.message), answer: undefined, model: undefined }));
    rows.push({ item, reversed, ms: performance.now() - start, ...outcome });
  } };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  const plain = rows.filter(row => !row.reversed), right = plain.filter(row => !row.error && row.answer === row.item.answer), times = plain.map(row => row.ms).sort((a, b) => a - b);
  const kinds = [...new Set(CASES.map(item => item.kind))];
  const answered = new Set(plain.map(row => row.model).filter(Boolean));
  return {
    model: [...answered].join(', '), at: new Date().toISOString(), cases: plain.length, correct: right.length, accuracy: Math.round(right.length / plain.length * 1000) / 10,
    confident_mistakes: plain.filter(row => !row.error && confidentMistake(row.item, row.answer)).length, errors: plain.filter(row => row.error).length,
    median_ms: Math.round(times[Math.floor(times.length / 2)]!), input_tokens: tokens.input, output_tokens: tokens.output,
    changed_by_order: rows.filter(row => row.reversed && row.answer !== plain.find(other => other.item === row.item)!.answer).map(row => row.item.id),
    by_kind: Object.fromEntries(kinds.map(kind => [kind, `${right.filter(row => row.item.kind === kind).length}/${plain.filter(row => row.item.kind === kind).length}`])),
    missed: plain.filter(row => !right.includes(row)).map(row => ({ id: row.item.id, expected: row.item.answer, got: row.error ? 'error: ' + row.error : row.answer === undefined ? 'uncertain' : row.answer })),
  };
}
export type Quality = Awaited<ReturnType<typeof measure>>;

export async function jevQuality(args: Record<string, any>) {
  const state = readVersions(root);
  if (args.action !== 'run') return { status: 'done', current: state.current ?? null, versions: state.versions };
  if (process.env.NEXUS_SEMANTIC_OUTBOUND !== '1') throw new Error('Jev text questions are switched off on this computer');
  const quality = await measure(args.model);
  // A version named by the caller is only compared. A version the service noticed keeps its score.
  const version = args.version ?? (args.model ? undefined : quality.model);
  if (version && quality.errors < quality.cases / 4) {
    const latest = readVersions(root);
    const { running: _, ...known } = latest.versions[version] ?? { first_seen: quality.at };
    latest.versions[version] = { ...known, quality };
    writeVersions(root, latest);
  }
  return { status: 'done', ...quality };
}
