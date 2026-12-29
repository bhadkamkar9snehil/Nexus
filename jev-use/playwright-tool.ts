// The playwright tool: an agent drives its own browser with Playwright's commands, several in one call and without a model in between.
// Playwright keeps the browser behind a small local service. Nexus talks to that service directly, so a step starts no program.
// Nothing runs before the first call, and the browser closes itself when it is not used.
import { type BrowserChoice } from './browser-support.js';
import { alone, ask, client, closeSession, openSession, outputFolder, startSession, type Arguments } from './playwright-client.js';

const MAX_OUTPUT = 48 * 1024, STEP_MS = 60_000, TOTAL_MS = 110_000, NAMED_IDLE_MS = 1_800_000, OWN_IDLE_MS = 600_000;
/** Commands about other sessions or about installing Playwright itself. Nexus opens the browser when it is needed. */
const NOT_OFFERED = new Set(['open', 'attach', 'detach', 'list', 'close-all', 'kill-all', 'delete-data', 'install', 'install-browser', 'show']);

export function parseStep(step: unknown): Arguments {
  if (!Array.isArray(step) || !step.length || step.length > 20 || step.some(part => typeof part !== 'string' || part.length > 100_000)) throw new Error('Each step is a list of texts, such as ["click","e5"]');
  const { help, parse } = client(), name = step[0] as string, command = Object.hasOwn(help.commands, name) ? help.commands[name] : undefined;
  if (!command || NOT_OFFERED.has(name)) throw new Error(`Unknown command ${name}. Use: ${Object.keys(help.commands).filter(key => !NOT_OFFERED.has(key)).join(', ')}`);
  const args = parse(step as string[]);
  const wrong = Object.keys(args).filter(key => key !== '_' && !(key in command.flags) && !(args[key] === false && `no-${key}` in command.flags));
  if (wrong.length) throw new Error(`${name} has no option ${wrong.map(key => '--' + key).join(', ')}\n${command.help}`);
  if (command.raw) args.raw = true;
  return args;
}

export type PlaywrightInput = { steps: unknown; browser?: BrowserChoice; session?: string; headed?: boolean };
const queue = new Map<string, Promise<unknown>>();
export async function playwrightTool(input: PlaywrightInput) {
  const { browser = 'chrome', session, headed = false } = input;
  if (browser !== 'chrome' && browser !== 'edge') throw new Error('Invalid browser; use chrome or edge');
  if (session !== undefined && (typeof session !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(session))) throw new Error('Invalid session');
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 50) throw new Error('steps must hold 1-50 commands');
  const steps = input.steps.map(parseStep);
  // Without a name every agent has a browser of its own, with an empty profile.
  const name = `jev-${browser}-${session ?? 'agent' + process.pid}`;
  const turn = (queue.get(name) ?? Promise.resolve()).catch(() => {}).then(async () => (await alone(name, () => runSteps(name, steps, browser, session, headed)))?.value ?? { status: 'blocked', reason: 'session_busy', session: name, decisions: 0 });
  queue.set(name, turn);
  try { return JSON.stringify(await turn); } finally { if (queue.get(name) === turn) queue.delete(name); }
}
async function runSteps(name: string, steps: Arguments[], browser: BrowserChoice, session: string | undefined, headed: boolean) {
  const started = Date.now(), results: { step: string; output: string }[] = [];
  let entry = await openSession(name), room = MAX_OUTPUT;
  const opened = !entry;
  const result = (status: 'done' | 'error', more: object = {}) => ({ status, backend: 'playwright', session: name, opened, steps: results.length, results, elapsed_ms: Date.now() - started, decisions: 0, ...more });
  if (!entry && steps[0]!._[0] === 'close') return result('done');
  if (!entry) {
    entry = await startSession(name, browser, { keep: !!session, idleMs: session ? NAMED_IDLE_MS : OWN_IDLE_MS, headed });
  }
  const cwd = await outputFolder();
  for (const [index, { raw, ...args }] of steps.entries()) {
    const step = args._[0]!, left = TOTAL_MS - (Date.now() - started);
    let failure: string | undefined, text = '';
    if (step === 'close') await closeSession(name, entry);
    else if (left < 1000) failure = 'Time limit of this call; send the remaining steps again';
    else {
      const answer = await ask(entry, 'run', { args, cwd, raw }, Math.min(STEP_MS, left)).catch((error: Error) => ({ text: error.message, isError: true }));
      text = answer.text ?? '';
      if (answer.isError) failure = text.slice(0, 4000);
    }
    if (failure !== undefined) return result('error', { error: `Step ${index + 1} (${step}): ${failure}`, output_folder: cwd });
    results.push({ step, output: text.length > room ? text.slice(0, room) + '\n[cut: use find, or snapshot with a target, for the rest]' : text });
    room = Math.max(0, room - text.length);
  }
  return result('done', { output_folder: cwd });
}
