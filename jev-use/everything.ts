// Everything (voidtools) name index through its es.exe client, with automatic start and retry.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, win32 } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { hiddenPath, noisyPath } from './read-text-file.js';

const execute = promisify(execFile);
const NOT_RUNNING = 8; // es.exe: IPC window missing. The app is stopped or still loading its index.
const QUERY_FAILED = 7; // es.exe: the app is up but cannot answer yet. Seen only while it loads; our queries are escaped.
const RETRY_MS = 2000;

export type FileRow = { path: string; name: string; size: number | null; isDirectory: boolean; treeSize: number | null };
export type Kind = 'any' | 'file' | 'folder';
type Paths = { cli: string; app: string };
type Run = (cli: string, args: string[], timeout: number, signal?: AbortSignal) => Promise<string>;
type Control = { waitMs?: number; signal?: AbortSignal; paths?: Paths; run?: Run; start?: (app: string) => void; retryMs?: number };

export class IndexNotReady extends Error {
  constructor(readonly stopped: boolean) { super(stopped ? 'Everything is stopped or still loading its index' : 'Everything is busy or still loading its index'); }
}

const appFolders = (env: NodeJS.ProcessEnv) => [join(env.ProgramFiles ?? '', 'Everything'), join(env['ProgramFiles(x86)'] ?? '', 'Everything')];
export const everythingInstalled = (env = process.env) => appFolders(env).some(folder => existsSync(join(folder, 'Everything.exe')));

const PATH_CACHE_MS = 60_000;
let cachedPaths: { at: number; paths: Paths } | undefined;
export function everythingPaths(env = process.env): Paths | undefined {
  if (env === process.env && cachedPaths && Date.now() - cachedPaths.at < PATH_CACHE_MS) return cachedPaths.paths;
  const locate = (file: string, folders: string[]) => folders.filter(isAbsolute).map(folder => join(folder, file)).find(existsSync);
  if (process.platform === 'darwin') return undefined;
  const local = env.LOCALAPPDATA ?? '', path = (env.PATH ?? env.Path ?? '').split(';');
  const cli = locate('es.exe', [join(import.meta.dirname, '..', 'runtime'), join(local, 'Microsoft', 'WindowsApps'), join(local, 'Microsoft', 'WinGet', 'Links'), ...appFolders(env), ...path]);
  const app = locate('Everything.exe', [...appFolders(env), ...path]);
  const found = cli && app ? { cli, app } : undefined;
  if (env === process.env && found) cachedPaths = { at: Date.now(), paths: found };
  return found;
}

const runCli: Run = async (cli, args, timeout, signal) =>
  (await execute(cli, args, { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, signal })).stdout;
// Its own folder as cwd: an inherited one would keep the Nexus folder locked during upgrades.
const startApp = (app: string) => spawn(app, ['-startup'], { cwd: dirname(app), detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();

/** Runs one es.exe command. If Everything is stopped, starts it once and retries until waitMs has passed. */
export async function everything(args: string[], control: Control = {}) {
  const { waitMs = 0, signal, paths = everythingPaths(), run = runCli, start = startApp, retryMs = RETRY_MS } = control;
  if (!paths) throw new Error('Everything or its es.exe client is not installed');
  const deadline = Date.now() + waitMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(paths.cli, args, Math.max(5000, Math.min(30_000, deadline - Date.now())), signal);
    } catch (error) {
      signal?.throwIfAborted();
      const { code, killed } = error as { code?: unknown; killed?: boolean };
      if (code !== NOT_RUNNING && code !== QUERY_FAILED && !killed) throw new Error(`Everything search unavailable (es.exe ${code ?? 'error'})`);
      if (attempt === 0 && code === NOT_RUNNING && waitMs > 0) start(paths.app);
      if (Date.now() + retryMs > deadline) throw new IndexNotReady(code === NOT_RUNNING);
      await pause(retryMs, undefined, { signal });
    }
  }
}

/** Escapes everything except wildcards, so spaces, quotes, ! | < > and a leading dash stay literal. */
export const literal = (text: string) =>
  [...text].map(char => /[A-Za-z0-9.*?_]/.test(char) ? char : `#x${char.codePointAt(0)!.toString(16)}:`).join('');

