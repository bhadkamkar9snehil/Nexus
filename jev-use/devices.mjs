// The owner's other computers, for the `device` argument of every tool and for list_devices.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { peersFolder } from '../data-folder.mjs';

export const LIST_DEVICES = {
  name: 'list_devices',
  description: 'List the owner\'s other computers that run Nexus, whether each is online, and whether it accepts remote tools. Any Nexus tool runs there when you pass its name as device.',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  annotations: { readOnlyHint: true },
};
const DEVICE = { type: 'string', description: 'Run on this computer of the owner instead of here; names come from list_devices.' };
const LOCAL = { type: 'string', description: 'With device: the file on this computer to send, or the new file to save to. The bytes then do not pass through you.' };
const TRANSFER = 'nexus_transfer_file';

/** Paired computers of the same owner. Read synchronously: this runs while the server starts. A call from another computer never goes on to a third. */
export function ownDevices(root) {
  if (process.env.NEXUS_REMOTE_CALL) return [];
  try { return JSON.parse(readFileSync(join(peersFolder(root), 'peers.json'), 'utf8')).peers.filter(p => p.own && p.enabled && p.outbound).map(p => p.name); }
  catch { return []; }
}
export function withDevice(tool) {
  const { inputSchema } = tool, local = tool.name === TRANSFER ? { local_path: LOCAL } : {};
  return { ...tool, inputSchema: { ...inputSchema, properties: { ...inputSchema.properties, ...local, device: DEVICE } } };
}
const text = (value, isError = false) => ({ isError, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
// Loaded on the first use: most connections only work on this computer.
const network = async () => Object.assign({}, ...await Promise.all([import('../peers.mjs'), import('../peers-auto.mjs'), import('../peer-tools.mjs'), import('../peer-routes.mjs')]));

async function request(root, device, body) {
  const { callPeerTools, tailnet, listPeers, removePeer, discoverAndPair } = await network();
  const result = await callPeerTools(root, device, body);
  if (result.status !== 401) return result;
  // The other side forgot this pairing, so nothing ran. Pairing again needs Tailscale; without it the pairing must be kept.
  const peer = (await listPeers(root)).find(p => p.name === device), net = await tailnet();
  if (!net?.devices.some(d => d.mine && d.online && d.ip === new URL(peer.url).hostname)) return result;
  await removePeer(root, device);
  await discoverAndPair(root);
  return callPeerTools(root, device, body);
}

export async function listDevices(root) {
  const { tailnet, discoverAndPair, toolPeers, toolRoutes, routeOf, selfName } = await network();
  const net = await tailnet();
  if (net) await discoverAndPair(root);
  const inspect = async peer => {
    const online = Boolean(net?.devices.some(d => d.mine && d.online && toolRoutes(peer).some(url => new URL(url).hostname === d.ip)));
    if (!online && !toolRoutes(peer).some(url => routeOf(url) === 'relay')) return { device: peer.name, online, remote_tools: false };
    try {
      const { status, json, route } = await request(root, peer.name, { action: 'list' });
      if (status === 200) return { device: peer.name, online: true, remote_tools: true, route, tool_count: json.tools.length };
      return { device: peer.name, online: true, remote_tools: false, reason: status === 404 ? 'Nexus on that computer is too old for remote tools; update it.' : json?.error ?? 'HTTP ' + status };
    } catch (error) { return { device: peer.name, online, remote_tools: false, reason: error.message }; }
  };
  return text({ status: 'done', this_computer: await selfName(root), devices: await Promise.all((await toolPeers(root)).map(inspect)) });
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const MAX = 262144;
/** Moves one file between this computer and the other. Neither side overwrites a file, and both checksums are compared. */
async function transfer(root, device, { action, path, local_path: local }) {
  if (!isAbsolute(local)) throw new Error('local_path must be an absolute path on this computer');
  const call = args => request(root, device, { action: 'call', name: TRANSFER, arguments: args });
  if (action === 'upload') {
    if ((await stat(local)).size > MAX) throw new Error('Larger than 256 KiB');
    const bytes = await readFile(local);
    return call({ action, path, data: bytes.toString('base64'), size: bytes.length, sha256: sha256(bytes) });
  }
  const answer = await call({ action, path });
  const [summary, file] = answer.json?.content ?? [], blob = file?.resource?.blob;
  if (answer.status !== 200 || answer.json.isError || typeof blob !== 'string') return answer;
  const bytes = Buffer.from(blob, 'base64'), expected = JSON.parse(summary.text);
  if (sha256(bytes) !== expected.sha256) throw new Error('The received bytes do not match the checksum');
  const handle = await open(local, 'wx'); // reserves the name, so an existing file is never replaced
  await handle.close();
  const temporary = `${local}.${randomUUID()}.part`;
  try { await writeFile(temporary, bytes); await rename(temporary, local); }
  catch (error) { await Promise.all([temporary, local].map(file => rm(file, { force: true }))); throw error; }
  return { status: 200, json: text({ ...expected, saved_to: local }) };
}

/** Runs a tool on another computer. Undefined when `device` names this one. */
export async function callDevice(root, requested, name, args) {
  const device = String(requested).toLowerCase(), { selfName, listPeers } = await network();
  if (device === await selfName(root) || device === hostname().toLowerCase()) return undefined;
  if (!(await listPeers(root)).some(p => p.name === device && p.paired)) await listDevices(root);
  try {
    const { status, json } = name === TRANSFER && args.local_path !== undefined ? await transfer(root, device, args) : await request(root, device, { action: 'call', name, arguments: args });
    return status === 200 ? json : text(`${device}: ${json?.error ?? 'HTTP ' + status}`, true);
  } catch (error) { return text(error.message, true); }
}
