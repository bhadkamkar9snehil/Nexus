// Zero-touch pairing between the owner's own computers, plus one-time pairing codes for everyone else.
// Own devices: Tailscale already authenticates every packet on the tailnet and knows which account owns each device, so a
// computer that contacts /peer/hello from a tailnet address owned by the same account is trusted and paired in one exchange.
// Others (teammates, non-Tailscale LAN): one device shows a short-lived one-time code, the other enters it (AnyDesk style).
import {peersFolder} from './data-folder.mjs';
import {periodic} from './coordination-lock.mjs';
import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { addPeer, listPeers, removePeer, selfName, setPeer, updateRoutes } from './peers.mjs';
import { cleanAddresses } from './peer-routes.mjs';
import {outboundWaiting,wakeOutbound} from './peer-message-store.mjs';
import { isRelayAddress, peerFetch, relayAddress, setupRelay } from './relay-client.mjs';

export const PEER_PORT = Number(process.env.NEXUS_WEBHOOK_PORT || 8770);
const folder = (root) => peersFolder(root);
const codesFile = (root) => join(folder(root), 'pairing-codes.json');
const CODE_TTL_MS = 10 * 60_000;

// ---- Tailscale ---------------------------------------------------------------------------------------------------
const tailscaleExe = () => process.env.NEXUS_TAILSCALE || (process.platform === 'win32' ? 'C:\\Program Files\\Tailscale\\tailscale.exe' : '/usr/local/bin/tailscale');
// Macs are often called "Pat’s MacBook Air"; Tailscale's DNS label is the same name in peer-name characters.
const deviceName = (n) => /^[\w.-]{1,40}$/.test(n.HostName) ? n.HostName.toLowerCase() : String(n.DNSName).split('.')[0].slice(0, 40);
/** Runs `tailscale status --json`; resolves null when Tailscale is missing or stopped. */
export function runTailscale(args = ['status', '--json']) {
  return new Promise((resolve) => {
    execFile(tailscaleExe(), args, { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      let status = null;
      if (!error) try { status = JSON.parse(stdout); } catch { /* unreadable: treated as unavailable */ }
      if (args[0] === 'status') recent = { at: Date.now(), status };
      resolve(status);
    });
  });
}
let recent = { at: 0, status: null };
let pending;
/** Latest status for display polling only: each run starts a process, and peer discovery refreshes it every 30 seconds. Trust decisions use runTailscale. */
export async function recentTailscale(maxAgeMs = 35_000) {
  if (Date.now() - recent.at < maxAgeMs) return recent.status;
  return pending ??= runTailscale().finally(() => { pending = undefined; });
}

/** Online devices of this tailnet, flagged with whether the same account owns them. */
export async function tailnet(run = runTailscale) {
  const status = await run();
  if (!status?.Self) return null;
  const devices = (nodes) => nodes.map(n => ({ name: deviceName(n), ip: (n.TailscaleIPs ?? []).find(i => i.includes('.')), online: Boolean(n.Online), os: n.OS, mine: n.UserID === status.Self.UserID }));
  return { self: devices([status.Self])[0], devices: devices(Object.values(status.Peer ?? {})).filter(d => d.ip) };
}

