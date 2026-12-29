import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claudeSettings, codexSettings, moveToNewNames } from '../../apps.mjs';
import { currentName, currentRules, oldName, RENAMED } from '../../tool-names.mjs';
import { addPeer } from '../../peers.mjs';
import { callDevice } from '../devices.mjs';
import { tools } from '../tool-catalog.js';
import { SEARCH_HINTS } from '../tool-hints.js';

const wanted = { computer: { command: 'C:\\Nexus\\node.exe', args: ['C:\\Nexus\\start.mjs'] }, desktop: { command: 'C:\\Nexus\\cua.exe', args: ['mcp'] } };

test('every new name is a tool, every old one leads to it, and no name says Nexus, Jev or shared', () => {
  const names = tools.map(tool => tool.name);
  for (const [old, now] of Object.entries(RENAMED)) {
    assert.ok(names.includes(now), now);
    assert.ok(!names.includes(old), old);
    assert.equal(currentName(old), now);
    assert.equal(oldName(now), old);
  }
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names.filter(name => /nexus|jev|shared/.test(name)), []);
  assert.equal(currentName('find_files'), 'find_files');
  assert.deepEqual(Object.keys(SEARCH_HINTS).filter(name => name !== 'list_devices' && !names.includes(name)), []);
  assert.deepEqual(names.filter(name => !SEARCH_HINTS[name] && name !== 'jev_browse'), [], 'every tool needs search words');
});

test('the servers of 3.0 move to their new names in Claude and Codex, with settings, approvals and permission rules', () => {
  const claude = claudeSettings('{"mcpServers":{"shared_jev":{"command":"old","env":{"A":"1"}},"shared_cua":{"command":"old"},"other":{"command":"x"}}}', wanted);
  assert.deepEqual(JSON.parse(claude), { mcpServers: { other: { command: 'x' }, computer: { ...wanted.computer, env: { A: '1' } }, desktop: wanted.desktop } });
  const before = '[mcp_servers.shared_jev]\ncommand = "old"\n\n[mcp_servers.shared_jev.tools.nexus_mail]\napproval_mode = "approve"\n\n[mcp_servers.shared_cua]\ncommand = "old"\n\n[mcp_servers.other]\ncommand = "z"\n';
  const once = codexSettings(before, wanted);
  assert.match(once, /^\[mcp_servers\.computer\.tools\.message_agents\]\napproval_mode = "approve"/m);
  assert.doesNotMatch(once, /shared_|"old"/);
  assert.match(once, /\[mcp_servers\.other\]\ncommand = "z"/);
  assert.equal(codexSettings(once, wanted), once);
  const twice = codexSettings(once + '\n' + before.replace('[mcp_servers.other]\ncommand = "z"\n', ''), wanted);
  assert.equal(twice.match(/^\[mcp_servers\.computer\]$/gm)?.length, 1, 'an old entry beside a new one goes');
  assert.equal(currentRules('["mcp__shared_jev__nexus_mail","mcp__shared_cua","mcp__shared_jev__*","mcp__gbrain__query"]'),
    '["mcp__computer__message_agents","mcp__desktop","mcp__computer__*","mcp__gbrain__query"]');
});

test('an update moves what is saved, once, and leaves an app that was never connected alone', async t => {
  const home = await mkdtemp(join(tmpdir(), 'nexus-names-')), keys = ['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'CODEX_HOME', 'HERMES_HOME'], before = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; }));
  Object.assign(process.env, { USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, 'local'), CODEX_HOME: join(home, '.codex'), HERMES_HOME: join(home, 'hermes') });
  await mkdir(join(home, '.claude')); await mkdir(join(home, '.codex'));
  await writeFile(join(home, '.claude.json'), '{"mcpServers":{"shared_jev":{"command":"old"}}}');
  await writeFile(join(home, '.claude', 'settings.json'), '{"permissions":{"allow":["mcp__shared_jev__nexus_run_script"]}}');
  await writeFile(join(home, '.codex', 'config.toml'), 'model = "x"\n');
  const root = join(import.meta.dirname, '../..');
  await moveToNewNames(root);
  const claude = await readFile(join(home, '.claude.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(claude).mcpServers), ['computer', 'desktop']);
  assert.match(await readFile(join(home, '.claude', 'settings.json'), 'utf8'), /"mcp__computer__run_script"/);
  assert.equal(await readFile(join(home, '.codex', 'config.toml'), 'utf8'), 'model = "x"\n');
  await moveToNewNames(root);
  assert.equal(await readFile(join(home, '.claude.json'), 'utf8'), claude);
});

test('a computer with an older Nexus gets the old name, and a failed call is not repeated', async t => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-older-')), asked: string[] = [], real = globalThis.fetch;
  const { createServer } = await import('node:http');
  const server = createServer(async (request, response) => {
    let body = ''; for await (const piece of request) body += piece;
    const { action, name } = JSON.parse(body);
    if (action === 'call') asked.push(name);
    const known = name === 'nexus_run_script' || name === 'start_process';
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ isError: name !== 'nexus_run_script', content: [{ type: 'text', text: known ? (name === 'start_process' ? 'The shell said: Unknown command' : 'ran') : 'Unknown tool' }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { globalThis.fetch = real; server.close(); });
  const { port } = server.address() as { port: number };
  // Only Tailscale and relay addresses may carry tools, so the address is a Tailscale one and its connection ends here.
  await addPeer(root, { name: 'older', url: 'http://100.64.0.9:' + port, outbound: 'x'.repeat(24), own: true } as never);
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => real(String(url).replace('100.64.0.9', '127.0.0.1'), init)) as typeof fetch;
  const answer = await callDevice(root, 'older', 'run_script', { script: 'x' }) as { content: { text: string }[] };
  assert.equal(answer.content[0].text, 'ran');
  assert.deepEqual(asked, ['run_script', 'nexus_run_script']);
});
