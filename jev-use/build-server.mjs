// Compiles the MCP server ahead of time. An installed Nexus then starts without the TypeScript loader and reads
// optional libraries only when a tool needs them. Source checkouts have no dist/ and keep running the TypeScript.
import { build } from 'esbuild';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

const here = import.meta.dirname, out = join(here, 'dist');
const posix = (path) => path.replaceAll('\\', '/');
// Modules find data files, scripts and secrets next to their own source. Keep those paths after bundling.
const sourcePaths = {
  name: 'source-paths',
  setup(b) {
    b.onLoad({ filter: /\.(?:m?js|ts)$/ }, async ({ path }) => {
      if (path.includes('node_modules')) return undefined;
      const text = await readFile(path, 'utf8');
      if (!text.includes('import.meta.')) return undefined;
      const to = (target) => JSON.stringify(posix(relative(out, target)) || '.');
      const contents = text
        .replaceAll('import.meta.dirname', `__sourcePath(${to(dirname(path))})`)
        .replaceAll('import.meta.url', `__sourceUrl(${to(path)})`);
      return { contents, loader: path.endsWith('.ts') ? 'ts' : 'js' };
    });
  },
};
// The MCP library hashes the skill files through WebCrypto, which makes Node commit 32 MB for its worker threads at startup.
// The synchronous hash gives the same digest without them.
const asyncHash = 'await globalThis.crypto.subtle.digest("SHA-256", view)';
let replacedHashes = 0;
const syncSkillHash = {
  name: 'sync-skill-hash',
  setup(b) {
    b.onLoad({ filter: /[\\/]server[\\/]dist[\\/]extension-[^\\/]+\.mjs$/ }, async ({ path }) => {
      const text = await readFile(path, 'utf8');
      replacedHashes += text.split(asyncHash).length - 1;
      return { contents: text.replaceAll(asyncHash, "process.getBuiltinModule('node:crypto').createHash('sha256').update(view).digest()"), loader: 'js' };
    });
  },
};
await rm(out, { recursive: true, force: true });
const result = await build({
  entryPoints: { server: join(here, 'shared.ts'), inspect: join(here, 'inspect.ts'), 'session-help': join(here, 'session-help.ts') }, outdir: out, bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node' + process.versions.node,
  minify: true, keepNames: true, legalComments: 'linked', metafile: true, logLevel: 'warning', plugins: [sourcePaths, syncSkillHash],
  external: ['sharp', 'exceljs', 'mammoth', 'unpdf', 'node-html-markdown', 'yaml', '@playwright/cli'],
  banner: { js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __f}from'node:url';const require=__cr(import.meta.url),__sourceUrl=p=>new URL(p,import.meta.url).href,__sourcePath=p=>__f(__sourceUrl(p));" },
});
if (replacedHashes !== 1) throw new Error('The MCP library changed its skill hash; review syncSkillHash in build-server.mjs.');
// A bundled CommonJS library that is imported on demand keeps only its default export. Such a library must stay external.
const defaultOnly = Object.values(result.metafile.outputs).filter(o => o.entryPoint && o.exports.join() === 'default').map(o => o.entryPoint);
if (defaultOnly.length) throw new Error('Mark these on-demand CommonJS imports as external: ' + defaultOnly.join(', '));
if (process.argv.includes('--analyze')) {
  for (const [file, o] of Object.entries(result.metafile.outputs)) {
    console.log(file, (o.bytes / 1024).toFixed(0) + ' KB', 'static:', o.imports.filter(i => i.kind === 'import-statement').map(i => i.path).join(' ').slice(0, 400));
    for (const [input, v] of Object.entries(o.inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, 25)) console.log('   ', (v.bytesInOutput / 1024).toFixed(1), input);
  }
}
