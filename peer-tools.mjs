// Runs tools on one of the owner's other computers: over Tailscale when it answers, otherwise through the internet relay.
// Every call has an id and the other side runs an id once, so it can move to the relay or be asked again without running twice.
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { candidates, cleanAddresses, routeOf } from './peer-routes.mjs';
import { peerFetch } from './relay-client.mjs';
import { toolPeers, updateRoutes } from './peers.mjs';

const TOTAL_MS = 160_000, LIST_MS = 40_000, FIRST_HOLD_MS = 3000, HOLD_MS = 20_000, ANSWER_MS = 8000, RETRIES = 4;
const PROBE_MS = 1500, REACHED_MS = 30_000;
const reached = new Map(); // address -> {at, ok}: whether a direct connection worked lately

/** The ways to run tools on this computer, best first. LAN is left out: plain HTTP must not carry remote control. */
export const toolRoutes = peer => ['tailscale', 'relay'].map(kind => candidates(peer).find(url => routeOf(url) === kind)).filter(Boolean);

function answers(url, signal) {
  const { hostname: host, port } = new URL(url);
  return new Promise(resolve => {
    const socket = connect({ host, port: Number(port) });
    const end = ok => { socket.destroy(); clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(ok); };
    const abort = () => end(false);
    const timer = setTimeout(end, PROBE_MS, false);
    socket.once('connect', () => end(true)).once('error', () => end(false));
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}
async function direct(url, probe) {
  const known = reached.get(url);
  if (known && Date.now() - known.at < REACHED_MS) return known.ok;
  const ok = await probe(url);
  reached.set(url, { at: Date.now(), ok });
  return ok;
}
async function firstRoute(routes, probe) {
  if (routes.length === 1 || routeOf(routes[0]) === 'relay' || await direct(routes[0], probe)) return routes[0];
  return routes[1];
}
const gone = (name, started) => Error(name + (started ? ' stopped answering. The call may still have run; check before repeating it.' : ' is offline, or its Nexus is older than 1.44 and cannot be reached without Tailscale.'));
const broken = (name, error) => error.name === 'TimeoutError' ? gone(name, true)
  : Error(`${name} connection failed (${error.cause?.code ?? error.message}). If this was a call, check whether it ran before repeating it.`);

/** A slow line is not a silent one: the time limit starts again with every piece of the answer that arrives. */
export function patient(ms, fetcher, silence = ANSWER_MS, deadline) {
  const stop = new AbortController(), give = () => stop.abort(new DOMException('No answer in time', 'TimeoutError'));
  let timer = setTimeout(give, ms);
  const again = () => { clearTimeout(timer); timer = setTimeout(give, silence); };
  const fetchPatiently = async (url, init) => {
    const signal = deadline ? AbortSignal.any([stop.signal, deadline]) : stop.signal;
    const reply = await fetcher(url, { ...init, signal });
    again();
    return new Response(reply.body?.pipeThrough(new TransformStream({ transform(piece, out) { again(); out.enqueue(piece); } })) ?? null, { status: reply.status });
  };
  return { fetchPatiently, done: () => clearTimeout(timer) };
}
/** One request over one route. Returns {status, json}; throws when no answer came. */
async function ask({ url, peer, body, started, left, deadline }, fetcher) {
  const hold = Math.min(started ? HOLD_MS : FIRST_HOLD_MS, left);
  const { fetchPatiently, done } = patient(hold + ANSWER_MS, fetcher, ANSWER_MS, deadline);
  try {
    const response = await peerFetch(url + '/peer/tools', { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + peer.outbound }, body: JSON.stringify({ ...body, hold_ms: hold, started }) }, fetchPatiently);
    const answer = await response.text();
    try { return { status: response.status, json: JSON.parse(answer) }; } catch { return { status: response.status, json: null }; }
  } finally { done(); }
}
/** After a failure: the same route if that computer is only slow, the relay instead of a direct route, or the relay again. Undefined when there is nothing left to try. */
async function nextRoute(url, routes, failures, alive, deadline) {
  if (routeOf(url) !== 'relay') {
    if (alive && failures < RETRIES && await alive(url)) return url; // the same id, so the call still runs once
    reached.set(url, { at: Date.now(), ok: false });
    return routes.find(route => routeOf(route) === 'relay');
  }
  if (failures >= RETRIES) return undefined;
  await pause(500 * failures, undefined, { signal: deadline });
  return url;
}
async function remember(root, peer, address) {
  if (address && !candidates(peer).includes(address)) await updateRoutes(root, peer.name, { addresses: [...candidates(peer), ...cleanAddresses([address])] });
}

export async function callPeerTools(root, name, request, fetcher = fetch, probe = answers, options = {}) {
  const peer = (await toolPeers(root)).find(p => p.name === name), routes = peer ? toolRoutes(peer) : [];
  if (!routes.length) throw Error('Unknown device ' + name + '. Call list_devices.');
  const deadline = options.signal;
  const body = { ...request, id: randomBytes(16).toString('hex') }, end = Date.now() + (['call', 'skills'].includes(request.action) ? TOTAL_MS : LIST_MS);
  const checkRoute = url => probe(url, deadline);
  let url = await firstRoute(routes, checkRoute), started = false, failures = 0, failure, silent;
  while (url && Date.now() < end) {
    let answer;
    silent = false;
    try { answer = await ask({ url, peer, body, started, left: end - Date.now(), deadline }, fetcher); }
    catch (error) { failure = broken(name, error); silent = error.name === 'TimeoutError'; }
    if (answer?.status === 202) { started = true; failures = 0; continue; }
    // 503 and 504 with no JSON come from the relay itself: nobody is listening there, or no answer came back.
    if (answer && (answer.json || ![503, 504].includes(answer.status))) {
      const { relay, ...json } = answer.json ?? {};
      await remember(root, peer, relay).catch(() => {});
      return { status: answer.status, json, route: routeOf(url) };
    }
    if (answer) failure = gone(name, started);
    if (answer?.status === 503 && !started && failures) break;
    deadline?.throwIfAborted();
    url = await nextRoute(url, routes, ++failures, silent && checkRoute, deadline);
  }
  deadline?.throwIfAborted();
  throw failure ?? gone(name, started);
}

const LOOK_MS = 10_000, ASLEEP_MS = 30_000;
/** Tells the owner's other computers that this one is back, after a start and after sleep, so messages that wait there arrive at once.
 * A computer that is off, or whose Nexus does not know this yet, is left alone. */
export function startAwake(root, { call = callPeerTools, peers = toolPeers, clock = Date.now, lookMs = LOOK_MS } = {}) {
  const tell = async () => { await Promise.allSettled((await peers(root)).map(peer => call(root, peer.name, { action: 'awake' }))); };
  let looked = clock();
  const timer = setInterval(() => {
    const before = looked;
    looked = clock();
    if (looked - before > ASLEEP_MS) { reached.clear(); void tell().catch(() => {}); }
  }, lookMs);
  void tell().catch(() => {});
  return () => clearInterval(timer);
}
