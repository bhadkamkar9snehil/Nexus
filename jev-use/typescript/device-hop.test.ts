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
