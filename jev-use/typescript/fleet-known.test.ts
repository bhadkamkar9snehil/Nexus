import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-ignore
import { fleetInventory } from '../../fleet-jobs.mjs';

test('a page gets the fleet at once while slow computers are asked behind it, and nobody is asked twice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nx-fleet-'));
  await mkdir(join(root, 'secrets'));
  const peer = (name: string, ip: string) => ({ name, url: `http://${ip}:8770`, inbound: name.repeat(20), outbound: 'o'.repeat(32), enabled: true, own: true, allow: { mail: true, chat: true } });
  await writeFile(join(root, 'secrets', 'peers.json'), JSON.stringify({ peers: [peer('fast', '100.64.0.1'), peer('slow', '100.64.0.2')] }));
  let asked = 0, release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const fetcher = async (url: string) => { asked++; if (url.includes('100.64.0.2')) { await held; throw new Error('offline'); } return Response.json({ schema: 1, profiles: [] }); };
  const status = (inventory: any) => Object.fromEntries(inventory.peers.map((p: any) => [p.peer, p.status]));
  const look = () => fleetInventory(root, { knownOnly: true, fetcher });
  try {
    const began = Date.now(), first = await look();
    assert.equal(first.checking, true);
    assert.equal(status(first).slow, 'checking');
    assert.ok(Date.now() - began < 2000);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(status(await look()), { fast: 'online', slow: 'checking' });
    release();
    await new Promise(resolve => setTimeout(resolve, 50));
    const last = await look();
    assert.equal(last.checking, false);
    assert.deepEqual(status(last), { fast: 'online', slow: 'unreachable' });
    assert.equal(asked, 2);
  } finally { release(); await rm(root, { recursive: true, force: true }); }
});
