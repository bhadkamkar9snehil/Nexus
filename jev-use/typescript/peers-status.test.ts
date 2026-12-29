import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addPeer, selfName, sendMessage } from '../../peers.mjs';
import { handleApi } from '../../peers-api.mjs';

test('LAN peers report reachable Nexus, unreachable and unknown responses without changing pairing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-status-'));
  for (const name of ['online', 'offline', 'unknown']) await addPeer(root, { name, url: `http://${name}:8770`, outbound: 'x'.repeat(24) });
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(init?.method, 'POST');
    assert.equal(init?.body, '{}');
    if (String(url).includes('offline')) throw new Error('connection refused');
    if (String(url).includes('unknown')) return new Response('other service', { status: 403 });
    return Response.json({ error: 'Invalid or expired code' }, { status: 403 });
  }) as typeof fetch;
  // The first answer does not wait for the network; the next one has what the computers said.
  const read = async () => (await handleApi(root, 'GET', new URL('http://localhost/api/peers?view=inbox'), {}, { run: async () => null, fetcher })).json as { checking: boolean; peers: { name: string; online: boolean | null; paired: boolean }[] };
  const first = await read();
  assert.equal(first.checking, true);
  assert.deepEqual(first.peers.map(p => p.online), [true, null, null, null]);
  await new Promise(resolve => setTimeout(resolve, 20));
  const { peers, checking } = await read();
  assert.equal(checking, false);
  assert.deepEqual(peers.map(p => [p.name, p.online, p.paired]), [[await selfName(root), true, true], ['online', true, true], ['offline', false, true], ['unknown', null, true]]);
});

test('Tailscale presence is retained and incomplete pairings are not probed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-status-'));
  await addPeer(root, { name: 'tailnet', url: 'http://100.64.0.2:8770', outbound: 'x'.repeat(24) });
  await addPeer(root, { name: 'pending', url: 'http://10.0.0.3:8770' });
  const run = async () => ({ Self: { HostName: 'self', UserID: 1, TailscaleIPs: ['100.64.0.1'] }, Peer: { a: { HostName: 'tailnet', UserID: 1, TailscaleIPs: ['100.64.0.2'], Online: true } } });
  const fetcher = (async () => { throw new Error('unexpected probe'); }) as typeof fetch;
  const result = await handleApi(root, 'GET', new URL('http://localhost/api/peers?view=inbox'), {}, { run, fetcher });
  const peers = (result.json as { peers: { name: string; online: boolean | null }[] }).peers;
  assert.deepEqual(peers.map(p => [p.name, p.online]), [[await selfName(root), true], ['tailnet', true], ['pending', null]]);
});

test('Messages lists this computer and pages through a local agent exchange once per message', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-local-history-'));
  const self = await selfName(root);
  const read = async (path: string) => (await handleApi(root, 'GET', new URL('http://localhost' + path), {}, { run: async () => null })).json;
  const query = await sendMessage(root, {
    to: self + '/claude-code-123abc', fromAgent: 'codex-456def', body: 'Hello Claude', subject: 'Test local mail',
  });
  const answer = await sendMessage(root, {
    to: self + '/codex-456def', fromAgent: 'claude-code-123abc', body: 'Hello Codex', inReplyTo: query.messageId,
  });

  assert.deepEqual((await read('/api/peers')).peers, []);
  const [local] = (await read('/api/peers?view=inbox')).peers;
  assert.equal(local.name, self);
  assert.equal(local.local, true);
  const [summary] = (await read('/api/mail?summary')).threads;
  assert.equal(summary.peer, local.name);
  assert.equal(summary.unread, 0);
  assert.equal(summary.latest.preview, 'Hello Codex');
  const url = '/api/mail?peer=' + encodeURIComponent(local.name) + '&limit=1';
  const last = await read(url);
  assert.equal(last.hasMore, true);
  assert.deepEqual(last.messages.map(m => [m.messageId, m.fromAgent, m.toAgent, m.inReplyTo]),
    [[answer.messageId, 'claude-code-123abc', 'codex-456def', query.messageId]]);
  const first = await read(url + '&before=' + last.nextBefore);
  assert.equal(first.hasMore, false);
  assert.deepEqual(first.messages.map(m => [m.messageId, m.box]), [[query.messageId, 'in']]);
  await handleApi(root, 'POST', new URL('http://localhost/api/mail/send'), { to: self + '/codex-456def', body: 'From desktop' });
  const owner = await read(url);
  assert.equal(owner.messages[0].body, 'From desktop');
  assert.equal(owner.messages[0].box, 'out');
});

test('a silent list probe aborts within its caller deadline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-list-deadline-'));
  await addPeer(root, { name: 'silent', url: 'http://100.64.0.9:8770', outbound: 'x'.repeat(24), own: true });
  const { callPeerTools } = await import('../../peer-tools.mjs');
  const started = performance.now();
  await assert.rejects(callPeerTools(root, 'silent', { action: 'list' }, async (_url, { signal }) => {
    return new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }, undefined, { signal: AbortSignal.timeout(100) }), { name: 'TimeoutError' });
  assert.ok(performance.now() - started < 2000);
});
