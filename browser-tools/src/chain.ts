import type { Adapter, Args } from './shared.ts';

export type Step = { adapter: string; op: string; args?: Args };
export type Attempt = { adapter: string; op: string; ok: boolean; ms: number; data?: unknown; error?: string };
export type Lookup = (name: string) => Promise<Adapter>;

const LOADERS: Record<string, () => Promise<Adapter>> = {
  puppeteer: async () => (await import('./puppeteer.ts')).puppeteerAdapter,
  'agent-browser': async () => (await import('./agent-browser.ts')).agentBrowserAdapter,
  stagehand: async () => (await import('./stagehand.ts')).stagehandAdapter,
  'ui-tars': async () => (await import('./ui-tars.ts')).uiTarsAdapter,
};

// Adapters load on demand, so a missing native module breaks only its own adapter.
export const lookup: Lookup = async (name) => {
  const load = LOADERS[name];
  if (!load) throw new Error(`Unknown adapter: ${name}`);
  return load();
};

export async function runStep(step: Step, shared: Args, find: Lookup = lookup): Promise<Attempt> {
  const started = Date.now();
  const base = { adapter: step.adapter, op: step.op };
  try {
    const op = (await find(step.adapter))[step.op];
    if (!op) throw new Error(`Unknown operation: ${step.adapter}.${step.op}`);
    return { ...base, ok: true, ms: Date.now() - started, data: await op({ ...shared, ...step.args }) };
  } catch (error) {
    return { ...base, ok: false, ms: Date.now() - started, error: (error as Error).message };
  }
}

// The caller names every step. A failed step is never replaced by another tool. Every attempt is reported.
export async function runChain(steps: Step[], shared: Args = {}, onFailure: 'stop' | 'continue' = 'stop', find: Lookup = lookup) {
  const attempts: Attempt[] = [];
  for (const step of steps) {
    const attempt = await runStep(step, shared, find);
    attempts.push(attempt);
    if (!attempt.ok && onFailure === 'stop') break;
  }
  return { ok: attempts.length === steps.length && attempts.every((a) => a.ok), attempts };
}

const ab = (...argv: string[]): Step => ({ adapter: 'agent-browser', op: 'run', args: { argv } });

export const presets: Record<string, (input: Args) => Step[]> = {
  // Open a page, read its structure, then keep a screenshot and a PDF as evidence.
  evidence: ({ url }) => [
    ab('open', String(url)),
    ab('snapshot', '-i'),
    { adapter: 'puppeteer', op: 'screenshot', args: { name: 'evidence.png' } },
    { adapter: 'puppeteer', op: 'pdf', args: { name: 'evidence.pdf' } },
  ],
  // Read the page, let Stagehand act on a plain-language instruction, then read the page again to verify.
  'semantic-act': ({ instruction }) => [
    ab('snapshot', '-i'),
    { adapter: 'stagehand', op: 'act', args: { instruction } },
    ab('snapshot', '-i'),
  ],
  // Read the page, then hand a native dialog or canvas to UI-TARS. Needs authorization for desktop control.
  'desktop-handoff': ({ instruction, endCondition, authorizeScreenshots }) => [
    ab('snapshot', '-i'),
    { adapter: 'ui-tars', op: 'run', args: { instruction, endCondition, authorizeScreenshots } },
  ],
};