// ---- Addresses of this computer ------------------------------------------------------------------------------------
export async function localAddresses(run = runTailscale) {
  // A Mac answers other computers on its Tailscale address only (webhook.mjs), so it offers no other one.
  const lan = process.platform === 'darwin' ? [] : Object.values(networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  const ts = (await tailnet(run))?.self.ip;
  return [...new Set([...(ts ? [ts] : []), ...lan])].map(ip => `http://${ip}:${PEER_PORT}`);
}

// ---- Own-device pairing -------------------------------------------------------------------------------------------------
/** Handles POST /peer/hello from `remoteIp`. Trusts it only when the tailnet says the same account owns that address. */
export async function handleHello(root, remoteIp, body, run = runTailscale) {
  const net = await tailnet(run);
  if (!net) return { status: 403, json: { error: 'Tailscale is not running here' } };
  const caller = net.devices.find(d => d.ip === remoteIp);
  if (!caller?.mine) return { status: 403, json: { error: 'Not a device of this Tailscale account; use a pairing code' } };
  if (typeof body?.token !== 'string' || body.token.length < 16 || !/^[\w.-]{1,40}$/.test(body?.name ?? '')) return { status: 400, json: { error: 'name and token required' } };
  const mine = await addPeer(root, { name: caller.name, url: `http://${remoteIp}:${PEER_PORT}`, outbound: body.token, own: true });
  return { status: 200, json: { name: await selfName(root), token: mine.inbound } };
}

/** Pairs with every online device of the same Tailscale account that runs Nexus and is not paired yet. */
export async function discoverAndPair(root, { run = runTailscale, fetcher = fetch, log = () => {}, onOnline=()=>{} } = {}) {
  const net = await tailnet(run);
  if (!net) return [];
  const paired = [];
  const known = await listPeers(root);
  // Nexus runs on Windows and macOS; phones, Linux boxes and sleeping computers are skipped.
  for (const device of net.devices.filter(d => d.mine && d.online && d.ip && ['windows', 'macOS'].includes(d.os))) {
    const url = `http://${device.ip}:${PEER_PORT}`;
    const existing = known.find(p => p.url === url && p.paired);
    if (existing) {
      // Paired by hand earlier: Tailscale now vouches that it is the owner's own computer.
      if (!existing.own) await addPeer(root, { name: existing.name, url, own: true });
      onOnline(existing.name);continue;
    }
    // Our side first (pending), so the token we hand over is the one the peer must present.
    const pending = await addPeer(root, { name: device.name, url, own: true });
    try {
      const reply = await fetcher(url + '/peer/hello', { method: 'POST', signal: AbortSignal.timeout(3000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: await selfName(root), token: pending.inbound }) });
      if (!reply.ok) throw new Error('HTTP ' + reply.status);
      const answer = await reply.json();
      await setPeer(root, device.name, { outbound: answer.token });
      paired.push(device.name);onOnline(device.name); log(`Paired with ${device.name} automatically.`);
    } catch (error) {
      // Not running Nexus (or unreachable): forget the half-made entry so the list stays clean.
      if (!known.some(p => p.name === device.name)) await removePeer(root, device.name);
    }
  }
  return paired;
}

const interfaces = () => Object.entries(networkInterfaces()).flatMap(([name, list]) => list.filter(i => !i.internal && !/^fe80/.test(i.address)).map(i => name + i.address)).sort().join();
const QUIET_MS = 5 * 60_000;
/** Background loop for the monitor host. Every look starts the Tailscale program, so while the network stays the same, every own computer
 * is paired and no message waits for one to come back, it looks only every five minutes. */
export function startPeerDiscovery(root, { intervalMs = 30_000, log = () => {} } = {}) {
  let online=new Set(),network,lookedAt=0;
  return periodic(async()=>{
    const now=interfaces();
    if(now===network&&online.size&&Date.now()-lookedAt<QUIET_MS&&!outboundWaiting(root))return;
    network=now;lookedAt=Date.now();
    const next=new Set();await discoverAndPair(root,{log,onOnline:name=>{next.add(name);if(!online.has(name))wakeOutbound(root,name);}});online=next;},intervalMs,e=>log('Peer discovery: '+e.message),4000);
}

// ---- One-time pairing codes (teammates, devices outside the tailnet) --------------------------------------------------
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Creates a single-use code valid for ten minutes. It carries this computer's name and addresses, so entering it is enough. */
export async function createPairingCode(root, run = runTailscale, autoReply) {
  const addresses = [...await localAddresses(run), ...[await relayAddress(root)].filter(Boolean)];
  if (!addresses.length) throw new Error('This computer has no address to pair with. Start Tailscale and try again.');
  const secret = randomBytes(9).toString('base64url');
  const codes = (await readCodes(root)).filter(c => c.expires > Date.now());
  codes.push({ secret, expires: Date.now() + CODE_TTL_MS, autoReply });
  await mkdir(folder(root), { recursive: true });
  await writeFile(codesFile(root), JSON.stringify(codes));
  return { code: 'nexus-' + b64({ n: await selfName(root), a: addresses, s: secret }), expiresInMinutes: CODE_TTL_MS / 60000 };
}
async function readCodes(root) { try { return JSON.parse(await readFile(codesFile(root), 'utf8')); } catch { return []; } }

