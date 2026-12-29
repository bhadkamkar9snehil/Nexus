import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as z from 'zod';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { McpServer } from '@modelcontextprotocol/server';
import { SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { deviceShelf, folderShelf, installedRoots, installedSkillFiles, joinShelves } from '../skill-source.js';

const Any = z.looseObject({});
const digest = (text: string) => 'sha256:' + createHash('sha256').update(text).digest('hex');
const skill = (name: string, body = 'Do it.') => `---\nname: ${name}\ndescription: About ${name}.\n---\n\n${body}\n`;

async function home() {
  const folder = await mkdtemp(join(tmpdir(), 'nexus-skills-')), library = join(folder, 'library', 'linked');
  for (const path of [join(folder, '.agents', 'skills', 'plain', 'references'), join(folder, '.codex', 'skills', 'only-codex'), join(library, 'scripts')]) await mkdir(path, { recursive: true });
  await writeFile(join(folder, '.agents', 'skills', 'plain', 'SKILL.md'), skill('plain'));
  await writeFile(join(folder, '.agents', 'skills', 'plain', 'references', 'more.md'), 'More');
  await writeFile(join(folder, '.agents', 'skills', 'plain', '.env'), 'SECRET=1');
  await writeFile(join(folder, '.codex', 'skills', 'only-codex', 'SKILL.md'), skill('only-codex'));
  await writeFile(join(library, 'SKILL.md'), skill('linked'));
  await writeFile(join(library, 'scripts', 'icon.png'), new Uint8Array([137, 80, 0, 255]));
  await symlink(library, join(folder, '.agents', 'skills', 'linked'), 'junction');
  return folder;
}

test('another computer\'s installed skills, linked ones too, are listed, read and browsed as MCP skills', async () => {
  const folder = await home();
  const remote = new Client({ name: 'peer', version: '1' });
  await remote.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, '..', 'start.mjs')], env: { ...process.env, HOME: folder, USERPROFILE: folder, NEXUS_REMOTE_CALL: '1' } as Record<string, string>, stderr: 'ignore' }));
  const ask = (_: string, method: string, params: object) => remote.request({ method, params: params as Record<string, unknown> }, Any) as Promise<any>;
  const own = { entries: async () => [], read: async () => undefined };
  let changes = 0;
  const source = joinShelves([own, deviceShelf('office', ask, join(folder, 'saved'), () => { changes++; }, 60_000)], () => new Set(['plain']));
  const server = new McpServer({ name: 'mac', version: '1' }, { capabilities: {}, extensions: [new SkillsExtension({ source })] }), client = new Client({ name: 'agent', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = (method: string, params: Record<string, unknown> = {}) => client.request({ method, params }, Any) as Promise<any>;
  try {
    const listed = (await call('skills/list')).skills.map((s: any) => s.uri);
    assert.ok(listed.includes('skill://office/linked/SKILL.md') && listed.includes('skill://office/only-codex/SKILL.md'));
    assert.ok(!listed.includes('skill://office/plain/SKILL.md'), 'a skill this computer already has is not listed twice');
    assert.equal(changes, 1);
    assert.ok((await client.listResources()).resources.some(r => r.uri === 'skill://office/linked/SKILL.md' && r.name === 'linked'));

    const { skill: plain } = await call('skills/get', { uri: 'skill://office/plain/SKILL.md' });
    assert.deepEqual(plain.resources.map((r: any) => r.uri).sort(), ['skill://office/plain/SKILL.md', 'skill://office/plain/references/more.md'], 'hidden files stay private');
    const text = (await call('resources/read', { uri: plain.uri })).contents[0].text;
    assert.equal(digest(text), plain.resources.find((r: any) => r.uri === plain.uri).digest);
    assert.equal((await call('resources/read', { uri: 'skill://office/linked/scripts/icon.png' })).contents[0].blob, Buffer.from([137, 80, 0, 255]).toString('base64'));
    assert.deepEqual((await call('resources/directory/read', { uri: 'skill://office/plain' })).resources.map((r: any) => r.name).sort(), ['SKILL.md', 'references']);
    await assert.rejects(call('resources/read', { uri: 'skill://office/plain/.env' }), (e: any) => e.code === -32602);
    await assert.rejects(call('skills/get', { uri: 'skill://office/none/SKILL.md' }), (e: any) => e.code === -32602);

    await writeFile(join(folder, '.agents', 'skills', 'plain', 'SKILL.md'), skill('plain', 'Do it better.'));
    assert.match((await call('resources/read', { uri: plain.uri })).contents[0].text, /better/, 'an edited skill is served as it is now');
  } finally { await Promise.all([client.close(), remote.close()]); await rm(folder, { recursive: true, force: true }); }
});

test('a computer that is asleep keeps its last known skills and does not hold up the list', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nexus-shelf-'));
  const entry = { uri: 'skill://one/SKILL.md', frontmatter: { name: 'one', description: 'One' }, resources: [] };
  try {
    await deviceShelf('office', async () => ({ skills: [entry] }), folder, () => {}).entries();
    const asleep = deviceShelf('office', () => Promise.reject(new Error('offline')), folder, () => {});
    assert.deepEqual((await asleep.entries()).map(e => e.uri), ['skill://office/one/SKILL.md']);
    const silent = deviceShelf('new', () => new Promise(() => {}), folder, () => {}, 20);
    assert.deepEqual(await silent.entries(), []);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('one broken skill does not take the others down', async () => {
  const folder = await home();
  await mkdir(join(folder, '.agents', 'skills', 'broken'));
  await writeFile(join(folder, '.agents', 'skills', 'broken', 'SKILL.md'), 'no frontmatter');
  try {
    const entries = await folderShelf(installedSkillFiles(installedRoots(folder)), join(folder, 'digests.json')).entries();
    assert.deepEqual(entries.map(e => e.frontmatter.name).sort(), ['linked', 'only-codex', 'plain']);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
