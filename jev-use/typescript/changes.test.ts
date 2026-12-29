// Open windows hear of changes, and pages then read once instead of asking every few seconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { announceChange, followChanges } from '../../changes.mjs';
import { listAgentSessions, putAgentSession } from '../../peer-message-store.mjs';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('a window hears of messages, jobs and calls, and of nothing when nothing changed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-changes-')), jobs = join(root, 'secrets/fleet-jobs');
  mkdirSync(jobs, { recursive: true }); writeFileSync(join(root, 'runs.jsonl'), '');
  putAgentSession(root, 'first', {});
  await wait(300);
  const heard: string[] = [], stop = followChanges(root, (what: any) => heard.push(what.calls ? 'calls' : 'all'));
  const after = async (change: () => void, expected: string) => {
    await wait(400); heard.length = 0; change();
    for (let i = 0; i < 60 && !heard.includes(expected); i++) await wait(50);
    assert.ok(heard.includes(expected), `${expected}: ${heard}`);
  };
  try {
    await after(() => putAgentSession(root, 'second', {}), 'all');
    await after(() => writeFileSync(join(jobs, 'a.json'), '{}'), 'all');
    await after(() => appendFileSync(join(root, 'runs.jsonl'), '{}\n'), 'calls');
    await after(() => announceChange(), 'all');
    await wait(500); heard.length = 0;
    for (let i = 0; i < 20; i++) listAgentSessions(root);
    await wait(500);
    assert.deepEqual(heard, []);
  } finally { stop(); }
  putAgentSession(root, 'third', {}); announceChange(); await wait(200);
  assert.deepEqual(heard, []);
});

test('a page reads after a change, not more often than its own pace, and not while hidden', async () => {
  const page = globalThis as any, sources: any[] = [], shown: (() => void)[] = [];
  page.document = { hidden: false, addEventListener: (_: string, f: () => void) => shown.push(f) };
  page.EventSource = class { closed = false; constructor() { sources.push(this); } close() { this.closed = true; } };
  try {
    const { follow } = await import('../../monitor-ui/changes.ts');
    let reads = 0, live = 0;
    const stop = follow('/api/mail?summary', 300, async () => { reads++; }), stopLive = follow('/tasks', 300, async () => { live++; });
    await wait(50);
    assert.equal(reads, 1);
    sources[0].onopen(); await wait(400);
    assert.equal(reads, 2, 'what changed before the connection stood is read');
    await wait(900);
    assert.equal(reads, 2, 'nothing changed, nothing read');
    assert.ok(live >= 4, 'a page that no change announces keeps its pace');
    for (let i = 0; i < 20; i++) { sources[0].onmessage({ data: 'all' }); await wait(30); }
    await wait(400);
    assert.ok(reads >= 4 && reads <= 6, `${reads} reads for constant changes`);
    let before = reads;
    sources[0].onmessage({ data: 'calls' }); await wait(400);
    assert.equal(reads, before, 'a new call changes no message');
    sources[0].onerror(); await wait(1000);
    assert.ok(reads - before >= 3, 'without the word it asks again');
    page.document.hidden = true; shown[0](); await wait(400); before = reads;
    assert.ok(sources[0].closed); await wait(700);
    assert.equal(reads, before, 'a hidden window reads nothing');
    page.document.hidden = false; shown[0](); await wait(400);
    assert.ok(reads > before && sources.length === 2, 'and catches up when shown');
    stop(); stopLive();
    assert.ok(sources[1].closed);
  } finally { delete page.document; delete page.EventSource; }
});
