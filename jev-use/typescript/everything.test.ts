import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchEverything, everything, everythingPaths, folderFilter, IndexNotReady, parseRows, scanFolder, searchTerm } from '../everything.js';

const paths = { cli: 'es.exe', app: 'Everything.exe' };
const stopped = () => Object.assign(new Error('stopped'), { code: 8 });

test('starts a stopped Everything once, then returns the retried result', async () => {
  let calls = 0;
  const started: string[] = [];
  const run = async () => { if (++calls < 4) throw stopped(); return 'ready'; };
  assert.equal(await everything([], { waitMs: 1000, retryMs: 1, paths, run, start: app => started.push(app) }), 'ready');
  assert.equal(calls, 4);
  assert.deepEqual(started, ['Everything.exe']);
});

test('reports an index that never becomes ready, and does not start it for a status check', async () => {
  let starts = 0;
  const control = { retryMs: 5, paths, run: async () => { throw stopped(); }, start: () => { starts++; } };
  await assert.rejects(everything([], { ...control, waitMs: 0 }), IndexNotReady);
  assert.equal(starts, 0);
  await assert.rejects(everything([], { ...control, waitMs: 30 }), IndexNotReady);
  assert.equal(starts, 1);
});

test('a query failure while the index loads is retried', async () => {
  const codes = [8, 7, 7];
  const run = async () => { const code = codes.shift(); if (code) throw Object.assign(new Error('loading'), { code }); return 'ready'; };
  assert.equal(await everything([], { waitMs: 1000, retryMs: 1, paths, run, start: () => {} }), 'ready');
});

test('a search that joins mid-load reports loading, and other failures are errors', async () => {
  const failing = (code: number) => ({ waitMs: 20, retryMs: 5, paths, run: async () => { throw Object.assign(new Error('bad'), { code }); } });
  await assert.rejects(everything([], failing(7)), (error: Error) => error instanceof IndexNotReady && !error.stopped);
  await assert.rejects(everything([], { ...failing(8), start: () => {} }), (error: Error) => error instanceof IndexNotReady && error.stopped);
  await assert.rejects(everything([], failing(6)), (error: Error) => !(error instanceof IndexNotReady) && /es\.exe 6/.test(error.message));
});

test('keeps wildcards but makes Everything operators literal', () => {
  assert.equal(searchTerm('*.sql'), '*.sql');
  assert.equal(searchTerm('-a b|!c'), '#x2d:a#x20:b#x7c:#x21:c');
  assert.equal(searchTerm('docs/*.md'), 'path:docs#x5c:*.md');
  assert.equal(searchTerm('>^a.*$'), 'regex:#x5e:a#x2e:#x2a:#x24:');
  assert.deepEqual(folderFilter('C:'), ['-path', 'C:\\']);
  assert.deepEqual(folderFilter('C:\\My Files\\'), ['-path', 'C:\\My Files']);
});

test('reads files, folders and an empty result', () => {
  assert.deepEqual(parseRows(''), []);
  assert.deepEqual(parseRows('[{"filename":"C:\\\\a\\\\b\\\\","size":0},{"filename":"C:\\\\a\\\\c.txt","size":3}]'), [
    { path: 'C:\\a\\b', name: 'b', size: null, isDirectory: true, treeSize: null },
    { path: 'C:\\a\\c.txt', name: 'c.txt', size: 3, isDirectory: false, treeSize: 3 }]);
});

test('folder search stays bounded, skips protected folders and refuses a drive root', async t => {
  process.env.NEXUS_FILE_ACCESS = 'limited'; // the owner's own sessions also see protected names
  t.after(() => { delete process.env.NEXUS_FILE_ACCESS; });
  const root = mkdtempSync(join(tmpdir(), 'nexus-scan-'));
  try {
    for (const folder of ['sub', 'secrets']) { mkdirSync(join(root, folder)); writeFileSync(join(root, folder, 'plan.txt'), 'x'); }
    const found = await scanFolder(root, '*.txt', 'file', 10);
    assert.deepEqual(found.rows.map(row => row.path), [join(root, 'sub', 'plan.txt')]);
    assert.equal(found.complete, true);
    assert.equal((await scanFolder(root, 'plan', 'any', 10, undefined, { ms: 5000, entries: 1 })).complete, false);
    await assert.rejects(scanFolder('C:\\', '*', 'any', 10), /below the drive root/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('detects a missing installation so UFFS can serve the search', () => {
  assert.equal(everythingPaths({ PATH: '', LOCALAPPDATA: '', ProgramFiles: '' }), undefined);
});

test('a whole-drive search asks without a folder filter first and keeps only that drive', async () => {
  const seen: string[][] = [], row = (filename: string) => ({ filename, size: 1 });
  const answer = (rows: unknown[], full: unknown[] = []) => ({ paths: { cli: 'es', app: 'app' }, run: async (_cli: string, args: string[]) => { seen.push(args); return JSON.stringify(args.includes('-path') ? full : rows); } });
  const options = { pattern: 'x', drive: 'c', kind: 'any' as const, limit: 2 };
  const few = await searchEverything(options, answer([row('D:\\x'), row('C:\\x')]));
  assert.deepEqual(few.map(found => found.path), ['C:\\x']);
  assert.equal(seen.length, 1);
  // Other drives fill the first answer: only then is the slower folder filter needed.
  const other = await searchEverything(options, answer(Array.from({ length: 500 }, (_, i) => row('D:\\x' + i)), [row('C:\\late\\x')]));
  assert.deepEqual(other.map(found => found.path), ['C:\\late\\x']);
  assert.equal(seen.length, 3);
});
