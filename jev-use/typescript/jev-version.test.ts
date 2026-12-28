import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkNewVersion, noteVersion, readVersions, worse, writeVersions } from '../../jev-version.mjs';
import { measure } from '../jev-quality.js';
import { CASES } from '../jev-quality-cases.js';
import { infer, decodeVisual } from '../visual-intelligence.js';
import { drawScreen } from '../jev-quality.js';

const quality = (correct: number, confident_mistakes = 0, at = '2026-01-01T00:00:00Z') => ({ at, cases: 49, correct, confident_mistakes, errors: 0 });
async function install() { const root = await mkdtemp(join(tmpdir(), 'jev-version-')); process.env.NEXUS_DATA_DIR = root; return root; }

test('a new Jev version is measured once, and a drop is announced without blocking it', async () => {
  const root = await install(), said: string[] = [];
  let runs = 0;
  const deps = { measure: async () => { runs++; return quality(40, 2, '2026-02-01T00:00:00Z'); }, peers: async () => [], call: async () => ({}), notify: (title: string, body: string) => { said.push(title + ' ' + body); } };
  writeVersions(root, { current: 'jev-1.0.0', versions: { 'jev-1.0.0': { first_seen: '2026-01-01T00:00:00Z', quality: quality(48) } } });
  assert.equal(await checkNewVersion(root, deps), false);
  assert.equal(runs, 0, 'a measured version is left alone');
  assert.equal(noteVersion(root, 'jev-9.9.9-test'), true);
  await checkNewVersion(root, deps); await checkNewVersion(root, deps);
  assert.equal(runs, 1);
  assert.match(said.join(), /9\.9\.9-test scores lower.*40 of 49.*keeps using the new version/);
  assert.equal(readVersions(root).current, 'jev-9.9.9-test');
  assert.equal(worse(quality(48), quality(48)), undefined);
});
test('a score from another computer is used instead of measuring again', async () => {
  const root = await install();
  writeVersions(root, { versions: { 'jev-2.0.0': { first_seen: '2026-01-01T00:00:00Z' } } });
  const answer = { json: { content: [{ text: JSON.stringify({ versions: { 'jev-2.0.0': { quality: quality(47) } } }) }] } };
  await checkNewVersion(root, { measure: async () => { throw new Error('must not run'); }, peers: async () => ['laptop'], call: async () => answer, notify: () => {} });
  assert.equal((readVersions(root).versions['jev-2.0.0'] as any).quality.correct, 47);
});
test('the quality set has at least forty cases with distinct names, some of them without a fitting answer', () => {
  assert.ok(CASES.length >= 40);
  assert.equal(new Set(CASES.map(item => item.id)).size, CASES.length);
  assert.ok(CASES.filter(item => item.answer === null).length >= 5);
  assert.equal(typeof measure, 'function');
});
test('a request with an image opts in to image questions, and one without does not', async () => {
  const flags: unknown[] = [];
  const sender = async (_request: unknown, hasImages?: boolean) => { flags.push(hasImages); return { model: 'jev-test', usage: {}, answers: { a: { type: 'noul', noul: 1 } } }; };
  const image = await drawScreen({ title: 'Test', items: [] });
  await infer([await decodeVisual(image.bytes)], { a: { type: 'noul', instructions: 'Is it empty?' } }, () => {}, sender as never);
  await infer([], { a: { type: 'noul', instructions: 'Is it empty?' } }, () => {}, sender as never, { text: 'x' });
  assert.deepEqual(flags, [true, false]);
});
