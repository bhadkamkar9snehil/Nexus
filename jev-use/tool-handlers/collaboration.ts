import { networkInterfaces } from 'node:os';
import { answersTo, cancelOutbound, findMessage, outboundStatus, outboxStatus, retryOutbound } from '../../peer-message-store.mjs';
import { myAddress, readMine, waitMine } from '../../agents.mjs';
import { listPeers, addPeer, setPeer, removePeer, sendMessage, allAgents, selfName } from '../../peers.mjs';
import { loadWebhookConfig, configureWebhooks } from '../../webhook-config.mjs';
import { listEvents, pollEvents } from '../events-extension.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';


/** The address GitLab can send to: a real network adapter first, then a VPN address (100.64.0.0/10), never a virtual switch. */
export function receiverAddress(adapters: ReturnType<typeof networkInterfaces>) {
  const found = Object.entries(adapters).filter(([name]) => !/vEthernet|VMware|VirtualBox|WSL|^(bridge|utun|awdl|llw)\d/i.test(name))
    .flatMap(([, list]) => list ?? []).filter(i => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map(i => i.address);
  const vpn = (address: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address);
  return found.find(address => !vpn(address)) ?? found[0];
}
export function registerCollaborationTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('pair_computers', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    const action = (args.action as string | undefined) ?? 'list';
          if (action === 'list') output = JSON.stringify({ status: 'done', peers: await listPeers(root) });
          else if (action === 'add') output = JSON.stringify({ status: 'done', peer: await addPeer(root, { name: required('name'), url: required('url'), outbound: args.outbound_token === undefined ? undefined : required('outbound_token'), allow: args.allow_mail === undefined && args.allow_chat === undefined ? undefined : { mail: args.allow_mail as boolean, chat: args.allow_chat as boolean } }) });
          else if (action === 'set') output = JSON.stringify({ status: 'done', peer: await setPeer(root, required('name'), { enabled: args.enabled as boolean | undefined, outbound: args.outbound_token === undefined ? undefined : required('outbound_token'), allow: { mail: args.allow_mail as boolean, chat: args.allow_chat as boolean } }) });
          else if (action === 'remove') { await removePeer(root, required('name')); output = JSON.stringify({ status: 'done' }); }
          else throw new Error('Invalid action');
    return output;
  });
  registry.bind('gitlab_webhooks', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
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
  registry.bind('poll_events', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    const action = (args.action as string | undefined) ?? 'list';
          if (action === 'list') output = JSON.stringify({ status: 'done', ...listEvents() });
          else if (action === 'poll') output = JSON.stringify({ status: 'done', ...await pollEvents(root, { name: required('name'), arguments: args.arguments as Record<string, unknown> | undefined, cursor: args.cursor as string | null | undefined, maxAgeMs: args.max_age_ms as number | undefined, maxEvents: args.max_events as number | undefined }) });
          else throw new Error('Invalid action');
    return output;
  });
  registry.bind('message_agents', async ({ args, required, root, traceId, spanId }) => {
    const action = (args.action as string | undefined) ?? 'inbox', done = (answer: object) => JSON.stringify({ status: 'done', ...answer });
    const write = async (to: string, more: object = {}) => done(await sendMessage(root, { to, kind: 'conversation', subject: args.subject as string | undefined, body: required('body', 64 * 1024),
      requestKey: args.request_key as string | undefined, queueOnly: true, trace: traceId, parentSpanId: spanId, fromAgent: myAddress(), by: args.asked_by_user === true ? 'user' : undefined, ...more }));
    const delivery = () => outboundStatus(root, required('message_id'));
    switch (action) {
      case 'agents': { const me = myAddress(); return done({ you: me ? await selfName(root) + '/' + me : null, computers: await allAgents(root) }); }
      case 'send': return write(required('to'));
      case 'reply': {
        const message = findMessage(root, required('message_id'));
        if (!message || message.box !== 'in') throw new Error('No received message has this message_id');
        return write(message.peer + (message.fromAgent ? '/' + message.fromAgent : ''), { inReplyTo: message.messageId, thread: message.thread });
      }
      case 'inbox': return done({ messages: readMine(root, { all: args.all === true, limit: args.limit as number | undefined, summary: args.summary === true }) });
      case 'wait': {
        const messages = await waitMine(root, { answerTo: args.message_id as string | undefined, ms: (args.timeout_ms as number | undefined) ?? 30_000, summary: args.summary === true });
        return done({ result: messages.length ? 'message' : 'timeout', messages });
      }
      case 'status': {
        const sent = delivery(), compact = args.summary === true;
        return done({ delivery: sent, answers: sent ? answersTo(root, sent.messageId).map(m => {
          const base = { message_id: m.messageId, from: m.peer + (m.fromAgent ? '/' + m.fromAgent : '') };
          if (!compact) return { ...base, body: m.body };
          const text = String(m.body ?? '');
          return { ...base, body_preview: text.length > 240 ? text.slice(0, 240) + '...' : text, body_bytes: Buffer.byteLength(text), truncated: text.length > 240 };
        }) : [] });
      }
      case 'outbox': return done({ outbox: outboxStatus(root, { peer: args.to as string | undefined, limit: args.limit as number | undefined, beforeSeq: args.before_seq as number | undefined }) });
      case 'retry': return done({ delivery: retryOutbound(root, required('message_id')) });
      case 'cancel': return done({ delivery: cancelOutbound(root, required('message_id')) });
      default: throw new Error('Invalid action');
    }
  });
}
