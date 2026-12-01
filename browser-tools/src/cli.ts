import { type Step, lookup, presets, runChain, runStep } from './chain.ts';
import type { Args } from './shared.ts';

// Usage:
//   node --import tsx src/cli.ts <adapter> <op> '<json args>'
//   node --import tsx src/cli.ts chain <preset> '<json input>'
//   node --import tsx src/cli.ts chain steps '{"steps":[...],"onFailure":"stop"}'
// One JSON line goes to stdout. Exit code is 0 only when every step passed.
async function main(argv: string[]): Promise<{ ok: boolean }> {
  const [first, second, json] = argv;
  const input = (json ? JSON.parse(json) : {}) as Args;
  if (first !== 'chain') return runStep({ adapter: first, op: second, args: input }, {}, lookup);
  if (second === 'steps') {
    const { steps, onFailure, ...shared } = input as { steps: Step[]; onFailure?: 'stop' | 'continue' } & Args;
    return runChain(steps, shared, onFailure);
  }
  const preset = presets[second];
  if (!preset) throw new Error(`Unknown preset: ${second}. Available: ${Object.keys(presets).join(', ')}`);
  const { cdpUrl, ...rest } = input;
  return runChain(preset(rest), { cdpUrl });
}

const limit = Number(process.env.NEXUS_BROWSER_TOOLS_TIMEOUT_MS) || 120_000;
setTimeout(() => {
  console.log(JSON.stringify({ ok: false, error: `Timed out after ${limit} ms` }));
  process.exit(1);
}, limit);

main(process.argv.slice(2)).then(
  (result) => { console.log(JSON.stringify(result)); process.exit(result.ok ? 0 : 1); },
  (error: Error) => { console.log(JSON.stringify({ ok: false, error: error.message })); process.exit(1); },
);
