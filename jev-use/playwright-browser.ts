import { alone, command, openSession, startSession, type Entry } from './playwright-client.js';
import { ACTION, LIMITS } from './jev-policy.js';
import { jevClient,requireJevKey } from './key-routing.js';
import { chooseBoundedWithTypeSafe } from './typescript/jev_adapter.js';

type Node = { role?: string; name?: string; text?: string; ref?: string; disabled?: boolean; checked?: boolean; children?: Node[] };
type Input = { goal: string; url: string; expect: string; browser: 'chrome' | 'edge'; session: string; maxSteps: number; fields: Record<string, string> };

export async function playwrightBrowser(input: Input, addUsage: (usage: unknown) => void) {
  requireJevKey();
  const session = 'jev-' + input.browser + '-' + input.session;
  const done = await alone(session, () => work(session, input, addUsage));
  return done?.value ?? JSON.stringify({ status: 'blocked', reason: 'session_busy', session, decisions: 0, steps: 0 });
}
async function work(session: string, input: Input, addUsage: (usage: unknown) => void) {
  const started = Date.now();
  const history: string[] = [];
  let decisions = 0;
  let reused = false;
  let entry: Entry | undefined;
  const result = (status: string, reason?: string) => JSON.stringify({ status, reason, backend: 'playwright', session, reused, elapsed_ms: Date.now() - started, decisions, steps: history.length, history });
  const call = async (...args: string[]) => {
    if (Date.now() - started > 120_000) throw new Error('Task time limit');
    return command(entry!, args, Math.min(20_000, 120_000 - (Date.now() - started)));
  };
  try {
    entry = await openSession(session);
    reused = Boolean(entry);
    entry ??= await startSession(session, input.browser, { keep: true, idleMs: 1_800_000 });
    await call('goto', input.url);
    const jev = jevClient(LIMITS.actionMs);
    for (let step = 0; step <= input.maxSteps; step++) {
      const snapshot = await call('snapshot');
      const nodes: Node[] = [];
      const walk = (items: Node[]) => { for (const node of items) { nodes.push(node); walk(node.children ?? []); } };
      walk(snapshot.snapshot ?? []);
      const visible = nodes.map(n => n.text ?? n.name ?? '').join('\n');
      if (visible.includes(input.expect)) return result('done');
      if (step === input.maxSteps) return result('blocked', 'step_limit');
      const candidates = nodes.filter(n => n.ref && !n.disabled && n.name)
        .filter(n => ['button', 'link', 'checkbox', 'radio', 'textbox', 'searchbox'].includes(n.role ?? ''))
        .flatMap(n => {
          if (['textbox', 'searchbox'].includes(n.role!)) {
            const value = input.fields[n.name!];
            return value === undefined ? [] : [{ node: n, command: 'fill', value, description: 'Fill supplied value into ' + n.name }];
          }
          return [{ node: n, command: n.role === 'checkbox' ? (n.checked ? 'uncheck' : 'check') : 'click', value: undefined as string | undefined, description: (n.checked ? 'Uncheck ' : 'Activate ') + n.name }];
        }).slice(0, 24);
      const criteria = Object.fromEntries(candidates.map((c, i) => ['a' + i, c.description]));
      criteria.abstain = ACTION.abstain;
      decisions++;
      const choice = await chooseBoundedWithTypeSafe(jev, input.goal, {
        screen: visible.slice(0, 8000), done: history,
      }, criteria);
      addUsage(choice.usage);
      if (choice.selectedId === 'abstain') return result('blocked', 'abstained');
      const action = candidates.find((_, i) => 'a' + i === choice.selectedId);
      if (!action) throw new Error('Invalid action');
      await call(action.command, action.node.ref!, ...(action.value === undefined ? [] : [action.value]));
      history.push(action.description);
    }
    return result('blocked', 'step_limit');
  } catch {
    return result('error', 'playwright_or_provider_failure');
  }
}
