// Checks the syntax of the given modules, several at a time.
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';

const files = process.argv.slice(2), run = promisify(execFile);
let failed = 0;
await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, async () => {
  for (let file; (file = files.pop());) {
    await run(process.execPath, ['--check', file], { windowsHide: true }).catch(error => { failed++; console.error(`Syntax check failed: ${file}\n${error.stderr}`); });
  }
}));
process.exitCode = failed ? 1 : 0;
