import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getNexusTime } from '../time.js';
import { principal } from '../task-state.mjs';
import { createCoreRegistry } from '../tool-handlers/index.js';
import type { ToolInvocation } from '../tool-context.js';

const FIXED_NOW = Date.parse('2026-11-27T09:00:00.000Z');

test('nexus_time returns UTC now, same-process monotonic baseline, and requested IANA timezone', async () => {
  const utcOnly = await getNexusTime({}, { nowMs: FIXED_NOW, monotonicMs: 421 });
  assert.equal(utcOnly.status, 'done');
  assert.equal(utcOnly.now.utc, '2026-11-27T09:00:00.000Z');
  assert.equal(utcOnly.now.epoch_ms, FIXED_NOW);
  assert.equal(utcOnly.now.timezone, null);
  assert.equal(utcOnly.now.source, 'system_wall_clock');
  assert.equal(utcOnly.now.monotonic, false);
  assert.equal(utcOnly.process.uptime_ms, 421);
  assert.equal(utcOnly.process.source, 'process_monotonic_clock');
  assert.equal(utcOnly.process.monotonic, true);
  assert.equal(utcOnly.elapsed, null);
  assert.equal(utcOnly.remaining, null);
  assert.equal(utcOnly.task, null);
  assert.equal(utcOnly.milestone.status, 'unknown');
  assert.equal(utcOnly.quota_reset.status, 'unknown');

  const ist = await getNexusTime({ timezone: 'Asia/Kolkata' }, { nowMs: FIXED_NOW, monotonicMs: 10 });
  assert.equal(ist.now.timezone?.requested, 'Asia/Kolkata');
  assert.ok(['Asia/Kolkata', 'Asia/Calcutta'].includes(ist.now.timezone?.iana ?? ''));
  assert.equal(ist.now.timezone?.iso, '2026-11-27T14:30:00.000+05:30');
  assert.equal(ist.now.timezone?.offset, '+05:30');

  const utcZone = await getNexusTime({ timezone: 'UTC' }, { nowMs: FIXED_NOW, monotonicMs: 10 });
  assert.equal(utcZone.now.timezone?.offset, '+00:00');
  assert.equal(utcZone.now.timezone?.iso, '2026-11-27T09:00:00.000+00:00');
});

test('nexus_time computes elapsed and remaining for validated offset-bearing timestamps', async () => {
  const result = await getNexusTime({
    since: '2026-11-27T14:00:00+05:30',
    deadline: '2026-11-27T10:00:00Z',
  }, { nowMs: FIXED_NOW, monotonicMs: 5 });

  assert.equal(result.elapsed?.elapsed_ms, 30 * 60 * 1000);
  assert.equal(result.elapsed?.in_future, false);
  assert.equal(result.elapsed?.monotonic, false);
  assert.equal(result.elapsed?.source, 'wall_clock_diff');

  assert.equal(result.remaining?.remaining_ms, 60 * 60 * 1000);
  assert.equal(result.remaining?.expired, false);
  assert.equal(result.remaining?.monotonic, false);
  assert.equal(result.remaining?.source, 'wall_clock_diff');

  const pastDeadline = await getNexusTime({
    since: '2026-11-27T09:05:00Z',
    deadline: '2026-11-27T08:55:00Z',
  }, { nowMs: FIXED_NOW, monotonicMs: 5 });
  assert.equal(pastDeadline.elapsed?.elapsed_ms, -300_000);
  assert.equal(pastDeadline.elapsed?.in_future, true);
  assert.equal(pastDeadline.remaining?.remaining_ms, -300_000);
  assert.equal(pastDeadline.remaining?.expired, true);

  // Years 0000-0099 must not be mapped to 1900-1999.
  const earlyYear = await getNexusTime({ since: '0050-01-01T00:00:00Z' }, { nowMs: Date.parse('0050-01-01T01:00:00.000Z'), monotonicMs: 1 });
  assert.equal(earlyYear.elapsed?.since, '0050-01-01T00:00:00.000Z');
  assert.equal(earlyYear.elapsed?.elapsed_ms, 3_600_000);
  const leapYear0004 = await getNexusTime({ since: '0004-02-29T00:00:00Z' }, { nowMs: Date.parse('0004-03-01T00:00:00.000Z'), monotonicMs: 1 });
  assert.equal(leapYear0004.elapsed?.elapsed_ms, 86_400_000);
  await assert.rejects(() => getNexusTime({ since: '0050-02-29T00:00:00Z' }), /Invalid since/);
});

test('nexus_time rejects invalid timezones, non-offset timestamps, and bad arguments', async () => {
  for (const badTz of ['', '   ', 'Mars/Phobos', 'EST', 'UTC+5', 'Asia/Kolkata ', 123]) {
    await assert.rejects(() => getNexusTime({ timezone: badTz }), /Invalid timezone/);
  }
  for (const badTs of [
    '2026-11-27T09:00:00',
    '2026-11-27',
    'not-a-timestamp',
    '2026-02-30T09:00:00Z',
    '2026-11-27T09:00:00+25:00',
    12345,
  ]) {
    await assert.rejects(() => getNexusTime({ since: badTs }), /Invalid since/);
    await assert.rejects(() => getNexusTime({ deadline: badTs }), /Invalid deadline/);
  }
  await assert.rejects(() => getNexusTime({ milestone: '   ' }), /Invalid milestone/);
  await assert.rejects(() => getNexusTime({ quota_reset: 'yes' }), /Invalid quota_reset/);
});

