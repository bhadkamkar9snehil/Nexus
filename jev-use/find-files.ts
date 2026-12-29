import { setTimeout } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {LIMITS} from './jev-policy.js';
import {rankSearch} from './search-ranking.js';
import {protectedPath,hiddenPath,noisyPath} from './read-text-file.js';
import { findWithSpotlight, spotlightStatus } from './spotlight.js';
import { everything, everythingInstalled, everythingPaths, folderFilter, IndexNotReady, scanFolder, searchEverything, type FileRow, type Kind } from './everything.js';

const execute = promisify(execFile);
const mac = process.platform === 'darwin';
type Options = { pattern: string; drive: string; kind: Kind; limit: number; pathFilter?: string; query?: string; signal?: AbortSignal; waitMs?: number };
type Found = { engine: string; rows: FileRow[]; coverage: object; status?: string; partial?: boolean; notice?: string };

// UFFS stays for one release: set NEXUS_SEARCH_ENGINE=uffs to switch back. It also serves PCs without Everything.
export const usesEverything = () => process.env.NEXUS_SEARCH_ENGINE !== 'uffs' && everythingPaths() !== undefined;

export function uffsExecutable() {
  const bundled = join(import.meta.dirname, '..', 'runtime', 'uffs.exe');
  if (existsSync(bundled)) return bundled;
  const alias = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'uffs.exe');
  if (existsSync(alias)) return alias;
  const packageExe = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages', 'SkyLLC.UFFS_Microsoft.Winget.Source_8wekyb3d8bbwe', 'uffs-windows-x64', 'uffs.exe');
  return existsSync(packageExe) ? packageExe : 'uffs';
}

