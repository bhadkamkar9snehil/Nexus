import { Stagehand, localBrowser } from '@browserbasehq/stagehand';
import { type Adapter, type Args, cdpUrl, text } from './shared.ts';

// Credentials come from the environment, never from tool arguments.
function model() {
  const modelName = process.env.NEXUS_STAGEHAND_MODEL;
  const apiKey = process.env.NEXUS_STAGEHAND_API_KEY;
  if (!modelName || !apiKey) {
    throw new Error('Stagehand model is not configured (NEXUS_STAGEHAND_MODEL, NEXUS_STAGEHAND_API_KEY); semantic result unavailable');
  }
  return { modelName, apiKey } as { modelName: `openai/${string}`; apiKey: string };
}

// Stagehand connects only to a Chrome that has its extension. Only a Chrome that "launch" started has it.
async function withStagehand<T>(args: Args, run: (stagehand: Stagehand) => Promise<T>): Promise<T> {
  const llm = model();
  const browser = await localBrowser.connect({ cdpUrl: cdpUrl(args) });
  const stagehand = await Stagehand.create({ browser, model: llm });
  try {
    return await run(stagehand);
  } finally {
    await stagehand.close();
    await (browser as { disconnect?: () => Promise<void> }).disconnect?.();
  }
}

const chromeArgs = () => (process.env.NEXUS_CHROME_ARGS ?? '').split(' ').filter(Boolean);

export const stagehandAdapter: Adapter = {
  // Starts one Chrome that stays running. Pass its cdpUrl to every other adapter.
  launch: async (args) => {
    const browser = await localBrowser.launch({
      executablePath: process.env.NEXUS_CHROME_PATH,
      args: chromeArgs(),
      port: typeof args.port === 'number' ? args.port : undefined,
      headless: args.headless === true,
      keepAlive: true,
    });
    return { cdpUrl: browser.cdpUrl };
  },
  act: (args) => withStagehand(args, (s) => s.act(text(args, 'instruction'))),
  observe: (args) => withStagehand(args, (s) => s.observe(text(args, 'instruction'))),
  extract: (args) => withStagehand(args, (s) => s.extract(text(args, 'instruction'))),
};
