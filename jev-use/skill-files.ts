import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { SkillFiles } from '@modelcontextprotocol/server/ext/skills';

/**
 * Reads the installed skills folder synchronously. The first asynchronous file read makes Node commit 32 MB for its worker
 * threads, and every idle MCP server would pay that just to load two small files at startup.
 */
export function skillFiles(root: string): SkillFiles {
  const base = resolve(root);
  const inside = (path: string) => {
    const full = resolve(join(base, path));
    if (full !== base && !full.startsWith(base + sep)) throw new TypeError('path must stay inside the skills folder');
    return full;
  };
  return {
    async list(dir) {
      return readdirSync(inside(dir), { withFileTypes: true })
        .map(entry => ({ name: entry.name, kind: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'unsupported' }));
    },
    async read(path) {
      const full = inside(path);
      if (!lstatSync(full).isFile()) throw new Error(path + ' is not a regular file');
      return new Uint8Array(readFileSync(full));
    },
  };
}
