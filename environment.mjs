// Settings that decide what Nexus may send to Jev, kept in environment.json in the data folder. They apply to every process
// Nexus starts, whichever agent started it. A value set in the environment itself wins.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { secretsFolder } from './data-folder.mjs';

const NAMES = ['NEXUS_SEMANTIC_OUTBOUND', 'NEXUS_VISUAL_OUTBOUND', 'NEXUS_VISUAL_OUTBOUND_ROOTS', 'NEXUS_JEV_SESSIONS'];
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
/** Lets Jev read the requests and final messages of Claude Code sessions, with the steps behind them. Its own choice, because no call asks for it. */
export function jevSessions(root, on) {
  allowJev(root);
  writeFileSync(file(root), JSON.stringify({ ...readSettings(root), NEXUS_JEV_SESSIONS: on ? '1' : '0' }, null, 2));
}

if (process.argv[1] === import.meta.filename && process.argv[2] === 'jev-sessions') {
  const on = process.argv[3] !== 'off';
  jevSessions(import.meta.dirname, on);
  const hooks = spawnSync(process.execPath, [join(import.meta.dirname, 'nexus-hook.mjs'), 'install'], { stdio: 'inherit', windowsHide: true });
  if (hooks.status) process.exit(hooks.status);
  console.log(on ? 'Jev now helps in new Claude Code sessions. Passwords and keys it recognises are covered before text is sent.' : 'Jev no longer reads sessions.');
}
if (process.argv[1] === import.meta.filename && process.argv[2] === 'allow-jev') console.log('Jev text and image questions are on. Images are sent only from ' + allowJev(import.meta.dirname).NEXUS_VISUAL_OUTBOUND_ROOTS);
