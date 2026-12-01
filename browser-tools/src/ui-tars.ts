import { withDesktopLock } from '../../jev-use/desktop-lock.ts';
import { type Adapter, type Args, LOOPBACK, text } from './shared.ts';

function endpoint() {
  const baseURL = process.env.NEXUS_UITARS_BASE_URL;
  const model = process.env.NEXUS_UITARS_MODEL;
  if (!baseURL || !model) throw new Error('UI-TARS model endpoint is not configured (NEXUS_UITARS_BASE_URL, NEXUS_UITARS_MODEL)');
  return { baseURL, model, apiKey: process.env.NEXUS_UITARS_API_KEY ?? 'none' };
}

// Every step sends a screenshot of the desktop to the model endpoint.
export function checkEgress(baseURL: string, args: Args): void {
  if (!LOOPBACK.has(new URL(baseURL).hostname) && args.authorizeScreenshots !== true) {
    throw new Error('Screenshots would leave this computer. Pass authorizeScreenshots:true after the owner approves this endpoint');
  }
}

export const uiTarsAdapter: Adapter = {
  // No side effects. Reports whether the endpoint and the native operator are ready.
  status: async () => {
    const operator = await import('@ui-tars/operator-nut-js').then(() => 'ready', (e: Error) => `unavailable: ${e.message.split('\n')[0]}`);
    return { endpointConfigured: Boolean(process.env.NEXUS_UITARS_BASE_URL && process.env.NEXUS_UITARS_MODEL), operator };
  },
  // Controls the whole desktop. It takes the shared desktop lock and stops at maxLoopCount.
  run: async (args) => {
    const instruction = text(args, 'instruction');
    const endCondition = text(args, 'endCondition');
    const model = endpoint();
    checkEgress(model.baseURL, args);
    const [{ GUIAgent }, { NutJSOperator }] = await Promise.all([import('@ui-tars/sdk'), import('@ui-tars/operator-nut-js')]);
    const maxLoopCount = Math.min(Number(args.maxLoopCount) || 10, 25);
    const statuses: string[] = [];
    return withDesktopLock('ui-tars', async () => {
      const agent = new GUIAgent({
        model,
        operator: new NutJSOperator(),
        maxLoopCount,
        signal: AbortSignal.timeout(300_000),
        onData: ({ data }) => statuses.push(String(data.status)),
      });
      await agent.run(`${instruction}\nStop when: ${endCondition}`);
      return { loops: statuses.length, finalStatus: statuses.at(-1) ?? null };
    });
  },
};
