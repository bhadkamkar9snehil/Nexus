// Compatibility test for a Cua Driver release: node --import tsx cua-contract.ts <cua-driver.exe>
// It makes the calls Nexus makes through the shared service, and the ones agents make through shared_cua.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { parseWindowState } from './typescript/native.js';
import { Driver } from './typescript/run.js';
import { NativeAccessibilitySource } from './typescript/sources.js';
import { screenshotBytes } from './visual-capture.js';

const exe = process.argv[2];
if (!exe) throw new Error('Usage: cua-contract.ts <cua-driver.exe>');
const id = randomUUID().slice(0, 8);
const pipe = '\\\\.\\pipe\\nexus-cua-contract-' + id;
const title = 'Nexus Cua contract ' + id;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };

// Every tool and argument that shared.ts, visual-capture.ts and the accessibility source send.
const SERVICE: Record<string, string[]> = {
  list_windows: ['session'],
  launch_app: ['aumid', 'session'],
  get_window_state: ['pid', 'window_id', 'full_output', 'include_accessibility_tree', 'include_screenshot', 'session'],
  click: ['pid', 'window_id', 'element_token', 'delivery_mode', 'session'],
  set_value: ['pid', 'window_id', 'element_token', 'value', 'session'],
  press_key: ['pid', 'window_id', 'key', 'modifiers', 'delivery_mode', 'session'],
};
const AGENT: Record<string, string[]> = { apps: ['select'], browser: ['steps', 'query'], computer: ['view', 'actions'] };

async function connect(args: string[], expected: Record<string, string[]>) {
  const client = new Client({ name: 'nexus-cua-contract', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: exe, args: ['mcp', ...args], stderr: 'ignore' }));
  const { tools } = await client.listTools();
  for (const [name, properties] of Object.entries(expected)) {
    const schema = tools.find(tool => tool.name === name)?.inputSchema as { properties?: object } | undefined;
    check(schema, `Tool removed: ${name}`);
    for (const property of properties) check(property in (schema!.properties ?? {}), `Argument removed: ${name}.${property}`);
  }
  return client;
}

const text = (result: any): string => (result.content ?? []).map((part: any) => part.text ?? '').join('\n');
const clients: Client[] = [];
const service = spawn(exe, ['serve', '--grant', 'existing-profile', '--no-overlay', '--socket', pipe], { windowsHide: true, stdio: 'ignore' });
const fixture = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'fixtures', 'cua-contract.ps1'), title], { windowsHide: true, stdio: 'ignore' });
let exitCode = 0;
try {
  await sleep(2000);
  const shared = await connect(['--legacy-mcp', '--socket', pipe], SERVICE);
  clients.push(shared);
  const agent = await connect(['--grant', 'existing-profile'], AGENT);
  clients.push(agent);
  console.log('PASS: Cua tools and arguments used by Nexus are present.');

  const driver = new Driver(shared, 'nexus-contract-' + id);
  let target: { pid: number; window_id: number } | undefined;
  for (let attempt = 0; attempt < 30 && !target; attempt++) {
    await sleep(500);
    target = ((await driver.call('list_windows', {})).windows ?? []).find((window: any) => window.title === title);
  }
  check(target, 'The test window did not appear in list_windows.');
  const { pid, window_id } = target!;
  const read = async () => parseWindowState(await driver.call('get_window_state',
    { pid, window_id, full_output: true, include_accessibility_tree: true, include_screenshot: false }), pid, window_id);
  const has = (state: Awaited<ReturnType<typeof read>>, value: string) => state.treeMarkdown.includes(value);

  // The same observe, type, click and verify steps as jev_desktop.
  let source = NativeAccessibilitySource.fromObservation(await read(), 'windows');
  const field = source.find('text_input', 'Name');
  check(field, 'The Name field was not recognised.');
  const typed = source.typeText(field!, 'service', 'a0', 'type');
  await driver.call(typed.tool!, typed.arguments);
  source = NativeAccessibilitySource.fromObservation(await read(), 'windows');
  const save = source.find('button', 'Save');
  check(save, 'The Save button was not recognised.');
  const clicked = source.click(save!, 'a1', 'click');
  await driver.call(clicked.tool!, clicked.arguments);
  for (let attempt = 0; attempt < 10 && !has(await read(), 'Saved service'); attempt++) await sleep(200);
  check(has(await read(), 'Saved service'), 'Typing and clicking through the shared service did not change the window.');
  screenshotBytes(await shared.callTool({ name: 'get_window_state', arguments: {
    session: 'nexus-contract-' + id, pid, window_id, full_output: true, include_accessibility_tree: false, include_screenshot: true } }));
  console.log('PASS: Shared service typed, clicked, read back and captured the test window.');

  // The batched path agents use through shared_cua.
  await agent.callTool({ name: 'apps', arguments: { select: pid } });
  const view = Number(/view (\d+)/.exec(text(await agent.callTool({ name: 'computer', arguments: {} })))?.[1]);
  check(Number.isInteger(view), 'computer did not return a view number.');
  const batch = await agent.callTool({ name: 'computer', arguments: { view, actions: [
    { set: { name: 'Name', value: 'batch' } }, { click: { name: 'Save' } }, { expect: 'Saved batch' }] } });
  check(!batch.isError && text(batch).includes('Saved batch'), 'The batched computer call failed: ' + text(batch).slice(0, 400));
  console.log('PASS: Agent tools filled and submitted the test window in one batch.');
} catch (error) {
  exitCode = 1;
  console.error('FAIL: ' + (error instanceof Error ? error.message : String(error)));
} finally {
  for (const client of clients) await client.close().catch(() => {});
  fixture.kill();
  service.kill();
}
process.exit(exitCode);
