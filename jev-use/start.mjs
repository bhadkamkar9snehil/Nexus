import { readSavedKey } from './credential.mjs';
import { applySettings } from '../environment.mjs';
import { delimiter, join } from 'node:path';
import { existsSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
// Loading the server would otherwise grow the young heap by tens of megabytes that an idle server never gives back.
// shared.ts restores normal growth at the first tool call, so real work runs at full speed.
setFlagsFromString('--semi-space-growth-factor=1');
process.env.PATH = join(import.meta.dirname, '..', 'runtime') + delimiter + (process.env.PATH ?? '');
applySettings(join(import.meta.dirname, '..'));

const key = readSavedKey();
if (key) process.env.TYPESAFE_API_KEY = key;
// Keep serving: search, file and network tools need no key. Only Jev tools fail, with a clear message.
else if (!process.env.TYPESAFE_API_KEY) console.error('WARNING: no saved TypeSafe key could be read. Enroll it for this account in Nexus Settings. Local deterministic tools remain available.');
process.env.TYPESAFE_LOG_LEVEL = 'off';
// Installed copies run the compiled server (build-server.mjs). A source checkout runs the TypeScript, so an old bundle never hides an edit.
if (existsSync(join(import.meta.dirname, 'dist', 'server.js')) && !existsSync(join(import.meta.dirname, '..', '.git'))) await import('./dist/server.js');
else {
  await import('./node_modules/tsx/dist/loader.mjs');
  await import('./shared.ts');
}
