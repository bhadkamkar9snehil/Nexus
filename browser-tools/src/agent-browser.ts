import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { type Adapter, cdpUrl, clip } from './shared.ts';

const run = promisify(execFile);

// Page work only. No close, connect, state, cookies, storage, auth, network, upload or download.
// Credentials and files stay with the existing Nexus tools.
const COMMANDS = new Set([
  'open', 'read', 'snapshot', 'click', 'dblclick', 'type', 'fill', 'press', 'hover', 'focus', 'check', 'uncheck',
  'select', 'scroll', 'scrollintoview', 'wait', 'screenshot', 'get', 'find', 'eval', 'back', 'forward', 'reload', 'skills',
]);
const FLAGS = new Set(['-i', '--json', '--by', '--full', '--ref', '--load', '--url', '--text']);
const BLOCKED_SCHEME = /^(file|javascript|chrome|chrome-extension):/i;

export function checkArgv(argv: unknown): string[] {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((a) => typeof a !== 'string')) {
    throw new Error('argv must be a non-empty array of strings');
  }
  const [command, ...rest] = argv as string[];
  if (!COMMANDS.has(command)) throw new Error(`agent-browser command not allowed: ${command}`);
  const boundary = rest.indexOf('--');
  const flagsPart = boundary < 0 ? rest : rest.slice(0, boundary);
  const badFlag = flagsPart.find((a) => a.startsWith('-') && !FLAGS.has(a) && !/^-\d/.test(a));
  if (badFlag) throw new Error(`agent-browser flag not allowed: ${badFlag}. Put free text after --`);
  const badUrl = rest.find((a) => BLOCKED_SCHEME.test(a));
  if (badUrl) throw new Error('agent-browser URL scheme not allowed');
  return argv as string[];
}

const binary = () => join(dirname(createRequire(import.meta.url).resolve('agent-browser/package.json')), 'bin', 'agent-browser.js');

export const agentBrowserAdapter: Adapter = {
  run: async (args) => {
    const argv = checkArgv(args.argv);
    try {
      const { stdout } = await run(process.execPath, [binary(), '--cdp', cdpUrl(args), ...argv], {
        env: { ...process.env, AGENT_BROWSER_SESSION: process.env.NEXUS_AB_SESSION ?? 'nexus' },
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return { stdout: clip(stdout.trim()) };
    } catch (error) {
      const failure = error as { stderr?: string; message: string };
      throw new Error(clip((failure.stderr || failure.message).trim(), 4000));
    }
  },
};
