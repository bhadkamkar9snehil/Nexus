// One detached worker per active terminal session; no TCP port or global daemon.
// Adapted from Desktop Commander's session buffering, paginated output and tree-kill design.
// A session survives the initiating MCP adapter and is discoverable by other Nexus agents.
import { spawn, execFile } from 'node:child_process';
import { existsSync, watch, appendFileSync, readFileSync, renameSync, writeFileSync, rmSync, mkdirSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import {ledgerPath} from './task-state.mjs';

const folder = process.argv[2];
if (!folder) process.exit(2);
const launchFile = join(folder, 'launch.json');
const stateFile = join(folder, 'state.json');
const outputFile = join(folder, 'output.log');
const inbox = join(folder, 'inbox');
const configuredLimit = Number(process.env.NEXUS_TERMINAL_OUTPUT_LIMIT_BYTES);
const LOG_MAX = Number.isSafeInteger(configuredLimit) && configuredLimit >= 64 * 1024 && configuredLimit <= 4 * 1024 * 1024
  ? configuredLimit : 4 * 1024 * 1024;
const LOG_KEEP = Math.floor(LOG_MAX / 2);
let state = {
  status: 'starting', session_id: folder.split(/[\\/]/).at(-1),
  worker_pid: process.pid, pid: null, shell: null,
  started_at: Date.now(), ended_at: null, exit_code: null,
  evicted_lines: 0, output_limited: false, error: null,
};
function replaceFile(temp, target) {
  const deadline = Date.now() + 2000;
  for (;;) {
    try { renameSync(temp, target); return; }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
function save() {
  const temp = stateFile + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(state));
  replaceFile(temp, stateFile);
}
const errorFile = join(folder, 'stderr.log');
let outputBytes = 0, outputFileBytes = 0, errorBytes = 0;
// A separate copy of stderr, so a failure stays readable after a long output. Bounded: the end of a run is in output.log.
function appendError(text) {
  if (!text || errorBytes > 1024 * 1024) return;
  errorBytes += Buffer.byteLength(text);
  appendFileSync(errorFile, text, 'utf8');
}
function appendOutput(text) {
  if (!text) return;
  const bytes = Buffer.byteLength(text);
  outputBytes += bytes;
  outputFileBytes += bytes;
  appendFileSync(outputFile, text, 'utf8');
  if (outputFileBytes <= LOG_MAX) return;
  const raw = readFileSync(outputFile);
  let start = raw.length - LOG_KEEP;
  const nextLine = raw.indexOf(10, start);
  if (nextLine >= 0) start = nextLine + 1;
  const lost = raw.subarray(0, start);
  let count = 0;
  for (const b of lost) if (b === 10) count++;
  state.evicted_lines += count || 1;
  state.output_limited = true;
  const kept = raw.subarray(start);
  const temp = outputFile + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, kept);
  replaceFile(temp, outputFile);
  outputFileBytes = kept.length;
  save();
}
// Heartbeat: readers treat a live-looking session with a stale heartbeat as a lost worker.
let pulse, stopPoll, wake = async () => {}, beats = 0;
const beat = () => { if (++beats % 5 === 0) void wake(); try { writeFileSync(join(folder, 'heartbeat'), String(Date.now())); } catch { /* next beat */ } };
function recordRun() {
  try {
    let run = { kind: 'command', language: state.shell };
    try { run = { ...run, ...JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')) }; } catch { /* a plain command */ }
    const outcome = state.timed_out ? 'timed_out' : state.status === 'terminated' ? 'stopped' : state.status === 'error' ? 'lost' : state.exit_code === 0 ? 'succeeded' : 'failed';
    const ledger = ledgerPath();
    if (existsSync(ledger) && statSync(ledger).size > 4 * 1024 * 1024) renameSync(ledger, ledger + '.1');
    appendFileSync(ledger, JSON.stringify({ ...run, id: state.session_id, outcome, exit_code: state.exit_code, started_at: state.started_at, ended_at: state.ended_at,
      duration_ms: state.ended_at - state.started_at, output_bytes: outputBytes, stderr_bytes: errorBytes }) + '\n');
    announce(outcome, run.label);
  } catch { /* the run itself must not fail because its record could not be written */ }
}
// The agent that started the run is told that it ended (run.finished), unless a call has already answered it with the end.
const NOTICE_MS = 3000;
function announce(outcome, label) {
  let agent;
  try { agent = JSON.parse(readFileSync(join(folder, 'task.json'), 'utf8')).agent; } catch { return; }
  if (!agent) return;
  setTimeout(async () => {
    if (!existsSync(stateFile) || existsSync(join(folder, 'seen-' + agent))) return;
    try {
      const { emit } = await import('../events.mjs');
      await emit(join(import.meta.dirname, '..'), { name: 'run.finished', eventId: state.session_id, deduplicate: true, data: { to: agent, session_id: state.session_id,
        label: label ?? null, outcome, exit_code: state.exit_code, duration_ms: state.ended_at - state.started_at } });
    } catch { /* read_process_output and list_runs still tell how it ended */ }
  }, NOTICE_MS);
}
function fail(error) {
  if (state.ended_at) return;
  clearInterval(pulse);
  stopPoll?.();
  state.status = 'error';
  state.error = error instanceof Error ? error.message : String(error);
  state.ended_at = Date.now();
  save();
  recordRun();
  process.exitCode = 1;
}
const windows = process.platform === 'win32';
function killTree(pid) {
  // The command leads its own process group on macOS, so one signal reaches everything it started.
  if (!windows) { process.kill(-pid, 'SIGTERM'); setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* all ended */ } }, 2000).unref(); return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    const binary = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(binary, ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: 8000 }, (error) => error ? reject(error) : resolve());
  });
}
try {
  const launch = JSON.parse(readFileSync(launchFile, 'utf8'));
  rmSync(launchFile, { force: true });
  mkdirSync(inbox, { recursive: true });
  writeFileSync(outputFile, '');
  beat();
  pulse = setInterval(beat, 2000);
  const binaries = {
    powershell: [join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-Command', launch.command]],
    cmd: [join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), ['/D', '/S', '/C', launch.command]],
    pwsh: ['pwsh.exe', ['-NoLogo', '-NoProfile', '-Command', launch.command]],
    // A login shell, so that commands find the same programs as in Terminal.
    zsh: ['/bin/zsh', ['-l', '-c', launch.command]],
    bash: ['/bin/bash', ['-l', '-c', launch.command]],
  };
  const selected = launch.program ? [launch.program.file, launch.program.args] : binaries[launch.shell];
  if (!selected) throw new Error('Unsupported shell');
  state.shell = launch.shell;
  const child = spawn(selected[0], selected[1], {
    cwd: launch.cwd,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) =>
      !/(TOKEN|PASSWORD|API_KEY|SECRET|AUTHORIZATION|CREDENTIAL)/i.test(k))),
      ...launch.env },
    windowsHide: true,
    detached: !windows,
    windowsVerbatimArguments: launch.program ? launch.program.verbatim : launch.shell === 'cmd',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.on('error', fail);
  child.stdin.on('error', () => {});
  const decoders = [new StringDecoder('utf8'), new StringDecoder('utf8')];
  child.stdout.on('data', b => appendOutput(decoders[0].write(b)));
  child.stderr.on('data', b => { const text = decoders[1].write(b); appendError(text); appendOutput(text); });
  // A script never waits for a keyboard: it gets its input at once, then end of file.
  if (launch.stdin !== undefined) child.stdin.end(launch.stdin);
  state.pid = child.pid ?? null;
  state.status = child.pid ? 'running' : 'error';
  save();
  let stopping = false;
  if (launch.timeout_ms) setTimeout(() => {
    if (state.status !== 'running') return;
    state.timed_out = true;
    state.error = 'Stopped after the ' + launch.timeout_ms / 1000 + ' s limit';
    writeFileSync(join(folder, 'stop'), ''); void wake();
  }, launch.timeout_ms).unref();
  const look = async () => {
    if (state.status !== 'running') return;
    const stopFile = join(folder, 'stop');
    if (existsSync(stopFile) && !stopping) {
      stopping = true;
      try {
        await killTree(child.pid);
      } catch (error) {
        state.error = 'Process-tree termination failed: ' + String(error);
        save();
        stopping = false;
        rmSync(stopFile, { force: true });
      }
    }
    const entries = (await readdir(inbox)).sort();
    for (const name of entries) {
      if (!name.endsWith('.txt')) continue;
      const file = join(inbox, name);
      try {
        const input = readFileSync(file, 'utf8');
        if (child.stdin.writable && !child.stdin.destroyed) child.stdin.write(input);
        rmSync(file, { force: true });
      } catch { /* unreadable while it is being written: the next look reads it */ }
    }
  };
  // Input and a stop request arrive as files in the inbox. The system tells when one is there; every fifth heartbeat looks as well, for a missed notice.
  let looking = false, again = false;
  wake = async () => {
    if (looking) { again = true; return; }
    looking = true;
    try { do { again = false; await look(); } while (again); } catch (error) { fail(error); } finally { looking = false; }
  };
  let watcher;
  try { watcher = watch(inbox, wake).on('error', () => watcher.close()); watcher.unref(); } catch { /* the slow look alone */ }
  stopPoll = () => watcher?.close();
  void wake();
  const finish = (code, signal) => {
    if (state.ended_at) return;
    stopPoll();
    clearInterval(pulse);
    state.status = stopping ? 'terminated' : 'exited';
    state.exit_code = code;
    state.signal = signal;
    state.ended_at = Date.now();
    save();
    recordRun();
  };
  // A program left running in the background can hold the output open for hours after the command itself has ended.
  child.once('exit', (code, signal) => setTimeout(() => { if (!state.ended_at) { state.background_children = true; finish(code, signal); } }, 1500));
  child.once('close', (code, signal) => {
    try { appendOutput(decoders[0].end() + decoders[1].end()); } catch { /* the record was archived while a background program was still writing */ }
    finish(code, signal);
  });
} catch (error) {
  fail(error);
}
