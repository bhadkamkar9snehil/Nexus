// Type check of everything that ships: the server with all its tools, and the screens. Used by npm run typecheck, Test-Package.ps1 and CI.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
const jev = join(import.meta.dirname, '..', 'jev-use'), tsc = join(jev, 'node_modules', 'typescript', 'bin', 'tsc');
const run = args => spawnSync(process.execPath, [tsc, ...args], { cwd: jev, stdio: 'inherit' }).status ?? 1;
const swift = join(jev, '..', 'mac', 'Sources');
// Only a Mac has the compiler for the Mac app.
const app = () => process.platform !== 'darwin' ? 0 : spawnSync('/usr/bin/xcrun', ['swiftc', '-typecheck', '-enable-batch-mode', '-j8', '-swift-version', '6', '-target', 'arm64-apple-macos14.0', ...readdirSync(swift, { recursive: true }).filter(name => name.endsWith('.swift')).map(name => join(swift, name))], { stdio: 'inherit' }).status ?? 1;
const failed = run(['--noEmit', '--target', 'es2022', '--module', 'nodenext', '--strict', '--skipLibCheck', '--types', 'node', '--ignoreConfig', 'shared.ts', 'cua-contract.ts'])
  | run(['-p', join(jev, '..', 'monitor-ui', 'tsconfig.json')]) | app();
console.log(failed ? 'Type check failed' : 'Type check passed: server and screens' + (process.platform === 'darwin' ? ', and the Mac app' : ''));
process.exit(failed ? 1 : 0);
