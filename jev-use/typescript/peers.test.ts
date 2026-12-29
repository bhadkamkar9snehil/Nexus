import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { whenChanged } from '../../coordination-lock.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addPeer, listPeers, markRead, peerProcessingReceipt, readMailbox, receive, sendMessage, setPeer, tickProcessingReceipts, tickReports } from '../../peers.mjs';
import { peerDelivery } from '../../tests/peer-delivery-fixture.mjs';
import { advanceClaim, claimMessage, consumerConfig, consumptionView, dueReceipts, importPeerReceipt, pendingReports, remoteHistory, wakeOutbound } from '../../peer-message-store.mjs';

async function pair() {
  const a = await mkdtemp(join(tmpdir(), 'nexus-a-'));
  const b = await mkdtemp(join(tmpdir(), 'nexus-b-'));
  // Each side gets the other's inbound token as its outbound token.
  const bOnA = await addPeer(a, { name: 'mahesh', url: 'http://b:8770', outbound: 'x'.repeat(24) });
  const aOnB = await addPeer(b, { name: 'snehil', url: 'http://a:8770', outbound: bOnA.inbound });
  await addPeer(a, { name: 'mahesh', url: 'http://b:8770', outbound: aOnB.inbound });
  // The "network": a fetch that hands the request to the other install's receiver.
  const fetcher = (_url: string, init: { headers: Record<string, string>; body: string }) => peerDelivery(b, init);
  return { a, b, fetcher: fetcher as unknown as typeof fetch };
}

test('mail travels peer to peer and lands in the other mailbox', async () => {
  const { a, b, fetcher } = await pair();
  const sent = await sendMessage(a, { to: 'mahesh', subject: 'Heat plan', body: 'Please review' }, fetcher);
  assert.equal(sent.delivered, true);
  const inbox = await readMailbox(b, { box: 'in' });
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].peer, 'snehil');
  assert.equal(inbox[0].body, 'Please review');
  assert.equal((await readMailbox(a, { box: 'out' })).length, 1);
  await markRead(b, [inbox[0].id]);
  assert.equal((await readMailbox(b, { box: 'in', unread: true })).length, 0);

  const agent = '@inbox', owner = 'test-owner';
  const { token } = consumerConfig(b, { agent });
  const claim = claimMessage(b, { agent, owner, token })?.claim;
  assert.equal(claim?.recordId, inbox[0].id);
  const ownership = { agent, owner, token, recordId: inbox[0].id };
  assert.throws(() => advanceClaim(b, { ...ownership, generation: 0, action: 'processed', evidence: 'test_receipt' }), /stale/);
  assert.equal(advanceClaim(b, { ...ownership, generation: 1, action: 'processed', evidence: 'test_receipt' }).state, 'processed');
  assert.deepEqual(consumptionView(b, { recordId: inbox[0].id }).history?.map((receipt: { state: string }) => receipt.state),
    ['accepted', 'stored', 'agent_claimed', 'processed']);
});

test('a switched-off peer or denied kind blocks sending and receiving', async () => {
  const { a, b, fetcher } = await pair();
  await setPeer(a, 'mahesh', { allow: { chat: false } });
  await assert.rejects(sendMessage(a, { to: 'mahesh', kind: 'chat', body: 'hi' }, fetcher), /not permitted/);
  await setPeer(a, 'mahesh', { enabled: false });
  await assert.rejects(sendMessage(a, { to: 'mahesh', body: 'hi' }, fetcher), /disabled/);
  await setPeer(a, 'mahesh', { enabled: true });
  await setPeer(b, 'snehil', { allow: { mail: false } });
  const refused = await sendMessage(a, { to: 'mahesh', body: 'hi' }, fetcher);
  assert.equal(refused.state, 'failed');
  assert.match(refused.lastError ?? '', /HTTP 403/);
  assert.deepEqual((await listPeers(a)).map(p => p.name), ['mahesh']);
});

test('unknown tokens are rejected and tokens are never listed', async () => {
  const { b } = await pair();
  assert.equal(await receive(b, 'Bearer nope', { kind: 'mail', body: 'x' }, undefined), 401);
  assert.ok(!JSON.stringify(await listPeers(b)).includes('inbound'));
});

test('a computer with an older Nexus is asked about a message ever more rarely', async () => {
  const { a, fetcher } = await pair();
  await sendMessage(a, { to: 'mahesh', subject: 'Pipeline passed', body: 'Done' }, fetcher);
  const day = 24 * 3600_000;
  let now = Date.now(), asked = 0;
  const end = now + day;
  for (; now < end; now += 10_000) asked += dueReceipts(a, now).length;
  assert.ok(asked > 20 && asked < 80, `asked ${asked} times in a day`);
  assert.equal(dueReceipts(a, now + 6 * 3600_000).length, 1);
  assert.equal(dueReceipts(a, now + 7 * 3600_000).length, 0);
});

test('answering hundreds of processing questions opens the database once and keeps the answers fresh', async t => {
  const { a, b, fetcher } = await pair();
  for (let i = 0; i < 20; i++) await sendMessage(a, { to: 'mahesh', subject: 'm' + i, body: 'x' }, fetcher);
  const token = JSON.parse(await readFile(join(b, 'secrets', 'peers.json'), 'utf8')).peers[0].inbound;
  const inbox = await readMailbox(b, { box: 'in' }) as { id: string; messageId: string }[];
  const ask = (m: { id: string; messageId: string }, key = token) => peerProcessingReceipt(b, 'Bearer ' + key, { recordId: m.id, messageId: m.messageId }) as Promise<{ status: number; json?: any }>;
  await ask(inbox[0]);
  const exec = t.mock.method(DatabaseSync.prototype, 'exec');
  for (const m of inbox) assert.equal((await ask(m)).json.history.at(-1).state, 'stored');
  assert.equal(exec.mock.callCount(), 0);
  exec.mock.restore();
  const { token: consumer } = consumerConfig(b, { agent: '@inbox' });
  const claim = claimMessage(b, { agent: '@inbox', owner: 'o', token: consumer })!.claim!;
  assert.equal((await ask(inbox.find(m => m.id === claim.recordId)!)).json.history.at(-1).state, 'agent_claimed');
  assert.equal((await ask(inbox[0], 'y'.repeat(token.length))).status, 401);
  assert.equal((await ask({ ...inbox[0], messageId: '0'.repeat(32) })).status, 404);
});

