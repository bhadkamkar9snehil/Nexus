import { taskMeta, validTaskId } from './task-state.mjs';
import { terminalTaskState } from './terminal-sessions.js';

export type NexusTimeArgs = {
  timezone?: unknown;
  since?: unknown;
  deadline?: unknown;
  task_id?: unknown;
  milestone?: unknown;
  quota_reset?: unknown;
};

export type NowOverride = {
  nowMs?: number;
  monotonicMs?: number;
};

const OFFSET_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/i;
const IANA_TIMEZONE_RE = /^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/;

export function parseOffsetTimestamp(value: unknown, fieldName: string): { iso: string; epochMs: number } {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 64) {
    throw new Error(`Invalid ${fieldName}: expected ISO-8601 timestamp with explicit UTC offset (Z or ±HH:MM)`);
  }
  const match = OFFSET_TIMESTAMP_RE.exec(value);
  if (!match) {
    throw new Error(`Invalid ${fieldName}: expected ISO-8601 timestamp with explicit UTC offset (Z or ±HH:MM)`);
  }
  const [, yStr, mStr, dStr, hhStr, mmStr, ssStr, fracStr = '', offsetStr] = match;
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(hhStr);
  const minute = Number(mmStr);
  const second = Number(ssStr);
  const ms = fracStr ? Number(fracStr.slice(0, 3).padEnd(3, '0')) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Invalid ${fieldName}: calendar date or time component out of range`);
  }

  // Verify exact calendar date without 1900-offsetting years 0000-0099.
  const utcDate = new Date(0);
  utcDate.setUTCFullYear(year, month - 1, day);
  utcDate.setUTCHours(hour, minute, second, ms);
  if (utcDate.getUTCFullYear() !== year || utcDate.getUTCMonth() !== month - 1 || utcDate.getUTCDate() !== day) {
    throw new Error(`Invalid ${fieldName}: non-existent calendar date`);
  }

  let offsetMinutes = 0;
  if (offsetStr.toUpperCase() !== 'Z') {
    const sign = offsetStr[0] === '-' ? -1 : 1;
    const oh = Number(offsetStr.slice(1, 3));
    const om = Number(offsetStr.slice(4, 6));
    if (oh > 23 || om > 59) {
      throw new Error(`Invalid ${fieldName}: UTC offset out of range`);
    }
    offsetMinutes = sign * (oh * 60 + om);
  }

  const epochMs = utcDate.getTime() - offsetMinutes * 60_000;
  return { iso: new Date(epochMs).toISOString(), epochMs };
}

export function formatInTimezone(epochMs: number, tz: unknown) {
  if (typeof tz !== 'string' || !tz.trim() || tz !== tz.trim() || tz.length > 100 || !IANA_TIMEZONE_RE.test(tz)) {
    throw new Error('Invalid timezone: expected an IANA timezone name (e.g. UTC or Asia/Kolkata)');
  }
  let dtf: Intl.DateTimeFormat;
  try {
    dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
  } catch {
    throw new Error('Invalid timezone: unrecognized IANA timezone');
  }

  const parts = Object.fromEntries(dtf.formatToParts(new Date(epochMs)).map(p => [p.type, p.value]));
  const rawOffset = parts.timeZoneName ?? 'GMT';
  const offset = rawOffset === 'GMT' || rawOffset === 'UTC' ? '+00:00' : rawOffset.replace(/^GMT/, '');
  const iso = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond ?? '000'}${offset}`;

  return {
    requested: tz,
    iana: dtf.resolvedOptions().timeZone,
    iso,
    offset,
  };
}

