// The owner's other computers, for the `device` argument of every tool and for list_devices.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { peersFolder } from '../data-folder.mjs';
import { oldName } from '../tool-names.mjs';

export const LIST_DEVICES = {
  name: 'list_devices',
  description: 'See the owner\'s other computers (Windows and Mac) and which are online. Every tool here also runs there: pass the computer\'s name as device.',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  annotations: { readOnlyHint: true },
};
const DEVICE = { type: 'string', description: 'Run on this computer of the owner instead of here; names come from list_devices.' };
const LOCAL = { type: 'string', description: 'With device: the file on this computer to send, or the new file to save to. The bytes then do not pass through you.' };
const TRANSFER = 'transfer_file';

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

const unknownTool = ({ status, json }) => status === 200 ? json?.isError === true && /\bUnknown tool\b/.test(json.content?.[0]?.text ?? '') && json.content[0].text.length < 400 : status === 502 && /\bUnknown tool\b/.test(json?.error ?? '');
async function request(root, device, body) {
  const { callPeerTools, tailnet, listPeers, removePeer, discoverAndPair } = await network();
  let result = await callPeerTools(root, device, body);
  // A Nexus from before the new names did not run anything: it knows this tool by its old one.
  const before = oldName(body.name);
  if (before && unknownTool(result)) result = await callPeerTools(root, device, body = { ...body, name: before });
  if (result.status !== 401) return result;
  // The other side forgot this pairing, so nothing ran. Pairing again needs Tailscale; without it the pairing must be kept.
  const peer = (await listPeers(root)).find(p => p.name === device), net = await tailnet();
  if (!net?.devices.some(d => d.mine && d.online && d.ip === new URL(peer.url).hostname)) return result;
  await removePeer(root, device);
  await discoverAndPair(root);
  return callPeerTools(root, device, body);
}

const LIST_PROBE_MS = 4000;
async function inspectDevice(root, peer, callPeerTools, signal) {
  try {
    const { status, json, route } = await callPeerTools(root, peer.name, { action: 'list' }, undefined, undefined, { signal });
    if (status === 200 && Array.isArray(json.tools)) return { online: true, remote_tools: true, route, tool_count: json.tools.length };
    return { online: true, remote_tools: false, reason: status === 404 ? 'Nexus on that computer is too old for remote tools; update it.' : json?.error ?? (status === 200 ? 'Invalid tools list' : 'HTTP ' + status) };
  } catch (error) {
    return { online: false, remote_tools: false, reason: signal.aborted ? 'Nexus did not answer within 4 seconds.' : error.message };
  }
}

export async function listDevices(root) {
  const { tailnet, recentTailscale, toolPeers, toolRoutes, selfName, callPeerTools } = await network();
  const signal = AbortSignal.timeout(LIST_PROBE_MS);
  const presence = new Promise(resolve => {
    const expired = () => resolve(null);
    signal.addEventListener('abort', expired, { once: true });
    tailnet(recentTailscale).then(resolve, expired).finally(() => signal.removeEventListener('abort', expired));
  });
  const devices = await Promise.all((await toolPeers(root)).map(async peer => {
    const routes = toolRoutes(peer);
    const [net, result] = await Promise.all([presence, inspectDevice(root, peer, callPeerTools, signal)]);
    const tailscale_online = net ? net.devices.some(d => d.mine && d.online && routes.some(url => new URL(url).hostname === d.ip)) : null;
    return { device: peer.name, tailscale_online, ...result };
  }));
  return text({ status: 'done', this_computer: await selfName(root), devices });
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const PART = 512 * 1024;
/** Moves one file of any size between this computer and the other, in parts. Neither side overwrites a file, and every part is checked. */
async function transfer(root, device, args) {
  if (!isAbsolute(args.local_path)) throw new Error('local_path must be an absolute path on this computer');
  const ask = async rest => {
    const answer = await request(root, device, { action: 'call', name: TRANSFER, arguments: { action: args.action, path: args.path, ...rest } });
    const [summary, file] = answer.json?.content ?? [];
    if (answer.status !== 200) throw new Error(`${device}: ${answer.json?.error ?? 'HTTP ' + answer.status}`);
    if (answer.json.isError) throw new Error(`${device}: ${summary?.text ?? 'The transfer failed'}`);
    return { ...JSON.parse(summary.text), blob: file?.resource?.blob };
  };
  const { bytes, digest } = await (args.action === 'upload' ? send : receive)(ask, args.local_path);
  return { status: 200, json: text({ status: 'done', action: args.action, path: args.path, local_path: args.local_path, bytes, sha256: digest }) };
}
async function send(ask, local) {
  const hash = createHash('sha256'), file = await open(local, 'r');
  try {
    const total = (await file.stat()).size, buffer = Buffer.alloc(PART);
    let offset = 0;
    do {
      const { bytesRead } = await file.read(buffer, 0, Math.min(PART, total - offset), offset), part = buffer.subarray(0, bytesRead);
      if (!bytesRead && offset < total) throw new Error('The file became shorter while it was sent');
      hash.update(part);
      await ask({ offset, total, data: part.toString('base64'), sha256: sha256(part) });
      offset += bytesRead;
    } while (offset < total);
    return { bytes: total, digest: hash.digest('hex') };
  } finally { await file.close(); }
}
async function receive(ask, local) {
  const reserved = await open(local, 'wx'); // reserves the name, so an existing file is never replaced
  await reserved.close();
  const temporary = `${local}.${randomUUID()}.part`, hash = createHash('sha256'), file = await open(temporary, 'wx');
  try {
    let offset = 0, first;
    do {
      const part = await ask({ offset }), bytes = Buffer.from(part.blob ?? '', 'base64');
      first ??= part;
      if (sha256(bytes) !== part.sha256) throw new Error('The received bytes do not match the checksum');
      if (part.total !== first.total || part.modified !== first.modified || (!bytes.length && offset < part.total)) throw new Error('The file changed while it was read');
      hash.update(bytes);
      await file.writeFile(bytes);
      offset += bytes.length;
    } while (offset < first.total);
    await file.close();
    await rename(temporary, local);
    return { bytes: offset, digest: hash.digest('hex') };
  } catch (error) {
    await file.close().catch(() => {});
    await Promise.all([temporary, local].map(path => rm(path, { force: true })));
    throw error;
  }
}

/** Asks another computer for its skills (skills/list, resources/read). A Nexus there that does not know this yet has none to offer. */
export async function deviceSkills(root, device, method, params) {
  const { status, json } = await request(root, device, { action: 'skills', method, params });
  if (status !== 200) throw new Error(`${device}: ${status === 400 ? 'update Nexus there to use its skills' : json?.error ?? 'HTTP ' + status}`);
  return json;
}

/** Runs a tool on another computer. Undefined when `device` names this one. */
export async function callDevice(root, requested, name, args) {
  const device = String(requested).toLowerCase(), { selfName, listPeers } = await network();
  if (device === await selfName(root) || device === hostname().toLowerCase()) return undefined;
  // Never run it here instead: the caller means another computer.
  if (process.env.NEXUS_REMOTE_CALL) return text(`This call already came from another computer, and Nexus does not pass it on to ${device}. Call ${device} directly.`, true);
  if (!(await listPeers(root)).some(p => p.name === device && p.paired)) await listDevices(root);
  try {
    const { status, json } = name === TRANSFER && args.local_path !== undefined ? await transfer(root, device, args) : await request(root, device, { action: 'call', name, arguments: args });
    return status === 200 ? json : text(`${device}: ${json?.error ?? 'HTTP ' + status}`, true);
  } catch (error) { return text(error.message, true); }
}
