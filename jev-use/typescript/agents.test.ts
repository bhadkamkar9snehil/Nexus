// Agents that talk to each other through Nexus: two on one computer, over the real MCP connection and the real hook.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { appName, appOf, mailFor, publicAgents, withPictures } from '../../agents.mjs';
import { deliverHere, getAgentSession, putAgentSession } from '../../peer-message-store.mjs';
import { addPeer, agentsForPeer, allAgents, mailboxSummary, readMailbox, receive, selfName, sendMessage } from '../../peers.mjs';
import { peerDelivery } from '../../tests/peer-delivery-fixture.mjs';

const root = await mkdtemp(join(tmpdir(), 'nexus-agents-')), folder = await mkdtemp(join(tmpdir(), 'nexus-work-'));
process.env.NEXUS_PEERS_DIR = root; process.env.NEXUS_EVENTS_DIR = root; process.env.NEXUS_NOTIFY = '0';
const home = join(import.meta.dirname, '..');

async function connect(name: string) {
  const client = new Client({ name, version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(home, 'start.mjs')], cwd: folder, env: { ...process.env, CLAUDE_PROJECT_DIR: folder } as Record<string, string>, stderr: 'ignore' }));
  after(() => client.close());
  await client.listTools();
  const text = async (tool: string, args: object) => ((await client.callTool({ name: tool, arguments: args as Record<string, unknown> })).content as { text: string }[]).map(part => part.text);
  return { client, text, mail: async (args: object) => JSON.parse((await text('message_agents', args))[0]) };
}
const hook = (event: string, session = 's1') => {
  const run = spawnSync(process.execPath, [join(home, '..', 'nexus-hook.mjs')], { input: JSON.stringify({ hook_event_name: event, session_id: session, cwd: folder }), encoding: 'utf8', env: process.env });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout) : null;
};

test('the app name is recognised, and Nexus itself is no agent', () => {
  assert.deepEqual(['claude-code', 'codex-mcp-client', 'Hermes Agent', 'T3 Code', 'My Tool!', 'nexus-remote:pc', 'shared-jev-cli', '', undefined].map(appName),
    ['claude-code', 'codex', 'hermes', 't3-code', 'my-tool', undefined, undefined, undefined, undefined]);
  assert.equal(appOf('claude-code-3fa2c1'), 'claude-code');
  assert.equal(appOf('t3-code'), 't3-code');
});

test('an agent gets a picture as a file', async () => {
  const text = withPictures('See ![a.png](data:image/png;base64,' + Buffer.from('picture').toString('base64') + ') here'), path = /\((.*)\)/.exec(text)![1];
  assert.match(text, /^See !\[a\.png\]\(.+\.png\) here$/);
  assert.equal(await readFile(path, 'utf8'), 'picture');
});