export function searchTerm(pattern: string) {
  if (pattern.startsWith('>')) return 'regex:' + literal(pattern.slice(1)).replace(/[*?.]/g, char => `#x${char.charCodeAt(0).toString(16)}:`);
  return (/[\\/]/.test(pattern) ? 'path:' : '') + literal(pattern.replaceAll('/', '\\'));
}

const folderArg = (path: string) => /^[A-Za-z]:[\\/]?$/.test(path) ? path.slice(0, 2) + '\\' : path.replace(/[\\/]+$/, '');
export const folderFilter = (path: string) => ['-path', folderArg(path)];

export function parseRows(stdout: string): FileRow[] {
  return JSON.parse(stdout.trim() || '[]').map((row: { filename?: unknown; size?: unknown }) => {
    if (typeof row.filename !== 'string') throw new Error('Unexpected Everything output');
    const isDirectory = row.filename.endsWith('\\'), path = isDirectory ? row.filename.slice(0, -1) : row.filename;
    const size = !isDirectory && typeof row.size === 'number' ? row.size : null;
    return { path, name: win32.basename(path), size, isDirectory, treeSize: size };
  });
}

export async function searchEverything(o: { pattern: string; drive: string; kind: Kind; limit: number; pathFilter?: string }, control: Control) {
  const inFolder = o.pathFilter !== undefined && win32.isAbsolute(o.pathFilter), wanted = o.limit + 1;
  const terms = [searchTerm(o.pattern)];
  if (o.pathFilter && !inFolder) terms.unshift('path:' + literal(o.pathFilter.replaceAll('/', '\\')));
  if (o.kind !== 'any') terms.unshift(o.kind === 'file' ? '/a-d' : '/ad');
  const search = async (count: number, folder: string[]) => parseRows(await everything(['-json', '-cp', '65001', '-size', '-n', String(count), ...folder, ...terms], control));
  if (!inFolder) {
    // A folder filter makes Everything compare every path, which doubles the time. For a whole drive, ask for more names and keep that drive's.
    const count = Math.max(500, wanted * 4), rows = await search(count, []), drive = o.drive.toUpperCase() + ':\\';
    const here = rows.filter(row => row.path.toUpperCase().startsWith(drive));
    if (here.length >= wanted || rows.length < count) return here.slice(0, wanted);
  }
  return search(wanted, folderFilter(inFolder ? o.pathFilter! : o.drive + ':'));
}

export const globRegex = (pattern: string) => {
  const body = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
  return new RegExp(/[*?]/.test(pattern) ? `^${body}$` : body, 'i');
};

/** Bounded walk of one folder for use while the index loads. Never accepts a drive root. */
export async function scanFolder(root: string, pattern: string, kind: Kind, limit: number, signal?: AbortSignal, budget = { ms: 5000, entries: 50_000 }) {
  if (!/^(?:[A-Za-z]:)?[\\/]+[^\\/]/.test(root)) throw new Error('Folder search needs a folder below the drive root');
  const deadline = Date.now() + budget.ms, wanted = globRegex(pattern), pending = [root], rows: FileRow[] = [];
  let seen = 0, complete = true;
  for (let cursor = 0; cursor < pending.length; cursor++) {
    signal?.throwIfAborted();
    if (Date.now() > deadline) return { rows, complete: false };
    const folder = pending[cursor]!;
    pending[cursor] = ''; // Release the path without moving the rest of the queue.
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => { complete = false; return []; });
    for (const entry of entries) {
      if (++seen > budget.entries || Date.now() > deadline || rows.length > limit) return { rows, complete: false };
      const path = join(folder, entry.name), isDirectory = entry.isDirectory();
      if (hiddenPath(path) || noisyPath(path)) continue;
      if (isDirectory) pending.push(path);
      if (kind !== 'any' && isDirectory !== (kind === 'folder') || !wanted.test(entry.name)) continue;
      const size = isDirectory ? null : await stat(path).then(info => info.size, () => null);
      rows.push({ path, name: entry.name, size, isDirectory, treeSize: size });
    }
  }
  return { rows, complete };
}
