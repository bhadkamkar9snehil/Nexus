// JSON API behind the Peers page of the monitor UI (loopback only, same-origin requests with an X-Nexus header).
import { announceChange } from './changes.mjs';
import { createPairingCode, discoverAndPair, localAddresses, pairWithCode, recentTailscale, runTailscale, tailnet } from './peers-auto.mjs';
import {consumerConfig,consumerList,consumptionView,remoteHistory,resolveConsumption,storageHealth,outboxStatus,outboundStatus,cancelOutbound,retryOutbound} from './peer-message-store.mjs';
import { compactMailbox, listPeers, loadMailboxSettings, mailboxStats, mailboxSummary, markRead, readMailbox, removePeer, saveMailboxSettings, selfName, sendMessage, setPeer } from './peers.mjs';
import { loadResponderConfig, saveResponderConfig, runFleetProfile } from './agent-responder.mjs';
import { discoverSessions } from './sessions.mjs';
import { loadFleet, saveFleet, fleetHistory,hostCapacity } from './fleet.mjs';
import { fleetInventory, previewFleetJob, dispatchFleetJob, fleetJob, listFleetJobs } from './fleet-jobs.mjs';
import { listWorkflows,getWorkflow,previewWorkflow,submitWorkflow,controlWorkflow } from './fleet-workflows.mjs';
import { listWorkspaces,reconcileWorkspace } from './fleet-workspaces.mjs';
import {outcomeReport} from './fleet-policy.mjs';
import {triggerView,configureTriggers} from './fleet-triggers.mjs';
import {teamCatalog,compileTeam} from './fleet-roles.mjs';
import {listProjects,configureProject,appendKnowledge,searchKnowledge,exportKnowledge} from './fleet-knowledge.mjs';
import {chatView} from './fleet-chat.mjs';
import {policyReport,changePolicy} from './fleet-policy-replay.mjs';
import {fleetTiming} from './fleet-timing.mjs';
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
const responderState = ({ enabled, autonomy }) => ({ enabled, autonomy });

