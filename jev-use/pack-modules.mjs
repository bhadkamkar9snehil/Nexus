// Writes the libraries an installed Nexus needs to packed_modules/, which becomes its node_modules. Thousands of small
// files made installing and the rollback copy take minutes, because Windows scans each one.
import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const here = import.meta.dirname, modules = join(here, 'node_modules'), out = join(here, 'packed_modules');
// Native binaries, command-line programs and the TypeScript loader find files next to themselves, so they stay whole.
const WHOLE = ['sharp', '@playwright/cli', 'tsx', '@vscode/tree-sitter-wasm'];
// Grammars that code-map.ts does not use.
const UNUSED = /tree-sitter-(?:cpp|php|ruby|regex|ini)\.wasm$/;
const manifest = (name) => JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
const packageOf = (specifier) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');

if (process.argv.includes('--check')) {
  // Runs in the finished payload, where node_modules holds the packed libraries and nothing else is nearby.
  const { default: sharp } = await import('sharp');
  await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  await import(pathToFileURL(join(modules, 'tsx/dist/loader.mjs')).href);
  const code = createRequire(join(modules, 'x.js'))('@vscode/tree-sitter-wasm'), grammars = join(modules, '@vscode/tree-sitter-wasm/wasm');
  await code.Parser.init({ locateFile: file => join(grammars, file) });
  const parser = new code.Parser();
  parser.setLanguage(await code.Language.load(readFileSync(join(grammars, 'tree-sitter-typescript.wasm'))));
  if (parser.parse('const a = 1;').rootNode.hasError) throw new Error('The packed code parser does not work.');
  const cli = spawnSync(process.execPath, [join(modules, '@playwright/cli/playwright-cli.js'), '--version'], { encoding: 'utf8', windowsHide: true });
  if (cli.status !== 0) throw new Error('The packed browser client does not start: ' + cli.stderr);
  // The parts of it that playwright-client.ts talks through.
  const parts = createRequire(join(modules, '@playwright/cli/package.json')), folder = join(parts.resolve('playwright-core/package.json'), '../lib/tools/cli-client');
  if (typeof parts(join(folder, 'registry.js')).Registry?.load !== 'function' || typeof parts(join(folder, 'program.js')).parseArgs !== 'function' || !parts(join(folder, 'help.json')).commands?.goto) throw new Error('Playwright changed its client; review playwright-client.ts.');
  const names = JSON.parse(readFileSync(join(modules, '.packed/exports.json'), 'utf8'));
  for (const [name, expected] of Object.entries(names)) checkExports(name, await import(name), expected);
  console.log(`Packed libraries work: ${Object.keys(names).length} entry points, sharp, tsx and the browser client.`);
  process.exit(0);
}
function checkExports(name, module, expected) {
  if (Object.keys(module).filter(key => key !== 'module.exports').sort().join() !== [...expected].sort().join()) throw new Error('Packing changed the exports of ' + name);
}

async function sources(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isFile() && /\.(ts|mjs)$/.test(entry.name) && !/\.test\.ts$|\.d\.m?ts$/.test(entry.name)) found.push(join(directory, entry.name));
  }
  return found;
}
async function usedSpecifiers(dependencies) {
  const files = (await Promise.all([here, join(here, 'typescript'), join(here, 'tool-handlers'), join(here, '..')].map(sources))).flat();
  const used = new Set();
  for (const text of await Promise.all(files.map(file => readFile(file, 'utf8')))) {
    for (const [, name] of text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"]([^'".][^'"]*)['"]/g)) if (dependencies.has(packageOf(name))) used.add(name);
  }
  return [...used].sort();
}
function closure(names) {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name) || !existsSync(join(modules, name))) return;
    seen.add(name);
    const { dependencies, optionalDependencies } = manifest(name);
    for (const next of Object.keys({ ...dependencies, ...optionalDependencies })) visit(next);
  };
  names.forEach(visit);
  return seen;
}