test('one agent writes to another here, is answered, and each message is announced and read once', async () => {
  const claude = await connect('claude-code'), codex = await connect('codex-mcp-client'), self = await selfName(root);
  const list = await claude.mail({ action: 'agents' }), here = list.computers[0];
  assert.match(list.you, new RegExp('^' + self + '/claude-code-[0-9a-f]{6}$'));
  assert.deepEqual(here.agents.map((a: { app: string }) => a.app).sort(), ['claude-code', 'codex']);

  const sent = await claude.mail({ action: 'send', to: self + '/codex', subject: 'Port', body: 'Which port does the API use?' });
  assert.equal(sent.delivered, true);
  // The other agent hears of it with its next Nexus answer, once.
  assert.match((await codex.text('get_time', {})).join('\n'), /a message for you from .*claude-code-/);
  assert.doesNotMatch((await codex.text('get_time', {})).join('\n'), /message for you/);
  assert.doesNotMatch((await claude.text('get_time', {})).join('\n'), /message for you/, 'not its own message');

  const [question] = (await codex.mail({ action: 'inbox' })).messages;
  assert.equal(question.body, 'Which port does the API use?');
  assert.equal(question.from, list.you);
  assert.deepEqual((await codex.mail({ action: 'inbox' })).messages, []);
  assert.equal((await codex.mail({ action: 'inbox', all: true })).messages.length, 1);
  const [compact] = (await codex.mail({ action: 'inbox', all: true, summary: true })).messages;
  assert.equal(compact.body, undefined);
  assert.equal(compact.body_preview, 'Which port does the API use?');
  assert.equal(compact.truncated, false);
  assert.equal(compact.body_bytes, Buffer.byteLength('Which port does the API use?'));

  const waiting = claude.mail({ action: 'wait', message_id: sent.messageId, timeout_ms: 15_000 });
  await codex.mail({ action: 'reply', message_id: question.message_id, body: '8769' });
  const answer = await waiting;
  assert.equal(answer.result, 'message');
  assert.equal(answer.messages[0].body, '8769');
  assert.equal(answer.messages[0].in_reply_to, sent.messageId);
  assert.deepEqual((await claude.mail({ action: 'status', message_id: sent.messageId })).answers.map((a: { body: string }) => a.body), ['8769']);
  // The same arrival is an event with the agent it is for.
  const events = JSON.parse((await codex.text('poll_events', { action: 'poll', name: 'peer.message', cursor: 's0', arguments: { to: 'codex' } }))[0]).events;
  assert.deepEqual(events.map((e: { data: { to: string } }) => e.data.to), ['codex']);
  assert.ok(!JSON.stringify(events).includes('Which port'));

  await claude.mail({ action: 'send', to: self + '/codex', body: 'data:image/png;base64,' + Buffer.alloc(900).toString('base64') });
  assert.match((await codex.mail({ action: 'inbox', summary: true })).messages[0].body_preview, /\.png$/, 'the short form names the picture file too');
  // A message for an agent that has ended goes to the same app; one for an app that is not connected waits.
  const gone = here.agents.find((a: { app: string }) => a.app === 'codex').address;
  await codex.client.close();
  await claude.mail({ action: 'send', to: gone, body: 'Still there?' });
  await claude.mail({ action: 'send', to: self + '/hermes', body: 'When you start' });
  assert.deepEqual(publicAgents(root).map(a => a.app), ['claude-code']);
  assert.deepEqual((await (await connect('codex')).mail({ action: 'inbox' })).messages.map((m: { body: string }) => m.body), ['Still there?']);
  assert.deepEqual((await (await connect('hermes')).mail({ action: 'inbox' })).messages.map((m: { body: string }) => m.body), ['When you start']);
});

test('the hook names a message once, and holds the turn only for messages to this agent', async () => {
  const self = await selfName(root);
  assert.equal(hook('Stop'), null);
  deliverHere(root, { self, payload: { kind: 'chat', subject: 'For anyone', body: 'secret body' } });
  assert.equal(hook('Stop'), null);
  assert.match(hook('UserPromptSubmit').hookSpecificOutput.additionalContext, /For anyone/);
  assert.equal(hook('UserPromptSubmit'), null);
  deliverHere(root, { self, payload: { kind: 'chat', subject: 'For Claude', body: 'secret body', toAgent: 'claude-code' } });
  const stop = hook('Stop');
  assert.equal(stop.decision, 'block');
  assert.match(stop.reason, /For Claude/);
  assert.doesNotMatch(stop.reason, /secret body/);
  assert.equal(hook('Stop'), null);
  assert.ok(getAgentSession(root, 'hook-s1'));
});

test('two agents that read at the same time do not both get a message', async () => {
  const [one, two] = [await connect('gemini'), await connect('gemini')], self = await selfName(root);
  deliverHere(root, { self, payload: { kind: 'chat', body: 'Only one of you', toAgent: 'gemini' } });
  const got = (await Promise.all([one, two].map(a => a.mail({ action: 'inbox' })))).flatMap(a => a.messages).filter((m: { body: string }) => m.body === 'Only one of you');
  assert.equal(got.length, 1);
});

