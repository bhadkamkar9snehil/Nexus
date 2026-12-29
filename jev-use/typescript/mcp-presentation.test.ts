import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { tools } from '../tool-catalog.js';
import { annotationsOf } from '../tool-annotations.js';
import { ASKS, createApprovals } from '../approvals.js';
import { OUTPUTS, structured } from '../tool-outputs.js';
import { tempFolder } from '../../tests/temp-folder.mjs';

const APPS = 'io.modelcontextprotocol/ui', APP_TYPE = 'text/html;profile=mcp-app';
const connect = async (modern: boolean, capabilities: object, answer?: (params: any) => object) => {
  const client = new Client({ name: 'nexus-presentation-test', version: '1.0.0' }, { capabilities, ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}) } as any);
  if (answer) client.setRequestHandler('elicitation/create', async (request: any) => answer(request.params) as any);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, '..', 'start.mjs')], env: process.env as Record<string, string>, stderr: 'ignore' }));
  return client;
};

test('every tool says what it may change, and only known tools are described', () => {
  for (const { name } of tools) assert.ok(annotationsOf(name), name + ' has no annotations');
  assert.deepEqual(annotationsOf('read_file'), { readOnlyHint: true, openWorldHint: false });
  assert.equal(annotationsOf('write_file')?.destructiveHint, true);
  assert.equal(annotationsOf('run_script')?.openWorldHint, true);
  const names = new Set(tools.map(tool => tool.name));
  for (const name of [...Object.keys(OUTPUTS), ...ASKS]) assert.ok(names.has(name), name);
});

test('structured answers keep the tips and accept plain text of an older Nexus', () => {
  const tip = { type: 'text', text: 'Nexus tip: wait once.' };
  assert.deepEqual(structured('list_runs', { content: [{ type: 'text', text: '{"status":"done","total":1}' }, tip] }).structuredContent, { status: 'done', total: 1, tips: [tip.text] });
  assert.deepEqual(structured('list_runs', { content: [{ type: 'text', text: 'old' }] }).structuredContent, { status: 'done', text: 'old' });
  assert.equal(structured('read_file', { content: [{ type: 'text', text: '{}' }] }).structuredContent, undefined);
  assert.equal(structured('list_runs', { isError: true, content: [{ type: 'text', text: 'Error' }] }).structuredContent, undefined);
});

test('an approval counts only for the call it was given for', () => {
  delete process.env.NEXUS_VISUAL_OUTBOUND; // Nexus sets it for programs it starts when the owner allows uploads
  const approve = createApprovals(), able = { elicitation: { form: {} } }, args = { pid: 5, expected_name: 'demo', expected_start_time: '1' };
  const asked = approve('kill_process', args, able, undefined, undefined) as any;
  assert.match(asked.ask.inputRequests.approve.params.message, /End demo \(process 5\)/);
  const yes = { approve: { action: 'accept', content: {} } }, state = asked.ask.requestState;
  assert.equal((approve('kill_process', args, able, yes, state) as any).args.confirm, true);
  assert.ok('refused' in approve('kill_process', { ...args, pid: 6 }, able, yes, state));
  assert.ok('refused' in approve('kill_process', args, able, yes, undefined));
  assert.ok('refused' in createApprovals()('kill_process', args, able, yes, state));
  assert.ok('refused' in approve('kill_process', args, able, { approve: { action: 'decline' } }, state));
  for (const same of [approve('kill_process', args, {}, undefined, undefined), approve('kill_process', args, { elicitation: { url: {} } }, undefined, undefined)]) assert.deepEqual(same, { args });
  for (const confirm of [true, false]) assert.deepEqual(approve('kill_process', { ...args, confirm }, able, undefined, undefined), { args: { ...args, confirm } });
  assert.deepEqual(approve('visual_verify', { path: 'a.png' }, able, undefined, undefined), { args: { path: 'a.png' } }); // uploads are off, so there is nothing to approve
});

for (const modern of [true, false]) test(`a ${modern ? '2026-07-28' : '2025-era'} client gets labels, data, a view and a question`, async () => {
  const asked: string[] = []; let action = 'decline';
  const client = await connect(modern, { elicitation: { form: {} }, extensions: { [APPS]: { mimeTypes: [APP_TYPE] } } }, params => { asked.push(params.message); return action === 'accept' ? { action, content: {} } : { action }; });
  const victim = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  try {
    const listed = (await client.listTools()).tools as any[], review = listed.find(tool => tool.name === 'review_my_calls');
    assert.equal(review.annotations.readOnlyHint, true);
    assert.equal(review.outputSchema.required[0], 'status');
    const view = (await client.readResource({ uri: review._meta.ui.resourceUri })).contents[0] as any;
    assert.equal(view.mimeType, APP_TYPE);
    assert.match(view.text, /ui\/initialize/);
    assert.doesNotMatch(view.text, /https?:\/\/(?!www\.w3\.org)/); // a view may not load anything

    const folder = tempFolder('nexus-data-'), file = join(folder, 'a.txt');
    await writeFile(file, 'hello');
    const info = await client.callTool({ name: 'get_file_info', arguments: { path: file } }) as any;
    assert.equal(info.structuredContent.bytes, 5);
    assert.deepEqual(JSON.parse(info.content[0].text), info.structuredContent);

    const found = (await client.callTool({ name: 'list_processes', arguments: { pid: victim.pid } }) as any).structuredContent.processes[0];
    const stop = { name: 'kill_process', arguments: { pid: victim.pid, expected_name: found.name, expected_start_time: found.start_identity } };
    const refused = await client.callTool(stop) as any;
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /did not approve/);
    assert.equal(victim.exitCode ?? victim.signalCode, null);
    action = 'accept';
    const gone = new Promise(resolve => victim.once('exit', resolve)), done = await client.callTool(stop) as any;
    assert.equal(done.isError ?? false, false, done.content[0].text);
    await gone;
    assert.equal(asked.length, 2);
  } finally { victim.kill(); await client.close(); }
});

test('a client that cannot ask gets the refusal, and no view it cannot show', async () => {
  const client = await connect(true, {});
  try {
    assert.equal(((await client.listTools()).tools as any[]).find(tool => tool.name === 'review_my_calls')._meta?.ui, undefined);
    const answer = await client.callTool({ name: 'kill_process', arguments: { pid: 999999, expected_name: 'none', expected_start_time: '1' } }) as any;
    assert.match(answer.content[0].text, /confirm=true required/);
  } finally { await client.close(); }
});
