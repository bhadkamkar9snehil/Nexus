// Runs this computer's Nexus tools for another of the owner's own computers (POST /peer/tools).
// Access needs all three: the pairing token, a Tailscale address of the same account, and the "Remote tools" switch for that
// computer (on for the owner's own computers unless turned off). LAN and relay requests are refused: plain HTTP must not carry remote control.
import { join } from 'node:path';
import { tailnet } from '../peers-auto.mjs';
import { toolsPeer } from '../peers.mjs';

const IDLE_MS = 10 * 60_000, CALL_MS = 150_000, OWNER_MS = 30_000;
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
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, 'start.mjs')], env: process.env, stderr: 'ignore' }));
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

/** Handles POST /peer/tools: {action:'list'} or {action:'call', name, arguments}. */
export async function handleRemoteTools(root, remoteIp, authorization, body, run) {
  const { status, peer } = await toolsPeer(root, authorization);
  if (status === 401) return { status, json: { error: 'Not paired with this computer' } };
  if (!await ownDevice(remoteIp, run)) return { status: 403, json: { error: 'Remote tools work only between your own computers over Tailscale' } };
  if (status !== 200) return { status, json: { error: `Remote tools are off for ${peer.name}. Turn them on there in Nexus > Devices.` } };
  const { action, name, arguments: args = {} } = body ?? {};
  if (action !== 'list' && (action !== 'call' || typeof name !== 'string' || typeof args !== 'object' || !args)) return { status: 400, json: { error: 'action list or call required' } };
  try {
    return { status: 200, json: await withSession(peer.name, client => action === 'list' ? client.listTools() : client.callTool({ name, arguments: args }, { timeout: CALL_MS })) };
  } catch (error) {
    return { status: 502, json: { error: String(error?.message ?? error).slice(0, 500) } };
  }
}
