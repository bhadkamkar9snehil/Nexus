import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { tools } from '../tool-catalog.js';
import { ToolRegistry, type ToolDefinition } from '../tool-registry.js';
import { registerTerminalTools } from '../tool-handlers/terminal.js';
import type { ToolInvocation } from '../tool-context.js';

const sample: ToolDefinition = {
  name: 'example_tool',
  description: 'Example tool for registry tests.',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
};

test('core catalog has stable unique names and valid tool schemas', () => {
  const registry = new ToolRegistry<object>(tools);
  assert.equal(registry.list().length, 0);
  assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
  assert.equal(tools.length, 92);
  // 3.1 gave the tools plain names and descriptions that start with their use.
  // Preserve the installed catalog in its original order. New tools must not change old contracts.
  const originalCatalog = tools.filter(tool => !tool.name.startsWith('visual_') && !['safari','safari_read','build_diagram','judge_accuracy','judge_candidates','read_browser_tab','read_web_page','transfer_file','upload_file','run_long_task','get_time','tailscale_network','list_recent_calls','get_call_trace','list_directory','get_file_info','read_multiple_files','create_directory','copy_file','move_file','append_file','start_search','get_more_search_results','stop_search','list_searches','read_image','judge_questions','run_script','list_runs','review_my_calls','query_data','replace_in_files','run_sql','wait_for','find_session','change_files','show_to_user','playwright'].includes(tool.name));
  // #38 adds one optional request key; every pre-existing field and tool order remains unchanged.
  const mail = originalCatalog.find(tool => tool.name === 'message_agents')!;
  assert.deepEqual(mail.inputSchema.properties.request_key,{type:'string',minLength:16,maxLength:128,description:'Stable idempotency key; reuse only for the same logical message'});
  assert.ok(!mail.inputSchema.required.includes('request_key'));
  // #170 adds one optional key to operate_app: saving a document on a Mac.
  const desktop = originalCatalog.find(tool => tool.name === 'operate_app')!;
  assert.equal(desktop.inputSchema.properties.save.type, 'boolean');
  assert.ok(!desktop.inputSchema.required.includes('save'));
  // Nexus 3 rewrote message_agents for agents and dropped allow_fleet from pair_computers; every other tool is as it was.
  const legacyCatalog=originalCatalog.filter(tool=>!['message_agents','pair_computers'].includes(tool.name)).map(tool=>{
    if(tool.name!=='operate_app')return tool;
    const {save,...properties}=tool.inputSchema.properties;
    return {...tool,inputSchema:{...tool.inputSchema,properties}};
  }).map(tool=>{
    // #170: without confirm Nexus asks the user where the client can, so it is no longer a required argument.
    if(!['kill_process','restart_application'].includes(tool.name))return tool;
    assert.ok(!tool.inputSchema.required.includes('confirm'));
    return {...tool,inputSchema:{...tool.inputSchema,required:[...tool.inputSchema.required,'confirm']}};
  });
  // Owner-approved contract change of 2026-12-27: waits up to 50 s with until_exit, and file tools that reach any path.
  // Every argument accepted before is still accepted.
  assert.equal(createHash('sha256').update(JSON.stringify(legacyCatalog)).digest('hex'), '7bdc7861634f30b0e6da64f6bf34ea9f9b297edfa7ca369159965c40cfaa55a5');
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  for (const tool of tools) registry.bind(tool.name, async () => '{}');
  registry.assertReady();
  assert.deepEqual(registry.list(), tools);
});

test('restart shortcut option reaches the terminal handler', async () => {
  const registry = new ToolRegistry<ToolInvocation>(tools);
  registerTerminalTools(registry);
  const tool = tools.find(item => item.name === 'restart_application')!;
  assert.deepEqual(tool.inputSchema.properties.quit_via_ctrl_q, { type: 'boolean' });
  const args = { pid: 1, expected_name: 'x', expected_start_time: '1', confirm: true, quit_via_ctrl_q: 'invalid' };
  await assert.rejects(registry.execute('restart_application', { args, required: (name: string) => String(args[name as keyof typeof args]) } as unknown as ToolInvocation), /quit_via_ctrl_q/);
});

test('dispatches to the handler for the exact registered name', async () => {
  const registry = new ToolRegistry<{ label: string }>([sample]);
  registry.bind('example_tool', async context => JSON.stringify(context));
  assert.deepEqual(JSON.parse(await registry.execute('example_tool', { label: 'yes' })), { label: 'yes' });
  assert.equal(registry.has('example_tool'), true);
});

test('rejects duplicate definitions and duplicate handler binding', () => {
  assert.throws(() => new ToolRegistry([sample, sample]), /Duplicate tool definition/);
  const registry = new ToolRegistry([sample]);
  registry.bind('example_tool', async () => 'ok');
  assert.throws(() => registry.bind('example_tool', async () => 'duplicate'), /Duplicate tool handler/);
});

test('rejects unknown, invalid and incomplete tool registrations', async () => {
  const registry = new ToolRegistry([sample]);
  assert.equal(registry.has('example_tool'), false);
  assert.throws(() => registry.assertReady(), /Unbound tool handlers/);
  assert.throws(() => registry.bind('unregistered', async () => ''), /No tool definition/);
  await assert.rejects(registry.execute('unregistered', {}), /Unknown tool/);
  assert.throws(() => new ToolRegistry([{ ...sample, name: '../bad' }]), /Invalid tool name/);
  assert.throws(() => new ToolRegistry([{ ...sample, description: '' }]), /Invalid tool schema/);
});

test('handler errors remain visible to the shared execution wrapper', async () => {
  const registry = new ToolRegistry([sample]);
  registry.bind('example_tool', async () => { throw new Error('handler failure'); });
  await assert.rejects(registry.execute('example_tool', {}), /handler failure/);
});
