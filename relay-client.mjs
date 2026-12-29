// Reaching peers over the internet through the Nexus relay (relay/worker.mjs). Each computer keeps one outbound WebSocket,
// so no inbound port, VPN or per-user Cloudflare account is needed. Everything is sealed with AES-256-GCM; the key is part
// of the peer address (shared inside the pairing code) and is never sent to the relay.
//   node relay-client.mjs setup https://nexus-relay.<subdomain>.workers.dev
import {peersFolder} from './data-folder.mjs';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const folder = (root) => peersFolder(root);
const ADDRESS = /^(https?:\/\/[^\s#]+?\/box\/[0-9a-f]{64})\/k\/([\w-]{43})$/;
const MESSAGE = '/peer/message';
const TOOLS = '/peer/tools';
const PATHS = new Set([MESSAGE, '/peer/pair','/peer/agents', TOOLS]);
const FRESH_MS = 5 * 60_000;
/** The longest the relay keeps a message for a computer that is off; the sender's outbox gives up after the same time. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const STARTED = Date.now();
/** Tells this process's own receiver that a tools request came sealed through the relay. New in every process, never sent out. */
export const relayProof = randomBytes(32).toString('hex');

export const isRelayAddress = (url) => ADDRESS.test(url ?? '');
export const maskAddress = (url) => String(url).replace(/\/k\/[\w-]{43}$/, '/k/hidden');

export async function loadRelay(root) {
  try { return JSON.parse(await readFile(join(folder(root), 'relay.json'), 'utf8')); } catch { return null; }
}

export async function setupRelay(root, url) {
  if (!/^https:\/\/[^\s/]+\/?$/.test(url ?? '')) throw new Error('Relay url must be https://host');
  const existing = await loadRelay(root);
  const config = { url: url.replace(/\/$/, ''), secret: existing?.secret ?? randomBytes(32).toString('base64url'), key: existing?.key ?? randomBytes(32).toString('base64url') };
  await mkdir(folder(root), { recursive: true });
  await writeFile(join(folder(root), 'relay.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
  return config;
}

const boxOf = (config) => `${config.url}/box/${createHash('sha256').update(config.secret).digest('hex')}`;
/** The address other computers use to reach this one, or null when no relay is configured. */
export async function relayAddress(root) {
  const config = await loadRelay(root);
  return config ? `${boxOf(config)}/k/${config.key}` : null;
}

export function seal(key, label, value, compress = false) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), iv);
  cipher.setAAD(Buffer.from(label));
  const body = Buffer.concat([cipher.update(compress ? gzipSync(JSON.stringify(value)) : JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function open(key, label, text) {
  const raw = Buffer.from(text, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(label));
  decipher.setAuthTag(raw.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return JSON.parse((plain[0] === 0x1f ? gunzipSync(plain, { maxOutputLength: 64 * 1024 * 1024 }) : plain).toString('utf8')); // JSON never starts with 0x1f
}

/** fetch() for peer URLs: relay addresses are sealed and sent through the relay; anything else goes straight out. */
export async function peerFetch(url, init, fetcher = fetch) {
  const path = [...PATHS].find(p => url.endsWith(p));
  const match = path && ADDRESS.exec(url.slice(0, -path.length));
  if (!match) return fetcher(url, init);
  const [, box, key] = match;
  const nonce = randomBytes(16).toString('hex');
  const sealed = seal(key, 'request', { path, nonce, at: Date.now(), authorization: init.headers?.Authorization, body: init.body }, path === TOOLS);
  const response = await fetcher(box, { method: 'POST', signal: init.signal, headers: { 'Content-Type': 'text/plain' }, body: sealed });
  if (!response.ok) return response;
  const reply = open(key, 'response:' + nonce, await response.text());
  return new Response(reply.body || null, { status: reply.status });
}

// Kept messages: the relay holds a sealed message until its receiver connects. The ticket names it at the relay and the
// nonce ties the answer to it; both come from the key and the message id, so a sender needs to store nothing more.
const derived = (key, label, messageId) => createHash('sha256').update(`nexus-kept-${label}|${key}|${messageId}`).digest('hex');
/** `url` is a relay address. Returns the address of one kept message, its key and the nonce of its answer. */
function keptPlace(url, messageId) {
  const [, box, key] = ADDRESS.exec(url);
  return { url: `${box}/keep/${derived(key, 'ticket', messageId)}`, key, nonce: derived(key, 'nonce', messageId).slice(0, 32) };
}

/** Leaves a message at the relay. 'kept', 'full', or 'unavailable' (an older relay, or a receiver that cannot take kept messages). */
export async function keepAtRelay(url, init, { messageId, until, fetcher = fetch }) {
  const place = keptPlace(url, messageId);
  // Its own label, so that an ordinary envelope can never be handed over as a kept one, nor the other way round.
  const sealed = seal(place.key, 'kept', { path: MESSAGE, nonce: place.nonce, at: Date.now(), until, authorization: init.headers?.Authorization, body: init.body });
  const response = await fetcher(place.url, { method: 'POST', signal: init.signal, headers: { 'Content-Type': 'text/plain', 'X-Nexus-Until': String(until) }, body: sealed });
  if (response.status === 202) return 'kept';
  return response.status === 507 ? 'full' : 'unavailable';
}

const KEPT_STATES = { 202: 'waiting', 404: 'gone', 409: 'gone', 410: 'refused' };
/** What became of a kept message: waiting, done (with the receiver's own answer), gone, refused or unknown. */
export async function keptStatus(url, messageId, { signal, fetcher = fetch } = {}) {
  const place = keptPlace(url, messageId);
  const response = await fetcher(place.url, { method: 'GET', signal });
  if (response.status !== 200) return { state: KEPT_STATES[response.status] ?? 'unknown' };
  const reply = open(place.key, 'response:' + place.nonce, await response.text());
  return { state: 'done', status: reply.status, body: reply.body };
}

export async function forgetKept(url, messageId, { signal, fetcher = fetch } = {}) {
  await fetcher(keptPlace(url, messageId).url, { method: 'DELETE', signal });
}

const refused = () => Object.assign(new Error('refused envelope'), { refused: true });
function openRequest(key, label, sealed) {
  try { return open(key, label, sealed); } catch { throw refused(); }
}

/** Only a message with its own identity may arrive late: the mailbox stores such a message once, also after a restart. */
function checkKept(request, now) {
  let message;
  try { message = JSON.parse(request.body); } catch { throw refused(); }
  const identified = message?.messageVersion === 1 && message.deliveryProbe === undefined && message.messageId && message.requestKey && message.senderDeviceId;
  const inTime = request.at <= now + FRESH_MS && now <= request.until + FRESH_MS && request.until - request.at <= KEEP_MS + FRESH_MS;
  if (request.path !== MESSAGE || !identified || !inTime) throw refused();
}

/** A live request is fresh and used once. The list of used requests is new in every process. */
function checkLive(request, now, seen) {
  for (const [nonce, at] of seen) if (now - at > 2 * FRESH_MS) seen.delete(nonce);
  if (!PATHS.has(request.path) || Math.abs(now - request.at) > FRESH_MS || seen.has(request.nonce)) throw refused();
  seen.set(request.nonce, now);
  // One from before the start could be a replay that runs a command again.
  if (request.path === TOOLS && request.at < STARTED) throw new Error('refused a tools request from before this start');
}

async function callReceiver(key, request, { port, fetcher }) {
  const tools = request.path === TOOLS;
  const response = await fetcher(`http://127.0.0.1:${port}${request.path}`, {
    method: 'POST', signal: AbortSignal.timeout(tools ? 28_000 : 7000), body: request.body,
    headers: { 'Content-Type': 'application/json', ...(request.authorization ? { Authorization: request.authorization } : {}), ...(tools ? { 'X-Nexus-Relay': relayProof } : {}) },
  });
  return { status: response.status, sealed: seal(key, 'response:' + request.nonce, { status: response.status, body: await response.text() }, tools) };
}

/** Turns one sealed request into a call on this computer's own receiver and seals the answer. */
export async function handleEnvelope(key, sealed, { port, seen = new Map(), fetcher = fetch }) {
  const request = openRequest(key, 'request', sealed);
  checkLive(request, Date.now(), seen);
  return (await callReceiver(key, request, { port, fetcher })).sealed;
}

/** Takes one kept message and says what the relay may do with it. Without an answer the relay keeps it and offers it again. */
export async function handleKept(key, ticket, sealed, { port, fetcher = fetch }) {
  try {
    const request = openRequest(key, 'kept', sealed);
    checkKept(request, Date.now());
    const answer = await callReceiver(key, request, { port, fetcher });
    const later = answer.status === 408 || answer.status === 429 || answer.status >= 500;
    return later ? { kept: ticket, later: true } : { kept: ticket, reply: answer.sealed };
  } catch (error) {
    return error.refused ? { kept: ticket, refused: true } : { kept: ticket, later: true };
  }
}

/** Keeps this computer's mailbox connected. Re-reads relay.json on every connect, so setup needs no restart. */
export function startRelay(root, { port, log = () => {}, onConnected = () => {} }) {
  const seen = new Map();
  let socket, ping, retry, delay = 2000, stopped = false;
  const again = () => { clearInterval(ping); if (!stopped) { retry = setTimeout(connect, delay); delay = Math.min(delay * 2, 60_000); } };
  async function connect() {
    const config = await loadRelay(root);
    if (!config) { delay = 30_000; return again(); }
    // keep=1: this computer takes messages the relay kept while it was off. An older relay ignores it.
    socket = new WebSocket(boxOf(config).replace(/^http/, 'ws') + '/connect?keep=1', ['nexus', config.secret]);
    let answered = Date.now();
    socket.onopen = () => {
      delay = 2000; log('Internet relay connected.');Promise.resolve().then(onConnected).catch(()=>{});
      ping = setInterval(() => { if (Date.now() - answered > 70_000) socket.close(); else socket.send('ping'); }, 30_000);
    };
    socket.onmessage = async ({ data }) => {
      answered = Date.now();
      if (data === 'pong') return;
      try {
        const { id, sealed, kept } = JSON.parse(data);
        const answer = kept ? await handleKept(config.key, kept, sealed, { port }) : { id, sealed: await handleEnvelope(config.key, sealed, { port, seen }) };
        socket.send(JSON.stringify(answer));
      } catch (error) { log('Internet relay: ' + error.message); }
    };
    socket.onclose = again;
    socket.onerror = () => {};
  }
  connect();
  return () => { stopped = true; clearTimeout(retry); clearInterval(ping); socket?.close(); };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, url] = process.argv.slice(2);
  if (command !== 'setup') { console.error('Usage: node relay-client.mjs setup https://host'); process.exit(1); }
  await setupRelay(import.meta.dirname, url);
  console.log('Relay saved. Restart the Nexus monitor if it is older than this setup.');
}
