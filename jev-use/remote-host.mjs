// Runs this computer's Nexus tools for another of the owner's own computers (POST /peer/tools).
// Access needs the pairing token, a computer Tailscale has confirmed as the owner's own, and the "Remote tools" switch for it (on for
// those computers unless turned off). The request itself must come from a Tailscale address of the same account, or sealed through the
// internet relay. LAN requests are refused: plain HTTP must not carry remote control.
import { join } from 'node:path';
import { tailnet } from '../peers-auto.mjs';
import { wakeOutbound } from '../peer-message-store.mjs';
import { toolsPeer } from '../peers.mjs';
import { relayAddress } from '../relay-client.mjs';

const IDLE_MS = 10 * 60_000, CALL_MS = 150_000, OWNER_MS = 30_000, HOLD_MS = 25_000, KEEP_MS = 5 * 60_000;
/** Stands in for the sender's address when a request came sealed through the internet relay. */
export const VIA_RELAY = 'relay';
// One MCP connection per calling computer, so Activity shows who made each call. Terminal sessions outlive it.
const sessions = new Map();
let owners = { at: 0, ips: new Set() };

export async function ownDevice(ip, run) {
  if (Date.now() - owners.at > OWNER_MS || !owners.ips.has(ip)) {
    const net = await tailnet(run);
    owners = { at: Date.now(), ips: new Set((net?.devices ?? []).filter(d => d.mine).map(d => d.ip)) };
  }
  return owners.ips.has(ip);
}

function connect(name) {
  const existing = sessions.get(name);
  if (existing) return existing;
  const session = { active: 0, timer: undefined };
  const drop = () => { clearTimeout(session.timer); if (sessions.get(name) === session) sessions.delete(name); };
  session.close = async () => { drop(); await (await session.client.catch(() => null))?.close(); };
  session.client = (async () => {
    // Loaded on the first remote call: the monitor runs all day and most never receive one.
    const [{ Client }, { StdioClientTransport }] = await Promise.all([import('@modelcontextprotocol/client'), import('@modelcontextprotocol/client/stdio')]);
    const client = new Client({ name: 'nexus-remote:' + name, version: '1.0.0' });
    client.onclose = drop;
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, 'start.mjs')], env: { ...process.env, NEXUS_REMOTE_CALL: '1' }, stderr: 'ignore' }));
    return client;
  })();
  session.client.catch(drop);
  sessions.set(name, session);
  return session;
}

async function withSession(name, action) {
  const session = connect(name);
  session.active++;
  clearTimeout(session.timer);
  try { return await action(await session.client); }
  finally {
    if (--session.active === 0) { session.timer = setTimeout(() => void session.close(), IDLE_MS); session.timer.unref(); }
  }
}

export async function closeRemoteSessions() { await Promise.all([...sessions.values()].map(s => s.close())); }

// Calls by sender and id. A sender that lost the answer, or waits for a long call, asks again with the same id: the tool never runs twice.
const calls = new Map();
const LOST = { status: 410, json: { error: 'Nexus restarted there during this call. Check whether it ran before repeating it.' } };

const SKILL_METHODS = ['skills/list', 'resources/read'];
async function skills(client, method, params) {
  const { z } = await import('zod');
  return client.request({ method, params }, z.looseObject({}), { timeout: CALL_MS });
}
async function run(peerName, { action, name, arguments: args = {}, method, params = {} }) {
  const act = client => action === 'list' ? client.listTools() : action === 'skills' ? skills(client, method, params) : client.callTool({ name, arguments: args }, { timeout: CALL_MS });
  try {
    return { status: 200, json: await withSession(peerName, act) };
  } catch (error) {
    return { status: 502, json: { error: String(error?.message ?? error).slice(0, 500) } };
  }
}

/** Starts a call or joins the one with this id. Answers 202 when it is still running after hold_ms. */
async function once(peerName, body) {
  if (!/^[0-9a-f]{32}$/.test(body.id ?? '')) return run(peerName, body); // Nexus before 1.44
  const key = peerName + ':' + body.id;
  if (!calls.has(key)) {
    if (body.started) return LOST;
    const call = run(peerName, body);
    calls.set(key, call);
    void call.then(() => setTimeout(() => calls.delete(key), KEEP_MS).unref());
  }
  const hold = Number.isInteger(body.hold_ms) ? Math.min(Math.max(body.hold_ms, 0), HOLD_MS) : HOLD_MS;
  let timer;
  const waiting = new Promise(resolve => { timer = setTimeout(resolve, hold, { status: 202, json: { pending: true } }); });
  try { return await Promise.race([calls.get(key), waiting]); } finally { clearTimeout(timer); }
}
const isObject = value => typeof value === 'object' && Boolean(value);
const validSkills = ({ method, params = {} }) => SKILL_METHODS.includes(method) && isObject(params) && (method === 'skills/list' || String(params.uri).startsWith('skill://'));
const validRequest = ({ action, name, arguments: args = {}, ...rest } = {}) => action === 'list' || action === 'awake' || (action === 'call' && typeof name === 'string' && isObject(args)) || (action === 'skills' && validSkills(rest));

/** Handles POST /peer/tools: {action:'awake'}, {action:'list'}, {action:'skills', method, params} or {action:'call', name, arguments}, with id, hold_ms and started from newer senders. */
export async function handleRemoteTools(root, remoteIp, authorization, body, tailscale) {
  const { status, peer } = await toolsPeer(root, authorization);
  if (status === 401) return { status, json: { error: 'Not paired with this computer' } };
  if (remoteIp !== VIA_RELAY && !await ownDevice(remoteIp, tailscale)) return { status: 403, json: { error: 'Remote tools work only between your own computers, over Tailscale or the internet relay' } };
  if (status !== 200) return { status, json: { error: `Remote tools are off for ${peer.name}. Turn them on there in Nexus > Devices.` } };
  if (!validRequest(body ?? {})) return { status: 400, json: { error: 'action list or call required' } };
  // It can be reached again, so what waits here for it goes out now instead of at the next retry.
  wakeOutbound(root, peer.name);
  if (body.action === 'awake') return { status: 200, json: { status: 'done' } };
  const result = await once(peer.name, body);
  // The sender keeps this address, so it can still reach this computer when Tailscale is down.
  return body.action === 'list' && result.status === 200 ? { ...result, json: { ...result.json, relay: await relayAddress(root) } } : result;
}
