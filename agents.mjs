// The agents connected to this Nexus. Every MCP connection is one agent, named after its app with a short id: "claude-code-3fa2c1".
// Nexus never starts an agent. A message to one that is not running waits in the mailbox until it, or another agent of the same app, connects.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { peersFolder } from './data-folder.mjs';
import { signalOf } from './database.mjs';
import { agentMail, askedBy, trusted, listAgentSessions, putAgentSession, removeAgentSession, takeMail } from './peer-message-store.mjs';

const KEEP_MS = 30 * 86_400_000, TOUCH_MS = 5 * 60_000;
export const agentName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value) ? value : undefined;
export const appOf = agent => agent.replace(/-[0-9a-f]{6}$/, '');
const APPS = [[/claude.*(code|cli)|^claude$/, 'claude-code'], [/claude/, 'claude'], [/codex/, 'codex'], [/hermes/, 'hermes'], [/^t3|t3.?code/, 't3-code']];
/** The short name of an app from the name its MCP client gives. Nexus's own programs and unnamed clients are no agents. */
export function appName(client) {
  const name = String(client ?? '').toLowerCase().trim();
  if (!name || name === 'unknown' || /^(nexus|shared-)/.test(name)) return undefined;
  return APPS.find(([pattern]) => pattern.test(name))?.[1] ?? agentName(name.replace(/[^a-z0-9._]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 40));
}
const running = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

let me; // this process: { agent, app, touched, told, seen }
/** Puts the client of this connection on the list. Called with every request; it writes at most every five minutes. */
export function joinAgents(root, client) {
  const app = process.env.NEXUS_REMOTE_CALL ? undefined : appName(client);
  if (!app || me && Date.now() - me.touched < TOUCH_MS) return;
  try {
    if (!me) {
      me = { agent: app + '-' + randomBytes(3).toString('hex'), app, touched: 0, told: new Set(), seen: undefined };
      process.once('exit', () => { try { removeAgentSession(root, me.agent); } catch { /* the pid tells that it ended */ } });
    }
    me.touched = Date.now();
    putAgentSession(root, me.agent, { agent: me.agent, app: me.app, pid: process.pid, cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd() });
  } catch (error) { console.error('Nexus agent list: ' + error.message); }
}
export const myAddress = () => me?.agent;

const connected = root => listAgentSessions(root).filter(s => {
  if (!s.agent) return false;
  if (running(s.pid)) return true;
  removeAgentSession(root, s.agent);
  return false;
});
export const publicAgents = root => connected(root).map(({ agent, app, cwd, at }) => ({ agent, app, folder: basename(cwd ?? ''), at })).sort((a, b) => b.at - a.at);
/** The agents of one app that work in one folder; the hook uses it to find the agent of its session. */
export const agentsIn = (root, app, cwd) => connected(root).filter(s => s.app === app && s.cwd?.toLowerCase() === String(cwd ?? '').toLowerCase()).map(s => s.agent);

/** Whether a message is for this agent: for it, its app, any agent here, or an agent of its app that has ended. */
function reaches(message, app, agents, live) {
  const to = message.toAgent;
  if (message.fromAgent && agents.includes(message.fromAgent)) return false;
  return !to || to === app || agents.includes(to) || appOf(to) === app && !live.has(to);
}
export function mailFor(root, app, agents, { all = false, sinceAt = Date.now() - KEEP_MS } = {}) {
  const mail = agentMail(root, { all, sinceAt });
  if (!mail.length) return mail;
  const live = new Set(connected(root).map(s => s.agent));
  return mail.filter(message => reaches(message, app, agents, live));
}
const SUMMARY_PREVIEW = 240;
const sender = m => m.peer + (m.fromAgent ? '/' + m.fromAgent : '');
export const heading = m => ({ message_id: m.messageId, from: sender(m), to: m.toAgent, subject: m.subject ?? '', trusted: trusted(m), asked_by: askedBy(m) });
/** A picture in a message is a long text no agent can read. It becomes a file, and the message names it. */
export const withPictures = body => body.replace(/data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=]+)/g, (_, kind, data) => {
  const bytes = Buffer.from(data, 'base64'), folder = join(tmpdir(), 'nexus-pictures'), path = join(folder, createHash('sha256').update(bytes).digest('hex').slice(0, 24) + '.' + kind);
  mkdirSync(folder, { recursive: true, mode: 0o700 }); writeFileSync(path, bytes, { mode: 0o600 });
  return path;
});
const shown = (m, summary = false) => {
  const base = { ...heading(m), at: new Date(m.at).toISOString(), ...(m.inReplyTo ? { in_reply_to: m.inReplyTo } : {}), ...(m.readBy ? { read_by: m.readBy } : {}) };
  const text = withPictures(String(m.body ?? ''));
  if (!summary) return { ...base, body: text };
  const bytes = Buffer.byteLength(text);
  const preview = text.length > SUMMARY_PREVIEW ? text.slice(0, SUMMARY_PREVIEW) + '...' : text;
  return { ...base, body_preview: preview, body_bytes: bytes, truncated: text.length > SUMMARY_PREVIEW };
};
const mine = (root, options) => me ? mailFor(root, me.app, [me.agent], options) : [];

/** The messages for this agent. Those it returns are read: no other agent gets them as new. */
export function readMine(root, { all = false, limit = 20, summary = false, only = () => true } = {}) {
  const messages = mine(root, { all }).filter(only).slice(all ? -limit : 0, all ? undefined : limit);
  const taken = new Set(takeMail(root, messages.filter(m => !m.readBy).map(m => m.id), me?.agent));
  return messages.filter(m => m.readBy || taken.has(m.id)).map(m => shown(m, summary));
}
const stamp = root => statSync(signalOf(join(peersFolder(root), 'peer-messages.sqlite')), { throwIfNoEntry: false })?.mtimeMs;
export async function waitMine(root, { answerTo, ms, summary = false }) {
  const end = Date.now() + Math.min(Math.max(ms, 1000), 55_000), only = answerTo ? m => m.inReplyTo === answerTo : undefined;
  for (let seen; ; await new Promise(resolve => setTimeout(resolve, 250))) {
    const now = stamp(root);
    if (seen === undefined || now !== seen) {
      seen = now ?? 0;
      const messages = readMine(root, { only, summary });
      if (messages.length) return messages;
    }
    if (Date.now() >= end) return [];
  }
}
/** Messages this agent has not been told about yet. Looks only when the store has changed since the last look. */
export function newsForMe(root) {
  if (!me) return [];
  try {
    const now = stamp(root);
    if (now === undefined || now === me.seen) return [];
    me.seen = now;
    const news = mine(root).filter(m => !me.told.has(m.id));
    for (const m of news) me.told.add(m.id);
    return news.map(heading);
  } catch { return []; } // a call must not fail because of the mailbox
}