// Exact routes use one lookup. The four parameterized routes retain their original prefix semantics.
const routes = new Map([
  ['POST /api/mac/control', async request => (await import('./mac/control.mjs')).mayControl(request)],
  ['GET /api/fleet/policy-replay', async ({ root }) => ({status:200,json:await policyReport(root)})],
  ['POST /api/fleet/policy-change', async ({ root, body }) => ({status:200,json:await changePolicy(root,body)})],
  ['POST /api/fleet/time', async ({ root, body }) => ({status:200,json:await fleetTiming(root,body)})],
  ['GET /api/fleet/capacity', async ({ root }) => ({status:200,json:await hostCapacity(root)})],
  ['GET /api/fleet/chat-batches', async ({ root }) => ({status:200,json:chatView(root)})],
  ['GET /api/fleet/teams', async () => ({status:200,json:teamCatalog()})],
  ['POST /api/fleet/team/preview', async ({ body }) => ({status:200,json:previewWorkflow(compileTeam(body),{depth:body.depth??0})})],
  ['POST /api/fleet/team/submit', async ({ root, body }) => ({status:200,json:await submitWorkflow(root,compileTeam(body),{depth:body.depth??0})})],
  ['GET /api/fleet/knowledge', async ({ root }) => ({status:200,json:{projects:listProjects(root)}})],
  ['POST /api/fleet/knowledge/config', async ({ root, body }) => ({status:200,json:configureProject(root,body)})],
  ['POST /api/fleet/knowledge/append', async ({ root, body }) => ({status:200,json:appendKnowledge(root,body)})],
  ['POST /api/fleet/knowledge/verify', async ({ root, body }) => ({status:200,json:appendKnowledge(root,body,{operator:true})})],
  ['POST /api/fleet/knowledge/search', async ({ root, body }) => ({status:200,json:{records:searchKnowledge(root,body)}})],
  ['POST /api/fleet/knowledge/export', async ({ root, body }) => ({status:200,json:exportKnowledge(root,body.project,body.recordId)})],
  ['GET /api/fleet/triggers', async ({ root }) => ({status:200,json:await triggerView(root)})],
  ['POST /api/fleet/triggers/config', async ({ root, body }) => ({status:200,json:await configureTriggers(root,body)})],
  ['GET /api/fleet/outcomes', async ({ root }) => ({status:200,json:outcomeReport(await listWorkflows(root))})],
  ['GET /api/fleet/workspaces', async ({ root }) => ({status:200,json:{workspaces:await listWorkspaces(root)}})],
  ['GET /api/workflows', async ({ root }) => ({status:200,json:{workflows:await listWorkflows(root)}})],
  ['POST /api/workflows/preview', async ({ body }) => ({status:200,json:previewWorkflow(body,{depth:body.depth??0})})],
  ['POST /api/workflows/submit', async ({ root, body }) => ({status:200,json:await submitWorkflow(root,body,{depth:body.depth??0})})],
  ['GET /api/fleet', async ({ root, url, fetcher }) => {
    const inventory=await fleetInventory(root,{localOnly:url.searchParams.has('local'),knownOnly:true,refresh:url.searchParams.has('refresh'),fetcher});
    return {status:200,json:{...inventory,...(url.searchParams.has('public')?{}:{config:await loadFleet(root)})}};
  }],
  ['GET /api/fleet/jobs', async ({ root }) => ({status:200,json:{jobs:await listFleetJobs(root)}})],
  ['GET /api/fleet/usage', async ({ root }) => ({status:200,json:{turns:await fleetHistory(root)}})],
  ['POST /api/fleet/config', async ({ root, body }) => ({status:200,json:await saveFleet(root,body)})],
  ['POST /api/fleet/preview', async ({ root, body, fetcher }) => ({status:200,json:await previewFleetJob(root,body,{fetcher})})],
  ['POST /api/fleet/dispatch', async ({ root, body, fetcher }) => ({status:200,json:await dispatchFleetJob(root,body,{execute:runFleetProfile,fetcher})})],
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
      const responder = responderState(await loadResponderConfig(root));
      return { status: 200, json: { peers, checking, responder } };
    }
    return { status: 200, json: { self: { name: await selfName(root), addresses: await localAddresses(run), tailscale: Boolean(net) }, peers, checking, responder: responderState(await loadResponderConfig(root)) } };
  }],
  ['GET /api/mail', async ({ root, url }) => {
    if (url.searchParams.has('summary')) return { status: 200, json: { threads: await mailboxSummary(root) } };
    const settings = await loadMailboxSettings(root);
    const peer = url.searchParams.get('peer');
    const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get('limit'))||settings.maxMessages),1),2000);
    const sinceAt = settings.retentionDays > 0 ? Date.now() - settings.retentionDays * 86_400_000 : 0;
    const raw=url.searchParams.get('before');const beforeSeq=raw===null?undefined:Number(raw);if(raw!==null&&(!Number.isSafeInteger(beforeSeq)||beforeSeq<1))return fail(400,'Invalid history cursor');
    const all = [...await readMailbox(root, { box: 'in', peer, limit:limit+1, sinceAt,beforeSeq }), ...await readMailbox(root, { box: 'out', peer, limit:limit+1, sinceAt,beforeSeq })].sort((a,b)=>a.seq-b.seq);
    const page=all.slice(-limit);return {status:200,json:{messages:page,hasMore:all.length>limit,nextBefore:all.length>limit?page[0].seq:null}};
  }],
  ['GET /api/mail/consumption', async ({ root, url }) => ({status:200,json:{...consumptionView(root,{agent:url.searchParams.get('agent')||undefined,recordId:url.searchParams.get('id')||undefined,before:Number(url.searchParams.get('before'))||undefined}),consumers:consumerList(root)}})],
  ['GET /api/mail/receipts', async ({ root, url }) => ({status:200,json:{history:remoteHistory(root,url.searchParams.get('id'))}})],
  ['POST /api/mail/consumer', async ({ root, body }) => {if(body.agent!=='@inbox'&&!(await loadFleet(root)).profiles.some(p=>p.id===body.agent))return fail(400,'Select an existing agent profile');return {status:200,json:consumerConfig(root,body)};}],
  ['POST /api/mail/resolve', async ({ root, body }) => ({status:200,json:resolveConsumption(root,body)})],
  ['GET /api/mail/outbox', async ({ root, url }) => ({status:200,json:outboxStatus(root,{peer:url.searchParams.get('peer')||undefined,beforeSeq:Number(url.searchParams.get('before'))||undefined})})],
  ['GET /api/mail/status', async ({ root, url }) => ({status:200,json:outboundStatus(root,url.searchParams.get('id'))??{state:'not_found'}})],
  ['POST /api/mail/retry', async ({ root, body }) => ({status:200,json:retryOutbound(root,String(body.id))})],
  ['POST /api/mail/cancel', async ({ root, body }) => ({status:200,json:cancelOutbound(root,String(body.id))})],
  ['GET /api/coordination/storage', async ({ root }) => ({status:200,json:storageHealth(root)})],
  ['GET /api/mail/settings', async ({ root }) => {
    return { status: 200, json: { settings: await loadMailboxSettings(root), stats: await mailboxStats(root) } };
  }],
  ['GET /api/responder', async ({ root }) => ({ status: 200, json: responderState(await loadResponderConfig(root)) })],
  ['GET /api/sessions', async ({ root }) => ({ status: 200, json: { sessions: await discoverSessions(root) } })],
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
  ['POST /api/peers/code', async ({ root, body, run }) => ({ status: 200, json: await createPairingCode(root, run, body.autoReply) })],
  ['POST /api/peers/pair', async ({ root, body }) => ({ status: 200, json: await pairWithCode(root, String(body.code ?? ''), { autoReply: body.autoReply }) })],
  ['POST /api/peers/refresh', async ({ root, run }) => ({ status: 200, json: { paired: await discoverAndPair(root, { run }) } })],
  ['POST /api/peers/set', async ({ root, body }) => ({ status: 200, json: await setPeer(root, String(body.name), { enabled: body.enabled, allow: body.allow }) })],
  ['POST /api/peers/remove', async ({ root, body }) => { await removePeer(root, String(body.name)); return { status: 200, json: {} }; }],
  ['POST /api/mail/send', async ({ root, body }) => ({ status: 200, json: await sendMessage(root, { to: String(body.to), kind: body.kind ?? 'conversation', subject: body.subject, thread: body.thread, project: body.project, body: String(body.body ?? ''),requestKey:body.requestKey,queueOnly:true }) })],
  ['POST /api/mail/read', async ({ root, body }) => { await markRead(root, Array.isArray(body.ids) ? body.ids.map(String) : []); return { status: 200, json: {} }; }],
  ['POST /api/responder', async ({ root, body }) => {
    const responder = { enabled: body.enabled, autonomy: body.autonomy, agentId:body.agentId };
    return { status: 200, json: body.peer === undefined
      ? responderState(await saveResponderConfig(root, responder))
      : await setPeer(root, String(body.peer), { responder }) };
  }],
]);
const prefixes = [
  ['POST /api/fleet/workspaces/reconcile/', async ({ root, body, path }) => ({status:200,json:await reconcileWorkspace(root,path.split('/').at(-1),body)})],
  ['GET /api/workflows/', async ({ root, path }) => ({status:200,json:await getWorkflow(root,path.split('/').at(-1))})],
  ['POST /api/workflows/control/', async ({ root, body, path }) => ({status:200,json:await controlWorkflow(root,path.split('/').at(-1),body)})],
  ['GET /api/fleet/jobs/', async ({ root, path, url }) => {
    const job=await fleetJob(root,path.split('/').at(-1),{refreshContext:url.searchParams.get('context')==='refresh'});
    return job?{status:200,json:job}:fail(404,'Fleet job not found');
  }],
];

/** Handles one /api/ request. `body` is the parsed JSON body (or {}). */
export async function handleApi(root, method, url, body, { run = runTailscale, fetcher = fetch } = {}) {
  try {
    const path = url.pathname;
    const key = method + ' ' + path;
    const handler = routes.get(key) ?? prefixes.find(([prefix]) => key.startsWith(prefix))?.[1];
    if (!handler) return fail(404, 'Not found');
    return await handler({ root, url, body, run, fetcher, path });
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : 'Request failed');
  }
}