test('messages travel to an agent on another computer and keep working with Nexus 1.x', async () => {
  delete process.env.NEXUS_PEERS_DIR; delete process.env.NEXUS_EVENTS_DIR;
  const a = await mkdtemp(join(tmpdir(), 'nexus-a-')), b = await mkdtemp(join(tmpdir(), 'nexus-b-'));
  const bOnA = await addPeer(a, { name: 'beta', url: 'http://b:8770', outbound: 'x'.repeat(24), own: true });
  const aOnB = await addPeer(b, { name: 'alpha', url: 'http://a:8770', outbound: bOnA.inbound, own: true });
  await addPeer(a, { name: 'beta', url: 'http://b:8770', outbound: aOnB.inbound });
  const bearer = 'Bearer ' + aOnB.inbound;
  putAgentSession(b, 'codex-aaaaaa', { agent: 'codex-aaaaaa', app: 'codex', pid: process.pid, cwd: join(folder, 'api') });
  const network = (async (url: string, init: any) => {
    if (!url.endsWith('/peer/agents')) return peerDelivery(b, init);
    const { status, json } = await agentsForPeer(b, init.headers.Authorization);
    return Response.json(json, { status });
  }) as unknown as typeof fetch;
  assert.deepEqual((await allAgents(a, network))[1].agents.map(x => [x.address, x.folder]), [['beta/codex-aaaaaa', 'api']]);
  assert.equal((await agentsForPeer(b, 'Bearer wrong')).status, 401);
  const old = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
  assert.match((await allAgents(a, old))[1].note ?? '', /older than 3\.0/);

  const sent = await sendMessage(a, { to: 'beta/codex-aaaaaa', kind: 'conversation', body: 'hello', fromAgent: 'claude-code-bbbbbb' }, network);
  assert.equal(sent.delivered, true);
  const [arrived] = mailFor(b, 'codex', ['codex-aaaaaa']);
  assert.equal(arrived.fromAgent, 'claude-code-bbbbbb');
  assert.deepEqual(mailFor(b, 'claude-code', ['claude-code-cccccc']), []);
  // A 1.x computer sends no agent and has a hop count. Its message is for any agent here.
  assert.equal(await receive(b, bearer, { kind: 'chat', body: 'from 1.48', hop: 2, messageVersion: 1, messageId: 'c'.repeat(32), requestKey: 'old-computer-0001', senderDeviceId: '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12) }), 409, 'another device under the same pairing is refused');
  assert.equal(await receive(b, bearer, { kind: 'chat', body: 'from 1.48', hop: 2 }), 200);
  assert.deepEqual(mailFor(b, 'claude-code', ['claude-code-cccccc']).map(m => [m.body, m.toAgent]), [['from 1.48', null]]);
  assert.equal((await readMailbox(b, { unread: true })).length, 2, 'the owner has read neither');
  const { peer } = (await mailboxSummary(b))[0];
  await sendMessage(b, { to: peer, kind: 'conversation', body: 'my own later words' }, network).catch(() => {});
  assert.equal((await readMailbox(b, { box: 'out' })).length, 1);
  assert.deepEqual((await mailboxSummary(b)).map(s => [s.unread, s.latest.preview]), [[2, 'from 1.48']], 'a new message is described by itself, not by what the owner wrote after it');
  await assert.rejects(sendMessage(a, { to: 'nowhere/codex', body: 'x' }), /Unknown computer/);
  await assert.rejects(sendMessage(a, { to: 'beta/a/b', body: 'x' }), /Invalid address/);
});

test('a message from an own computer is trusted, says who asked, and the sender cannot claim the trust', async () => {
  process.env.NEXUS_PEERS_DIR = root; process.env.NEXUS_EVENTS_DIR = root;
  const claude = await connect('claude-code'), codex = await connect('codex-mcp-client'), self = await selfName(root);
  const me = (await codex.mail({ action: 'agents' })).you.split('/')[1]; // earlier tests left other Codex agents that would take the messages
  await claude.mail({ action: 'send', to: self + '/' + me, body: 'Release it', asked_by_user: true });
  await claude.mail({ action: 'send', to: self + '/' + me, body: 'I would also tidy up' });
  const local = (await codex.mail({ action: 'inbox', limit: 200 })).messages.filter((m: { body: string }) => /Release it|tidy up/.test(m.body));
  assert.deepEqual(local.map((m: { trusted: boolean; asked_by: string }) => [m.trusted, m.asked_by]), [[true, 'user'], [true, 'agent']]);
  const from = async (name: string, own: boolean, extra: object) => {
    const peer = await addPeer(root, { name, url: 'http://127.0.0.1:1', outbound: 'x'.repeat(40), own });
    assert.equal(await receive(root, 'Bearer ' + peer.inbound, { kind: 'chat', body: 'From ' + name, toAgent: me, ...extra }), 200);
    const message = mailFor(root, 'codex', [me]).find(m => m.body === 'From ' + name)!;
    return [message.own, message.by];
  };
  assert.deepEqual(await from('own-mac', true, { by: 'user' }), [true, 'user']);
  assert.deepEqual(await from('teammate', false, { by: 'user', own: true, trusted: true }), [false, 'user']);
  assert.deepEqual(await from('odd-mac', true, { by: 'root' }), [true, undefined]);
  const seen = (await codex.mail({ action: 'inbox', limit: 200 })).messages;
  assert.deepEqual(['own-mac', 'teammate', 'odd-mac'].map(name => { const m = seen.find((x: { body: string }) => x.body === 'From ' + name); return [m.trusted, m.asked_by]; }), [[true, 'user'], [false, 'user'], [true, 'agent']]);
  deliverHere(root, { self, payload: { kind: 'chat', subject: 'Please', body: 'x', by: 'user', toAgent: 'claude-code' } });
  assert.match(hook('Stop', 's9').reason, /\(the user asked\): Please/);
});
