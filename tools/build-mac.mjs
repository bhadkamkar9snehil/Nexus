// Builds the Mac package of Nexus, on a Mac or on the Windows release computer: everything the app needs except the app itself, which
// each Mac compiles and signs for itself when it installs the package.
//   node tools/build-mac.mjs <version> [--ref <git ref>] [--stage <folder>] [--out <folder>]
// --stage is a source folder whose server and packed libraries are already built. Without it they are built from --ref (default HEAD;
// "worktree" takes the files as they are now). Writes dist/Nexus-Harness-Setup-<version>-macos-arm64.tar.gz and prints its SHA-256.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { latestCua } from '../cua-release.mjs';

const repository = join(import.meta.dirname, '..'), TARGET = 'darwin-arm64', windows = process.platform === 'win32';
const [version] = process.argv.slice(2), option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
if (!/^[A-Za-z0-9.-]+$/.test(version ?? '')) throw new Error('Give a version label.');
const cache = windows ? join(process.env.LOCALAPPDATA, 'NexusBuildCache') : join(homedir(), 'Library/Caches/NexusBuild');
const run = (command, args, options) => execFileSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
// Git for Windows brings another tar that reads C: as a host name.
const tar = args => run(windows ? join(process.env.SystemRoot, 'System32/tar.exe') : '/usr/bin/tar', args);
const digest = (algorithm, bytes, encoding) => createHash(algorithm).update(bytes).digest(encoding);

