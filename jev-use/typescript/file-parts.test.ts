import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PART_BYTES, readPart, writePart } from '../file-parts.js';

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function copy(from: string, to: string) {
  let offset = 0, total = 0;
  do {
    const part = await readPart(from, offset);
    total = part.total;
    await writePart(to, { offset, total, data: part.blob, sha256: part.sha256 });
    offset += part.bytes;
  } while (offset < total);
}
test('a file larger than one part arrives complete, and nothing is replaced or left behind', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nexus-parts-')), from = join(folder, 'from.bin'), to = join(folder, 'new/to.bin');
  try {
    for (const size of [PART_BYTES * 2 + 17, 0]) {
      const bytes = randomBytes(size), target = to + size;
      await writeFile(from, bytes);
      await copy(from, target);
      assert.deepEqual(await readFile(target), bytes);
      assert.equal(existsSync(target + '.nexus-part'), false);
      await assert.rejects(copy(from, target), /exists/);
    }
    const part = Buffer.from('made-up');
    await assert.rejects(writePart(join(folder, 'bad'), { offset: 0, total: 7, data: part.toString('base64'), sha256: sha(Buffer.from('other')) }), /mismatch|match/i);
    await writePart(join(folder, 'gap'), { offset: 0, total: 20, data: part.toString('base64'), sha256: sha(part) });
    await assert.rejects(writePart(join(folder, 'gap'), { offset: 9, total: 20, data: part.toString('base64'), sha256: sha(part) }), /order/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
