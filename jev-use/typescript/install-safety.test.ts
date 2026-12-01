import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const sourceSetup = (root: string, options: string[] = []) =>
  execFileSync('dotnet', ['run', '--project', resolve('../installer/Nexus.Setup.csproj'), '--', 'source-install', root, ...options], {
    env: { ...process.env, PATH: root + ';' + process.env.PATH },
    encoding: 'utf8', stdio: 'pipe', timeout: 90000,
  });

test('local text setup refuses to replace existing browser model settings', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(join(resolve('.'), '.local-text-test-'));
  try {
    mkdirSync(join(root, 'jev-browse'));
    writeFileSync(join(root, 'ollama.cmd'), '@if "%~1"=="pull" if "%~2"=="qwen2.5:1.5b" exit /b 0\r\n@exit /b 1\r\n');
    const config = join(root, 'jev-browse', '.env');
    const run = () => execFileSync('dotnet', ['run', '--project', resolve('../installer/Nexus.Setup.csproj'), '--', 'local-text', root],
      { env: { ...process.env, PATH: root + ';' + process.env.PATH }, encoding: 'utf8', stdio: 'pipe', timeout: 90000 });
    assert.match(run(), /Local browser text model configured/);
    assert.match(readFileSync(config, 'utf8'), /TEXT_MODEL=qwen2\.5:1\.5b/);
    writeFileSync(config, 'EXISTING_SETTING=preserve\n');
    assert.throws(run, /already exists/);
    assert.equal(readFileSync(config, 'utf8'), 'EXISTING_SETTING=preserve\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('source setup preserves unverified dependencies and reuses a matching lock', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(join(resolve('.'), '.install-test-'));
  const modules = join(root, 'jev-use', 'node_modules');
  try {
    mkdirSync(join(modules, 'tsx', 'dist'), { recursive: true });
    writeFileSync(join(root, 'Test-Package.ps1'), "'package test fixture'\n");
    writeFileSync(join(root, 'cua-driver.cmd'), '@exit /b 0\r\n');
    writeFileSync(join(root, 'jev-use', 'package-lock.json'), '{}');
    writeFileSync(join(modules, 'tsx', 'dist', 'loader.mjs'), '');
    const sentinel = join(modules, 'preserve.txt');
    writeFileSync(sentinel, 'keep');
    const run = () => sourceSetup(root);
    assert.throws(run, /Existing node_modules was preserved/);
    assert.equal(readFileSync(sentinel, 'utf8'), 'keep');
    const hash = createHash('sha256').update('{}').digest('hex').toUpperCase();
    writeFileSync(join(modules, '.harness-lock.sha256'), hash);
    assert.match(run(), /reusing them/);
    assert.equal(readFileSync(sentinel, 'utf8'), 'keep');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native key enrollment accepts standard input and stores an account-protected key', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(join(resolve('.'), '.key-test-'));
  try {
    const run = (command: string, alias: string, input?: string) =>
      execFileSync('dotnet', ['run', '--project', resolve('../installer/Nexus.Setup.csproj'), '--', command, root, alias],
        { input, encoding: 'utf8', stdio: 'pipe', timeout: 90000 }).trim().split(/\r?\n/).at(-1)!;
    assert.match(run('key-save', 'fixture', 'test-key-for-fixture\n'), /Saved fixture/);
    assert.doesNotMatch(readFileSync(join(root, 'secrets', 'fixture.xml'), 'utf8'), /test-key-for-fixture/);
    assert.equal(JSON.parse(run('key-read', 'fixture')), 'test-key-for-fixture');
    assert.throws(() => run('key-save', '../escape', 'test-key-for-fixture\n'), /Invalid key alias/);
    assert.throws(() => run('key-save', 'fixture', '\n'), /valid API key/);
    assert.equal(JSON.parse(run('key-read', 'fixture')), 'test-key-for-fixture');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing agent registrations reported on stderr do not abort setup', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(join(resolve('.'), '.registration-test-'));
  try {
    const modules = join(root, 'jev-use', 'node_modules');
    mkdirSync(join(modules, 'tsx', 'dist'), { recursive: true });
    writeFileSync(join(root, 'Test-Package.ps1'), "'package test fixture'\n");
    writeFileSync(join(root, 'cua-driver.cmd'), '@exit /b 0\r\n');
    writeFileSync(join(root, 'codex.cmd'), '@if "%~2"=="get" (echo registration absent 1>&2 & exit /b 1)\r\n@echo %~1 %~2 %~3 %~4 >>"%~dp0registered.txt"\r\n@exit /b 0\r\n');
    writeFileSync(join(root, 'claude.cmd'), '@exit /b 0\r\n');
    writeFileSync(join(root, 'jev-use', 'package-lock.json'), '{}');
    writeFileSync(join(modules, 'tsx', 'dist', 'loader.mjs'), '');
    writeFileSync(join(root, '.bundled-lock.sha256'), createHash('sha256').update('{}').digest('hex').toUpperCase());
    const output = sourceSetup(root, ['--register', '--bundled']);
    assert.match(output, /Installed\./);
    assert.match(readFileSync(join(root, 'registered.txt'), 'utf8'), /mcp add shared_jev -- /);
    assert.match(readFileSync(join(root, 'registered.txt'), 'utf8'), /mcp add shared_cua -- /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
