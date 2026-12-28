// File names on macOS through the index that macOS already keeps (mdfind), with a bounded walk for folders it leaves out.
import { spawn, execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { globRegex, scanFolder, type FileRow, type Kind } from './everything.js';
import { noisyPath } from './read-text-file.js';

const execute = promisify(execFile);
const READ_LIMIT = 5000; // paths read before the best are kept
type Options = { pattern: string; kind: Kind; limit: number; pathFilter?: string; signal?: AbortSignal; waitMs?: number };
type Found = { engine: string; rows: FileRow[]; coverage: object; status?: string; partial?: boolean; notice?: string };
const HIDDEN = 'Spotlight leaves out hidden folders and some system and temporary folders. Set path_filter to such a folder to search it directly.';

/** The name part of a pattern as a Spotlight query. Spotlight has no single-character wildcard, so ? is widened here and checked afterwards. */
export function spotlightQuery(pattern: string) {
  const name = pattern.replaceAll('\\', '/').split('/').at(-1) || '*';
  const text = name.replace(/["\\]/g, '\\$&').replace(/[?*]+/g, '*');
  return text === '*' ? 'kMDItemContentTypeTree == "public.item"' : `kMDItemFSName == "${/[*?]/.test(name) ? text : `*${text}*`}"cd`;
}

function mdfind(query: string, folder: string | undefined, keep: (path: string) => boolean, signal?: AbortSignal, timeout = 10_000) {
  return new Promise<{ paths: string[]; complete: boolean }>((resolve, reject) => {
    const child = spawn('/usr/bin/mdfind', ['-0', ...(folder ? ['-onlyin', folder] : []), query], { stdio: ['ignore', 'pipe', 'ignore'], signal });
    const paths: string[] = [];
    let rest = '', complete = true;
    const stop = () => { complete = false; child.kill(); };
    const timer = setTimeout(stop, timeout);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const parts = (rest + chunk).split('\0');
      rest = parts.pop()!;
      for (const path of parts) if (keep(path)) paths.push(path);
      if (paths.length >= READ_LIMIT) stop();
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', () => { clearTimeout(timer); resolve({ paths, complete }); });
  });
}
const indexedItems = async (folder: string, signal?: AbortSignal) =>
  Number((await execute('/usr/bin/mdfind', ['-onlyin', folder, '-count', 'kMDItemContentTypeTree == "public.item"'], { timeout: 5000, signal })).stdout) || 0;

export async function spotlightStatus() {
  try {
    const { stdout } = await execute('/usr/bin/mdutil', ['-s', '/System/Volumes/Data'], { timeout: 5000 });
    const running = /enabled/i.test(stdout);
    return { status: running ? 'done' : 'unavailable', engine: 'spotlight', running, detail: running ? HIDDEN : 'Spotlight indexing is turned off on this Mac.', decisions: 0, steps: 0 };
  } catch { return { status: 'unavailable', engine: 'spotlight', running: false, detail: 'Spotlight did not answer.', decisions: 0, steps: 0 }; }
}

async function rowsOf(paths: string[], kind: Kind, wanted: number) {
  const rows: FileRow[] = [];
  // Generated folders last, then the shortest path: the copy a person means is rarely the deepest one.
  const order = paths.map(path => ({ path, rank: (noisyPath(path) ? 2 : 0) + (path.includes('/Library/') ? 1 : 0) })).sort((a, b) => a.rank - b.rank || a.path.length - b.path.length);
  for (let start = 0; start < order.length && rows.length < wanted; start += 64) {
    const found = await Promise.all(order.slice(start, start + 64).map(async ({ path }) => ({ path, info: await stat(path).catch(() => undefined) })));
    for (const { path, info } of found) {
      if (!info || kind !== 'any' && info.isDirectory() !== (kind === 'folder')) continue; // the index can still name a deleted file
      const size = info.isDirectory() ? null : info.size;
      rows.push({ path, name: basename(path), size, isDirectory: info.isDirectory(), treeSize: size });
    }
  }
  return rows.slice(0, wanted);
}

const DENIED = ['EACCES', 'EPERM'];
/** Looks in one folder itself, because the index has nothing there. */
async function walk(folder: string, options: Options): Promise<Found> {
  const none = { engine: 'folder_scan', rows: [] as FileRow[] };
  try { await readdir(folder); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (DENIED.includes(code)) return { ...none, status: 'access_denied', coverage: { folder, state: 'access_denied' },
      notice: 'macOS does not let Nexus read this folder. Nothing was searched. Allow it for Nexus in System Settings > Privacy & Security > Files and Folders, or Full Disk Access.' };
    throw new Error(code === 'ENOENT' ? 'path_filter folder does not exist' : 'path_filter is not a readable folder');
  }
  const [{ rows, complete }, indexed] = await Promise.all([scanFolder(folder, options.pattern, options.kind, options.limit, options.signal), indexedItems(folder, options.signal).catch(() => 0)]);
  const state = indexed ? rows.length ? 'partly_indexed' : 'indexed' : 'unindexed';
  const notice = state === 'indexed' ? undefined : (indexed ? 'Spotlight has only part of this folder' : 'Spotlight does not index this folder') + ', so the folder itself was searched' + (complete ? '.' : '. It was too large to finish or partly unreadable: narrow path_filter.');
  return { ...none, rows, partial: !complete, coverage: { folder, state, complete }, notice };
}

export async function findWithSpotlight(options: Options): Promise<Found> {
  const { pattern, pathFilter, kind, limit, signal } = options, folder = pathFilter && isAbsolute(pathFilter) ? pathFilter : undefined;
  const name = globRegex(pattern.replaceAll('\\', '/').split('/').at(-1) || '*');
  const inside = [pattern.includes('/') ? pattern.slice(0, pattern.lastIndexOf('/')) : '', folder ? '' : pathFilter ?? ''].filter(Boolean).map(part => part.toLowerCase());
  const keep = (path: string) => name.test(basename(path)) && inside.every(part => path.toLowerCase().includes(part));
  let found;
  try { found = await mdfind(spotlightQuery(pattern), folder, keep, signal, options.waitMs ?? 10_000); }
  catch (error) { signal?.throwIfAborted(); throw new Error('Spotlight is unavailable: ' + String((error as Error).message)); }
  const rows = await rowsOf(found.paths, kind, limit + 1);
  if (rows.length) return { engine: 'spotlight', rows, partial: !found.complete, coverage: { ...(folder ? { folder } : {}), state: 'indexed' } };
  if (folder) return walk(folder, options);
  const { running, detail } = await spotlightStatus();
  return running ? { engine: 'spotlight', rows, coverage: { state: 'partly_indexed' }, notice: 'No indexed file matches. ' + HIDDEN }
    : { engine: 'spotlight', rows, status: 'unavailable', coverage: { state: 'unavailable' }, notice: detail + ' Nothing was searched. Set path_filter to search one folder directly.' };
}
