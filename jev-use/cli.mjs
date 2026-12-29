import {accountFolder} from '../data-folder.mjs';
import {hasSavedKey} from './credential.mjs';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const [name = 'tools', value = '{}', extra] = process.argv.slice(2);
const root = join(import.meta.dirname, '..');
const execute = promisify(execFile);
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(import.meta.dirname, 'start.mjs')],
  env: process.env,
  stderr: 'pipe',
});
// Keep the server's own stderr so a startup failure is reported instead of a bare "Connection closed".
let serverLog = '';
transport.stderr?.on('data', chunk => { serverLog = (serverLog + chunk).slice(-4000); });
const client = new Client({ name: 'shared-harness-cli', version: '1.0.0' });
const toolOutput = result => {
  if (result.content?.[0]?.type === 'text') {
    try { return JSON.parse(result.content[0].text); } catch { }
  }
  return result;
};

async function doctor(catalog, search) {
  const mac = process.platform === 'darwin';
  const driver = [join(root, mac ? 'runtime/CuaDriver.app/Contents/MacOS/cua-driver' : 'runtime/cua-driver.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Programs/Cua/cua-driver/bin/cua-driver.exe')].find(existsSync) ?? 'cua-driver';
  const options = { windowsHide: true, timeout: 5000, maxBuffer: 65536 };
  const { driverSocket, holdCuaService } = await import('../cua-service.mjs'), service = join(accountFolder(), 'cua.sock');
  const held = mac && await holdCuaService(service).catch(() => null);
  const [version, status, monitor] = await Promise.allSettled([
    execute(driver, ['--version'], options),
    execute(driver, ['status', ...(mac ? ['--socket', driverSocket(service)] : [])], options),
    fetch('http://127.0.0.1:8769/', { signal: AbortSignal.timeout(3000), redirect: 'error' })
      .then(async response => { await response.body?.cancel(); return response.status; }),
  ]);
  if (held) held.destroy();
  return {
    node: process.version, toolCount: catalog.tools.length, search: toolOutput(search),
    driverVersion: version.status === 'fulfilled' ? version.value.stdout.trim() : null,
    driverStatus: status.status === 'fulfilled' ? status.value.stdout.trim() : 'Status unavailable',
    defaultKeySaved: await hasSavedKey('computeruse_1'),
    monitorHttpStatus: monitor.status === 'fulfilled' ? monitor.value : null,
    status: search.isError || ['error', 'blocked'].includes(toolOutput(search).status) || status.status !== 'fulfilled' ? 'error' : 'done',
  };
}

try {
  if (extra) throw new Error('Usage: node cli.mjs <tool|tools|doctor> [JSON or @arguments.json]');
  const args = ['tools', 'doctor'].includes(name) ? {} : JSON.parse(value.startsWith('@') ? await readFile(value.slice(1), 'utf8') : value);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be a JSON object');
  await client.connect(transport);
  const result = name === 'tools' ? await client.listTools()
    : name === 'doctor' ? await doctor(await client.listTools(), await client.callTool({ name: 'file_index_status', arguments: {} }))
    : await client.callTool({ name, arguments: args }, { timeout: 150_000 });
  const output = toolOutput(result);
  process.stdout.write(JSON.stringify(output) + '\n');
  if (result.isError || output.status === 'error') process.exitCode = 1;
  else if (output.status === 'blocked') process.exitCode = 2;
} catch (error) {
  const message = error instanceof Error ? error.message : 'Harness CLI failed';
  const closed = /Connection closed|-32000/.test(message);
  process.stderr.write(message + '\n');
  if (serverLog.trim()) process.stderr.write('Harness server output:\n' + serverLog.trim() + '\n');
  else if (closed) process.stderr.write('The harness server exited at startup without output. Check Node, jev-use\\node_modules and the installation folder.\n');
  process.exitCode = 1;
} finally {
  await transport.close();
}