async function readUffsStatus() {
  const { stdout } = await execute(uffsExecutable(), ['--daemon', 'status', '--json'], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
  const data = JSON.parse(stdout);
  return {
    status: data.running ? 'done' : 'idle', engine: 'uffs', running: data.running,
    version: data.status?.version ?? data.stats?.version, pid: data.status?.pid,
    readingViaBroker: data.status?.reading_via_broker, drives: data.drives,
    records: data.stats?.total_records, startup_ms: data.stats?.startup_duration_ms,
    workingSetBytes: data.status?.rss_bytes, indexHeapBytes: data.status?.index_heap_bytes,
    liveUpdateLoops: data.status?.live_update?.active_loops, decisions: 0, steps: 0,
  };
}

async function readEverythingStatus() {
  try {
    const [version, records] = await Promise.all([everything(['-get-everything-version']), everything(['-get-result-count'])]);
    return { status: 'done', engine: 'everything', running: true, version: version.trim(), records: Number(records), decisions: 0, steps: 0 };
  } catch (error) {
    if (!(error instanceof IndexNotReady)) throw error;
    return { status: error.stopped ? 'idle' : 'warming_up', engine: 'everything', running: !error.stopped, detail: error.message + '. The next search starts it if needed.', decisions: 0, steps: 0 };
  }
}

const scannable = (folder = '') => /^[A-Za-z]:[\\/]+[^\\/]/.test(folder);

export async function searchStatus() {
  return JSON.stringify(await (mac ? spotlightStatus() : usesEverything() ? readEverythingStatus() : readUffsStatus()));
}

type IndexedDrive = { letter: string; loading?: boolean; source?: string; tier?: string; records?: number };

export function driveCoverage(drive: string, drives: IndexedDrive[] | undefined) {
  const letter = drive.toUpperCase();
  if (!Array.isArray(drives)) return { drive: letter, state: 'unknown' };
  const indexed = drives.find(entry => entry.letter.toUpperCase() === letter);
  if (!indexed) return { drive: letter, state: 'uncovered' };
  return { drive: letter, state: indexed.loading ? 'loading' : 'indexed',
    source: indexed.source, tier: indexed.tier, records: indexed.records };
}

const uffsRunning = () => readUffsStatus().then(state => state.running === true, () => false);
/** The UFFS service stops when idle and needs up to a minute to load again. A query cut off while it loads used to fail every time. */
async function uffsNotReady(options: Options, drive: string): Promise<Found> {
  const hint = everythingInstalled() ? ' Everything is installed but its es.exe client is not; add es.exe for immediate results.' : '';
  if (!scannable(options.pathFilter)) return { engine: 'uffs', status: 'warming_up', rows: [], coverage: { drive, state: 'loading' },
    notice: 'The file index was started and is still loading. Nothing was searched. Repeat this search shortly, or set path_filter to one folder.' + hint };
  const { rows, complete } = await scanFolder(options.pathFilter!, options.pattern, options.kind, options.limit, options.signal);
  return { engine: 'folder_scan', rows, partial: !complete, coverage: { drive, state: 'loading', folder: options.pathFilter, complete },
    notice: 'The file index is still loading, so only this folder was searched.' + hint };
}

let refresh: Promise<void> | undefined;
/** Reads each drive again inside the running service, which keeps answering meanwhile. */
async function rereadDrives(executable: string) {
  const { drives = [] } = await readUffsStatus();
  for (const { letter } of drives as IndexedDrive[]) await execute(executable, ['--daemon', 'load', '--drive', letter, '--no-cache'], { windowsHide: true, timeout: 60_000, cwd: dirname(executable) });
}
/**
 * Starts the UFFS service if it is stopped. It wakes in about 3 seconds from its saved index, but never learns of files created between
 * that save and the start (0.6.47), so the drives are read again behind the first answers. `refresh` ends when that is done.
 */
export async function startUffs() {
  const executable = uffsExecutable(), cold = !await uffsRunning();
  if (cold) {
    await execute(executable, ['--daemon', 'start'], { windowsHide: true, timeout: 5000, cwd: dirname(executable) }).catch(() => {});
    refresh = rereadDrives(executable).catch(() => {}).finally(() => { refresh = undefined; });
  }
  return { cold, refresh };
}

async function findWithUffs(options: Options, retried = false): Promise<Found> {
  const executable = uffsExecutable();
  const { cold, refresh } = await startUffs();
  const args = ['--search', options.pattern, '--drive', options.drive, '--format', 'json', '--limit', String(options.limit + 1)];
  if (options.kind !== 'any') args.push(options.kind === 'file' ? '--files-only' : '--dirs-only');
  if (options.pathFilter) args.push('--in-path', options.pathFilter);
  let output;
  try {
    output = await execute(executable, args, { windowsHide: true, timeout: options.waitMs ?? (scannable(options.pathFilter) ? 8000 : 25_000), maxBuffer: Math.min(8,Math.max(1,Math.ceil(options.limit/100)))*1024*1024,signal:options.signal });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (cold || (error as { killed?: boolean }).killed) return uffsNotReady(options, options.drive.toUpperCase());
    throw new Error('UFFS search unavailable. Check installation and uffs-broker --status / uffs --daemon status. No recursive fallback was run.');
  }
  const rows: FileRow[] = output.stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const row = JSON.parse(line);
    if (typeof row.path !== 'string' || typeof row.name !== 'string' || typeof row.is_directory !== 'boolean') throw new Error('Unexpected UFFS output');
    return { path: row.path, name: row.name, size: row.size, isDirectory: row.is_directory, treeSize: row.treesize };
  });
  if (!rows.length && scannable(options.pathFilter)) {
    const { rows: scanned, complete } = await scanFolder(options.pathFilter!, options.pattern, options.kind, options.limit, options.signal);
    if (scanned.length) return { engine: 'folder_scan', rows: scanned, partial: !complete, coverage: { drive: options.drive.toUpperCase(), state: 'stale', folder: options.pathFilter, complete },
      notice: 'The file index does not have this folder yet, so the folder itself was searched.' };
  }
  if (!rows.length && refresh && !retried && !scannable(options.pathFilter)) {
    await Promise.race([refresh, setTimeout(options.waitMs ?? 40_000, undefined, { ref: false })]);
    return findWithUffs(options, true);
  }
  const index = await readUffsStatus().catch(() => undefined);
  return { engine: 'uffs', rows, coverage: driveCoverage(options.drive, index?.running ? index.drives : undefined),
    ...(refresh ? { notice: 'The index was just started and is being brought up to date. Files created while it was stopped can be missing for about 30 seconds.' } : {}) };
}

