import { networkInterfaces } from 'node:os';
import {randomUUID} from 'node:crypto';
import {consumerIdentity,claimMessage,advanceClaim,consumptionView,remoteHistory,outboxStatus,outboundStatus,cancelOutbound,retryOutbound} from '../../peer-message-store.mjs';
const consumerOwner=randomUUID();
import { listPeers, addPeer, setPeer, removePeer, sendMessage, readMailbox, markRead } from '../../peers.mjs';
import { loadWebhookConfig, configureWebhooks } from '../../webhook-config.mjs';
import { listEvents, pollEvents } from '../events-extension.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

const mailKind = (kind: unknown): string => (kind as string | undefined) ?? 'conversation';

/** The address GitLab can send to: a real network adapter first, then a VPN address (100.64.0.0/10), never a virtual switch. */
export function receiverAddress(adapters: ReturnType<typeof networkInterfaces>) {
  const found = Object.entries(adapters).filter(([name]) => !/vEthernet|VMware|VirtualBox|WSL|^(bridge|utun|awdl|llw)\d/i.test(name))
    .flatMap(([, list]) => list ?? []).filter(i => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map(i => i.address);
  const vpn = (address: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address);
  return found.find(address => !vpn(address)) ?? found[0];
}
export function registerCollaborationTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('nexus_peers', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    const action = (args.action as string | undefined) ?? 'list';
          if (action === 'list') output = JSON.stringify({ status: 'done', peers: await listPeers(root) });
          else if (action === 'add') output = JSON.stringify({ status: 'done', peer: await addPeer(root, { name: required('name'), url: required('url'), outbound: args.outbound_token === undefined ? undefined : required('outbound_token'), allow: args.allow_mail === undefined && args.allow_chat === undefined ? undefined : { mail: args.allow_mail as boolean, chat: args.allow_chat as boolean } }) });
          else if (action === 'set') output = JSON.stringify({ status: 'done', peer: await setPeer(root, required('name'), { enabled: args.enabled as boolean | undefined, outbound: args.outbound_token === undefined ? undefined : required('outbound_token'), allow: { mail: args.allow_mail as boolean, chat: args.allow_chat as boolean, fleet: args.allow_fleet as boolean | undefined } }) });
          else if (action === 'remove') { await removePeer(root, required('name')); output = JSON.stringify({ status: 'done' }); }
          else throw new Error('Invalid action');
    return output;
  });
  registry.bind('nexus_webhooks', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    const action = (args.action as string | undefined) ?? 'status';
          if (action === 'configure') {
            const pick = (key: string) => args[key] as string[] | undefined;
            output = JSON.stringify({ status: 'done', config: await configureWebhooks(root, { events: pick('events'), projects: pick('projects'), notify: pick('notify'), forward: pick('forward'), forwardEvents: pick('forwardEvents') }) });
          } else if (action === 'status') {
            const address = receiverAddress(networkInterfaces());
            const port = Number(process.env.NEXUS_WEBHOOK_PORT || 8770);
            const recent = await fetch(`http://127.0.0.1:${process.env.NEXUS_MONITOR_PORT || 8769}/webhook-events`, { signal: AbortSignal.timeout(2000) }).then(r => r.json()).then(j => j.events).catch(() => null);
            output = JSON.stringify({ status: 'done', receiver_url: address ? `http://${address}:${port}/gitlab-webhook` : null, secret_file: 'secrets\\webhook-secret.txt', config: await loadWebhookConfig(root), recent_events: recent, recent_events_note: recent ? undefined : 'Monitor not reachable; start it to see recent events.' });
          } else throw new Error('Invalid action');
    return output;
  });
  registry.bind('nexus_events', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    const action = (args.action as string | undefined) ?? 'list';
          if (action === 'list') output = JSON.stringify({ status: 'done', ...listEvents() });
          else if (action === 'poll') output = JSON.stringify({ status: 'done', ...await pollEvents(root, { name: required('name'), arguments: args.arguments as Record<string, unknown> | undefined, cursor: args.cursor as string | null | undefined, maxAgeMs: args.max_age_ms as number | undefined, maxEvents: args.max_events as number | undefined }) });
          else throw new Error('Invalid action');
    return output;
  });
  registry.bind('nexus_mail', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask,traceId,spanId }) => {
    let output: string;
    const action = (args.action as string | undefined) ?? 'inbox';
          const credential=process.env.NEXUS_CONSUMER_TOKEN;
          if(['claim','renew','complete','fail','consumption','receipt_history'].includes(action)){
            const identity=consumerIdentity(root,credential);
            const context={agent:identity.agent,owner:consumerOwner,token:credential};
            if(action==='claim'){const claimed=claimMessage(root,context);return JSON.stringify({status:'done',result:claimed?'claimed':'no_work',...claimed});}
            if(action==='consumption'||action==='receipt_history')return JSON.stringify({status:'done',...consumptionView(root,{agent:identity.agent,recordId:args.record_id as string|undefined,limit:args.limit as number|undefined,before:args.before_seq as number|undefined})});
            return JSON.stringify({status:'done',receipt:advanceClaim(root,{...context,recordId:required('record_id'),generation:Number(args.generation),action:action==='complete'?'processed':action==='fail'?'failed':'renew',evidence:args.evidence_ref as string|undefined})});
          }
          if(credential&&['inbox','wait','mark_read'].includes(action))throw Error('Use the scoped consumption claim and receipt tools; human unread state is separate');
          if (action === 'send') output = JSON.stringify({ status: 'done', ...await sendMessage(root, { to: required('to'), kind: mailKind(args.kind), subject: args.subject as string | undefined, body: required('body', 64 * 1024),requestKey:args.request_key as string|undefined,queueOnly:true,trace:traceId,parentSpanId:spanId }) });
          else if (action === 'wait') {
            // Realtime without protocol support: hold the call until a peer message is unread, then return it.
            const end = Date.now() + Math.min(Math.max((args.timeout_ms as number | undefined) ?? 30000, 1000), 55000);
            let messages = await readMailbox(root, { box: 'in', unread: true });
            while (!messages.length && Date.now() < end) { await new Promise(r => setTimeout(r, 250)); messages = await readMailbox(root, { box: 'in', unread: true }); }
            output = JSON.stringify({ status: 'done', result: messages.length ? 'message' : 'timeout', messages });
          }
          else if(action==='status'){const id=required('message_id');output=JSON.stringify({status:'done',delivery:outboundStatus(root,id),processingReceipts:remoteHistory(root,id)});}
          else if(action==='retry')output=JSON.stringify({status:'done',delivery:retryOutbound(root,required('message_id'))});
          else if(action==='cancel')output=JSON.stringify({status:'done',delivery:cancelOutbound(root,required('message_id'))});
          else if (action === 'inbox' || action === 'outbox') output = JSON.stringify({ status: 'done', messages: await readMailbox(root, { box: action === 'inbox' ? 'in' : 'out', unread: args.unread_only === true, limit: args.limit as number | undefined }),...(action==='outbox'?{outbox:outboxStatus(root,{peer:args.to as string|undefined,limit:args.limit as number|undefined,beforeSeq:args.before_seq as number|undefined})}:{}) });
          else if (action === 'mark_read') { if (!Array.isArray(args.ids) || !args.ids.every(i => typeof i === 'string')) throw new Error('ids required'); await markRead(root, args.ids as string[]); output = JSON.stringify({ status: 'done' }); }
          else throw new Error('Invalid action');
    return output;
  });
}
