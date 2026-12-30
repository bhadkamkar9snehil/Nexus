import { spawn, execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import {principal,taskMeta,taskBase,liveSession,reconcileSession,stopSession} from './task-state.mjs';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { myAddress } from '../agents.mjs';

type SessionState = {
  session_id: string; worker_pid: number; pid: number | null;
  shell: string; status: string; started_at: number; ended_at: number | null;
  exit_code: number | null; signal?: string | null;
  evicted_lines: number; output_limited: boolean; error: string | null;
  timed_out?: boolean; background_children?: boolean;
};
type SessionSelector = { session_id?: string; pid?: number };
const MAX_SESSIONS = 64;
const MAX_LINE_COUNT = 200;
const MAX_RESPONSE_CHARS = 64 * 1024;
// Below the 60 s after which MCP clients usually give up on a call. Every wait ends as soon as its condition is met.
export const WAIT_CAP = 50_000;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const base = taskBase;
const workDir = (id: string) => join(base(), id);
export const sessionFolder = workDir;
const validId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const whole = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const live = liveSession;

export async function stateById(id: string): Promise<SessionState> {
  if (!validId(id)) throw new Error('Invalid session_id');
  return await reconcileSession(workDir(id)) as SessionState;
}
async function allStates(): Promise<SessionState[]> {
  try {
    const entries = await readdir(base(), { withFileTypes: true });
    const results = await Promise.all(entries.filter(e => e.isDirectory() && validId(e.name))
      .map(e => stateById(e.name).catch(() => null)));
    return results.filter((r): r is SessionState => r !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
export const listStates = allStates;
async function resolveSession(selector: SessionSelector): Promise<SessionState> {
  if (selector.session_id !== undefined) {
    const result = await stateById(selector.session_id);
    if (selector.pid !== undefined && result.pid !== selector.pid) throw new Error('PID does not match session');
    return result;
  }
  if (!whole(selector.pid, 1, 2147483647)) throw new Error('Specify session_id or valid PID');
  const states = await allStates();
  const matches = states.filter(s => s.pid === selector.pid);
  const active = matches.filter(live);
  const selected = active.length === 1 ? active[0] : matches.length === 1 ? matches[0] : undefined;
  if (!selected) throw new Error('Session not found or PID reused; provide session_id');
  return selected;
}
async function prune() {
  const states = await allStates();
  const completed = states.filter(s => !live(s) && s.ended_at !== null)
    .sort((a, b) => a.ended_at! - b.ended_at! || a.session_id.localeCompare(b.session_id));
  const expiry = Date.now() - 7 * 86400000;
  const expiredCount = completed.filter(s => s.ended_at! < expiry).length;
  await Promise.all(completed.slice(0, expiredCount)
    .map(s => rm(workDir(s.session_id), { recursive: true, force: true })));
  const reclaimCount = states.length - expiredCount - MAX_SESSIONS + 1;
  if (reclaimCount <= 0) return;
  const archive = join(base(), 'archive');
  await mkdir(archive, { recursive: true });
  for (const session of completed.slice(expiredCount, expiredCount + reclaimCount)) {
    try {
      await rename(workDir(session.session_id), join(archive, session.session_id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if ((await allStates()).length >= MAX_SESSIONS)
    throw new Error('Session registry full; wait for an active session to finish');
}
async function snapshot(session: SessionState, offset: number, length: number, charOffset = 0) {
  const raw = await readFile(join(workDir(session.session_id), 'output.log'), 'utf8').catch(() => '');
  const lines = raw.length ? raw.split(/\r\n|\n|\r/) : [];
  if (lines.length > 0 && /[\r\n]$/.test(raw)) lines.pop();
  const baseLine = session.evicted_lines || 0;
  const total = baseLine + lines.length;
  const start = offset < 0 ? Math.max(baseLine, total + offset) : Math.max(baseLine, offset);
  let idx = Math.min(lines.length, Math.max(0, start - baseLine));
  const output: string[] = [];
  let chars = 0, lineTruncated = false, continueAt: number | null = null;
  const firstIdx = idx;
  while (idx < lines.length && output.length < length) {
    // char_offset resumes inside the first line when a previous page cut an oversized line.
    const skip = idx === firstIdx && offset >= baseLine ? charOffset : 0;
    const line = skip ? lines[idx].slice(skip) : lines[idx];
    const room = MAX_RESPONSE_CHARS - chars - (output.length ? 1 : 0);
    if (room < 1) break;
    if (line.length > room) {
      if (output.length) break;
      output.push(line.slice(0, room));
      lineTruncated = true;
      continueAt = skip + room;
      break;
    }
    output.push(line);
    chars += line.length + (output.length > 1 ? 1 : 0);
    idx++;
  }
  // Re-read an unfinished last line so a later continuation cannot be skipped.
  const partial = live(session) && raw.length > 0 && !/[\r\n]$/.test(raw) && idx === lines.length && output.length > 0;
  // An oversized line stays the current line: the next page continues it at next_char_offset, so nothing is lost.
  const next = continueAt !== null ? baseLine + idx : baseLine + idx - (partial ? 1 : 0);
  return {
    content: output.join('\n'), read_from: start, lines_read: output.length,
    total_lines: total, next_offset: continueAt !== null || next < total ? next : null,
    next_char_offset: continueAt,
    truncated: continueAt !== null || baseLine + idx < total || session.output_limited,
    line_truncated: lineTruncated, evicted_lines: baseLine,
  };
}
async function waitForUpdate(id: string, offset: number, timeout: number) {
  const deadline = Date.now() + timeout;
  let session = await stateById(id);
  const log = join(workDir(id), 'output.log');
  let checked: string | undefined;
  while (Date.now() < deadline && live(session)) {
    // The worker appends or replaces the log. Cache only successful checks within this wait.
    const info = await stat(log).catch(() => undefined);
    const key = info && [info.ino, info.size, info.mtimeMs, session.evicted_lines].join(':');
    if (!key || key !== checked) {
      const raw = await readFile(log, 'utf8').catch(() => undefined);
      if (raw !== undefined) {
        let total = session.evicted_lines || 0;
        if (raw && !/[\r\n]$/.test(raw)) total++;
        const breaks = /\r\n|\n|\r/g;
        while (total <= offset && breaks.test(raw)) total++;
        if (total > offset) break;
        checked = key;
      }
    }
    await delay(80);
    session = await stateById(id);
  }
  return session;
}
function validateSelector(args: SessionSelector) {
  if (args.session_id === undefined && args.pid === undefined) throw new Error('Provide session_id or pid');
  if (args.session_id !== undefined && !validId(args.session_id)) throw new Error('Invalid session_id');
  if (args.pid !== undefined && !whole(args.pid, 1, 2147483647)) throw new Error('Invalid PID');
}
type Launch = {
  command?: string; shell: string; cwd: string; program?: { file: string; args: string[]; verbatim: boolean };
  env?: Record<string, string>; stdin?: string; timeout_ms?: number;
};
type NewSession = {
  fingerprint: string; launch: (folder: string) => Launch; run?: object; files?: Record<string, string | Buffer>;
  task?: { key?: string; client: string; traceId?: string; title?: string };
};
const withoutSecrets = () => Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/(TOKEN|PASSWORD|API_KEY|SECRET|AUTHORIZATION|CREDENTIAL)/i.test(k)));
function keyedId(key: string) {
  const hex = createHash('sha256').update(principal() + '\0' + key).digest('hex');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-a'+hex.slice(17,20)+'-'+hex.slice(20,32);
}
async function sameTask(id: string, fingerprint: string) {
  let meta;
  for (let i = 0; i < 20 && !meta; i++) { meta = await taskMeta(id).catch(() => null); if (!meta) await delay(50); }
  if (!meta || meta.fingerprint !== fingerprint) throw new Error('Task key already used or launch not confirmed; inspect before retry');
  await firstState(id, false);
  return { id, existing: true };
}
/** Waits until the worker has reported its first state. */
async function firstState(id: string, required: boolean) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const state = await stateById(id).catch(() => undefined);
    if (state && state.status !== 'starting') return;
    if (Date.now() > deadline) { if (!required) return; throw new Error('Terminal worker did not start within 10 s (session ' + id + '). This computer may be overloaded; check list_sessions before trying again.'); }
    await delay(40);
  }
}
/** Starts one detached worker. The same task key starts it only once. Returns after the worker has reported its first state. */
export async function launchSession({ fingerprint, launch, run, files = {}, task }: NewSession) {
  await mkdir(base(), { recursive: true });
  const key = task?.key, id = key ? keyedId(key) : randomUUID(), folder = workDir(id);
  if (key && existsSync(folder)) return sameTask(id, fingerprint);
  // Capacity reclaim moves finished records to archive/: their keys are still used, and a retry must not run the command again.
  if (key && existsSync(join(base(), 'archive', id))) throw new Error('Task key already used by an archived task; inspect archive/' + id + ' before starting it again under a new key');
  await prune();
  try { await mkdir(folder); }
  catch (error) { if (key && (error as NodeJS.ErrnoException).code === 'EEXIST') return sameTask(id, fingerprint); throw error; }
  if (task) await writeFile(join(folder, 'task.json'), JSON.stringify({ version: 1, taskId: id, owner: principal(), client: task.client.slice(0, 100), agent: myAddress(), title: task.title, createdAt: Date.now(), traceId: task.traceId, fingerprint }), { flag: 'wx' });
  if (run) await writeFile(join(folder, 'run.json'), JSON.stringify({ ...run, client: task?.client, trace_id: task?.traceId }), { flag: 'wx' });
  for (const [name, content] of Object.entries(files)) await writeFile(join(folder, name), content, { flag: 'wx' });
  await writeFile(join(folder, 'launch.json'), JSON.stringify(launch(folder)), { flag: 'wx' });
  const child = spawn(process.execPath, [join(import.meta.dirname, 'terminal-worker.mjs'), folder], {
    detached: true, windowsHide: true, stdio: 'ignore', env: withoutSecrets(),
  });
  child.on('error', () => {});
  if (!child.pid) throw new Error('Terminal worker failed to start');
  child.unref();
  await firstState(id, !key);
  return { id, existing: false };
}
/** A wait that outlasts the usual limit: it reports progress and stops when the caller cancels. */
export type LongWait = { ms: number; signal?: AbortSignal; tick: (elapsedMs: number) => void };
const pause = (elapsed: number) => elapsed < 3000 ? 40 : elapsed < 60_000 ? 150 : 1000;
/** Returns when the session has ended or after timeout ms (a long wait: its own limit), whichever is first. */
export async function waitForEnd(id: string, timeout: number, long?: LongWait) {
  const started = Date.now(), limit = long?.ms ?? timeout;
  let session = await stateById(id);
  while (live(session) && Date.now() - started < limit && !long?.signal?.aborted) {
    await delay(Math.min(pause(Date.now() - started), Math.max(1, limit - (Date.now() - started))));
    session = await stateById(id);
    long?.tick(Date.now() - started);
  }
  return session;
}
/** Notes that this agent has been answered with the end of a run, so it is not told a second time (terminal-worker.mjs). */
export async function markSeen(session: SessionState) {
  const agent = myAddress();
  if (agent && !live(session)) await writeFile(join(workDir(session.session_id), 'seen-' + agent), '').catch(() => {});
}
/** The end of a log, whole lines, with the count of what was left out. */
export async function outputTail(session: SessionState, lines: number, maxChars: number, file = 'output.log') {
  const raw = await readFile(join(workDir(session.session_id), file), 'utf8').catch(() => '');
  const all = raw ? raw.replace(/\r?\n$/, '').split(/\r\n|\n|\r/) : [], kept: string[] = [];
  let room = maxChars;
  for (let i = all.length - 1; i >= 0 && kept.length < lines && room > 0; i--) {
    kept.unshift(all[i]!.length > room ? '…' + all[i]!.slice(-room) : all[i]!);
    room -= all[i]!.length + 1;
  }
  const total = all.length + (file === 'output.log' ? session.evicted_lines : 0);
  return { output: kept.join('\n'), total_lines: total, omitted_lines: total - kept.length };
}
// Agents ask for output again and again. What each running session's log looked like at the last read, and how often it had not changed.
type LastRead = { log: string; asked: string; total: number; repeats: number };
const lastRead = new Map<string, LastRead>();
const HOLDS_MS = [5_000, 15_000, 25_000];
const logState = (id: string) => stat(join(workDir(id), 'output.log')).then(info => info.ino + ':' + info.size + ':' + info.mtimeMs, () => '');
/** Delays an answer that would only repeat the last one. Returns the moment there is output or the command ends. */
async function holdRepeat(session: SessionState, asked: string, offset: number) {
  const id = session.session_id, last = lastRead.get(id);
  if (!last || (last.asked !== asked && offset < last.total)) return stateById(id); // another part of the output
  const until = Date.now() + HOLDS_MS[Math.min(last.repeats, HOLDS_MS.length - 1)]!;
  let state = await stateById(id);
  while (live(state) && Date.now() < until && await logState(id) === last.log) { await delay(80); state = await stateById(id); }
  return state;
}
function noteRead(session: SessionState, read: Omit<LastRead, 'repeats'>) {
  const id = session.session_id, last = lastRead.get(id);
  if (!live(session)) { lastRead.delete(id); return; }
  lastRead.set(id, { ...read, repeats: last?.log === read.log ? last.repeats + 1 : 0 });
  if (lastRead.size > 200) lastRead.delete(lastRead.keys().next().value!);
}
/** Gives a short command the chance to end within this call: until its first output has been quiet for a moment, or 1.5 s. */
async function settle(id: string) {
  const until = Date.now() + 1500;
  let session = await stateById(id), total = 0, quietSince = Date.now();
  while (live(session) && Date.now() < until) {
    const now = (await snapshot(session, 0, 1)).total_lines;
    if (now !== total) { total = now; quietSince = Date.now(); }
    else if (total && Date.now() - quietSince > 300) break;
    await delay(50);
    session = await stateById(id);
  }
  return session;
}
const mac = process.platform === 'darwin';
const SHELLS = mac ? ['zsh', 'bash'] : ['powershell', 'cmd', 'pwsh'];
export async function startProcess(args: {
  command: string; shell?: string; cwd?: string; timeout_ms?: number; until_exit?: boolean; task?: {key:string;client:string;traceId?:string};
}) {
  if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 16384)
    throw new Error('command must contain 1–16384 characters');
  const shell = args.shell ?? SHELLS[0]!;
  if (!SHELLS.includes(shell)) throw new Error('This computer runs ' + SHELLS.join(', ') + ' commands, not ' + shell);
  const wait = args.timeout_ms ?? (args.until_exit ? 25_000 : 350);
  if (!whole(wait, 0, WAIT_CAP)) throw new Error('timeout_ms must be 0–' + WAIT_CAP);
  const cwd = args.cwd ?? homedir();
  if (!isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) throw new Error('cwd must be an existing absolute directory');
  const fingerprint = createHash('sha256').update(JSON.stringify([args.command, shell, cwd])).digest('hex');
  const { id, existing } = await launchSession({ fingerprint, task: args.task, launch: () => ({ command: args.command, shell, cwd }) });
  if (args.task) {
    const state = await stateById(id).catch(() => null);
    if (existing || !state) return { status: 'done', session_id: id, pid: state?.pid ?? null, shell, state: state?.status ?? 'starting', exit_code: state?.exit_code ?? null, task_id: id, decisions: 0 };
  }
  let session = await stateById(id);
  if (session.status === 'error' && !args.task) throw new Error(session.error || 'Terminal worker failed');
  if (args.until_exit) await waitForEnd(id, wait);
  else if (args.timeout_ms === undefined) await settle(id);
  else await waitForUpdate(id, 0, wait);
  session = await stateById(id);
  const log = await logState(id), page = await snapshot(session, 0, 40);
  noteRead(session, { log, asked: '0:40', total: page.total_lines });
  await markSeen(session);
  return { status: 'done', session_id: id, pid: session.pid, shell, state: session.status,
    exit_code: session.exit_code, ...page, ...(args.task?{task_id:id}:{}), decisions: 0 };
}
export async function readProcessOutput(args: SessionSelector & {
  offset?: number; length?: number; timeout_ms?: number; char_offset?: number; until_exit?: boolean;
}, long?: LongWait) {
  validateSelector(args);
  const offset = args.offset ?? 0, length = args.length ?? 50, wait = args.timeout_ms ?? (args.until_exit ? 25_000 : 0), charOffset = args.char_offset ?? 0;
  if (!whole(offset, -1000000000, 1000000000) || !whole(length, 1, MAX_LINE_COUNT) || !whole(wait, 0, WAIT_CAP) || !whole(charOffset, 0, 1000000000))
    throw new Error('Invalid offset, length, timeout_ms or char_offset');
  let session = await resolveSession(args);
  if (args.until_exit) session = await waitForEnd(session.session_id, wait, long);
  else if (wait && offset >= 0) session = await waitForUpdate(session.session_id, offset, wait);
  else if (args.timeout_ms === undefined && charOffset === 0) session = await holdRepeat(session, offset + ':' + length, offset);
  else session = await stateById(session.session_id);
  const log = await logState(session.session_id), page = await snapshot(session, offset, length, charOffset);
  noteRead(session, { log, asked: offset + ':' + length, total: page.total_lines });
  await markSeen(session);
  return { status: 'done', session_id: session.session_id, pid: session.pid,
    state: session.status, exit_code: session.exit_code, error: session.error,
    ...page, decisions: 0 };
}
export async function interactWithProcess(args: SessionSelector & {
  input: string; timeout_ms?: number; append_newline?: boolean;
}) {
  validateSelector(args);
  if (typeof args.input !== 'string' || args.input.length < 1 || args.input.length > 8192)
    throw new Error('input must have 1–8192 characters');
  if (args.append_newline !== undefined && typeof args.append_newline !== 'boolean') throw new Error('Invalid append_newline');
  const wait = args.timeout_ms ?? 500;
  if (!whole(wait, 0, WAIT_CAP)) throw new Error('Invalid timeout_ms');
  const session = await resolveSession(args);
  if (!live(session) || !session.pid) throw new Error('Terminal session is not running');
  const previous = await snapshot(session, -1, 1);
  const inputDir = join(workDir(session.session_id), 'inbox');
  const name = String(Date.now()) + '-' + randomUUID();
  await mkdir(inputDir, { recursive: true });
  const temporary = join(inputDir, name + '.tmp');
  const payload = args.append_newline === false || args.input.endsWith('\n') ? args.input : args.input + '\n';
  await writeFile(temporary, payload, { flag: 'wx' });
  await rename(temporary, join(inputDir, name + '.txt'));
  return { ...await readProcessOutput({ session_id: session.session_id, offset: previous.total_lines,
    length: 50, timeout_ms: wait }), input_queued: true };
}
export async function listSessions() {
  const states = (await allStates()).sort((a, b) => b.started_at - a.started_at);
  return { status: 'done', count: states.length, sessions: states.map(s => ({
    session_id: s.session_id, pid: s.pid, shell: s.shell, state: s.status,
    started_at: s.started_at, ended_at: s.ended_at, exit_code: s.exit_code,
    error: s.error, output_limited: s.output_limited,
  })), decisions: 0 };
}
export async function terminalTaskState(id:string){return stateById(id);}
export async function forceTerminate(args: SessionSelector) {
  validateSelector(args);
  let session = await resolveSession(args);
  if (!live(session)) return { status: 'done', session_id: session.session_id,
    pid: session.pid, state: session.status, already_finished: true, decisions: 0 };
  await stopSession(workDir(session.session_id));
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await delay(100);
    session = await stateById(session.session_id);
    if (!live(session)) break;
  }
  if (live(session)) throw new Error('Termination not confirmed; inspect session before retry');
  if (session.error?.includes('termination failed')) throw new Error(session.error);
  await markSeen(session);
  return { status: 'done', session_id: session.session_id, pid: session.pid,
    state: session.status, exit_code: session.exit_code, decisions: 0 };
}
function execPowerShell(script: string) {
  return new Promise<string>((resolve, reject) => {
    const binary = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFile(binary, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 10000, maxBuffer: 5 * 1024 * 1024 },
      (error, stdout, stderr) => error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout));
  });
}
const NAME = /^[\w .,()+@&'-]{1,100}$/;
export async function listProcesses(args: { name?: string; pid?: number; limit?: number } = {}) {
  const limit = args.limit ?? 100;
  if (!whole(limit, 1, 200)) throw new Error('Invalid limit');
  if (args.pid !== undefined && !whole(args.pid, 1, 2147483647)) throw new Error('Invalid PID');
  if (args.name !== undefined && (typeof args.name !== 'string' || !NAME.test(args.name)))
    throw new Error('Invalid name');
  const list = await (mac ? macProcesses() : windowsProcesses());
  const matches = list.filter(p => (args.pid === undefined || p.pid === args.pid) &&
    (args.name === undefined || p.name.toLowerCase() === args.name.toLowerCase()));
  matches.sort((a, b) => (b.working_set_bytes ?? 0) - (a.working_set_bytes ?? 0));
  return { status: 'done', count: matches.length, processes: matches.slice(0, limit),
    truncated: matches.length > limit, cpu_unit: 'cumulative process CPU seconds, not instantaneous percent', decisions: 0 };
}
type ProcessRow = { pid: number; name: string; start_identity: string | null; cpu_seconds: number | null; working_set_bytes: number | null };
/** ps prints CPU time as [[dd-]hh:]mm:ss.cc and the start as a fixed-width date. */
export function parsePs(output: string): ProcessRow[] {
  return output.split('\n').flatMap(line => {
    const found = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)\s+(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.+)$/.exec(line);
    if (!found) return [];
    const [, pid, kilobytes, days, time, started, path] = found;
    return [{ pid: Number(pid), name: path!.trim().split('/').at(-1)!, start_identity: String(Date.parse(started!) / 1000),
      cpu_seconds: time!.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days ?? 0) * 86400, working_set_bytes: Number(kilobytes) * 1024 }];
  });
}
async function macProcesses() {
  const output = await new Promise<string>((resolve, reject) => execFile('/bin/ps', ['-axo', 'pid=,rss=,time=,lstart=,comm='],
    { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => error ? reject(error) : resolve(stdout)));
  return parsePs(output);
}
async function windowsProcesses(): Promise<ProcessRow[]> {
  const script = "Get-Process | Select-Object Id,ProcessName,CPU,WorkingSet64,@{Name='StartIdentity';Expression={try { $_.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() } catch { $null }}} | ConvertTo-Json -Compress -Depth 3";
  const raw = (await execPowerShell(script)).trim();
  const parsed = raw ? JSON.parse(raw) : [];
  return (Array.isArray(parsed) ? parsed : [parsed]).map((p: any) => ({
    pid: p.Id as number, name: p.ProcessName as string,
    start_identity: typeof p.StartIdentity === 'string' ? p.StartIdentity : null,
    cpu_seconds: typeof p.CPU === 'number' ? p.CPU : null,
    working_set_bytes: typeof p.WorkingSet64 === 'number' ? p.WorkingSet64 : null,
  }));
}
const protectedNames = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit',
  'services', 'lsass', 'winlogon', 'svchost', 'dwm', 'fontdrvhost', 'secure system',
  'kernel_task', 'launchd', 'windowserver', 'loginwindow']);
