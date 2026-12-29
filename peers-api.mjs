// JSON API behind the Peers page of the monitor UI (loopback only, same-origin requests with an X-Nexus header).
import { lookup } from 'node:dns/promises';
import { announceChange } from './changes.mjs';
import { createPairingCode, discoverAndPair, localAddresses, pairWithCode, recentTailscale, runTailscale, tailnet } from './peers-auto.mjs';
import {outboxStatus,outboundStatus,cancelOutbound,retryOutbound} from './peer-message-store.mjs';
import { allAgents, compactMailbox, listPeers, loadMailboxSettings, mailboxStats, mailboxSummary, markRead, readMailbox, removePeer, saveMailboxSettings, selfName, sendMessage, setPeer } from './peers.mjs';
import { tailscale, tailscaleQuestion } from './tailscale.mjs';
import { admin, adminQuestion } from './tailscale-admin.mjs';
import { deviceAction, deviceQuestion, openers, withNexus } from './device-actions.mjs';
import { connectApp, listApps } from './apps.mjs';
import {reviewRuns} from './agent-review.mjs';

const fail = (status, message) => ({ status, json: { error: message } });
const reachable = new Map(); // address -> {at, online, pending}: computers outside Tailscale, asked behind the page
async function probe(url, fetcher) {
  try {
    // A deliberately invalid pairing request identifies existing Nexus receivers without changing their state.
    const response = await fetcher(url + '/peer/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000), redirect: 'error' });
    return response.status === 403 && (await response.json().catch(() => null))?.error === 'Invalid or expired code' ? true : null;
  } catch { return false; }
}
/** The last known answer, or null; asks again behind it. */
function lastReachable(url, fetcher) {
  const state = reachable.get(url) ?? { at: 0, online: null, pending: false };
  reachable.set(url, state);
  if (!state.pending && Date.now() - state.at > 10_000) {
    state.pending = true;
    void probe(url, fetcher).then(online => {
      const news = state.online !== online;
      Object.assign(state, { online, at: Date.now(), pending: false });
      if (news) announceChange();
    });
  }
  return state;
}

/** Runs an action of the window. One that needs a yes comes back with its question first, and the window asks it. */
async function ask(question, body, act) {
  if (question && body.confirm !== true) return { status: 200, json: { question } };
  const result = await act();
  announceChange();
  return { status: 200, json: result };
}
const routes = new Map([
  ['GET /api/tailscale', async ({ root }) => { const found = await tailscale({ action: 'status' }); return { status: 200, json: { ...found, devices: await withNexus(root, found.devices) } }; }],
  ['POST /api/tailscale', async ({ body }) => ask(tailscaleQuestion(body), body, () => tailscale(body, { confirmed: true }))],
  ['GET /api/tailscale/admin', async () => ({ status: 200, json: await admin({ action: 'overview' }) })],
  ['POST /api/tailscale/admin', async ({ body }) => ask(adminQuestion(body), body, () => admin(body))],
  ['POST /api/device', async ({ root, body }) => ask(deviceQuestion(body), body, () => deviceAction(root, body))],
  ['GET /api/apps', async () => ({ status: 200, json: { apps: await listApps() } })],
  ['POST /api/apps', async ({ root, body }) => { const done = await connectApp(root, body.id); announceChange(); return { status: 200, json: done }; }],
  // The Nexus window shows no other pages, so a link opens in the browser of this computer.
  ['POST /api/open', async ({ body }) => {
    const url = URL.parse(String(body.url ?? ''));
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return fail(400, 'Only web links can be opened');
    // Without Tailscale's names a shared address leads nowhere, and the browser does not say why.
    if (url.hostname.endsWith('.ts.net') && !await Promise.race([lookup(url.hostname).then(() => true, () => false), new Promise(resolve => setTimeout(resolve, 5000, false))]))
      return fail(409, 'This computer cannot find ' + url.hostname + '. Turn on "Use computer names" in Devices, Network.');
    await openers.link(url.href);
    return { status: 200, json: { ok: true } };
  }],
  ['POST /api/mac/control', async request => (await import('./mac/control.mjs')).mayControl(request)],
  ['GET /api/review', async ({ root, url }) => {
    const hours=Number(url.searchParams.get('hours')??168);
    if(!Number.isInteger(hours)||hours<1||hours>720)return fail(400,'hours must be 1-720');
    return {status:200,json:await reviewRuns(root,{hours,limit:30,client:url.searchParams.get('client')||undefined})};
  }],
  ['GET /api/peers', async ({ root, url, body, run: live, fetcher }) => {
    const run = live === runTailscale ? recentTailscale : live;
    const net = await tailnet(run);
    let checking = false;
    const peers = await Promise.all((await listPeers(root)).map(async p => {
      const ip = new URL(p.url).hostname;
      const device = net?.devices.find(d => d.ip === ip);
      // The relay address is masked here and the relay has no such test.
      const known = !device && p.enabled && p.paired && p.route !== 'relay' ? lastReachable(p.url, fetcher) : null;
      const online = device?.online ?? known?.online ?? null;
      if (known?.pending && known.at === 0) checking = true;
      return { ...p, online, os: device?.os ?? null };
    }));
    if (url.searchParams.get('view') === 'inbox') {
      const self = await selfName(root);
      const local = { name: self, local: true, url: '', online: true, paired: true, enabled: true, own: true, allow: { chat: true, mail: true } };
      return { status: 200, json: { peers: [local, ...peers.filter(p => p.name !== self)], checking } };
    }
    return { status: 200, json: { self: { name: await selfName(root), addresses: await localAddresses(run), tailscale: Boolean(net) }, peers, checking } };
  }],
  ['GET /api/mail', async ({ root, url }) => {
    if (url.searchParams.has('summary')) return { status: 200, json: { threads: await mailboxSummary(root) } };
    const settings = await loadMailboxSettings(root);
    const peer = url.searchParams.get('peer');
    const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get('limit'))||settings.maxMessages),1),2000);
    const sinceAt = settings.retentionDays > 0 ? Date.now() - settings.retentionDays * 86_400_000 : 0;
    const raw=url.searchParams.get('before');const beforeSeq=raw===null?undefined:Number(raw);if(raw!==null&&(!Number.isSafeInteger(beforeSeq)||beforeSeq<1))return fail(400,'Invalid history cursor');
    const query = { peer, limit: limit + 1, sinceAt, beforeSeq };
    // Local delivery stores two copies. The received copy carries the agent and owner read state.
    const incoming = await readMailbox(root, { ...query, box: 'in' });
    const local = peer === await selfName(root);
    const outgoing = local ? [] : await readMailbox(root, { ...query, box: 'out' });
    // The desktop composer has no agent sender. Show the owner's messages as "You".
    if (local) for (const message of incoming) {
      if (!message.fromAgent) message.box = 'out';
    }
    const all = [...incoming, ...outgoing].sort((a,b)=>a.seq-b.seq);
    const page=all.slice(-limit);return {status:200,json:{messages:page,hasMore:all.length>limit,nextBefore:all.length>limit?page[0].seq:null}};
  }],
  ['GET /api/mail/outbox', async ({ root, url }) => ({status:200,json:outboxStatus(root,{peer:url.searchParams.get('peer')||undefined,beforeSeq:Number(url.searchParams.get('before'))||undefined})})],
  ['GET /api/mail/status', async ({ root, url }) => ({status:200,json:outboundStatus(root,url.searchParams.get('id'))??{state:'not_found'}})],
  ['POST /api/mail/retry', async ({ root, body }) => ({status:200,json:retryOutbound(root,String(body.id))})],
  ['POST /api/mail/cancel', async ({ root, body }) => ({status:200,json:cancelOutbound(root,String(body.id))})],
  ['GET /api/mail/settings', async ({ root }) => {
    return { status: 200, json: { settings: await loadMailboxSettings(root), stats: await mailboxStats(root) } };
  }],
  ['GET /api/agents', async ({ root, fetcher }) => ({ status: 200, json: { computers: await allAgents(root, fetcher) } })],
  ['POST /api/mail/settings', async ({ root, body }) => {
    const settings = await saveMailboxSettings(root, { retentionDays: body.retentionDays, maxMessages: body.maxMessages });
    const { pruned } = settings.retentionDays > 0 ? await compactMailbox(root, settings.retentionDays) : { pruned: 0 };
    return { status: 200, json: { settings, stats: await mailboxStats(root), pruned } };
  }],
  ['POST /api/mail/compact', async ({ root }) => {
    const settings = await loadMailboxSettings(root);
    const { pruned } = await compactMailbox(root, settings.retentionDays);
    return { status: 200, json: { settings, stats: await mailboxStats(root), pruned } };
  }],
  ['POST /api/peers/code', async ({ root, body, run }) => ({ status: 200, json: await createPairingCode(root, run) })],
  ['POST /api/peers/pair', async ({ root, body }) => ({ status: 200, json: await pairWithCode(root, String(body.code ?? '')) })],
  ['POST /api/peers/refresh', async ({ root, run }) => ({ status: 200, json: { paired: await discoverAndPair(root, { run }) } })],
  ['POST /api/peers/set', async ({ root, body }) => ({ status: 200, json: await setPeer(root, String(body.name), { enabled: body.enabled, allow: body.allow }) })],
  ['POST /api/peers/remove', async ({ root, body }) => { await removePeer(root, String(body.name)); return { status: 200, json: {} }; }],
  ['POST /api/mail/send', async ({ root, body }) => ({ status: 200, json: await sendMessage(root, { to: String(body.to), kind: body.kind ?? 'conversation', subject: body.subject, thread: body.thread, project: body.project, inReplyTo: body.inReplyTo, body: String(body.body ?? ''),by:'user',requestKey:body.requestKey,queueOnly:true }) })],
  ['POST /api/mail/read', async ({ root, body }) => { await markRead(root, Array.isArray(body.ids) ? body.ids.map(String) : []); return { status: 200, json: {} }; }],
]);

/** Handles one /api/ request. `body` is the parsed JSON body (or {}). */
export async function handleApi(root, method, url, body, { run = runTailscale, fetcher = fetch } = {}) {
  try {
    const handler = routes.get(method + ' ' + url.pathname);
    if (!handler) return fail(404, 'Not found');
    return await handler({ root, url, body, run, fetcher });
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : 'Request failed');
  }
}