export async function getNexusTime(args: NexusTimeArgs, override?: NowOverride) {
  const nowMs = override?.nowMs ?? Date.now();
  const monotonicMs = override?.monotonicMs !== undefined ? Math.round(override.monotonicMs) : Math.round(performance.now());

  if (args.quota_reset !== undefined && typeof args.quota_reset !== 'boolean') {
    throw new Error('Invalid quota_reset: expected boolean');
  }
  if (args.milestone !== undefined && (typeof args.milestone !== 'string' || !args.milestone.trim() || args.milestone.length > 200)) {
    throw new Error('Invalid milestone: expected non-empty string up to 200 characters');
  }

  const timezone = args.timezone !== undefined ? formatInTimezone(nowMs, args.timezone) : null;
  const sinceParsed = args.since !== undefined ? parseOffsetTimestamp(args.since, 'since') : null;
  const deadlineParsed = args.deadline !== undefined ? parseOffsetTimestamp(args.deadline, 'deadline') : null;

  const elapsed = sinceParsed
    ? {
        since: sinceParsed.iso,
        elapsed_ms: nowMs - sinceParsed.epochMs,
        in_future: sinceParsed.epochMs > nowMs,
        source: 'wall_clock_diff',
        monotonic: false,
        uncertainty: 'Computed from OS wall clock (Date.now) and caller-supplied offset-bearing timestamp; not monotonic across OS clock adjustments.',
      }
    : null;

  const remaining = deadlineParsed
    ? {
        deadline: deadlineParsed.iso,
        remaining_ms: deadlineParsed.epochMs - nowMs,
        expired: deadlineParsed.epochMs <= nowMs,
        source: 'wall_clock_diff',
        monotonic: false,
        uncertainty: 'Computed from OS wall clock (Date.now) and caller-supplied offset-bearing deadline; not monotonic across OS clock adjustments.',
      }
    : null;

  let task: Record<string, unknown> | null = null;
  if (args.task_id !== undefined) {
    if (typeof args.task_id !== 'string' || !validTaskId(args.task_id)) {
      throw new Error('Task not found or expired');
    }
    let meta;
    try {
      meta = await taskMeta(args.task_id);
    } catch {
      throw new Error('Task not found or expired');
    }
    const state = await terminalTaskState(args.task_id).catch(() => null);
    const startMs = state?.started_at ?? meta.createdAt;
    const endMs = state?.ended_at ?? null;

    task = {
      task_id: meta.taskId,
      state: state?.status ?? 'starting',
      created_at: new Date(meta.createdAt).toISOString(),
      started_at: state?.started_at ? new Date(state.started_at).toISOString() : null,
      ended_at: endMs !== null ? new Date(endMs).toISOString() : null,
      elapsed_ms: (endMs ?? nowMs) - startMs,
      since_created_ms: nowMs - meta.createdAt,
      remaining: {
        status: 'unknown',
        remaining_ms: null,
        reason: 'Local task API does not store an execution deadline.',
      },
      source: 'task_storage_wall_clock',
      monotonic: false,
      uncertainty: 'Computed from persisted task/session wall-clock timestamps (Date.now) in local task storage; not monotonic across process restarts or OS clock adjustments.',
    };
  }

  return {
    status: 'done',
    now: {
      utc: new Date(nowMs).toISOString(),
      epoch_ms: nowMs,
      timezone,
      source: 'system_wall_clock',
      monotonic: false,
      uncertainty: 'OS wall clock (Date.now); subject to local clock drift or NTP/manual adjustments and not externally verified.',
    },
    process: {
      uptime_ms: monotonicMs,
      source: 'process_monotonic_clock',
      monotonic: true,
      uncertainty: 'Same-process monotonic baseline (performance.now); valid only within the current MCP server process.',
    },
    elapsed,
    remaining,
    task,
    milestone: {
      name: typeof args.milestone === 'string' ? args.milestone.trim() : null,
      status: 'unknown',
      remaining_ms: null,
      source: 'unavailable',
      reason: 'No authorized milestone schedule is available in local Nexus storage.',
    },
    quota_reset: {
      status: 'unknown',
      reset_at: null,
      remaining_ms: null,
      source: 'unavailable',
      reason: 'No local quota reset timestamp is available; peer or provider telemetry is not queried.',
    },
    decisions: 0,
  };
}
