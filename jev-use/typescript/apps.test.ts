import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claudeSettings, codexSettings, connectApp, hermesEntry, listApps } from '../../apps.mjs';

const wanted = { shared_jev: { command: 'C:\\Nexus\\node.exe', args: ['C:\\Nexus\\start.mjs'] }, shared_cua: { command: 'C:\\Nexus\\cua.exe', args: ['mcp', '--grant', 'existing-profile'] } };

test('Claude keeps its other servers and settings, and a second connection changes nothing', () => {
  const once = claudeSettings('{"theme":"dark","mcpServers":{"other":{"command":"x"},"nexus-remote":{},"shared_jev":{"command":"old","env":{"A":"1"}}}}', wanted);
  assert.deepEqual(JSON.parse(once), { theme: 'dark', mcpServers: { other: { command: 'x' }, shared_jev: { command: wanted.shared_jev.command, args: wanted.shared_jev.args, env: { A: '1' } }, shared_cua: wanted.shared_cua } });
  assert.equal(claudeSettings(once, wanted), once);
});

test('Codex keeps comments, other servers and the approvals of a Nexus tool', () => {
  const before = '# mine\nmodel = "x"\n\n[mcp_servers.shared_jev]\ncommand = "old"\nargs = [\n  "a",\n]\n\n[mcp_servers.shared_jev.tools.find_files]\napproval_mode = "approve"\n\n[mcp_servers.nexus-remote]\ncommand = "y"\n\n[mcp_servers.nexus-remote.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "z"\n';
  const once = codexSettings(before, wanted);
  for (const kept of ['# mine', 'approval_mode = "approve"', '[mcp_servers.other]', 'args = ["C:\\\\Nexus\\\\start.mjs"]']) assert.ok(once.includes(kept), kept);
  assert.doesNotMatch(once, /"old"|nexus-remote/);
  assert.equal(once.match(/^\[mcp_servers\.shared_jev\]$/gm)?.length, 1);
  assert.equal(codexSettings(once, wanted), once);
  const byHand = "[mcp_servers.shared_jev]\ncommand = 'C:\\Nexus\\node.exe'\nargs = ['C:\\Nexus\\start.mjs']\n\n[mcp_servers.shared_cua]\ncommand = 'C:\\Nexus\\cua.exe'\nargs = ['mcp', '--grant', 'existing-profile']\n";
  assert.equal(codexSettings(byHand, wanted), byHand);
});

test('A server of Hermes is found only in its list of servers', () => {
  const yaml = "model: x\nmcp_servers:\n  gbrain:\n    url: http://a\n  shared_jev:\n    command: 'C:\\Nexus\\node.exe'\n    args:\n      - 'C:\\Nexus\\start.mjs'\n  last:\n    command: b\nskills:\n  shared_cua: note\n";
  assert.match(hermesEntry(yaml, 'shared_jev'), /start\.mjs'$/);
  assert.equal(hermesEntry(yaml, 'shared_cua'), '');
  assert.equal(hermesEntry('model: x\n', 'shared_jev'), '');
});

test('One connection writes the settings of the app, with a copy of the old file', async t => {
  const home = await mkdtemp(join(tmpdir(), 'nexus-apps-')), before = { ...process.env };
  t.after(() => { for (const key of ['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'CODEX_HOME', 'HERMES_HOME']) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; });
  Object.assign(process.env, { USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, 'local'), CODEX_HOME: join(home, '.codex'), HERMES_HOME: join(home, 'hermes') });
  await mkdir(join(home, '.codex'));
  await writeFile(join(home, '.codex', 'config.toml'), 'model = "x"\n');
  const state = async (id: string) => (await listApps()).find(a => a.id === id);
  assert.deepEqual(await state('codex'), { id: 'codex', name: 'Codex', installed: true, connected: false });
  assert.equal((await state('hermes'))?.installed, false);
  assert.match((await connectApp(join(import.meta.dirname, '../..'), 'codex')).message, /Codex is connected/);
  assert.equal((await state('codex'))?.connected, true);
  assert.match(await readFile(join(home, '.codex', 'config.toml'), 'utf8'), /^model = "x"\n\n\[mcp_servers\.shared_jev\]/);
  const copies = (await readdir(home, { recursive: true })).filter(f => /backups.*config\.toml$/.test(f));
  assert.equal(copies.length, 1);
  await assert.rejects(connectApp(home, 'claude-code'), /not installed/);
});
