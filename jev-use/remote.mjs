// MCP server for using Nexus on the owner's other computers from this one (macOS or Windows).
// It offers their tools unchanged plus a `device` argument, and list_devices. Nothing runs on this computer.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
if (process.platform === 'darwin') process.env.NEXUS_PEERS_DIR ??= join(homedir(), 'Library', 'Application Support', 'Nexus');
const folder = process.env.NEXUS_PEERS_DIR || join(root, 'secrets');
process.umask(0o077); // pairing tokens are written here
const { listPeers, removePeer, toolPeers } = await import('../peers.mjs');
const { callPeerTools, toolRoutes } = await import('../peer-tools.mjs');
const { routeOf } = await import('../peer-routes.mjs');
const { discoverAndPair, tailnet } = await import('../peers-auto.mjs');

const catalogFile = join(folder, 'remote-catalog.json');
const LIST = {
  name: 'list_devices',
  description: 'List the owner\'s computers that run Nexus, whether each is online, and whether it accepts remote tools. Call it when a device is missing, offline or refused.',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  annotations: { readOnlyHint: true },
};
let devices = [];
let catalog = await readFile(catalogFile, 'utf8').then(JSON.parse).catch(() => []);
let refreshing;

/** Whether Tailscale shows this computer as online now. */
async function reachable(device) {
  const peer = (await listPeers(root)).find(p => p.name === device), net = await tailnet();
  return Boolean(peer && net?.devices.some(d => d.mine && d.online && d.ip === new URL(peer.url).hostname));
}

async function request(device, body) {
  let result = await callPeerTools(root, device, body);
  // Pairing again needs Tailscale; without it the pairing must be kept.
  if (result.status === 401 && await reachable(device)) { // The other side forgot this pairing. Nothing ran, so pair again and repeat once.
    await removePeer(root, device);
    await discoverAndPair(root);
    result = await callPeerTools(root, device, body);
  }
  return result;
}

async function inspect(peer, onTailscale) {
  const base = { device: peer.name, online: onTailscale };
  if (!onTailscale && !toolRoutes(peer).some(url => routeOf(url) === 'relay')) return { ...base, remote_tools: false };
  try {
    const { status, json, route } = await request(peer.name, { action: 'list' });
    base.online = true;
    if (status === 200) return { ...base, remote_tools: true, route, tools: json.tools };
    return { ...base, remote_tools: false, reason: status === 404 ? 'Nexus on that computer is too old for remote tools; update it.' : json?.error ?? 'HTTP ' + status };
  } catch (error) { return { ...base, remote_tools: false, reason: error.message }; }
}

async function scan() {
  const net = await tailnet();
  if (net) await discoverAndPair(root);
  const online = new Map((net?.devices ?? []).filter(d => d.mine).map(d => [d.ip, d.online]));
  const peers = await toolPeers(root);
  if (!net && !peers.length) throw new Error('Tailscale is not running on this computer. It is needed once, to pair your computers.');
  devices = await Promise.all(peers.map(p => inspect(p, online.get(new URL(p.url).hostname) === true)));
  const tools = new Map(devices.flatMap(d => d.tools ?? []).map(t => [t.name, t]));
  if (tools.size) {
    catalog = [...tools.values()];
    await mkdir(folder, { recursive: true });
    await writeFile(catalogFile, JSON.stringify(catalog));
  }
}
const refresh = () => refreshing ??= scan().finally(() => { refreshing = undefined; });

const withDevice = tool => ({ ...tool, inputSchema: { ...tool.inputSchema, properties: { device: { type: 'string', description: 'Computer to run this on, from list_devices. Optional when only one accepts remote tools.' }, ...tool.inputSchema.properties } } });
const text = (value, isError = false) => ({ isError, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

async function pick(requested) {
  const name = requested && String(requested).toLowerCase();
  // A computer that was asleep or unreachable during the last look is paired now, without the agent having to ask.
  if (name ? !(await listPeers(root)).some(p => p.name === name && p.paired) : !devices.some(d => d.remote_tools)) await refresh();
  if (name) return name;
  const ready = devices.filter(d => d.remote_tools).map(d => d.device);
  if (ready.length === 1) return ready[0];
  throw new Error(ready.length ? 'Set device to one of: ' + ready.join(', ') : 'No computer accepts remote tools now. Call list_devices for the reason.');
}

function createServer() {
  const mcp = new McpServer({ name: 'nexus-remote', version: '1.0.0' }, {
    capabilities: { tools: { listChanged: true } },
    instructions: 'Nexus tools on the owner\'s other computers. Every tool runs on the computer named in device, never on this one, so paths and commands are for that computer (Windows, PowerShell 5.1). Scripts: nexus_run_script. If something is still running, wait with read_process_output and until_exit=true.',
  });
  const { server } = mcp;
  server.setRequestHandler('tools/list', async () => {
    if (!catalog.length) await refresh().catch(() => {});
    return { tools: [LIST, ...catalog.map(withDevice)] };
  });
  server.setRequestHandler('tools/call', async ({ params }) => {
    try {
      if (params.name === LIST.name) {
        const before = JSON.stringify(catalog);
        await refresh();
        if (JSON.stringify(catalog) !== before) await server.sendToolListChanged();
        return text({ status: 'done', devices: devices.map(({ tools, ...d }) => ({ ...d, tool_count: tools?.length })) });
      }
      const { device, ...args } = params.arguments ?? {};
      const target = await pick(device);
      const { status, json } = await request(target, { action: 'call', name: params.name, arguments: args });
      return status === 200 ? json : text(`${target}: ${json?.error ?? 'HTTP ' + status}`, true);
    } catch (error) { return text(error.message, true); }
  });
  return mcp;
}
serveStdio(createServer);
