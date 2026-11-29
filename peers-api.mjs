// JSON API behind the Peers page of the monitor UI (loopback only, same-origin requests with an X-Nexus header).
import { createPairingCode, discoverAndPair, localAddresses, pairWithCode, runTailscale, tailnet } from './peers-auto.mjs';
import {consumerConfig,consumerList,consumptionView,remoteHistory,resolveConsumption} from './peer-consumption.mjs';
import {storageHealth,outboxStatus,outboundStatus,cancelOutbound,retryOutbound} from './peer-message-store.mjs';
import { compactMailbox, listPeers, loadMailboxSettings, mailboxStats, mailboxSummary, markRead, readMailbox, removePeer, saveMailboxSettings, selfName, sendMessage, setPeer } from './peers.mjs';
import { loadResponderConfig, saveResponderConfig } from './agent-responder.mjs';
import { discoverSessions } from './sessions.mjs';
import { loadFleet, saveFleet, fleetHistory,hostCapacity } from './fleet.mjs';
import { fleetInventory, previewFleetJob, dispatchFleetJob, fleetJob, listFleetJobs } from './fleet-jobs.mjs';
import { runFleetProfile } from './agent-responder.mjs';
import { listWorkflows,getWorkflow,previewWorkflow,submitWorkflow,controlWorkflow } from './fleet-workflows.mjs';
import { listWorkspaces,reconcileWorkspace } from './fleet-workspaces.mjs';
import {outcomeReport} from './fleet-policy.mjs';
import {triggerView,configureTriggers} from './fleet-triggers.mjs';
import {teamCatalog,compileTeam} from './fleet-roles.mjs';
import {listProjects,configureProject,appendKnowledge,searchKnowledge,exportKnowledge} from './fleet-knowledge.mjs';
import {chatView} from './fleet-chat.mjs';
import {policyReport,changePolicy} from './fleet-policy-replay.mjs';
import {fleetTiming} from './fleet-timing.mjs';

const fail = (status, message) => ({ status, json: { error: message } });
const responderState = ({ enabled, autonomy }) => ({ enabled, autonomy });

