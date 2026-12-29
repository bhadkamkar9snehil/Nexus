// A message to a computer that is off (#185): relay/worker.mjs runs locally (tests/relay-runtime.mjs), the receiver is the real
// webhook receiver with relay-client.mjs, and the sender is the real outbox.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { addPeer, readMailbox, receive, sendMessage, tickOutbox } from '../../peers.mjs';
import { outboundStatus, wakeOutbound } from '../../peer-message-store.mjs';
import { handleEnvelope, handleKept, seal, startRelay } from '../../relay-client.mjs';
import { relayRuntime } from '../../tests/relay-runtime.mjs';
import { tempFolder } from '../../tests/temp-folder.mjs';

process.env.NEXUS_NOTIFY = '0';
const { startWebhook } = await import('../../webhook.mjs');
const relay = await relayRuntime();
const RealWebSocket = globalThis.WebSocket;
globalThis.WebSocket = relay.WebSocket as never;
after(() => { globalThis.WebSocket = RealWebSocket; });

const RELAY = 'https://relay.example';
const toRelay = (async (url: string, init: RequestInit) => {
  assert.ok(String(url).startsWith(RELAY + '/box/'), 'only the relay is reachable: ' + url);
  return relay.fetch(url, init);
}) as never;
const later = (ms = 60_000) => ({ fetcher: toRelay, clock: () => Date.now() + ms });
async function until(done: () => unknown, what: string) {
  for (let i = 0; i < 300; i++) { if (await done()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('timed out waiting until ' + what);
}

/** A sender and a receiver with a relay mailbox of its own. `up()` turns the receiver on and returns how to turn it off. */
async function pair() {
  const a = tempFolder('nexus-kept-a-'), b = tempFolder('nexus-kept-b-');
  const secret = randomBytes(32).toString('base64url'), key = randomBytes(32).toString('base64url');
  const id = createHash('sha256').update(secret).digest('hex');
  for (const [root, name] of [[a, 'a'], [b, 'b']]) {
    await mkdir(join(root, 'secrets'), { recursive: true });
    await writeFile(join(root, 'secrets', 'peers.json'), JSON.stringify({ self: name, peers: [] }));
  }
  await writeFile(join(b, 'secrets', 'relay.json'), JSON.stringify({ url: RELAY, secret, key }));
  const token = (await addPeer(b, { name: 'a', url: 'http://127.0.0.1:1' })).inbound;
  await addPeer(a, { name: 'b', url: `${RELAY}/box/${id}/k/${key}`, outbound: token });
  let port = 0;
  const receiver = await startWebhook(b, { host: '127.0.0.1', port: 0, onRelayPort: (p: number) => { port = p; } });
  if (!receiver.listening) await once(receiver, 'listening');
  after(() => { receiver.close(); });
  async function up() {
    let connected = false;
    const stop = startRelay(b, { port, onConnected: () => { connected = true; } });
    after(stop);
    await until(() => connected, 'the receiver is connected');
    return async () => { stop(); await new Promise(r => setImmediate(r)); };
  }
  /** Connected once, then off: the relay now knows that this computer takes kept messages. */
  const off = async () => (await up())();
  const rows = () => relay.boxes.get(id)!.ctx.database.prepare('SELECT * FROM kept').all() as { ticket: string; state: string; body: string }[];
  const inbox = async () => readMailbox(b, { box: 'in' });
  return { a, b, id, key, token, up, off, rows, inbox, port: () => port, box: () => relay.boxes.get(id)! };
}
const send = (a: string, body: string, fetcher = toRelay) => sendMessage(a, { to: 'b', kind: 'chat', body }, fetcher);
const state = (a: string, sent: { messageId: string }) => outboundStatus(a, sent.messageId)!;

test('a message to a computer that is off arrives when it comes back, and the sender sees it later, both never on together', async () => {
  const p = await pair();
  await p.off();
  const sent = await send(p.a, 'see you later');
  assert.equal(sent.state, 'kept');
  assert.equal(sent.delivered, false, 'kept is not delivered');
  assert.equal(p.rows().length, 1);
  assert.equal(p.rows()[0].state, 'waiting');
  assert.ok(!Buffer.from(p.rows()[0].body, 'base64').toString('latin1').includes('see you later'), 'the relay holds it sealed');
  // The sender stops sending to the computer that is off: nothing is due before the first check.
  let asked = 0;
  await tickOutbox(p.a, { fetcher: (async () => { asked++; return new Response('', { status: 503 }); }) as never });
  assert.equal(asked, 0, 'nothing is sent or asked right away');

  // The sender is off now. Only the receiver and the relay take part.
  const down = await p.up();
  await until(() => p.rows()[0].state === 'done', 'the receiver confirmed');
  assert.deepEqual((await p.inbox()).map((m: { body: string }) => m.body), ['see you later']);
  await down();
  assert.equal(state(p.a, sent).state, 'kept', 'the sender has not heard yet');

  await tickOutbox(p.a, later());
  assert.equal(state(p.a, sent).state, 'delivered');
  assert.equal(state(p.a, sent).confirmation, 'stored');
  assert.equal(p.rows().length, 0, 'deleted once the sender collected the answer');
  assert.equal((await p.inbox()).length, 1);
});

test('kept messages arrive oldest first, and a receiver that stops before confirming gets them again, once', async () => {
  const p = await pair();
  await p.off();
  const first = await send(p.a, 'one'), second = await send(p.a, 'two');
  assert.deepEqual([first.state, second.state], ['kept', 'kept']);

  // Takes a message off the relay and dies before doing anything with it.
  const { secret } = JSON.parse(await readFile(join(p.b, 'secrets', 'relay.json'), 'utf8'));
  const dying = new relay.WebSocket(`wss://relay.example/box/${p.id}/connect?keep=1`, ['nexus', secret]) as never as { onmessage: (e: { data: string }) => void; close(): void };
  const taken: { kept: string; sealed: string }[] = [];
  dying.onmessage = ({ data }) => { taken.push(JSON.parse(data)); dying.close(); };
  await until(() => taken.length === 1, 'the first message was handed over');
  assert.deepEqual(p.rows().map(r => r.state), ['waiting', 'waiting']);

  // Stores it but the confirmation is lost.
  const answer = await handleKept(p.key, taken[0].kept, taken[0].sealed, { port: p.port() });
  assert.ok('reply' in answer);
  assert.equal((await p.inbox()).length, 1);

  const down = await p.up();
  await until(() => p.rows().every(r => r.state === 'done'), 'both are confirmed');
  assert.deepEqual((await p.inbox()).map((m: { body: string }) => m.body).sort(), ['one', 'two']);
  // The same envelope once more, as a repeating relay would: the receiver answers, and stores nothing new.
  assert.ok('reply' in await handleKept(p.key, taken[0].kept, taken[0].sealed, { port: p.port() }));
  assert.equal((await p.inbox()).length, 2);
  await down();
  await tickOutbox(p.a, later());
  assert.deepEqual([state(p.a, first).state, state(p.a, second).state], ['delivered', 'delivered']);
});

test('a kept message expires at the relay and the sender does not call it delivered', async () => {
  const p = await pair();
  await p.off();
  const sent = await send(p.a, 'too late');
  p.box().ctx.database.exec('UPDATE kept SET expires=1');
  await p.box().object.alarm();
  assert.equal(p.rows().length, 0);
  await tickOutbox(p.a, later(8 * 86_400_000));
  assert.equal(state(p.a, sent).state, 'uncertain');
  assert.equal(state(p.a, sent).delivered, false);
});

test('a full mailbox says so and the message stays in the sender\'s outbox', async () => {
  const p = await pair();
  await p.off();
  await send(p.a, 'takes the first place');
  const fill = p.box().ctx.database.prepare("INSERT INTO kept VALUES(?,?,'waiting','x',?)");
  for (let i = 1; i < 200; i++) fill.run('f'.repeat(60) + i, i + 1, Date.now() + 86_400_000);
  const sent = await send(p.a, 'no room');
  assert.equal(sent.state, 'queued');
  assert.equal(sent.lastError, 'Relay mailbox full');
  assert.equal(p.rows().length, 200);

  const url = `${RELAY}/box/${p.id}/keep/${'a'.repeat(64)}`;
  assert.equal((await relay.fetch(url, { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1) })).status, 400, 'one message has a size limit');
  p.box().ctx.database.exec("DELETE FROM kept WHERE ticket LIKE 'ffff%'");
  const big = p.box().ctx.database.prepare("INSERT INTO kept VALUES(?,?,'waiting',?,?)");
  for (let i = 1; i <= 16; i++) big.run('e'.repeat(60) + i, i + 1, 'x'.repeat(1024 * 1024), Date.now() + 86_400_000);
  assert.equal((await relay.fetch(url, { method: 'POST', body: 'x' })).status, 507, 'the mailbox has a size limit');
});

test('only a fresh or a kept message is taken: never a late tool call, pairing, or an ordinary envelope handed over as kept', async () => {
  const p = await pair();
  const now = Date.now(), old = now - 3_600_000, ticket = 'c'.repeat(64);
  const message = { kind: 'chat', body: 'x', messageVersion: 1, messageId: 'a'.repeat(32), requestKey: 'a'.repeat(32), senderDeviceId: '00000000-0000-4000-8000-000000000000' };
  const request = (path: string, body: object = message, more: object = {}) => ({ path, nonce: randomBytes(16).toString('hex'), at: old, until: now + 86_400_000, authorization: 'Bearer ' + p.token, body: JSON.stringify(body), ...more });
  const never = (() => assert.fail('the receiver must not be called')) as never;
  const refusedAsKept = async (envelope: object, label = 'kept') =>
    assert.deepEqual(await handleKept(p.key, ticket, seal(p.key, label, envelope), { port: 1, fetcher: never }), { kept: ticket, refused: true });

  await refusedAsKept(request('/peer/tools', { action: 'list' }));
  await refusedAsKept(request('/peer/tools'));
  await refusedAsKept(request('/peer/pair'));
  await refusedAsKept(request('/peer/agents'));
  await refusedAsKept(request('/peer/message', { deliveryProbe: 1, kind: 'chat' }));
  await refusedAsKept(request('/peer/message', { kind: 'chat', body: 'no identity of its own' }));
  await refusedAsKept(request('/peer/message', message, { until: now - 600_000 }));
  await refusedAsKept(request('/peer/message', message, { until: old + 30 * 86_400_000 }));
  await refusedAsKept(request('/peer/message'), 'request');
  // The other way round: neither a kept envelope nor a late ordinary one passes as a live request.
  await assert.rejects(handleEnvelope(p.key, seal(p.key, 'kept', request('/peer/message', message, { at: now })), { port: 1, fetcher: never }), /refused/);
  await assert.rejects(handleEnvelope(p.key, seal(p.key, 'request', request('/peer/message')), { port: 1, fetcher: never }), /refused/);
  await assert.rejects(handleEnvelope(p.key, seal(p.key, 'request', request('/peer/tools')), { port: 1, fetcher: never }), /refused/);
  assert.equal((await p.inbox()).length, 0);

  // A receiver that cannot store it just now keeps it for another try.
  const busy = await handleKept(p.key, ticket, seal(p.key, 'kept', request('/peer/message')), { port: 1, fetcher: (async () => new Response('', { status: 503 })) as never });
  assert.deepEqual(busy, { kept: ticket, later: true });
});

test('old relay and old receiver: the sender keeps trying as before', async () => {
  const oldRelay = await pair();
  // The deployed Worker knows only /box/<id>: anything else is "Not found", and an offline computer is 503.
  const answered = await send(oldRelay.a, 'old relay', (async (url: string) => new Response('', { status: url.includes('/keep/') ? 404 : 503 })) as never);
  assert.equal(answered.state, 'queued');
  assert.equal(answered.lastError, 'Peer unreachable');

  const oldReceiver = await pair();
  // It connects without keep=1, so the relay must not take messages for it, even if it did before.
  await oldReceiver.off();
  const { secret } = JSON.parse(await readFile(join(oldReceiver.b, 'secrets', 'relay.json'), 'utf8'));
  const socket = new relay.WebSocket(`wss://relay.example/box/${oldReceiver.id}/connect`, ['nexus', secret]) as never as { onopen: () => void; close(): void };
  await new Promise<void>(resolve => { socket.onopen = resolve; });
  socket.close();
  const sent = await send(oldReceiver.a, 'old receiver');
  assert.equal(sent.state, 'queued');
});

test('a live message through the relay is not stored, and a computer seen again is sent to directly', async () => {
  const p = await pair();
  const down = await p.up();
  const live = await send(p.a, 'now');
  assert.equal(live.state, 'delivered');
  assert.equal(p.rows().length, 0, 'nothing was kept');
  await down();

  const sent = await send(p.a, 'kept, then delivered directly');
  assert.equal(sent.state, 'kept');
  // A kept message from it says nothing about whether it is on now; a live one does.
  const token = JSON.parse(await readFile(join(p.a, 'secrets', 'peers.json'), 'utf8')).peers[0].inbound;
  await receive(p.a, 'Bearer ' + token, { kind: 'chat', body: 'written earlier' });
  assert.equal(state(p.a, sent).state, 'kept');
  await receive(p.a, 'Bearer ' + token, { kind: 'chat', body: 'written now', addresses: [] });
  assert.equal(state(p.a, sent).state, 'queued');

  // The other computer shows it is there (a message from it, or Tailscale): the message goes the ordinary way again.
  const again = await p.up();
  wakeOutbound(p.a, 'b');
  assert.equal(state(p.a, sent).state, 'queued');
  await tickOutbox(p.a, later(1000));
  assert.equal(state(p.a, sent).state, 'delivered');
  await until(() => p.rows().length === 0, 'the copy at the relay is gone');
  assert.equal((await p.inbox()).length, 2);
  await again();
});
