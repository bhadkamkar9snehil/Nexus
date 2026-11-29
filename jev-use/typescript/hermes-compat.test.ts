import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  inspectHermesPluginDirectory,
  normalizeHermesCatalogEntry,
  parseHermesCatalog,
  safeHermesSubdir,
} from '../hermes-compat.js';

const sample = {
  name: 'spotify',
  repo: 'https://github.com/NousResearch/hermes-official-plugins',
  sha: '269ddcbc8598ece2dc5bb82115ac68954bc4024f',
  subdir: 'spotify',
  platforms: [],
  tier: 'official',
  category: 'tools',
};

test('Hermes catalog entries require pinned commits and safe repository locations', () => {
  const good = normalizeHermesCatalogEntry(sample);
  assert.equal(good.repoHost, 'github.com');
  assert.equal(good.safeSubdir, 'spotify');
  assert.equal(good.availableOnWindows, true);
  assert.equal(normalizeHermesCatalogEntry({ ...sample, platforms: ['linux'] }).availableOnWindows, false);
  assert.throws(() => normalizeHermesCatalogEntry({ ...sample, sha: 'main' }), /Invalid|invalid|sha/i);
  assert.throws(() => normalizeHermesCatalogEntry({ ...sample, repo: 'http://127.0.0.1/private' }), /approved HTTPS/);
  assert.throws(() => normalizeHermesCatalogEntry({ ...sample, repo: 'https://github.com/a/b?access_token=x' }), /approved HTTPS/);
  assert.throws(() => normalizeHermesCatalogEntry({ ...sample, repo: 'https://github.com/a/b/c' }), /one repository/);
  assert.throws(() => normalizeHermesCatalogEntry({ ...sample, subdir: '../../keys' }), /Unsafe/);
  assert.throws(() => normalizeHermesCatalogEntry(sample, new Set(['spotify'])), /removed/);
  assert.equal(safeHermesSubdir('package/skills'), 'package/skills');
  for (const value of ['../secrets', './foo', 'C:\\root', 'foo\\bar', '/root', 'foo//bar']) {
    assert.throws(() => safeHermesSubdir(value), /Unsafe/);
  }
});

test('Hermes catalog parse isolates rejected packages and respects removed entries', () => {
  const catalog = {
    generated_at: '2026-11-21',
    entries: [
      sample,
      { ...sample, name: 'malicious', subdir: '../escape' },
      { ...sample, name: 'linux-only', platforms: ['linux'] },
      { ...sample, name: 'removed-one' },
      { ...sample },
    ],
    removed: [{ name: 'removed-one', reason: 'security notice' }],
  };
  const result = parseHermesCatalog(JSON.stringify(catalog));
  assert.equal(result.generatedAt, '2026-11-21');
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries.find(x => x.name === 'linux-only')?.availableOnWindows, false);
  assert.equal(result.rejected.length, 3);
  assert.deepEqual(result.removed, ['removed-one']);
  assert.throws(() => parseHermesCatalog('x'.repeat(12 * 1024 * 1024 + 1)), /too large/);
});

test('Hermes native Python plugin is inspected but never executed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-hermes-native-'));
  const probe = join(root, 'must_not_run.txt');
  try {
    await writeFile(join(root, 'plugin.yaml'), 'name: example\nversion: "1.0"\nprovides_tools:\n  - hello_world\n');
    await writeFile(join(root, '__init__.py'), 'open(' + JSON.stringify(probe) + ', "w").write("unsafe")\ndef register(ctx): pass\n');
    const result = await inspectHermesPluginDirectory(root);
    assert.equal(result.components[0]?.kind, 'native-python');
    assert.equal(result.components[0]?.state, 'requires_adapter');
    await assert.rejects(import('node:fs/promises').then(fs => fs.access(probe)), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Hermes portable plugin detects skill, MCP, and desktop halves independently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-hermes-portable-'));
  try {
    await mkdir(join(root, 'skills', 'research'), { recursive: true });
    await mkdir(join(root, 'desktop'), { recursive: true });
    await writeFile(join(root, 'plugin.json'), JSON.stringify({ name: 'portable-example', version: '1.0.0' }));
    await writeFile(join(root, 'mcp.json'), JSON.stringify({ mcpServers: { test: { command: 'node', args: ['server.js'] } } }));
    await writeFile(join(root, 'skills', 'research', 'SKILL.md'), '---\nname: research\ndescription: Test\n---\n# Test');
    await writeFile(join(root, 'desktop', 'plugin.js'), 'throw new Error("never evaluate");');
    const result = await inspectHermesPluginDirectory(root);
    assert.deepEqual(result.components.map(x => x.kind), ['portable-agent', 'mcp', 'skills', 'desktop']);
    assert.equal(result.components.find(x => x.kind === 'desktop')?.state, 'unsupported');
    assert.equal(result.components.find(x => x.kind === 'mcp')?.state, 'requires_adapter');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Invalid plugin manifests are identified without running arbitrary code', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-hermes-invalid-'));
  try {
    await writeFile(join(root, 'plugin.yaml'), 'name: duplicated\nname: duplicate\n');
    await writeFile(join(root, '__init__.py'), 'raise RuntimeError("should never execute")');
    await writeFile(join(root, 'plugin.json'), '{"name": 27}');
    await writeFile(join(root, 'mcp.json'), '{"bad":"shape"}');
    const result = await inspectHermesPluginDirectory(root);
    assert.deepEqual(result.components.map(x => x.state), ['invalid', 'invalid', 'invalid']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Symlinked plugin components never bypass source containment', async t => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-hermes-symlink-'));
  const outside = await mkdtemp(join(tmpdir(), 'nexus-hermes-outside-'));
  try {
    await writeFile(join(outside, 'plugin.yaml'), 'name: external\n');
    try { await symlink(join(outside, 'plugin.yaml'), join(root, 'plugin.yaml'), 'file'); }
    catch (error) {
      if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code || '')) {
        t.skip('Windows symlink privilege is unavailable'); return;
      }
      throw error;
    }
    await assert.rejects(inspectHermesPluginDirectory(root), /Symlinked/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
