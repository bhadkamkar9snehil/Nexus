// Settings that decide what Nexus may send to Jev, kept in environment.json in the data folder. They apply to every process
// Nexus starts, whichever agent started it. A value set in the environment itself wins.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretsFolder } from './data-folder.mjs';

const NAMES = ['NEXUS_SEMANTIC_OUTBOUND', 'NEXUS_VISUAL_OUTBOUND', 'NEXUS_VISUAL_OUTBOUND_ROOTS'];
const file = root => join(secretsFolder(root), 'environment.json');
export function readSettings(root) {
  try { return Object.fromEntries(Object.entries(JSON.parse(readFileSync(file(root), 'utf8'))).filter(([name, value]) => NAMES.includes(name) && typeof value === 'string')); }
  catch { return {}; }
}
export function applySettings(root) {
  for (const [name, value] of Object.entries(readSettings(root))) process.env[name] ??= value;
}
/** Turns on text and image questions, with one folder from which images may be sent. Off until the owner runs `node environment.mjs allow-jev`. */
export function allowJev(root) {
  const outbound = join(secretsFolder(root), 'jev-images');
  mkdirSync(outbound, { recursive: true });
  writeFileSync(file(root), JSON.stringify({ NEXUS_SEMANTIC_OUTBOUND: '1', NEXUS_VISUAL_OUTBOUND: '1', NEXUS_VISUAL_OUTBOUND_ROOTS: outbound, ...readSettings(root) }, null, 2));
  return readSettings(root);
}

if (process.argv[1] === import.meta.filename && process.argv[2] === 'allow-jev') console.log('Jev text and image questions are on. Images are sent only from ' + allowJev(import.meta.dirname).NEXUS_VISUAL_OUTBOUND_ROOTS);
