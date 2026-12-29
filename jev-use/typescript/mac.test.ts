// What the Mac adapters must keep doing. The Windows counterparts are in script-runs, terminal-sessions and find-files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runScript } from '../script-runs.js';
import { forceTerminate, interactWithProcess, listProcesses, readProcessOutput, startProcess } from '../terminal-sessions.js';
import { findWithSpotlight, spotlightQuery } from '../spotlight.js';
import { callDevice, ownDevices, withDevice } from '../devices.mjs';
import { tempFolder } from '../../tests/temp-folder.mjs';

const caller = { client: 'test', traceId: 'a'.repeat(32) };
const mac = { skip: process.platform !== 'darwin' };
const run = (args: Record<string, unknown>) => runScript({ cwd: tmpdir(), ...args } as any, caller) as Promise<any>;
let registry: string;
test.before(async () => { registry = tempFolder('nexus-mac-'); process.env.NEXUS_TERMINAL_DIR = join(registry, 'sessions'); });
test.after(() => rm(registry, { recursive: true, force: true }));

test('zsh, bash, python and node take arguments and stdin and report their exit code', mac, async () => {
  const scripts = { zsh: 'print -r -- "$1|$(cat)"; exit 7', bash: 'printf "%s\\n" "$1|$(cat)"; exit 7', python: 'import sys; print(sys.argv[1]+"|"+sys.stdin.read()); sys.exit(7)',
    node: "import {readFileSync} from 'node:fs';console.log(process.argv[2]+'|'+readFileSync(0,'utf8'));process.exitCode=7" };
  await Promise.all(Object.entries(scripts).map(async ([language, script]) => {
    const result = await run({ language, script, args: ['a "b" $HOME ₹'], stdin: 'in₹' });
    assert.equal(result.output, 'a "b" $HOME ₹|in₹', language); assert.equal(result.exit_code, 7);
  }));
});
test('a time limit and force_terminate stop a command and everything it started', mac, async () => {
  const limited = await run({ language: 'zsh', script: 'sleep 61 & echo $!; sleep 61', timeout_s: 2 });
  assert.equal(limited.outcome, 'timed_out');
  assert.equal((await listProcesses({ pid: Number(limited.output.split('\n')[0]) }) as any).count, 0);
  const session = await startProcess({ command: 'sleep 62 & echo $!; read line; echo "got $line"; wait', cwd: tmpdir(), timeout_ms: 800 }, caller as any) as any;
  await interactWithProcess({ session_id: session.session_id, input: 'hello' } as any);
  await new Promise(resolve => setTimeout(resolve, 500));
  const output = await readProcessOutput({ session_id: session.session_id }) as any;
  assert.match(output.content, /got hello/);
  await forceTerminate({ session_id: session.session_id });
  assert.equal((await listProcesses({ pid: Number(output.content.split('\n')[0]) }) as any).count, 0);
});
test('a folder that Spotlight does not index is searched directly and reported as such', mac, async () => {
  await writeFile(join(registry, 'needle one.txt'), 'x');
  const found = await findWithSpotlight({ pattern: 'needle*', limit: 5, pathFilter: registry, kind: 'any' } as any) as any;
  assert.equal(found.rows.length, 1); assert.equal(found.coverage.state, 'unindexed');
  assert.doesNotMatch(spotlightQuery('a"b\\c'), /[^\\]"b/);
});
test('tools take a device only when there are other computers, and a call from one never goes on to a third', async () => {
  const before = { data: process.env.NEXUS_PEERS_DIR, remote: process.env.NEXUS_REMOTE_CALL };
  process.env.NEXUS_PEERS_DIR = registry;
  delete process.env.NEXUS_REMOTE_CALL; // set when the tests themselves were started from another computer
  try {
    assert.deepEqual(ownDevices(registry), []);
    await writeFile(join(registry, 'peers.json'), JSON.stringify({ self: 'here', peers: [{ name: 'desk', own: true, enabled: true, outbound: 'x' }, { name: 'mate', enabled: true, outbound: 'x' }] }));
    assert.deepEqual(ownDevices(registry), ['desk']);
    assert.equal(await callDevice(registry, 'HERE', 'get_time', {}), undefined);
    process.env.NEXUS_REMOTE_CALL = '1';
    assert.deepEqual(ownDevices(registry), []);
    assert.ok(withDevice({ name: 'x', description: 'x', inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false } }).inputSchema.properties.device);
  } finally { for (const [key, value] of [['NEXUS_PEERS_DIR', before.data], ['NEXUS_REMOTE_CALL', before.remote]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

test('GitLab gets the office address, not a VPN or virtual switch address', async () => {
  const { receiverAddress } = await import('../tool-handlers/collaboration.js');
  const at = (address: string) => [{ address, family: 'IPv4', internal: false }] as never;
  assert.equal(receiverAddress({ 'Twingate Tunnel': at('100.64.0.8'), 'vEthernet (WSL)': at('172.16.0.1'), 'Ethernet 5': at('10.0.0.4') }), '10.0.0.4');
  assert.equal(receiverAddress({ Tailscale: at('100.64.0.9') }), '100.64.0.9');
});
test('a second update does not touch the download of the first', mac, async () => {
  const { installArchive } = await import('../../mac/install.mjs'), home = process.env.HOME;
  process.env.HOME = tempFolder('nexus-home-');
  let downloads = 0, fail!: (error: Error) => void, begun!: () => void;
  const started = new Promise<void>(resolve => { begun = resolve; });
  const download = () => { downloads++; begun(); return new Promise<string>((_, reject) => { fail = reject; }); };
  try {
    const first = assert.rejects(installArchive(download, 'x', undefined), /network/);
    await started;
    await assert.rejects(installArchive(download, 'x', undefined), /already running/);
    assert.equal(downloads, 1);
    fail(new Error('network')); await first;
    await assert.rejects(installArchive(async () => { throw new Error('again'); }, 'x', undefined), /again/, 'the lock is free after a failure');
  } finally { await rm(process.env.HOME!, { recursive: true, force: true }); process.env.HOME = home; }
});
