// JSON API behind the Peers page of the monitor UI (loopback only, same-origin requests with an X-Nexus header).
import { createPairingCode, discoverAndPair, localAddresses, pairWithCode, runTailscale, tailnet } from './peers-auto.mjs';
import { compactMailbox, listPeers, loadMailboxSettings, mailboxStats, mailboxSummary, markRead, readMailbox, removePeer, saveMailboxSettings, selfName, sendMessage, setPeer } from './peers.mjs';
import { loadResponderConfig, saveResponderConfig } from './agent-responder.mjs';
import { discoverSessions } from './sessions.mjs';
import { loadFleet, saveFleet, fleetHistory } from './fleet.mjs';
import { fleetInventory, previewFleetJob, dispatchFleetJob, fleetJob, listFleetJobs } from './fleet-jobs.mjs';
import { runFleetProfile } from './agent-responder.mjs';
import { listWorkflows,getWorkflow,previewWorkflow,submitWorkflow,controlWorkflow } from './fleet-workflows.mjs';
import { listWorkspaces,reconcileWorkspace } from './fleet-workspaces.mjs';
import {outcomeReport} from './fleet-policy.mjs';

const fail = (status, message) => ({ status, json: { error: message } });
const responderState = ({ enabled, autonomy }) => ({ enabled, autonomy });

/** Handles one /api/ request. `body` is the parsed JSON body (or {}). */
export async function handleApi(root, method, url, body, { run = runTailscale, fetcher = fetch } = {}) {
  const path = url.pathname;
  try {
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
      const limit = Math.min(Number(url.searchParams.get('limit')) || settings.maxMessages, 2000);
      const sinceAt = settings.retentionDays > 0 ? Date.now() - settings.retentionDays * 86_400_000 : 0;
      const all = [...await readMailbox(root, { box: 'in', peer, limit, sinceAt }), ...await readMailbox(root, { box: 'out', peer, limit, sinceAt })]
        .sort((a, b) => a.at - b.at).slice(-limit);
      return { status: 200, json: { messages: all } };
    }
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
    if (path === '/api/mail/send') return { status: 200, json: await sendMessage(root, { to: String(body.to), kind: body.kind === 'mail' ? 'mail' : 'chat', subject: body.subject, body: String(body.body ?? '') }) };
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
