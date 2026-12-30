// Background hook for Claude Code: Claude never waits for it. It suggests Nexus tools for a request (async) and compares a final message
// with the steps behind it (asyncRewake: exit code 2 wakes Claude with the text). For a request it must never exit with 2: that blocks
// the user's message. With nothing to say, or on any trouble, it ends unseen.
// `node environment.mjs jev-sessions` turns it on and registers it; computers without that never start it.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { applySettings } from './environment.mjs';
import { readSavedKey } from './jev-use/credential.mjs';
import { getAgentSession, putAgentSession } from './peer-message-store.mjs';

const root = import.meta.dirname;
async function read() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return JSON.parse(text || '{}');
}
async function load() {
  const source = existsSync(join(root, '.git'));
  if (source) await import('./jev-use/node_modules/tsx/dist/loader.mjs');
  return import(source ? './jev-use/session-help.ts' : './jev-use/dist/session-help.js');
}
async function main() {
  const input = await read(), id = input.session_id;
  applySettings(root);
  if (!id || process.env.NEXUS_JEV_SESSIONS !== '1') return;
  const key = readSavedKey();
  if (key) process.env.TYPESAFE_API_KEY = key;
  const { help } = await load(), record = 'hook-jev-' + id, before = getAgentSession(root, record) ?? {};
  const result = await help(root, 'claude-code', input.hook_event_name, input, before);
  if (!result) return;
  putAgentSession(root, record, result.remember);
  if (result.text) tell(input.hook_event_name, result.text);
}
function tell(event, text) {
  if (event === 'Stop') { process.stderr.write(text); process.exitCode = 2; }
  else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}
try { await main(); } catch (error) { console.error('Nexus Jev: ' + error.message); process.exitCode = 1; }