test('an answer without news writes nothing, and a storm of changes wakes a service only a few times', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-quiet-')), message = { recordId: 'r1', messageId: 'a'.repeat(32), taskId: null };
  const report = { ...message, agent: '@inbox', kind: 'mail', history: ['accepted', 'stored'].map((state, i) => ({ seq: i + 1, state, generation: 0, at: 1 })) };
  assert.equal(importPeerReceipt(root, message as any, report as any), 'stored');
  const file = join(root, 'secrets', 'peer-messages.sqlite'), before = statSync(file).mtimeMs;
  assert.equal(importPeerReceipt(root, message as any, report as any), 'stored');
  assert.equal(statSync(file).mtimeMs, before);
  report.history.push({ seq: 3, state: 'gap', generation: 0, at: 2 });
  assert.equal(importPeerReceipt(root, message as any, report as any), 'gap');

  const folder = await mkdtemp(join(tmpdir(), 'nexus-storm-')); let runs = 0;
  const stop = whenChanged(async () => { runs++; }, { folders: [folder], ms: 2000, onError: assert.fail });
  try {
    await new Promise(resolve => setTimeout(resolve, 1200));
    const quiet = runs;
    writeFileSync(join(folder, 'state.json'), '0');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(runs, quiet + 1, 'the first change is served at once');
    for (let i = 0; i < 40; i++) { writeFileSync(join(folder, 'state.json'), String(i)); await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.ok(runs - quiet <= 8, `${runs - quiet} runs for 41 changes`);
  } finally { stop(); }
});

test('a computer asks once about a message and is then told about each change once', async () => {
  const { a, b, fetcher } = await pair();
  let asked = 0, told = 0, away = false;
  const toB = ((url: string, init: any) => { if (JSON.parse(init.body).processingReceipt) asked++; return fetcher(url, init); }) as unknown as typeof fetch;
  const toA = ((_url: string, init: any) => { told++; if (away) throw new Error('away'); return peerDelivery(a, init); }) as unknown as typeof fetch;
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) ids.push((await sendMessage(a, { to: 'mahesh', subject: 'm' + i, body: 'x' }, toB)).messageId as string);
  for (let i = 0; i < 5; i++) await tickProcessingReceipts(a, { fetcher: toB });
  assert.equal(asked, 12);
  assert.equal(dueReceipts(a, Date.now() + 365 * 24 * 3600_000).length, 0, 'never asked again');
  await tickReports(b, { fetcher: toA });
  assert.equal(told, 0, 'nothing changed, so nothing is sent');

  const owner = 'o', agent = '@inbox', { token } = consumerConfig(b, { agent });
  const process = () => { const claim = claimMessage(b, { agent, owner, token })!.claim!; advanceClaim(b, { agent, owner, token, recordId: claim.recordId, generation: claim.generation, action: 'processed', evidence: 'done' }); };
  const states = () => ids.map(id => (remoteHistory(a, id).at(-1) as { state: string }).state).filter(state => state === 'processed').length;
  process();
  // The other computer is away: the change waits, and it is not tried at every tick.
  away = true; const now = Date.now();
  await tickReports(b, { fetcher: toA, clock: () => now }); const tries = told;
  await tickReports(b, { fetcher: toA, clock: () => now + 20_000 });
  assert.equal(told, tries); assert.equal(states(), 0);
  away = false; wakeOutbound(b, 'snehil');
  await tickReports(b, { fetcher: toA });
  assert.equal(states(), 1);
  // More changes than fit in one report.
  for (let i = 0; i < 11; i++) process();
  told = 0;
  for (let i = 0; i < 5; i++) await tickReports(b, { fetcher: toA });
  assert.equal(states(), 12); assert.equal(told, 2); assert.equal(asked, 12);
});

test('a report changes only a message that went to the computer that reports', async () => {
  const { a, b, fetcher } = await pair();
  const sent = await sendMessage(a, { to: 'mahesh', body: 'x' }, fetcher);
  await tickProcessingReceipts(a, { fetcher });
  const other = await addPeer(a, { name: 'other', url: 'http://c:8770', outbound: 'z'.repeat(24) });
  const recordId = (await readMailbox(b, { box: 'in' }) as { id: string }[])[0].id;
  const history = [['accepted', 0], ['stored', 0], ['gap', 0]].map(([state, generation], i) => ({ seq: i + 1, state, generation, at: 1 }));
  const body = JSON.stringify({ processingReports: 1, reports: [{ recordId, messageId: sent.messageId, taskId: null, agent: '@inbox', kind: 'mail', history }] });
  const send = (token: string) => peerDelivery(a, { headers: { Authorization: 'Bearer ' + token }, body });
  assert.equal((await send(other.inbound)).status, 200);
  assert.equal((remoteHistory(a, sent.messageId as string).at(-1) as { state: string }).state, 'stored');
  assert.equal((await send('w'.repeat(24))).status, 401);
  assert.equal(pendingReports(b, ['unknown']).length, 0);
});