export async function killProcess(args: { pid: number; expected_name: string; expected_start_time: string; confirm: boolean }) {
  if (!whole(args.pid, 1, 2147483647) || args.pid === process.pid || args.pid === process.ppid)
    throw new Error('Invalid or protected PID');
  if (args.confirm !== true) throw new Error('Explicit confirm=true required for kill_process');
  if (typeof args.expected_name !== 'string' || !NAME.test(args.expected_name))
    throw new Error('expected_name must be the exact process name');
  if (typeof args.expected_start_time !== 'string' || !/^\d{1,20}$/.test(args.expected_start_time))
    throw new Error('expected_start_time must be the observed start identity');
  const observed = (await listProcesses({ pid: args.pid, limit: 1 })).processes[0];
  if (!observed) throw new Error('PID not found');
  if (protectedNames.has(observed.name.toLowerCase())) throw new Error('Protected system process');
  if (observed.name.toLowerCase() !== args.expected_name.toLowerCase())
    throw new Error('Process name mismatch; PID may have been reused');
  if (observed.start_identity !== args.expected_start_time) throw new Error('Process identity mismatch; refresh the process list');
  const managed = (await allStates()).find(s => live(s) && (s.pid === args.pid || s.worker_pid === args.pid));
  if (managed) throw new Error('Managed Nexus session; use force_terminate to stop its process tree');
  if (mac) {
    // The identity was just read; ps and the signal are milliseconds apart.
    process.kill(args.pid, 'SIGKILL');
    return { status: 'done', pid: args.pid, process_name: observed.name, state: 'terminated', decisions: 0 };
  }
  const source = join(import.meta.dirname, 'process-identity.cs').replace(/'/g, "''");
  await execPowerShell(`$ErrorActionPreference='Stop'; [Environment]::CurrentDirectory=$env:TEMP; Add-Type -Path '${source}'; [NexusProcessIdentity]::Terminate(${args.pid}, '${args.expected_name.replaceAll("'", "''")}', '${args.expected_start_time}')`);
  return { status: 'done', pid: args.pid, process_name: observed.name, state: 'terminated', decisions: 0 };
}