const FRESH_MS = 1500;
/** A file that Nexus is still writing, under its temporary name. */
const unfinished = (path: string) => /\.nexus-(?:[0-9a-f-]{36}\.tmp|part)$/i.test(path);
const indexedDrives = new Set<string>(); // drives that Everything has shown files of; asked once, because it costs a second query
const JUNK_PATH = /\\(?:System32\\DriverStore|WinSxS|AppData\\Local\\Temp|\\\$Recycle\.Bin|backup-\d{4}-\d{2}-\d{2})\\/i;
const depthOf = (path: string) => (path.match(/[\\/]/g) ?? []).length;
const queryTokens = (query: string) => [...new Set(query.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])];
const fileExt = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot).toLowerCase() : ''; };
export function preRankCandidates(rows: FileRow[], pattern: string, query: string): FileRow[] {
  const cleanPattern = pattern.replace(/[*?]/g, '').toLowerCase();
  const tokens = queryTokens(query);
  const score = (row: FileRow) => {
    const name = row.name.toLowerCase(), lower = row.path.toLowerCase();
    let points = 0;
    if (cleanPattern && name === cleanPattern) points += 40;
    else if (cleanPattern && name.startsWith(cleanPattern)) points += 20;
    for (const token of tokens) {
      if (name.includes(token)) points += 12;
      else if (lower.includes(token)) points += 4;
    }
    if (JUNK_PATH.test(row.path)) points -= 25;
    if (noisyPath(row.path)) points -= 15;
    if (row.isDirectory && tokens.some(t => t === 'repo' || t === 'repository' || t === 'folder' || t === 'source' || t === 'project')) points += 8;
    if (!row.isDirectory && fileExt(name) && tokens.includes(fileExt(name).slice(1))) points += 6;
    return points - depthOf(row.path);
  };
  return [...rows].sort((a, b) => score(b) - score(a) || a.path.localeCompare(b.path));
}
async function driveIndexed(drive: string, signal?: AbortSignal) {
  if (!indexedDrives.has(drive) && Number(await everything(['-get-result-count', ...folderFilter(drive + ':')], { signal })) > 0) indexedDrives.add(drive);
  return indexedDrives.has(drive);
}
async function findWithEverything(options: Options): Promise<Found> {
  const { pattern, kind, limit, pathFilter = '', signal, waitMs: requestedWait } = options;
  const canScan = scannable(pathFilter);
  // Allow one normal 2 s retry before the bounded folder fallback. Keep explicit background budgets.
  const waitMs = requestedWait ?? (canScan ? 2500 : 40_000);
  const drive = (/^([A-Za-z]):/.exec(pathFilter)?.[1] ?? options.drive).toUpperCase();
  try {
    let rows = await searchEverything(options, { waitMs, signal });
    if (rows.length > 0 && rows.every(row => unfinished(row.path))) {
      await setTimeout(FRESH_MS, undefined, { signal }); // the index learns of a new file about a second later
      rows = await searchEverything(options, { waitMs, signal });
    }
    const indexed = rows.length > 0 || await driveIndexed(drive, signal);
    return { engine: 'everything', rows, coverage: { drive, state: indexed ? 'indexed' : 'uncovered' } };
  } catch (error) {
    if (!(error instanceof IndexNotReady)) throw error;
    if (!canScan) return { engine: 'everything', status: 'warming_up', rows: [], coverage: { drive, state: 'loading' },
      notice: 'Everything was started and is still loading its index. Nothing was searched. Repeat this search shortly, or set path_filter to one folder.' };
    const { rows, complete } = await scanFolder(pathFilter, pattern, kind, limit, signal);
    return { engine: 'folder_scan', rows, partial: !complete, coverage: { drive, state: 'loading', folder: pathFilter, complete },
      notice: 'Everything is still loading its index, so only this folder was searched.' };
  }
}

type FileRanking = Awaited<ReturnType<typeof rankSearch>>['semantic'] | { status: 'not_requested' };

export function displayRankedFiles(pool: FileRow[], limit: number, semantic: FileRanking) {
  if (!('ranking' in semantic)) return { matches: pool.slice(0, limit), semantic };
  const visible = (semantic.status === 'ranked'
    ? semantic.ranking.map(({ index }) => index)
    : pool.map((_, index) => index)).slice(0, limit);
  const positions = new Map(visible.map((original, display) => [original, display]));
  const ranking = semantic.ranking.flatMap(item => {
    const index = positions.get(item.index);
    return index === undefined ? [] : [{ ...item, index }];
  });
  return { matches: visible.map(index => pool[index]!), semantic: { ...semantic, ranking } };
}

export async function findFiles(options: Options, addUsage: (usage: unknown) => void) {
  const started = Date.now();
  // When Jev ranks candidates, fetch wider first so good matches are not truncated away before ranking.
  const fetchLimit = options.query ? Math.max(options.limit, LIMITS.rankedFiles) : options.limit;
  const searchOptions = fetchLimit === options.limit ? options : { ...options, limit: fetchLimit };
  const { engine, rows, coverage, notice, partial = false, status = 'done' } = await (mac ? findWithSpotlight(searchOptions) : usesEverything() ? findWithEverything(searchOptions) : findWithUffs(searchOptions));
  const limited = partial || rows.length > options.limit;
  // Names ranked by Jev leave this computer. Otherwise generated folders only move to the end.
  const visible = rows.filter(r=>!unfinished(r.path)&&!(options.query ? protectedPath : hiddenPath)(r.path));
  const pool = options.query
    ? preRankCandidates(visible, options.pattern, options.query).slice(0, LIMITS.rankedFiles)
    : [...visible.filter(r=>!noisyPath(r.path)), ...visible.filter(r=>noisyPath(r.path))].slice(0, options.limit);
  const searchMs = Date.now() - started;
  const ranked=options.query&&pool.length?await rankSearch(pool,options.query,LIMITS.rankedFiles,addUsage):
    {best:null,semantic:{status:'not_requested' as const},ranked:0,decisions:0};
  const { ranked: rankedCandidates, ...choice } = ranked;
  const { matches, semantic } = displayRankedFiles(pool, options.limit, ranked.semantic);
  return JSON.stringify({ status, engine, coverage, notice, ...choice, matches, semantic, limited, rankedCandidates, search_ms: searchMs, elapsed_ms: Date.now() - started, steps: 0 });
}