test('nexus_time enforces local task storage access boundary and reports task timing', async () => {
  const prevDir = process.env.NEXUS_TERMINAL_DIR;
  const dir = await mkdtemp(join(tmpdir(), 'nexus-time-'));
  process.env.NEXUS_TERMINAL_DIR = dir;
  try {
    const ownedRunningId = '11111111-1111-4111-a111-111111111111';
    const ownedExitedId = '22222222-2222-4222-a222-222222222222';
    const foreignTaskId = '33333333-3333-4333-a333-333333333333';
    const sessionOnlyId = '44444444-4444-4444-a444-444444444444';

    await mkdir(join(dir, ownedRunningId), { recursive: true });
    await writeFile(join(dir, ownedRunningId, 'task.json'), JSON.stringify({
      version: 1, taskId: ownedRunningId, owner: principal(), client: 'test', createdAt: FIXED_NOW - 12_000,
    }));
    await writeFile(join(dir, ownedRunningId, 'state.json'), JSON.stringify({
      session_id: ownedRunningId, worker_pid: 1, pid: 2, shell: 'powershell', status: 'running',
      started_at: FIXED_NOW - 10_000, ended_at: null, exit_code: null, evicted_lines: 0, output_limited: false, error: null,
    }));
    await writeFile(join(dir, ownedRunningId, 'heartbeat'), '');

    const runningRes = await getNexusTime({ task_id: ownedRunningId, milestone: 'm1', quota_reset: true }, { nowMs: FIXED_NOW, monotonicMs: 1 });
    assert.equal(runningRes.task?.task_id, ownedRunningId);
    assert.equal(runningRes.task?.state, 'running');
    assert.equal(runningRes.task?.elapsed_ms, 10_000);
    assert.equal(runningRes.task?.since_created_ms, 12_000);
    assert.equal(runningRes.task?.monotonic, false);
    assert.equal(runningRes.task?.source, 'task_storage_wall_clock');
    assert.deepEqual(runningRes.task?.remaining, {
      status: 'unknown',
      remaining_ms: null,
      reason: 'Local task API does not store an execution deadline.',
    });
    assert.equal(runningRes.milestone.name, 'm1');
    assert.equal(runningRes.milestone.status, 'unknown');
    assert.equal(runningRes.quota_reset.status, 'unknown');

    await mkdir(join(dir, ownedExitedId), { recursive: true });
    await writeFile(join(dir, ownedExitedId, 'task.json'), JSON.stringify({
      version: 1, taskId: ownedExitedId, owner: principal(), client: 'test', createdAt: FIXED_NOW - 60_000,
    }));
    await writeFile(join(dir, ownedExitedId, 'state.json'), JSON.stringify({
      session_id: ownedExitedId, worker_pid: 1, pid: 2, shell: 'powershell', status: 'exited',
      started_at: FIXED_NOW - 50_000, ended_at: FIXED_NOW - 20_000, exit_code: 0, evicted_lines: 0, output_limited: false, error: null,
    }));

    const exitedRes = await getNexusTime({ task_id: ownedExitedId }, { nowMs: FIXED_NOW, monotonicMs: 1 });
    assert.equal(exitedRes.task?.elapsed_ms, 30_000);

    await mkdir(join(dir, foreignTaskId), { recursive: true });
    await writeFile(join(dir, foreignTaskId, 'task.json'), JSON.stringify({
      version: 1, taskId: foreignTaskId, owner: 'different-user', client: 'test', createdAt: FIXED_NOW - 5_000,
    }));
    await assert.rejects(() => getNexusTime({ task_id: foreignTaskId }, { nowMs: FIXED_NOW }), /^Error: Task not found or expired$/);

    await mkdir(join(dir, sessionOnlyId), { recursive: true });
    await writeFile(join(dir, sessionOnlyId, 'state.json'), JSON.stringify({
      session_id: sessionOnlyId, worker_pid: 1, pid: 2, shell: 'powershell', status: 'running',
      started_at: FIXED_NOW - 5_000, ended_at: null, exit_code: null, evicted_lines: 0, output_limited: false, error: null,
    }));
    await assert.rejects(() => getNexusTime({ task_id: sessionOnlyId }, { nowMs: FIXED_NOW }), /^Error: Task not found or expired$/);
    await assert.rejects(() => getNexusTime({ task_id: '55555555-5555-4555-a555-555555555555' }, { nowMs: FIXED_NOW }), /^Error: Task not found or expired$/);
    await assert.rejects(() => getNexusTime({ task_id: '../bad' }, { nowMs: FIXED_NOW }), /^Error: Task not found or expired$/);
  } finally {
    if (prevDir === undefined) delete process.env.NEXUS_TERMINAL_DIR;
    else process.env.NEXUS_TERMINAL_DIR = prevDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test('nexus_time is explicitly registered in the core registry', async () => {
  const registry = createCoreRegistry();
  assert.equal(registry.has('nexus_time'), true);
  const raw = await registry.execute('nexus_time', { args: { timezone: 'UTC' } } as unknown as ToolInvocation);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.status, 'done');
  assert.equal(parsed.now.timezone.iana, 'UTC');
});
