// Safari through its own MCP server (safaridriver --mcp, macOS 27). Safari runs it in a separate automation window; Nexus adds its own checks,
// bounded answers and the run log, so an agent needs no second server.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { readImage } from './file-formats.js';

const DRIVER = '/usr/bin/safaridriver', IDLE_MS = 10 * 60_000, MAX_TEXT = 48_000;
const SWITCHED_OFF = 'Safari control is turned off on this Mac. The user can turn it on: Safari > Settings > Developer > Allow remote automation. If there is no Developer tab, first turn on Settings > Advanced > Show features for web developers. Do not change this setting yourself.';
const SECRET = /((?:proxy-)?authorization|(?:set-)?cookie|x-(?:api|auth|csrf|access)[\w-]*)("?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|\[[^\]]*\]|[^\n]*)/gi;
type Args = Record<string, any>;
type Call = [tool: string, args: Args];
const given = (args: Args) => Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
const needs = (args: Args, key: string) => {
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`${key} is required for ${args.action}`);
  return args[key] as string;
};
function webAddress(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid url'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid url: use HTTP(S) without credentials');
  return url.href;
}

const READS: Record<string, (args: Args) => Call> = {
  tabs: () => ['list_tabs', {}],
  info: () => ['page_info', {}],
  page: a => ['get_page_content', { format: a.format ?? 'textTree', region: a.region ?? 'entire_page', maxWordsPerParagraph: a.max_words ?? 200 }],
  screenshot: a => ['screenshot', { full_page: a.full_page }],
  console: a => ['browser_console_messages', { clear: false, limit: a.limit, level_filter: a.levels, tab_handle: a.tab }],
  requests: a => ['list_network_requests', { clear: false, tab_handle: a.tab, filter: { url_substring: a.url_contains, status_min: a.status_min } }],
  request: a => ['get_network_request', { request_id: needs(a, 'request_id') }],
  dialogs: () => ['browser_dialogs', { action: 'list' }],
};
const ACTIONS: Record<string, (args: Args) => Call> = {
  open: a => ['create_tab', { url: webAddress(needs(a, 'url')) }],
  navigate: a => ['navigate_to_url', { url: webAddress(needs(a, 'url')), handle: a.tab }],
  interact: a => {
    if (!Array.isArray(a.interactions) || !a.interactions.length) throw new Error('interactions is required for interact');
    return ['page_interactions', { interactions: a.interactions }];
  },
  script: a => ['evaluate_javascript', { expression: needs(a, 'script'), frameId: a.frame }],
  switch: a => ['switch_tab', { handle: needs(a, 'tab') }],
  close: a => ['close_tab', { handle: needs(a, 'tab') }],
  wait: a => ['wait_for_navigation', { timeout_seconds: a.timeout_seconds ?? 30 }],
  accept_dialog: a => ['browser_dialogs', { action: 'respond', inputText: a.text }],
  dismiss_dialog: () => ['browser_dialogs', { action: 'dismiss' }],
  viewport: a => {
    if (!Number.isInteger(a.width) || !Number.isInteger(a.height)) throw new Error('width and height are required for viewport');
    return ['set_viewport_size', { width: a.width, height: a.height }];
  },
  media: a => ['set_emulated_media', { media: a.media ?? '' }],
};
export const SAFARI_READS = Object.keys(READS), SAFARI_ACTIONS = [...Object.keys(ACTIONS), 'quit'];

/** One Safari session for this connection: started by the first call, and closed after ten quiet minutes. */
export function createSafari(command = DRIVER, args = ['--mcp'], idleMs = IDLE_MS) {
  let session: Promise<Client> | undefined, idle: NodeJS.Timeout | undefined, last: Promise<unknown> = Promise.resolve();
  async function start() {
    const client = new Client({ name: 'nexus', version: '1.0.0' });
    client.onclose = () => { session = undefined; };
    await client.connect(new StdioClientTransport({ command, args, stderr: 'ignore' }), { timeout: 15_000 });
    return client;
  }
  async function stop() {
    clearTimeout(idle);
    const open = session; session = undefined;
    await (await open?.catch(() => undefined))?.close();
  }
  async function call([tool, input]: Call): Promise<string> {
    clearTimeout(idle);
    try {
      const client = await (session ??= start().catch(error => { session = undefined; throw error; }));
      const answer = await client.callTool({ name: tool, arguments: given(input) }, { timeout: 60_000 }) as { isError?: boolean; content?: any[] };
      const text = (answer.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
      if (answer.isError || text.startsWith('Tool error:')) throw new Error(/allow remote automation/i.test(text) ? SWITCHED_OFF : 'Safari: ' + text.replace(/^Tool error:\s*/, '').slice(0, 1000));
      return text;
    } finally { if (session) { idle = setTimeout(() => void stop(), idleMs); idle.unref(); } }
  }
  async function run(kind: 'read' | 'act', input: Args): Promise<Args> {
    const { action = kind === 'read' ? 'page' : undefined } = input, table = kind === 'read' ? READS : ACTIONS;
    if (kind === 'act' && action === 'quit') { await stop(); return { status: 'done', action, decisions: 0 }; }
    if (!Object.hasOwn(table, action)) throw new Error('Invalid action');
    const text = await call(table[action](input));
    if (action === 'screenshot') {
      const path = /((?:[a-z]:)?[\\/][^\n"]+\.png)/i.exec(text)?.[1];
      if (!path) throw new Error('Safari did not return a picture');
      return { ...await readImage({ path }), action };
    }
    const safe = action === 'request' ? text.replace(SECRET, '$1$2"[hidden]"') : text;
    return { status: 'done', action, content: safe.slice(0, MAX_TEXT), truncated: safe.length > MAX_TEXT, decisions: 0 };
  }
  return {
    stop,
    /** Safari has one current tab, so calls run one after another. */
    run(kind: 'read' | 'act', input: Args) {
      const next = last.then(() => run(kind, input));
      last = next.catch(() => undefined);
      return next;
    },
  };
}
