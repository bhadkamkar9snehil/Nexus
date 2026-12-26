// Lists every installed file with its SHA-256, so that an update writes only what changed and removes what is gone.
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const root = process.argv[2], name = 'payload.sha256';
// The same top-level entries that Nexus.iss leaves out.
const skipped = (path) => /^(desktop|installer|\.git[^\\]*)(\\|$)/i.test(path) || path === name;
const files = (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name))).filter(path => !skipped(path)).sort();
const lines = new Array(files.length);
let next = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let i; (i = next++) < files.length;) lines[i] = `${createHash('sha256').update(await readFile(join(root, files[i]))).digest('hex').toUpperCase()}  ${files[i]}`;
}));
await writeFile(join(root, name), lines.join('\n') + '\n');
console.log(`Payload manifest: ${files.length} files.`);
