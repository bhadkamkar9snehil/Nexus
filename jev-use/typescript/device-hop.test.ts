import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { callDevice } from '../devices.mjs';

test('a call from another computer is refused, not run here, when it names a third one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-hop-')), before = process.env.NEXUS_REMOTE_CALL;
  process.env.NEXUS_REMOTE_CALL = '1';
  try {
    const answer = await callDevice(root, 'third-computer', 'nexus_time', {});
    assert.equal(answer.isError, true);
    assert.match(answer.content[0].text, /does not pass it on to third-computer/);
  } finally {
    if (before === undefined) delete process.env.NEXUS_REMOTE_CALL; else process.env.NEXUS_REMOTE_CALL = before;
    await rm(root, { recursive: true, force: true });
  }
});

test('an answer that arrives slowly is waited for, and a silent one is not', async () => {
  const { patient } = await import('../../peer-tools.mjs');
  const slow = (pieces: number, gap: number) => async (_: string, { signal }: { signal: AbortSignal }) => new Response(new ReadableStream({
    async start(out) {
      signal.addEventListener('abort', () => out.error(signal.reason));
      for (let n = 0; n < pieces && !signal.aborted; n++) { out.enqueue(new Uint8Array([48 + n])); await new Promise(next => setTimeout(next, gap)); }
      if (!signal.aborted) out.close();
    },
  }));
  const steady = patient(60, slow(6, 40) as never, 60);
  assert.equal(await (await steady.fetchPatiently('x', {})).text(), '012345');
  steady.done();
  const silent = patient(60, slow(2, 400) as never, 60);
  await assert.rejects(async () => (await silent.fetchPatiently('x', {})).text(), { name: 'TimeoutError' });
});
