// Stands in for safaridriver --mcp in tests: the same protocol version and answer forms, and no browser.
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
const [picture, mode] = process.argv.slice(2);
const say = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError });
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') return say({ id, result: { capabilities: { tools: {} }, protocolVersion: '2024-11-05', serverInfo: { name: 'Safari', version: '1.0.0' } } });
  if (method !== 'tools/call') return say({ id, error: { code: -32601, message: 'Method not found' } });
  const { name, arguments: input } = params;
  if (mode === 'off') return say({ id, result: text("Tool error: Error Domain=WebDriverErrorDomain Code=6 \"You must enable 'Allow remote automation' in the Developer section of Safari Settings\"", true) });
  if (name === 'screenshot') { writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')); return say({ id, result: text('Screenshot saved to ' + picture) }); }
  if (name === 'get_network_request') return say({ id, result: text('{"url":"http://127.0.0.1/a","headers":{"Authorization":"Bearer demo-value","Set-Cookie":["sid=demo-value"],"Accept":"*/*"}}\nCookie: sid=demo-value') });
  if (name === 'close_tab') return say({ id, result: text('Tool error: No tab', true) });
  setTimeout(() => say({ id, result: text(JSON.stringify({ name, input, pid: process.pid })) }), input.expression === 'slow' ? 100 : 0);
});
