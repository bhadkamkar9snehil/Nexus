// Talks to the browsers that Playwright keeps open. Each has a small service of its own; asking it directly starts no program per step.
import { execFile } from 'node:child_process';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { accountFolder } from '../data-folder.mjs';
import { playwrightChannel, playwrightCli, playwrightFolder, sessionsFolder, type BrowserChoice } from './browser-support.js';

const execute = promisify(execFile);
type Help = { commands: Record<string, { help: string; flags: Record<string, string>; raw?: boolean }> };
export type Entry = { config: { name: string; version: string; socketPath: string; timestamp: number } };
export type Arguments = { _: string[]; raw?: boolean } & Record<string, unknown>;

/** Playwright's own command parser and list of open sessions. Loaded on first use. */
let loaded: { help: Help; parse: (argv: string[]) => Arguments; sessions: () => Promise<Entry[]> } | undefined;
export function client() {
  if (loaded) return loaded;
  const require = createRequire(join(import.meta.dirname, 'node_modules', '@playwright', 'cli', 'package.json'));
  const folder = join(require.resolve('playwright-core/package.json'), '..', 'lib', 'tools', 'cli-client');
  const { Registry } = require(join(folder, 'registry.js'));
  return loaded = {
    help: require(join(folder, 'help.json')), parse: require(join(folder, 'program.js')).parseArgs,
    sessions: async () => ([...(await Registry.load()).entryMap().values()] as Entry[][]).flat(),
  };
}

/** One request to the browser's service. Playwright answers with one line of JSON. */
export function ask(entry: Entry, method: 'run' | 'stop', params: object, timeoutMs: number) {
  return new Promise<{ text?: string; isError?: boolean }>((resolve, reject) => {
    const socket = connect(entry.config.socketPath), timer = setTimeout(() => end(() => reject(new Error(`No answer within ${Math.round(timeoutMs / 1000)} s`))), timeoutMs);
    const end = (then: () => void) => { clearTimeout(timer); socket.destroy(); then(); };
    socket.once('connect', () => socket.write(JSON.stringify({ id: 1, method, params }) + '\n'));
    socket.once('error', error => end(() => reject(error)));
    socket.once('close', () => end(() => reject(new Error('The browser was closed'))));
    createInterface({ input: socket }).once('line', line => end(() => {
      const answer = JSON.parse(line);
      if (answer.error) reject(new Error(String(answer.error))); else resolve(answer.result ?? {});
    })).on('error', () => {});
  });
}
const reachable = (entry: Entry) => new Promise<boolean>(resolve => {
  const socket = connect(entry.config.socketPath, () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});
const known = new Map<string, Entry>();
/** The open browser with this name, if there is one. */
export async function openSession(name: string) {
  const kept = known.get(name);
  if (kept && await reachable(kept)) return kept;
  known.delete(name);
  for (const entry of (await client().sessions()).filter(e => e.config.name === name).sort((a, b) => b.config.timestamp - a.config.timestamp)) {
    if (await reachable(entry)) { known.set(name, entry); return entry; }
  }
}
export async function closeSession(name: string, entry: Entry) { known.delete(name); await ask(entry, 'stop', {}, 20_000).catch(() => {}); }

/** Snapshots, screenshots and downloads. Only the last day is kept. */
export async function outputFolder() {
  const folder = join(accountFolder(), 'browser-output');
  await mkdir(folder, { recursive: true });
  for (const name of await readdir(folder)) {
    const file = join(folder, name);
    if (Date.now() - await stat(file).then(s => s.mtimeMs, () => Date.now()) > 86_400_000) await rm(file, { recursive: true, force: true }).catch(() => {});
  }
  return folder;
}
/** Opens the browser. A profile keeps cookies and sign-ins. */
export async function startSession(name: string, browser: BrowserChoice, { keep, idleMs, headed = false }: { keep: boolean; idleMs: number; headed?: boolean }) {
  await mkdir(sessionsFolder, { recursive: true });
  await execute(process.execPath, [playwrightCli, '-s=' + name, 'open', '--browser=' + await playwrightChannel(browser), '--config=' + join(import.meta.dirname, 'playwright.json'),
    '--idle-timeout=' + idleMs, ...(keep ? ['--persistent', '--profile=' + join(sessionsFolder, name)] : []), ...(headed ? ['--headed'] : [])],
  { cwd: playwrightFolder(), timeout: 60_000, windowsHide: true, env: { ...process.env, PLAYWRIGHT_MCP_OUTPUT_DIR: await outputFolder() } }).catch(error => { throw new Error('The browser did not open: ' + (String(error.stdout || error.stderr || '').trim() || error.message).slice(0, 1000)); });
  const entry = await openSession(name);
  if (!entry) throw new Error('The browser did not stay open');
  return entry;
}
/** One command with its answer as data. */
export async function command(entry: Entry, argv: string[], timeoutMs = 20_000): Promise<any> {
  const answer = await ask(entry, 'run', { args: client().parse(argv), cwd: playwrightFolder(), json: true }, timeoutMs);
  if (answer.isError) throw new Error('Playwright command failed');
  return JSON.parse(answer.text || '{}');
}

const LOCK_STALE_MS = 240_000;
/** One agent at a time in a browser. Undefined when another one has it. No call lasts as long as the limit, so an older lock was left by a program that ended. */
export async function alone<T>(name: string, run: () => Promise<T>): Promise<{ value: T } | undefined> {
  const lock = join(sessionsFolder, name + '.lock');
  await mkdir(sessionsFolder, { recursive: true });
  if (Date.now() - await stat(lock).then(found => found.mtimeMs, () => Date.now()) > LOCK_STALE_MS) await rm(lock, { recursive: true, force: true });
  try { await mkdir(lock); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined; throw error; }
  try { return { value: await run() }; } finally { await rm(lock, { recursive: true, force: true }); }
}
