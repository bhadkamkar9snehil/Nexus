import './node_modules/tsx/dist/loader.mjs';
import { readSavedKey } from './credential.mjs';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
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
await import('./shared.ts');
