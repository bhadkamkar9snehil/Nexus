import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { driverVersions, latestCua, missing, newer, refreshCua } from '../../cua-release.mjs';
import { tempFolder } from '../../tests/temp-folder.mjs';

const FILE_ENDS = ['windows-x86_64-cli.zip', 'darwin-arm64-cli.tar.gz'];
/** GitHub with these tags, of which only some are published with all files. */
const github = (tags: string[], published: string[]) => async (url: string) => {
  if (url.endsWith('git-upload-pack')) return new Response(tags.map(tag => '0050' + 'a'.repeat(40) + ' refs/tags/' + tag + '\n').join('') + '0000');
  const version = /cua-driver-rs-v(\d+\.\d+\.\d+)/.exec(url)![1]!, there = published.includes(version);
  return there ? Response.json({ draft: false, assets: FILE_ENDS.map(end => ({ name: `cua-driver-rs-${version}-${end}`, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'https://example.test/' + end })) }) : new Response('', { status: 404 });
};
const TAGS = ['cua-driver-rs-v0.9.10', 'cua-driver-rs-v0.88.2', 'cua-driver-rs-v0.88.10', 'cua-driver-rs-v0.99.0-nightly.1', 'cua-driver-rs-v0.98.0'];

test('the newest driver is found by its tag, once its files are there', async () => {
  const ask = github(TAGS, ['0.9.10', '0.88.2', '0.88.10']);
  assert.deepEqual(await driverVersions(ask), ['0.98.0', '0.88.10', '0.88.2', '0.9.10']);
  assert.equal((await latestCua(ask)).version, '0.88.10');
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
  const root = tempFolder('nexus-cua-');
  try {
    await mkdir(join(root, 'runtime'));
    await writeFile(join(root, 'runtime/SHA256.json'), '[]');
    assert.equal(await refreshCua(root, { latest: async () => { throw new Error('must not ask'); }, restart: async () => {} }), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