/** Handles POST /peer/pair: redeems a code once, then pairs. */
export async function handlePair(root, remoteIp, body) {
  const codes = await readCodes(root);
  const given = Buffer.from(String(body?.secret ?? ''));
  const hit = codes.find(c => c.expires > Date.now() && Buffer.from(c.secret).length === given.length && timingSafeEqual(Buffer.from(c.secret), given));
  if (!hit) return { status: 403, json: { error: 'Invalid or expired code' } };
  if (typeof body.token !== 'string' || body.token.length < 16 || !/^[\w.-]{1,40}$/.test(body?.name ?? '')) return { status: 400, json: { error: 'name and token required' } };
  await writeFile(codesFile(root), JSON.stringify(codes.filter(c => c !== hit))); // single use
  const mine = await addPeer(root, { name: body.name, url: isRelayAddress(body.url) ? body.url : `http://${remoteIp}:${PEER_PORT}`, outbound: body.token, autoReply: hit.autoReply });
  await updateRoutes(root, body.name, { addresses: body.addresses });
  const addresses = [...await localAddresses(), ...[await relayAddress(root)].filter(Boolean)];
  return { status: 200, json: { name: await selfName(root), token: mine.inbound, addresses } };
}

/** Enters a code shown on the other computer: tries each address it listed until one answers. */
export async function pairWithCode(root, code, { fetcher = fetch, autoReply } = {}) {
  let info;
  try { info = JSON.parse(Buffer.from(String(code).trim().replace(/^nexus-/, ''), 'base64url').toString('utf8')); } catch { throw new Error('That is not a Nexus pairing code'); }
  if (!/^[\w.-]{1,40}$/.test(info?.n ?? '') || !Array.isArray(info.a) || typeof info.s !== 'string') throw new Error('That is not a Nexus pairing code');
  let lastError = 'No address answered';
  const offered = info.a.map(String).find(isRelayAddress);
  // No manual step: join the relay the code names (its origin only; this computer makes its own mailbox and key).
  if (offered?.startsWith('https://') && !await relayAddress(root)) await setupRelay(root, new URL(offered).origin);
  const mine = await relayAddress(root);
  const own = [...await localAddresses(), ...[mine].filter(Boolean)];
  const addresses = offered ? info.a.map(String).filter(isRelayAddress) : info.a.map(String);
  const pending = await addPeer(root, { name: info.n, url: addresses[0] });
  for (const url of addresses) {
    // Through the relay the other side cannot see where we are, so we tell it our own relay address.
    if (isRelayAddress(url) && !mine) { lastError = 'This computer has no internet relay set up (relay-client.mjs setup)'; continue; }
    try {
      const reply = await peerFetch(url + '/peer/pair', { method: 'POST', signal: AbortSignal.timeout(isRelayAddress(url) ? 12000 : 4000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: await selfName(root), secret: info.s, token: pending.inbound, addresses: own, ...(isRelayAddress(url) ? { url: mine } : {}) }) }, fetcher);
      if (reply.status === 403) { lastError = 'The code was refused (expired or already used)'; break; }
      if (!reply.ok) { lastError = 'HTTP ' + reply.status; continue; }
      const answer = await reply.json();
      await addPeer(root, { name: info.n, url, outbound: answer.token, autoReply });
      await updateRoutes(root, info.n, { addresses: cleanAddresses(answer.addresses).length ? answer.addresses : info.a });
      return { name: info.n, url };
    } catch (error) { lastError = `${url}: ${error.message}`; }
  }
  await removePeer(root, info.n);
  throw new Error(lastError);
}
