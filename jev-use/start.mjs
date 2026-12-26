import { readSavedKey } from './credential.mjs';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
// Loading the server would otherwise grow the young heap by tens of megabytes that an idle server never gives back.
// shared.ts restores normal growth at the first tool call, so real work runs at full speed.
setFlagsFromString('--semi-space-growth-factor=1');
process.env.PATH = join(import.meta.dirname, '..', 'runtime') + ';' + (process.env.PATH ?? '');

const secret = join(import.meta.dirname, '..', 'secrets', 'computeruse_1.xml');
if (existsSync(secret)) {
  const key = readSavedKey();
  if (!key) {
    // Keep serving: search, file and network tools need no key. Only Jev tools fail, with a clear message.
    console.error('WARNING: could not read the saved TypeSafe key. Re-enroll it for this Windows account in Nexus Settings. Local deterministic tools remain available.');
  } else {
    process.env.TYPESAFE_API_KEY = key;
  }
}
process.env.TYPESAFE_LOG_LEVEL = 'off';
// Installed copies run the compiled server (build-server.mjs). A source checkout runs the TypeScript, so an old bundle never hides an edit.
if (existsSync(join(import.meta.dirname, 'dist', 'server.js')) && !existsSync(join(import.meta.dirname, '..', '.git'))) await import('./dist/server.js');
else {
  await import('./node_modules/tsx/dist/loader.mjs');
  await import('./shared.ts');
}