/** Handles one /api/ request. `body` is the parsed JSON body (or {}). */
export async function handleApi(root, method, url, body, { run = runTailscale, fetcher = fetch } = {}) {
  const path = url.pathname;
  try {
    if(method==='GET'&&path==='/api/fleet/policy-replay')return {status:200,json:await policyReport(root)};
    if(method==='POST'&&path==='/api/fleet/policy-change')return {status:200,json:await changePolicy(root,body)};
    if(method==='POST'&&path==='/api/fleet/time')return {status:200,json:await fleetTiming(root,body)};
    if(method==='GET'&&path==='/api/fleet/capacity')return {status:200,json:await hostCapacity(root)};
    if(method==='GET'&&path==='/api/fleet/chat-batches')return {status:200,json:chatView(root)};
    if(method==='GET'&&path==='/api/fleet/teams')return {status:200,json:teamCatalog()};
    if(method==='POST'&&path==='/api/fleet/team/preview')return {status:200,json:previewWorkflow(compileTeam(body),{depth:body.depth??0})};
    if(method==='POST'&&path==='/api/fleet/team/submit')return {status:200,json:await submitWorkflow(root,compileTeam(body),{depth:body.depth??0})};
    if(method==='GET'&&path==='/api/fleet/knowledge')return {status:200,json:{projects:listProjects(root)}};
    if(method==='POST'&&path==='/api/fleet/knowledge/config')return {status:200,json:configureProject(root,body)};
    if(method==='POST'&&path==='/api/fleet/knowledge/append')return {status:200,json:appendKnowledge(root,body)};
    if(method==='POST'&&path==='/api/fleet/knowledge/verify')return {status:200,json:appendKnowledge(root,body,{operator:true})};
    if(method==='POST'&&path==='/api/fleet/knowledge/search')return {status:200,json:{records:searchKnowledge(root,body)}};
    if(method==='POST'&&path==='/api/fleet/knowledge/export')return {status:200,json:exportKnowledge(root,body.project,body.recordId)};
    if(method==='GET'&&path==='/api/fleet/triggers')return {status:200,json:await triggerView(root)};
    if(method==='POST'&&path==='/api/fleet/triggers/config')return {status:200,json:await configureTriggers(root,body)};
    if(method==='GET'&&path==='/api/fleet/outcomes')return {status:200,json:outcomeReport(await listWorkflows(root))};
    if(method==='GET'&&path==='/api/fleet/workspaces')return {status:200,json:{workspaces:await listWorkspaces(root)}};
    if(method==='POST'&&path.startsWith('/api/fleet/workspaces/reconcile/'))return {status:200,json:await reconcileWorkspace(root,path.split('/').at(-1),body)};
    if(method==='GET'&&path==='/api/workflows')return {status:200,json:{workflows:await listWorkflows(root)}};
    if(method==='GET'&&path.startsWith('/api/workflows/'))return {status:200,json:await getWorkflow(root,path.split('/').at(-1))};
    if(method==='POST'&&path==='/api/workflows/preview')return {status:200,json:previewWorkflow(body,{depth:body.depth??0})};
    if(method==='POST'&&path==='/api/workflows/submit')return {status:200,json:await submitWorkflow(root,body,{depth:body.depth??0})};
    if(method==='POST'&&path.startsWith('/api/workflows/control/'))return {status:200,json:await controlWorkflow(root,path.split('/').at(-1),body)};
    if(method==='GET'&&path==='/api/fleet'){
      const inventory=await fleetInventory(root,{localOnly:url.searchParams.has('local'),fetcher});
      return {status:200,json:{...inventory,...(url.searchParams.has('public')?{}:{config:await loadFleet(root)})}};
    }
    if(method==='GET'&&path==='/api/fleet/jobs')return {status:200,json:{jobs:await listFleetJobs(root)}};
    if(method==='GET'&&path.startsWith('/api/fleet/jobs/')){
      const job=await fleetJob(root,path.split('/').at(-1));
      return job?{status:200,json:job}:fail(404,'Fleet job not found');
    }
    if(method==='GET'&&path==='/api/fleet/usage')return {status:200,json:{turns:await fleetHistory(root)}};
    if(method==='POST'&&path==='/api/fleet/config')return {status:200,json:await saveFleet(root,body)};
    if(method==='POST'&&path==='/api/fleet/preview')return {status:200,json:await previewFleetJob(root,body,{fetcher})};
    if(method==='POST'&&path==='/api/fleet/dispatch')return {status:200,json:await dispatchFleetJob(root,body,{execute:runFleetProfile,fetcher})};
    if (method === 'GET' && path === '/api/peers') {
      const net = await tailnet(run);
      const peers = await Promise.all((await listPeers(root)).map(async p => {
        const ip = new URL(p.url).hostname;
        const device = net?.devices.find(d => d.ip === ip);
        let online = device?.online ?? null;
        if (!device && p.enabled && p.paired) {
          try {
            // A deliberately invalid pairing request identifies existing Nexus receivers without changing their state.
            const response = await fetcher(p.url + '/peer/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000), redirect: 'error' });
            if (response.status === 403 && (await response.json().catch(() => null))?.error === 'Invalid or expired code') online = true;
          } catch { online = false; }
        }
        return { ...p, online, os: device?.os ?? null };
      }));
      if (url.searchParams.get('view') === 'inbox') {
        const responder = responderState(await loadResponderConfig(root));
        return { status: 200, json: { peers, responder } };
      }
      return { status: 200, json: { self: { name: await selfName(root), addresses: await localAddresses(run), tailscale: Boolean(net) }, peers, responder: responderState(await loadResponderConfig(root)) } };
    }
    if (method === 'GET' && path === '/api/mail') {
      if (url.searchParams.has('summary')) return { status: 200, json: { threads: await mailboxSummary(root) } };
      const settings = await loadMailboxSettings(root);
      const peer = url.searchParams.get('peer');
      const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get('limit'))||settings.maxMessages),1),2000);
      const sinceAt = settings.retentionDays > 0 ? Date.now() - settings.retentionDays * 86_400_000 : 0;
      const raw=url.searchParams.get('before');const beforeSeq=raw===null?undefined:Number(raw);if(raw!==null&&(!Number.isSafeInteger(beforeSeq)||beforeSeq<1))return fail(400,'Invalid history cursor');
      const all = [...await readMailbox(root, { box: 'in', peer, limit:limit+1, sinceAt,beforeSeq }), ...await readMailbox(root, { box: 'out', peer, limit:limit+1, sinceAt,beforeSeq })].sort((a,b)=>a.seq-b.seq);
      const page=all.slice(-limit);return {status:200,json:{messages:page,hasMore:all.length>limit,nextBefore:all.length>limit?page[0].seq:null}};
    }
    if(method==='GET'&&path==='/api/mail/consumption')return {status:200,json:{...consumptionView(root,{agent:url.searchParams.get('agent')||undefined,recordId:url.searchParams.get('id')||undefined,before:Number(url.searchParams.get('before'))||undefined}),consumers:consumerList(root)}};
    if(method==='GET'&&path==='/api/mail/receipts')return {status:200,json:{history:remoteHistory(root,url.searchParams.get('id'))}};
    if(method==='POST'&&path==='/api/mail/consumer'){if(body.agent!=='@inbox'&&!(await loadFleet(root)).profiles.some(p=>p.id===body.agent))return fail(400,'Select an existing agent profile');return {status:200,json:consumerConfig(root,body)};}
    if(method==='POST'&&path==='/api/mail/resolve')return {status:200,json:resolveConsumption(root,body)};
    if(method==='GET'&&path==='/api/mail/outbox')return {status:200,json:outboxStatus(root,{peer:url.searchParams.get('peer')||undefined,beforeSeq:Number(url.searchParams.get('before'))||undefined})};
    if(method==='GET'&&path==='/api/mail/status')return {status:200,json:outboundStatus(root,url.searchParams.get('id'))??{state:'not_found'}};
    if(method==='POST'&&path==='/api/mail/retry')return {status:200,json:retryOutbound(root,String(body.id))};
    if(method==='POST'&&path==='/api/mail/cancel')return {status:200,json:cancelOutbound(root,String(body.id))};
    if(method==='GET'&&path==='/api/coordination/storage')return {status:200,json:storageHealth(root)};
    if (method === 'GET' && path === '/api/mail/settings') {
      return { status: 200, json: { settings: await loadMailboxSettings(root), stats: await mailboxStats(root) } };
    }
    if (method === 'GET' && path === '/api/responder') return { status: 200, json: responderState(await loadResponderConfig(root)) };
    if (method === 'GET' && path === '/api/sessions') return { status: 200, json: { sessions: await discoverSessions(root) } };
    if (method !== 'POST') return fail(404, 'Not found');

    if (path === '/api/mail/settings') {
      const settings = await saveMailboxSettings(root, { retentionDays: body.retentionDays, maxMessages: body.maxMessages });
      const { pruned } = settings.retentionDays > 0 ? await compactMailbox(root, settings.retentionDays) : { pruned: 0 };
      return { status: 200, json: { settings, stats: await mailboxStats(root), pruned } };
    }
    if (path === '/api/mail/compact') {
      const settings = await loadMailboxSettings(root);
      const { pruned } = await compactMailbox(root, settings.retentionDays);
      return { status: 200, json: { settings, stats: await mailboxStats(root), pruned } };
    }

    if (path === '/api/peers/code') return { status: 200, json: await createPairingCode(root, run, body.autoReply) };
    if (path === '/api/peers/pair') return { status: 200, json: await pairWithCode(root, String(body.code ?? ''), { autoReply: body.autoReply }) };
    if (path === '/api/peers/refresh') return { status: 200, json: { paired: await discoverAndPair(root, { run }) } };
    if (path === '/api/peers/set') return { status: 200, json: await setPeer(root, String(body.name), { enabled: body.enabled, allow: body.allow }) };
    if (path === '/api/peers/remove') { await removePeer(root, String(body.name)); return { status: 200, json: {} }; }
    if (path === '/api/mail/send') return { status: 200, json: await sendMessage(root, { to: String(body.to), kind: body.kind === 'mail' ? 'mail' : 'chat', subject: body.subject, body: String(body.body ?? ''),requestKey:body.requestKey,queueOnly:true }) };
    if (path === '/api/mail/read') { await markRead(root, Array.isArray(body.ids) ? body.ids.map(String) : []); return { status: 200, json: {} }; }
    if (path === '/api/responder') {
      const responder = { enabled: body.enabled, autonomy: body.autonomy, agentId:body.agentId };
      return { status: 200, json: body.peer === undefined
        ? responderState(await saveResponderConfig(root, responder))
        : await setPeer(root, String(body.peer), { responder }) };
    }
    return fail(404, 'Not found');
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : 'Request failed');
  }
}
