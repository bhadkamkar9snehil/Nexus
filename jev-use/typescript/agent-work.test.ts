import assert from 'node:assert/strict';
import test from 'node:test';
import { callTarget } from '../call-target.js';
import { agentSessions } from '../../monitor-ui/agent-sessions.js';

test('a call is remembered by what it was about, never by its contents', () => {
  assert.equal(callTarget({ path: 'C:\\Work\\a.txt', content: 'private text' }), 'C:\\Work\\a.txt');
  assert.equal(callTarget({ source: 'a.txt', destination: 'b.txt' }), 'b.txt');
  assert.equal(callTarget({ url: 'https://user:word@example.com/page?token=abc#x' }), 'example.com/page');
  assert.equal(callTarget({ command: '"C:\\Program Files\\nodejs\\node.exe" app.js --key=abc' }), 'node.exe');
  assert.equal(callTarget({ command: 'TOKEN=abc curl x' }), undefined);
  assert.equal(callTarget({ language: 'python', script: 'print("private")' }), 'python');
  assert.equal(callTarget({ paths: ['a', 'b', 'c'] }), 'a and 2 more');
  assert.equal(callTarget({ query: 'private words' }), undefined);
});

test('calls of one connection are one session until it rests, with what it changed on every computer', () => {
  const run = (id: string, started: number, more: object = {}) => ({ id, tool: 'read_file', status: 'passed', started, ms: 1000, conn: 'a', client: 'claude-code', ...more });
  const found = agentSessions([
    run('4', 40 * 60_000, { status: 'error' }),
    run('1', 0, { agentId: 'codex-12ab34', folder: 'shop' }),
    run('2', 5000, { tool: 'write_file', target: 'x.txt', device: 'mac' }),
    run('3', 9000, { tool: 'edit_file', target: 'y.txt', status: 'error' }),
    run('5', 1000, { conn: 'b' }), run('6', 2000, { source: 'peer', conn: undefined }),
  ] as any);
  assert.deepEqual(found.map(s => s.runs.map(r => r.id)), [['4'], ['1', '2', '3'], ['5']]);
  const work = found[1];
  assert.deepEqual([work.client, work.folder, work.failed, work.computers], ['codex', 'shop', 1, ['mac']]);
  assert.deepEqual(work.changed.map(c => [c.path, c.device]), [['x.txt', 'mac']]);
});
