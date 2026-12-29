import { build } from '../jev-use/node_modules/esbuild/lib/main.js';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = join(import.meta.dirname, '..');
const modules = join(root, 'jev-use/node_modules');
const out = join(root, 'monitor-ui/dist');
mkdirSync(out, { recursive: true });
await build({ entryPoints: [join(import.meta.dirname, 'app.tsx')], outfile: join(out, 'app.js'), bundle: true, minify: true,
  format: 'esm', jsx: 'automatic', nodePaths: [modules], alias: { '@/lib/utils': join(import.meta.dirname, 'utils.ts') },
  define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'external' });
await build({ entryPoints: [join(modules, 'mermaid/dist/mermaid.esm.mjs')], outfile: join(out, 'mermaid.js'), bundle: true, minify: true, format: 'esm', legalComments: 'external' });
const sources = [...readdirSync(import.meta.dirname).filter(file => /\.tsx?$/.test(file)), 'upstream/viz.tsx', 'upstream/button.tsx'];
const css = readFileSync(join(import.meta.dirname, 'upstream/globals.css'), 'utf8')
  // Every screen file is named here, so a new one is styled without touching this script.
  .replace('@import "tailwindcss";', ['@import "../jev-use/node_modules/tailwindcss";', ...sources.map(file => `@source "./${file}";`)].join('\n'));
writeFileSync(join(import.meta.dirname, '.build.css'), css + '\n@font-face{font-family:Geist;src:url(./geist.woff2) format("woff2");font-weight:100 900;font-display:swap}\n@font-face{font-family:GeistMono;src:url(./geist-mono.woff2) format("woff2");font-weight:100 900;font-display:swap}\n:root{--font-geist-sans:Geist;--font-geist-mono:GeistMono}\n');
const result = spawnSync(process.execPath, [join(modules, '@tailwindcss/cli/dist/index.mjs'), '-i', join(import.meta.dirname, '.build.css'), '-o', join(out, 'app.css'), '--minify'], { stdio: 'inherit', cwd: root });
if (result.status !== 0) throw new Error('CSS build failed');
for (const pkg of ['geist','geist-mono']) {
  copyFileSync(join(modules, '@fontsource-variable', pkg, 'files', pkg + '-latin-wght-normal.woff2'), join(out, pkg + '.woff2'));
  copyFileSync(join(modules, '@fontsource-variable', pkg, 'LICENSE'), join(out, pkg + '-LICENSE.txt'));
}
console.log('Monitor production assets built.');
