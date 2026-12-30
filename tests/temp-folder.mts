// Temporary folders for tests. Each test file removes its own when it ends, also after a failure.
import '../database.mjs'; // first: it closes the databases when the process ends, and Windows does not delete an open file
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = join(tmpdir(), 'nexus-tests'), made: string[] = [];
mkdirSync(base, { recursive: true });
const remove = (folder: string) => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
// A test run that was stopped could not remove its folders. Another test file may be removing the same ones.
for (const name of readdirSync(base)) {
  try { if (Date.now() - statSync(join(base, name)).mtimeMs > 86_400_000) remove(join(base, name)); }
  catch { /* the next run tries again */ }
}
process.once('exit', () => {
  for (const folder of made) {
    try { remove(folder); }
    catch (error) { console.error(`Not removed: ${folder} (${(error as NodeJS.ErrnoException).code})`); }
  }
});
// Changes that tests make to files are not kept among the owner's own.
process.env.NEXUS_CHANGES_DIR ??= join(tempFolder('nexus-changes-'), 'changes');
export function tempFolder(name: string) {
  const folder = realpathSync.native(mkdtempSync(join(base, name)));
  made.push(folder);
  return folder;
}