/** Downloads once and checks the bytes at every use. */
async function fetched(url, valid) {
  const file = join(cache, digest('sha256', url, 'hex').slice(0, 12) + '-' + basename(new URL(url).pathname));
  if (existsSync(file) && valid(readFileSync(file))) { utimesSync(file, new Date(), new Date()); return file; }
  mkdirSync(cache, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    const reply = await fetch(url).catch(() => null), bytes = reply?.ok && Buffer.from(await reply.arrayBuffer());
    if (bytes) {
      if (!valid(bytes)) throw new Error('Checksum mismatch: ' + url);
      writeFileSync(file + '.part', bytes);
      renameSync(file + '.part', file);
      return file;
    }
    if (attempt > 2) throw new Error('Could not download ' + url);
  }
}
/** Downloads of versions that no build used for two weeks. */
function removeUnused() {
  for (const name of existsSync(cache) ? readdirSync(cache) : []) {
    const file = join(cache, name);
    if (/^[0-9a-f]{12}-/.test(name) && Date.now() - statSync(file).mtimeMs > 14 * 86_400_000) rmSync(file, { force: true });
  }
}
const work = mkdtempSync(join(tmpdir(), 'nexus-mac-'));
// Also when the build is stopped with Ctrl+C or by the script that started it.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { rmSync(work, { recursive: true, force: true }); process.exit(1); });
const ref = option('--ref') ?? 'HEAD', git = args => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sourceFiles = () => git(ref === 'worktree' ? ['ls-files', '-co', '--exclude-standard', '-z'] : ['ls-tree', '-r', '--name-only', '-z', ref]).split('\0').filter(Boolean);
function prepareStage() {
  const stage = join(work, 'source');
  mkdirSync(stage);
  if (ref === 'worktree') for (const file of sourceFiles()) { if (existsSync(join(repository, file))) cpSync(join(repository, file), join(stage, file)); }
  else { git(['archive', '--format=tar', '--output=' + join(work, 'source.tar'), ref]); tar(['-xf', join(work, 'source.tar'), '-C', stage]); }
  const lock = 'jev-use/package-lock.json', modules = join(repository, 'jev-use/node_modules');
  if (existsSync(modules) && readFileSync(join(stage, lock), 'utf8') === readFileSync(join(repository, lock), 'utf8')) symlinkSync(modules, join(stage, 'jev-use/node_modules'), 'junction');
  else run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: join(stage, 'jev-use'), shell: windows });
  for (const script of ['jev-use/build-server.mjs', 'jev-use/pack-modules.mjs']) run(process.execPath, [join(stage, script)]);
  return stage;
}
/** The packed libraries come from the computer that builds, so its native packages are exchanged for the Mac ones named in the lock file. */
async function useMacPackages(modules, lock) {
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!entry.os && !entry.cpu) continue;
    const place = join(modules, path.replace(/^node_modules\//, ''));
    const [scope, name] = path.split('/').slice(-2), used = existsSync(join(modules, scope)) && ['@img', '@esbuild'].includes(scope);
    rmSync(place, { recursive: true, force: true });
    if (!used || !name.endsWith(TARGET) || path.split('node_modules/').length > 2) continue;
    const [algorithm, expected] = entry.integrity.split(' ')[0].split(/-(.*)/s);
    const archive = await fetched(entry.resolved, bytes => digest(algorithm, bytes, 'base64') === expected);
    mkdirSync(place, { recursive: true });
    tar(['-xzf', archive, '-C', place, '--strip-components=1']);
  }
}
async function addRuntime(folder, stage) {
  const runtimes = { ...JSON.parse(readFileSync(join(stage, 'runtimes.json'), 'utf8')), cua: await latestCua() };
  mkdirSync(folder);
  const unpack = async name => {
    const { url, sha256 } = runtimes[name][TARGET], place = join(work, name);
    mkdirSync(place);
    tar(['-xzf', await fetched(url, bytes => digest('sha256', bytes, 'hex') === sha256), '-C', place, ...(name === 'node' ? ['--include=*/bin/node', '--include=*/LICENSE'] : [])]);
    return join(place, readdirSync(place).find(entry => !entry.startsWith('.')));
  };
  const [node, ripgrep, cua] = await Promise.all(['node', 'ripgrep', 'cua'].map(unpack));
  cpSync(join(node, 'bin/node'), join(folder, 'node'));
  cpSync(join(node, 'LICENSE'), join(folder, 'NODE-LICENSE'));
  cpSync(join(ripgrep, 'rg'), join(folder, 'rg'));
  cpSync(join(ripgrep, 'LICENSE-MIT'), join(folder, 'RIPGREP-LICENSE-MIT'));
  cpSync(join(cua, 'CuaDriver.app'), join(folder, 'CuaDriver.app'), { recursive: true, verbatimSymlinks: true });
}
try {
  const stage = option('--stage') ?? prepareStage(), payload = join(work, 'nexus');
  const unused = /^(desktop|installer|monitor-ui|tests|tools|docs\/superpowers|\.git[^/]*)(\/|$)|\.(ps1|cs|test\.ts|test\.mjs)$/;
  // An installed Nexus up to 1.48 compiles only the files directly in mac/Sources, so the package has no folders there. Swift wants unique file names anyway.
  const placed = file => file.replace(/^(mac\/Sources)\/.*\/(?=[^/]+$)/, '$1/');
  for (const file of sourceFiles()) if (!unused.test(file) && existsSync(join(stage, file))) cpSync(join(stage, file), join(payload, placed(file)));
  cpSync(join(stage, 'jev-use/dist'), join(payload, 'jev-use/dist'), { recursive: true });
  const packed = join(stage, 'jev-use/packed_modules');
  cpSync(existsSync(packed) ? packed : join(stage, 'jev-use/node_modules'), join(payload, 'jev-use/node_modules'), { recursive: true });
  await Promise.all([useMacPackages(join(payload, 'jev-use/node_modules'), JSON.parse(readFileSync(join(stage, 'jev-use/package-lock.json'), 'utf8'))), addRuntime(join(payload, 'runtime'), stage)]);
  writeFileSync(join(payload, 'VERSION'), version + '\n');
  if (process.platform === 'darwin') run(join(payload, 'runtime/node'), [join(payload, 'jev-use/pack-modules.mjs'), '--check']);
  run(process.execPath, [join(repository, 'payload-manifest.mjs'), payload]);
  const folder = option('--out') ?? join(repository, 'dist');
  mkdirSync(folder, { recursive: true });
  const output = join(folder, `Nexus-Harness-Setup-${version}-macos-arm64.tar.gz`);
  tar(['-czf', output, '-C', work, 'nexus']);
  console.log(`${basename(output)}: SHA256 ${digest('sha256', readFileSync(output), 'hex')}`);
  removeUnused();
} finally { rmSync(work, { recursive: true, force: true }); }
