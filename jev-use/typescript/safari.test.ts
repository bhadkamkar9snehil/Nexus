import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSafari, SAFARI_ACTIONS, SAFARI_READS } from '../safari.js';
import { tools } from '../tool-catalog.js';

const picture = join(await realpath(await mkdtemp(join(tmpdir(), 'nexus-safari-'))), 'page.png');
const fake = (mode = 'on', idle?: number) => createSafari(process.execPath, [join(import.meta.dirname, '..', '..', 'tests', 'fake-safari.mjs'), picture, mode], idle);
const said = (answer: any) => JSON.parse(answer.content);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('the catalog offers exactly the Safari actions that exist', () => {
  const offered = (name: string) => tools.find(tool => tool.name === name)!.inputSchema.properties.action.enum;
  assert.deepEqual(offered('safari_read'), SAFARI_READS);
  assert.deepEqual(offered('safari'), SAFARI_ACTIONS);
});

test('Safari calls carry only what was given, in order, and keep one session', async () => {
  const safari = fake();
  try {
    const slow = safari.run('act', { action: 'script', script: 'slow' }), page = safari.run('read', {});
    assert.equal(await Promise.race([slow.then(() => 'script'), page.then(() => 'page')]), 'script');
    assert.deepEqual(said(await slow).input, { expression: 'slow' });
    assert.deepEqual([said(await page).name, said(await page).input], ['get_page_content', { format: 'textTree', region: 'entire_page', maxWordsPerParagraph: 200 }]);
    assert.equal(said(await slow).pid, said(await page).pid);
    assert.equal(said(await safari.run('read', { action: 'console' })).input.clear, false);
    const shot = await safari.run('read', { action: 'screenshot' });
    assert.equal(shot.mimeType, 'image/jpeg');
    const request = (await safari.run('read', { action: 'request', request_id: '1' })).content;
    assert.doesNotMatch(request, /demo-value/);
    assert.match(request, /Accept/);
  } finally { await safari.stop(); }
});

test('Safari refuses unsafe addresses and missing arguments before it starts', async () => {
  const safari = createSafari('/nonexistent/safari');
  for (const url of ['file:///etc/hosts', 'javascript:alert(1)', 'https://user:pass@example.com', 'nonsense']) await assert.rejects(safari.run('act', { action: 'open', url }), /Invalid url/);
  await assert.rejects(safari.run('act', { action: 'interact' }), /interactions is required/);
  await assert.rejects(safari.run('read', { action: 'open' }), /Invalid action/);
});

test('Safari problems are explained, and a quiet or closed session is replaced', async () => {
  const off = fake('off');
  await assert.rejects(off.run('read', { action: 'tabs' }), /turned off on this Mac.*Allow remote automation/);
  await off.stop();
  const safari = fake('on', 150);
  try {
    await assert.rejects(safari.run('act', { action: 'close', tab: 'x' }), /Safari: No tab/);
    const first = said(await safari.run('read', { action: 'tabs' })).pid;
    for (let left = 50; alive(first) && left; left--) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(alive(first), false);
    const second = said(await safari.run('read', { action: 'tabs' })).pid;
    assert.notEqual(second, first);
    process.kill(second);
    for (let left = 50; alive(second) && left; left--) await new Promise(resolve => setTimeout(resolve, 20));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.notEqual(said(await safari.run('read', { action: 'tabs' })).pid, second);
  } finally { await safari.stop(); }
});
