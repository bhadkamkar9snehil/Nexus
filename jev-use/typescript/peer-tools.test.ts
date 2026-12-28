import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
// @ts-ignore
import { callPeerTools, startAwake } from '../../peer-tools.mjs';
// @ts-ignore
import { handleEnvelope, open, relayProof, seal } from '../../relay-client.mjs';
// @ts-ignore
import { listPeers } from '../../peers.mjs';

const key = randomBytes(32).toString('base64url');
const relay = `https://relay.example/box/${createHash('sha256').update('a').digest('hex')}/k/${key}`;
const DIRECT = 'http://100.64.0.9:8770';
async function home(urls: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'nx-tools-'));
  await mkdir(join(root, 'secrets'));
  await writeFile(join(root, 'secrets', 'peers.json'), JSON.stringify({ peers: [{ name: 'lab', url: urls[0], urls, inbound: 'i'.repeat(32), outbound: 'o'.repeat(32), enabled: true, own: true, allow: { mail: true, chat: true } }] }));
  return { root, done: () => rm(root, { recursive: true, force: true }) };
}
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
/** The other computer behind the relay: answers sealed requests with `answer`. */
const mailbox = (answer: (body: any) => Response | Promise<Response>, bodies: any[] = []) => async (url: string, init: any) => {
  assert.match(url, /^https:\/\/relay\.example\/box\/[0-9a-f]{64}$/, 'the key never leaves in the address');
  const request = open(key, 'request', init.body), body = JSON.parse(request.body);
  bodies.push(body);
  const response = await answer(body);
  if ([503, 504].includes(response.status)) return new Response('Peer offline', { status: response.status });
  return new Response(seal(key, 'response:' + request.nonce, { status: response.status, body: await response.text() }, true));
};

test('goes straight to the relay when Tailscale does not answer, and waits for a long call under one id', async () => {
  const { root, done } = await home([DIRECT, relay]), bodies: any[] = [];
  try {
    const fetcher = mailbox(body => body.started ? json(200, { content: [{ type: 'text', text: 'ok' }] }) : json(202, { pending: true }), bodies);
    const result = await callPeerTools(root, 'lab', { action: 'call', name: 'x', arguments: {} }, fetcher, async () => false);
    assert.equal(result.route, 'relay');
    assert.equal(result.json.content[0].text, 'ok');
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].id, bodies[1].id);
  } finally { await done(); }
});

test('a connection lost during a call moves to the relay with the same id', async () => {
  const { root, done } = await home(['http://100.64.0.10:8770', relay]), direct: any[] = [], bodies: any[] = [];
  try {
    const viaRelay = mailbox(() => json(200, { content: [] }), bodies);
    const fetcher = async (url: string, init: any) => {
      if (url.startsWith('https')) return viaRelay(url, init);
      direct.push(JSON.parse(init.body)); throw new TypeError('fetch failed');
    };
    assert.equal((await callPeerTools(root, 'lab', { action: 'call', name: 'x' }, fetcher, async () => true)).route, 'relay');
    assert.equal(direct[0].id, bodies[0].id);
  } finally { await done(); }
});

test('a busy computer that is still reachable is asked again under the same id', async () => {
  const { root, done } = await home(['http://100.64.0.11:8770']), ids: string[] = [];
  try {
    const fetcher = async (_: string, init: any) => {
      ids.push(JSON.parse(init.body).id);
      if (ids.length < 3) throw new DOMException('No answer in time', 'TimeoutError');
      return json(200, { content: [] });
    };
    assert.equal((await callPeerTools(root, 'lab', { action: 'call', name: 'x' }, fetcher, async () => true)).status, 200);
    assert.deepEqual([ids.length, new Set(ids).size], [3, 1]);
    ids.length = 0;
    await assert.rejects(callPeerTools(root, 'lab', { action: 'call', name: 'x' }, fetcher, async () => false), /stopped answering/);
    assert.equal(ids.length, 1);
  } finally { await done(); }
});

test('reports an offline computer without waiting for the full call time', async () => {
  const { root, done } = await home([relay]), began = Date.now();
  try {
    await assert.rejects(callPeerTools(root, 'lab', { action: 'call', name: 'x' }, mailbox(() => new Response('', { status: 503 }))), /lab is offline/);
    assert.ok(Date.now() - began < 3000);
  } finally { await done(); }
});

test('learns the relay address from a list answer and does not hand it to the caller', async () => {
  const { root, done } = await home(['http://100.64.0.11:8770']);
  try {
    const result = await callPeerTools(root, 'lab', { action: 'list' }, async () => json(200, { tools: [], relay }));
    assert.deepEqual(result.json, { tools: [] });
    const again = await callPeerTools(root, 'lab', { action: 'list' }, mailbox(() => json(200, { tools: [] })), async () => false);
    assert.equal(again.route, 'relay');
    assert.equal((await listPeers(root))[0].route, 'tailscale');
  } finally { await done(); }
});

test('the receiver marks sealed tools requests and refuses old or repeated ones', async () => {
  const seenHeaders: any[] = [];
  const server = createServer((req, res) => { seenHeaders.push(req.headers); req.resume(); res.end('{}'); }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port, seen = new Map();
  const envelope = (path: string, at: number) => seal(key, 'request', { path, nonce: randomBytes(16).toString('hex'), at, body: '{}' });
  try {
    const tools = envelope('/peer/tools', Date.now());
    await handleEnvelope(key, tools, { port, seen });
    assert.equal(seenHeaders[0]['x-nexus-relay'], relayProof);
    await assert.rejects(handleEnvelope(key, tools, { port, seen }), /refused/);
    await assert.rejects(handleEnvelope(key, envelope('/peer/tools', Date.now() - 4 * 60_000), { port, seen }), /before this start/);
    await handleEnvelope(key, envelope('/peer/message', Date.now()), { port, seen });
    assert.equal(seenHeaders[1]['x-nexus-relay'], undefined);
  } finally { server.close(); }
});

test('a computer tells the others it is back after a start and after sleep, not in between', async () => {
  let now = 0;
  const told: string[] = [], pause = () => new Promise(resolve => setTimeout(resolve, 25));
  const stop = startAwake('', { lookMs: 5, clock: () => now, peers: async () => [{ name: 'laptop' }, { name: 'home' }] as never,
    call: (async (_root: string, name: string, request: { action: string }) => { told.push(`${name} ${request.action}`); if (name === 'laptop') throw new Error('offline'); }) as never });
  await pause();
  assert.deepEqual(told, ['laptop awake', 'home awake']);
  now += 20_000; await pause();
  assert.equal(told.length, 2);
  now += 180_000; await pause();
  assert.equal(told.length, 4);
  stop();
});
