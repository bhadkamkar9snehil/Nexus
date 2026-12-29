// Serves made-up data in place of the Nexus service, for looking at the Mac pages without private content.
//   node tools/mac-preview/fixtures.mjs [port]            normal data
//   NEXUS_FIXTURE=empty|error|extreme node ...            the other states of every page
// Every file in tools/mac-preview/data adds answers: export default { 'GET /path': value or ({ url, body }) => value }.
// Each POST is printed and kept: GET /_posts returns them, so a test can check what a button sent.
import { createServer } from 'node:http';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const port = Number(process.argv[2] ?? 8899), state = process.env.NEXUS_FIXTURE ?? 'normal', folder = join(import.meta.dirname, 'data'), posts = [];
const answers = Object.assign({}, ...await Promise.all(readdirSync(folder).filter(name => name.endsWith('.mjs')).map(async name => (await import(pathToFileURL(join(folder, name)))).default)));
/** Empty data keeps the shape: lists lose their entries. */
const emptied = value => Array.isArray(value) ? [] : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, emptied(item)])) : value;
const long = 'an-extremely-long-name-without-any-place-to-break-it-' + 'x'.repeat(60);
const stretched = (value, key) => Array.isArray(value) ? value.map(item => stretched(item)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, stretched(item, name)]))
  : ['name', 'title', 'goal', 'summary', 'preview', 'project', 'subject'].includes(key) && typeof value === 'string' ? value + ' ' + long : value;
createServer(async (request, reply) => {
  const url = new URL(request.url, 'http://127.0.0.1'), chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const send = (status, value) => { reply.writeHead(status, { 'Content-Type': 'application/json' }); reply.end(typeof value === 'string' ? value : JSON.stringify(value)); };
  if (url.pathname === '/_posts') return send(200, posts);
  let body; try { body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined; } catch { return send(400, { error: 'Bad JSON' }); }
  if (request.method === 'POST') { posts.push({ path: request.url, body, app: request.headers['x-nexus'] === '1' && /NexusDesktop\/1\.0$/.test(request.headers['user-agent'] ?? '') }); console.log(request.url, JSON.stringify(body)); }
  if (state === 'error') return send(503, { error: 'The records are not available right now.' });
  const key = `${request.method} ${url.pathname}`, found = answers[`${key}${url.search}`] ?? answers[key] ?? Object.entries(answers).find(([name]) => name.endsWith('/') && key.startsWith(name))?.[1];
  if (found === undefined) { console.error('NO ANSWER FOR ' + key + url.search); return request.method === 'POST' ? send(200, {}) : send(404, { error: 'Not found' }); }
  const value = typeof found === 'function' ? found({ url, body }) : found;
  send(200, state === 'empty' ? emptied(value) : state === 'extreme' ? stretched(value) : value);
}).listen(port, '127.0.0.1', () => console.log(`Made-up data (${state}) on http://127.0.0.1:${port}`));
