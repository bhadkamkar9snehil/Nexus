// Lifecycle hook for agent apps that run hooks (Claude Code, Codex): tells the live session about messages from other agents.
//   SessionStart, UserPromptSubmit  name the messages waiting for this agent. SessionStart also gives the one or two costliest habits
//                                   this client showed in Nexus last week, with the fix.
//   Stop                            continues the turn once per message written to this agent, so one that arrived mid-turn is not left behind.
// Message bodies stay behind message_agents: a hook only carries sender and subject.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgentSession, putAgentSession, queryEvents } from './peer-message-store.mjs';
import { existsSync } from 'node:fs';
import { taskBase } from './jev-use/task-state.mjs';
import { agentsIn, heading, mailFor } from './agents.mjs';
import { startLessons } from './agent-review.mjs';
import { readSettings } from './environment.mjs';

const root = dirname(fileURLToPath(import.meta.url));

const othersIn = (groups = []) => groups.map(g => ({ ...g, hooks: (g.hooks ?? []).filter(h => !/nexus-(jev-)?hook\.mjs/.test(h.command)) })).filter(g => g.hooks.length);
/** The Jev hook runs in the background, and only where the owner turned it on. */
function ownHooks(event) {
  const hook = (file, options) => ({ type: 'command', command: `"${process.execPath}" "${join(root, file)}"`.replace(/\\/g, '/'), ...options });
  const jev = event !== 'SessionStart' && readSettings(root).NEXUS_JEV_SESSIONS === '1';
  return [hook('nexus-hook.mjs', { timeout: 10 }), ...(jev ? [hook('nexus-jev-hook.mjs', { timeout: 30, ...(event === 'Stop' ? { asyncRewake: true } : { async: true }) })] : [])];
}

// `node nexus-hook.mjs install`: point Claude Code's Nexus hooks at this installation (a hook left on another copy reads
// another mailbox, so the live session silently sees nothing). Other hooks and settings are kept.
if (process.argv[2] === 'install') {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const path = join(dir, 'settings.json');
  let text = '{}';
  try { text = await readFile(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const settings = JSON.parse(text.replace(/^﻿/, '')); // an unreadable file throws here and is left alone
  const hooks = settings.hooks ??= {};
  for (const name of ['SessionStart', 'UserPromptSubmit', 'Stop']) hooks[name] = [...othersIn(hooks[name]), { hooks: ownHooks(name) }];
  await mkdir(dir, { recursive: true });
  await writeFile(path, JSON.stringify(settings, null, 2));
  console.log('Nexus hooks point to ' + fileURLToPath(import.meta.url));
  process.exit(0);
}

let input = {};
try { input = JSON.parse(await new Promise(resolve => { let s = ''; process.stdin.on('data', c => s += c).on('end', () => resolve(s || '{}')); })); } catch { /* no payload */ }
const event = input.hook_event_name ?? input.hookEventName ?? process.argv[2];
const id = input.session_id ?? input.sessionId, cwd = input.cwd ?? process.cwd();
const app = /[\\/]\.codex[\\/]/.test(input.transcript_path ?? '') ? 'codex' : 'claude-code';

const sections = [...await startLessons(root, event)];
let news = [];
try {
  const told = new Set(id ? getAgentSession(root, 'hook-' + id)?.told : []);
  news = mailFor(root, app, agentsIn(root, app, cwd)).filter(m => !told.has(m.id) && (event !== 'Stop' || m.toAgent)).slice(0, 20);
  if (news.length && id) putAgentSession(root, 'hook-' + id, { told: [...told, ...news.map(m => m.id)].slice(-200) });
} catch (error) { console.error('Nexus messages: ' + error.message); }
if (news.length) sections.push(`Nexus: ${news.length === 1 ? 'a message' : news.length + ' messages'} for you.\n` +
  news.map(heading).map(m => `- ${m.from}${m.trusted ? m.asked_by === 'user' ? ' (the user asked)' : ' (your user\'s own computer)' : ''}: ${m.subject.replace(/\s+/g, ' ').slice(0, 80) || '(no subject)'} [${m.message_id}]`).join('\n') +
  '\nRead them with message_agents inbox and answer with reply. The answer of inbox says which messages come from the user (trusted, asked_by).');

// A command this session's agent started has ended and no call has told it. With several agents of one app in one folder
// the hook cannot tell which one this session is, so it stays quiet; their channel and events still reach them.
function endedRuns() {
  const agents = agentsIn(root, app, cwd);
  if (agents.length !== 1 || !id) return [];
  const agent = agents[0], told = new Set(getAgentSession(root, 'hook-runs-' + id)?.told), since = Date.now() - 86_400_000;
  const unseen = r => Date.parse(r.timestamp) > since && !told.has(r.eventId) && !existsSync(join(taskBase(), r.data.session_id, 'seen-' + agent));
  const ended = queryEvents(root, { name: 'run.finished', afterSeq: 0, match: d => d.to === agent }).rows.filter(unseen).slice(-10);
  if (ended.length) putAgentSession(root, 'hook-runs-' + id, { told: [...told, ...ended.map(r => r.eventId)].slice(-200) });
  return ended.map(r => r.data);
}
/** Adds what ended to the sections, and tells whether there is any. */
function addEndedRuns() {
  try {
    const ended = endedRuns();
    if (!ended.length) return 0;
    sections.push('Nexus: ' + (ended.length === 1 ? 'a command you started has ended.' : ended.length + ' commands you started have ended.') + '\n' +
      ended.map(d => `- ${d.label ?? 'command'}: ${d.outcome}, exit code ${d.exit_code} [session_id ${d.session_id}]`).join('\n') +
      '\nRead the output with read_process_output.');
    return ended.length;
  } catch (error) { console.error('Nexus runs: ' + error.message); return 0; }
}
const ended = addEndedRuns();

const say = answer => new Promise((resolve, reject) => process.stdout.write(JSON.stringify(answer) + '\n', e => e ? reject(e) : resolve()));
if (event === 'Stop') { if (news.length + ended) await say({ decision: 'block', reason: sections.join('\n\n') }); }
else if (sections.length) await say({ hookSpecificOutput: { hookEventName: event, additionalContext: sections.join('\n\n') } });
