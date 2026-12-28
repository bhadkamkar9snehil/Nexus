// Files of any size between the owner's computers: devices.mjs sends them in parts, so no part has to pass through an agent.
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { checkDigest, publishNew, sha256 } from './file-io.js';
import { guardPath } from './read-text-file.js';

export const PART_BYTES = 512 * 1024; // Nexus 1.46.0 sends parts of twice this size
const unfinished = (path: string) => path + '.nexus-part';

export async function readPart(path: string, offset: number) {
  const source = await guardPath(path, undefined, 'NEXUS_READ_ROOTS'), file = await open(source, 'r');
  try {
    const { size, mtimeMs, isFile } = await file.stat().then(s => ({ size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile() }));
    if (!isFile) throw new Error('Not a regular file');
    const buffer = Buffer.alloc(Math.max(0, Math.min(PART_BYTES, size - offset)));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const part = buffer.subarray(0, bytesRead);
    return { status: 'done', action: 'download', name: basename(source), offset, bytes: part.length, total: size, modified: mtimeMs, sha256: sha256(part), blob: part.toString('base64'), decisions: 0 };
  } finally { await file.close(); }
}

/** Adds one part to `<path>.nexus-part`. The last part gives the file its name; an existing file is never replaced. */
export async function writePart(path: string, { offset, total, data, sha256: digest }: { offset: number; total: number; data: string; sha256: string }) {
  const target = await guardPath(path, undefined, 'NEXUS_WRITE_ROOTS', true), partial = unfinished(target), part = Buffer.from(data, 'base64');
  checkDigest(sha256(part), digest);
  if (part.length > 2 * PART_BYTES || offset + part.length > total) throw new Error('Wrong part size');
  if (offset === 0) {
    if (await stat(target).catch(() => undefined)) throw new Error('Destination exists');
    await mkdir(dirname(target), { recursive: true });
  } else if ((await stat(partial)).size !== offset) throw new Error('Parts must arrive in order');
  const last = offset + part.length === total, file = await open(partial, offset === 0 ? 'w' : 'a');
  try { await file.writeFile(part); if (last) await file.sync(); } finally { await file.close(); }
  if (last) try { await publishNew(partial, target); } finally { await rm(partial, { force: true }); }
  return { status: 'done', action: 'upload', name: basename(target), received: offset + part.length, total, decisions: 0 };
}
