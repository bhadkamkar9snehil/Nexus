import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { missing, newer, newestCua, refreshCua } from '../../cua-release.mjs';

const release = (version: string, extra: object = {}) => ({ tag_name: 'cua-driver-rs-v' + version, prerelease: true, draft: false, published_at: new Date().toISOString(),
  assets: ['windows-x86_64-cli.zip', 'darwin-arm64-cli.tar.gz'].map(end => ({ name: `cua-driver-rs-${version}-${end}`, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'https://example.test/' + end })), ...extra });

test('the newest driver counts at once, also when it is minutes old', () => {
  const found = newestCua([release('0.9.10'), release('0.88.2'), release('0.88.10'), { ...release('0.99.0'), tag_name: 'cua-driver-rs-v0.99.0-nightly.1' }, release('0.98.0', { draft: true }), release('0.97.0', { assets: [] })]);
  assert.equal(found?.version, '0.88.10');
  assert.equal(newestCua([]), undefined);
  assert.ok(newer('1.0.0', '0.99.9') && !newer('0.88.2', '0.88.2') && !newer('0.9.0', '0.10.0'));
});

test('a driver without a tool or argument that Nexus uses is named', () => {
  const tools = [{ name: 'click', inputSchema: { properties: { pid: {} } } }];
  assert.equal(missing(tools, { click: ['pid'] }), undefined);
  assert.equal(missing(tools, { click: ['pid', 'window_id'] }), 'Argument removed: click.window_id');
  assert.equal(missing(tools, { apps: [] }), 'Tool removed: apps');
});

test('no file fixes a driver version', async () => {
  const root = join(import.meta.dirname, '../..');
  assert.equal('cua' in JSON.parse(await readFile(join(root, 'runtimes.json'), 'utf8')), false);
});

test('an installation without a driver is left alone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-cua-'));
  try {
    await mkdir(join(root, 'runtime'));
    await writeFile(join(root, 'runtime/SHA256.json'), '[]');
    assert.equal(await refreshCua(root, { latest: async () => { throw new Error('must not ask'); }, restart: async () => {} }), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