const direct = manifest('..').dependencies;
const packed = await usedSpecifiers(new Set(Object.keys(direct).filter(name => !WHOLE.includes(name))));
await rm(out, { recursive: true, force: true });
const whole = closure(WHOLE);
await Promise.all([...whole].map(name => cp(join(modules, name), join(out, name), {
  recursive: true, filter: source => !UNUSED.test(source) && !/\.(d\.[cm]?ts|map)$|[\\/]node_modules[\\/].*[\\/](README|CHANGELOG)[^\\/]*\.md$/i.test(source),
})));

// Re-export exactly what Node offers for each library, including the default and named exports of CommonJS ones.
const exported = new Map();
await Promise.all(packed.map(async name => exported.set(name, Object.keys(await import(name)).filter(key => key !== 'module.exports'))));
const id = (name) => name.replaceAll(/[@/]/g, '_');
const virtual = {
  name: 'library-entries',
  setup(b) {
    b.onResolve({ filter: /^entry:/ }, ({ path }) => ({ path: path.slice(6), namespace: 'entry' }));
    b.onLoad({ filter: /.*/, namespace: 'entry' }, ({ path }) => {
      const names = exported.get(path), own = names.filter(name => name !== 'default');
      return {
        resolveDir: here, loader: 'js',
        contents: `import * as all from ${JSON.stringify(path)};\n` + own.map((name, i) => `const v${i} = all[${JSON.stringify(name)}];`).join('') +
          `\nexport { ${own.map((name, i) => `v${i} as ${name}`).join(', ')} };` + (names.includes('default') ? '\nexport default all.default;' : ''),
      };
    });
  },
};
const store = join(out, '.packed');
await build({
  entryPoints: Object.fromEntries(packed.map(name => [id(name), 'entry:' + name])), outdir: store, outExtension: { '.js': '.mjs' }, bundle: true, splitting: true,
  format: 'esm', platform: 'node', target: 'node' + process.versions.node, minify: true, keepNames: true, legalComments: 'none', logLevel: 'error', plugins: [virtual],
  banner: { js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __f}from'node:url';const require=__cr(import.meta.url),__filename=__f(import.meta.url),__dirname=__f(new URL('.',import.meta.url));" },
});
for (const name of new Set(packed.map(packageOf))) {
  const folder = join(out, name), up = '../'.repeat(name.split('/').length), exports = {};
  await mkdir(folder, { recursive: true });
  for (const specifier of packed.filter(value => packageOf(value) === name)) {
    const target = `${up}.packed/${id(specifier)}.mjs`, file = id(specifier) + '.mjs';
    await writeFile(join(folder, file), `export * from '${target}';\n` + (exported.get(specifier).includes('default') ? `export { default } from '${target}';\n` : ''));
    exports['.' + specifier.slice(name.length)] = './' + file;
  }
  const { version, license } = manifest(name);
  await writeFile(join(folder, 'package.json'), JSON.stringify({ name, version, license, type: 'module', exports }, null, 1));
}
// The licences of the packed libraries travel with them.
const licences = [];
for (const name of [...closure([...new Set(packed.map(packageOf))])].sort()) {
  const { version, license } = manifest(name);
  const files = (await readdir(join(modules, name))).filter(file => /^(licen[cs]e|notice|copying)/i.test(file));
  const texts = await Promise.all(files.map(file => readFile(join(modules, name, file), 'utf8').catch(() => '')));
  licences.push(`${name} ${version} (${typeof license === 'string' ? license : license?.type ?? 'see text'})\n${texts.join('\n')}`);
}
await writeFile(join(out, 'PACKED-LICENSES.txt'), licences.join('\n' + '-'.repeat(80) + '\n'));
// Each packed library must offer exactly the exports of the original.
await writeFile(join(store, 'exports.json'), JSON.stringify(Object.fromEntries(exported)));
for (const name of packed) checkExports(name, await import(pathToFileURL(join(out, packageOf(name), id(name) + '.mjs')).href), exported.get(name));
console.log(`Packed ${packed.length} entry points: ${packed.join(', ')}`);
process.exit(0);
