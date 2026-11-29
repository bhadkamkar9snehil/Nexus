import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {rankSearch} from './search-ranking.js';
import {protectedPath} from './read-text-file.js';


const execute = promisify(execFile);
type Options = { pattern: string; drive: string; kind: 'any' | 'file' | 'folder'; limit: number; pathFilter?: string; query?: string; signal?: AbortSignal };
type FileRow = { path: string; name: string; size: number; isDirectory: boolean; treeSize: number };

export function uffsExecutable() {
  const bundled = join(import.meta.dirname, '..', 'runtime', 'uffs.exe');
  if (existsSync(bundled)) return bundled;
  const alias = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'uffs.exe');
  if (existsSync(alias)) return alias;
  const packageExe = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages', 'SkyLLC.UFFS_Microsoft.Winget.Source_8wekyb3d8bbwe', 'uffs-windows-x64', 'uffs.exe');
  return existsSync(packageExe) ? packageExe : 'uffs';
}

async function readSearchStatus() {
  const { stdout } = await execute(uffsExecutable(), ['--daemon', 'status', '--json'], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
  const data = JSON.parse(stdout);
  return {
    status: data.running ? 'done' : 'idle', running: data.running,
    version: data.status?.version ?? data.stats?.version, pid: data.status?.pid,
    readingViaBroker: data.status?.reading_via_broker, drives: data.drives,
    records: data.stats?.total_records, startup_ms: data.stats?.startup_duration_ms,
    workingSetBytes: data.status?.rss_bytes, indexHeapBytes: data.status?.index_heap_bytes,
    liveUpdateLoops: data.status?.live_update?.active_loops, decisions: 0, steps: 0,
  };
}

export async function searchStatus() {
  return JSON.stringify(await readSearchStatus());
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

export async function findFiles(options: Options, addUsage: (usage: unknown) => void) {
  const started = Date.now();
  const executable = uffsExecutable();
  const args = ['--search', options.pattern, '--drive', options.drive, '--format', 'json', '--limit', String(options.limit + 1)];
  if (options.kind !== 'any') args.push(options.kind === 'file' ? '--files-only' : '--dirs-only');
  if (options.pathFilter) args.push('--in-path', options.pathFilter);
  let output;
  try {
    output = await execute(executable, args, { windowsHide: true, timeout: 30_000, maxBuffer: Math.min(8,Math.max(1,Math.ceil(options.limit/100)))*1024*1024,signal:options.signal });
  } catch {
    throw new Error('UFFS search unavailable. Check installation and uffs-broker --status / uffs --daemon status. No recursive fallback was run.');
  }
  const rows: FileRow[] = output.stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const row = JSON.parse(line);
    if (typeof row.path !== 'string' || typeof row.name !== 'string' || typeof row.is_directory !== 'boolean') throw new Error('Unexpected UFFS output');
    return { path: row.path, name: row.name, size: row.size, isDirectory: row.is_directory, treeSize: row.treesize };
  });
  const limited = rows.length > options.limit;
  const matches = rows.filter(r=>!protectedPath(r.path)).slice(0, options.limit);
  const searchMs = Date.now() - started;
  const index = await readSearchStatus().catch(() => undefined);
  const coverage = driveCoverage(options.drive, index?.running ? index.drives : undefined);
  const ranked=options.query&&matches.length?await rankSearch(matches,options.query,'NTFS metadata, content not inspected',addUsage):
    {best:null,semantic:{status:'not_requested'},decisions:0};
  return JSON.stringify({ status: 'done', engine: 'uffs', coverage, matches, ...ranked, limited, rankedCandidates: ranked.decisions ? Math.min(24, matches.length) : 0, search_ms: searchMs, elapsed_ms: Date.now() - started, steps: 0 });
}
