// An idle Nexus does nothing: services run once for each change, also one made by another process, and reading wakes nobody.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { whenChanged } from '../../coordination-lock.mjs';
import { listAgentSessions, putAgentSession } from '../../peer-message-store.mjs';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const store = new URL('../../peer-message-store.mjs', import.meta.url).href;

test('a write by another process that keeps the database open runs a service, and reads do not', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-idle-'));
  putAgentSession(root, 'first', {});
  const seen: string[][] = [];
  const stop = whenChanged(async () => { seen.push(listAgentSessions(root).map((s: any) => s.id)); }, { folders: [join(root, 'secrets')], ms: 60_000, onError: assert.fail });
  const other = spawn(process.execPath, ['--input-type=module', '-e', `import {putAgentSession,listAgentSessions} from ${JSON.stringify(store)};
    process.stdin.on('data',d=>{for(const c of String(d)){if(c==='w')putAgentSession(${JSON.stringify(root)},'other',{});if(c==='r')listAgentSessions(${JSON.stringify(root)});}process.stdout.write('done')});`], { stdio: ['pipe', 'pipe', 'inherit'] });
  const ask = (what: string) => new Promise(resolve => { other.stdout.once('data', resolve); other.stdin.write(what); });
  try {
    await ask('r'); await wait(600);
    let before = seen.length;
    for (let i = 0; i < 20; i++) { listAgentSessions(root); await ask('r'); }
    await wait(500);
    assert.equal(seen.length, before, 'reading wakes nobody');
    await ask('w');
    for (let i = 0; i < 40 && !seen.at(-1)?.includes('other'); i++) await wait(50);
    assert.ok(seen.at(-1)?.includes('other'), 'the other process is heard');
    await wait(500);
    assert.ok(seen.length - before <= 2, `${seen.length - before} runs for one change`);
  } finally { stop(); other.kill(); }
});

test('a service runs again when its next work is due, not before', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nexus-due-')), start = Date.now();
  await wait(200); // the system may still report the new folder itself
  let due = 0, ran = 0;
  const stop = whenChanged(async () => {
    const now = Date.now() - start;
    if (due && now >= due - 20) { ran ||= now; return undefined; }
    due = now + 700; return 700;
  }, { folders: [folder], ms: 100, onError: assert.fail });
  try {
    await wait(1600);
    assert.ok(ran && ran < due + 400, `due at ${due} ms, ran at ${ran} ms`);
  } finally { stop(); }
});

test('no screen has an endless animation: it would keep the graphics card drawing', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const folder = new URL('../../monitor-ui/', import.meta.url);
  for (const name of await readdir(folder, { recursive: true })) {
    if (!/\.(css|tsx?)$/.test(name) || /^dist|^\./.test(name)) continue;
    assert.doesNotMatch(await readFile(new URL(name.replaceAll('\\', '/'), folder), 'utf8'), /animation[^;}]*\binfinite\b|--animate[^;}]*\binfinite\b|animate-(spin|pulse|ping|bounce)/, name);
  }
});
