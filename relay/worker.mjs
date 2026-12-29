// Nexus internet relay (Cloudflare Worker + one Durable Object per mailbox). It moves sealed envelopes between a sender's
// HTTPS request and the receiver's outbound WebSocket, and keeps a sealed message for a receiver that is off. It holds no
// keys. Only what a sender posts to /keep/ is ever stored; calls through /box/<id> are never stored or replayed.
import { DurableObject } from 'cloudflare:workers';

const MAX_BYTES = 16 * 1024 * 1024; // tool answers can carry a file or a picture
const WAIT_MS = 30_000; // callers stop earlier when they want to; a long tool call asks again with the same id
// Kept messages, per mailbox. The free plan allows 5 GB in total and 100,000 written rows a day.
const DAY = 24 * 60 * 60_000;
const KEEP_MS = 7 * DAY; // a waiting message, and again the answer to it
const MAX_KEPT = 200; // waiting messages
const MAX_ROWS = 1000; // with the answers nobody has collected yet
const MAX_KEPT_BYTES = 16 * 1024 * 1024;
const MAX_ONE = 1024 * 1024;
const AGAIN_MS = 5 * 60_000; // a message without an answer is not offered again sooner while the connection stays

export default {
  async fetch(request, env) {
    const match = /^\/box\/([0-9a-f]{64})(?:(\/connect)|\/keep\/([0-9a-f]{64}))?$/.exec(new URL(request.url).pathname);
    if (!match) return new Response('Not found', { status: 404 });
    const [, id, connect, ticket] = match;
    if (connect) {
      // The mailbox id is the hash of its owner's secret, so only the owner can listen and nothing needs registering.
      const [protocol, secret] = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map(s => s.trim());
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret ?? ''));
      const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
      if (protocol !== 'nexus' || hex !== id || request.headers.get('Upgrade') !== 'websocket') return new Response('Forbidden', { status: 403 });
    } else if (!(ticket && ['GET', 'DELETE'].includes(request.method)) && (request.method !== 'POST' || Number(request.headers.get('Content-Length') ?? MAX_BYTES + 1) > (ticket ? MAX_ONE : MAX_BYTES))) {
      return new Response('Refused', { status: 400 });
    }
    return env.MAILBOX.get(env.MAILBOX.idFromName(id)).fetch(request);
  },
};

export class Mailbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.waiting = new Map();
    this.pushed = new Map(); // ticket -> when a kept message was last offered; forgotten when the object sleeps
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // A replaced or lost connection can still be listed while it closes.
  open(tag) { return this.ctx.getWebSockets(tag).filter(s => s.readyState === WebSocket.OPEN).at(-1); }

  async fetch(request) {
    if (request.headers.get('Upgrade') === 'websocket') return this.connect(request);
    const ticket = /\/keep\/([0-9a-f]{64})$/.exec(new URL(request.url).pathname)?.[1];
    if (ticket) return this.kept(ticket, request);
    const socket = this.open();
    if (!socket) return new Response('Peer offline', { status: 503 });
    const id = crypto.randomUUID();
    const sealed = await request.text();
    let timer;
    const reply = new Promise((resolve) => {
      this.waiting.set(id, { socket, resolve });
      timer = setTimeout(() => resolve(null), WAIT_MS);
    });
    socket.send(JSON.stringify({ id, sealed }));
    const answer = await reply;
    clearTimeout(timer);
    this.waiting.delete(id);
    return answer === null ? new Response('Peer did not answer', { status: 504 }) : new Response(answer);
  }

  async connect(request) {
    for (const old of this.ctx.getWebSockets()) old.close(4000, 'replaced');
    const [client, server] = Object.values(new WebSocketPair());
    // Only a receiver that says so takes kept messages; an older one would refuse them.
    const keep = new URL(request.url).searchParams.get('keep') === '1';
    this.ctx.acceptWebSocket(server, keep ? ['keep'] : []);
    if (keep !== Boolean(await this.ctx.storage.get('keep'))) await this.ctx.storage.put('keep', keep);
    if (keep) { this.pushed.clear(); this.pushAfter(server, 0); }
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'nexus' } });
  }

  // state: waiting (body = the sealed message), done (body = the receiver's sealed answer) or refused.
  sql(query, ...values) {
    if (!this.table) {
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS kept(ticket TEXT PRIMARY KEY, seq INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID');
      this.table = true;
    }
    return this.ctx.storage.sql.exec(query, ...values).toArray();
  }

  async kept(ticket, request) {
    const takes = Boolean(await this.ctx.storage.get('keep'));
    // Nothing is created for a mailbox whose owner never asked for kept messages.
    if (!takes) return new Response('This computer takes no kept messages', { status: 409 });
    this.sql('DELETE FROM kept WHERE expires<=?', Date.now());
    if (request.method === 'POST') return this.keep(ticket, request);
    if (request.method === 'DELETE') { this.sql('DELETE FROM kept WHERE ticket=?', ticket); return new Response(null, { status: 204 }); }
    const [row] = this.sql('SELECT seq, state, body FROM kept WHERE ticket=?', ticket);
    if (!row) return new Response('Not kept here', { status: 404 });
    if (row.state === 'done') return new Response(row.body);
    if (row.state === 'refused') return new Response('The receiver could not open it', { status: 410 });
    this.push(this.open('keep'), { ticket, body: row.body });
    return new Response('Waiting', { status: 202 });
  }

  async keep(ticket, request) {
    const body = await request.text();
    if (body.length > MAX_ONE) return new Response('Refused', { status: 400 });
    if (this.sql('SELECT 1 AS found FROM kept WHERE ticket=?', ticket).length) return new Response('Kept', { status: 202 });
    const [used] = this.sql("SELECT count(*) AS rows, coalesce(sum(state='waiting'),0) AS waiting, coalesce(sum(length(body)),0) AS bytes, coalesce(max(seq),0) AS seq FROM kept");
    if (used.rows >= MAX_ROWS || used.waiting >= MAX_KEPT || used.bytes + body.length > MAX_KEPT_BYTES) return new Response('Relay mailbox full', { status: 507 });
    const asked = Number(request.headers.get('X-Nexus-Until')), latest = Date.now() + KEEP_MS;
    const expires = asked > 0 ? Math.min(asked, latest) : latest;
    this.sql("INSERT INTO kept(ticket, seq, state, body, expires) VALUES(?,?,'waiting',?,?)", ticket, used.seq + 1, body, expires);
    await this.wakeBy(expires);
    this.push(this.open('keep'), { ticket, body });
    return new Response('Kept', { status: 202 });
  }

  push(socket, { ticket, body }) {
    if (!socket || Date.now() - (this.pushed.get(ticket) ?? 0) < AGAIN_MS) return;
    this.pushed.set(ticket, Date.now());
    socket.send(JSON.stringify({ kept: ticket, sealed: body }));
  }

  // One at a time and oldest first: the next one goes out when the receiver has answered.
  pushAfter(socket, seq) {
    const [next] = this.sql("SELECT ticket, body FROM kept WHERE state='waiting' AND seq>? AND expires>? ORDER BY seq LIMIT 1", seq, Date.now());
    if (next) this.push(socket, next);
  }

  // The row goes only when the receiver has answered, so a receiver that stops while taking a message gets it again.
  take(socket, { kept, reply, refused }) {
    const [row] = this.sql("SELECT seq, expires FROM kept WHERE ticket=? AND state='waiting'", kept);
    if (!row) return;
    if (typeof reply === 'string' || refused) this.sql('UPDATE kept SET state=?, body=?, expires=? WHERE ticket=?', refused ? 'refused' : 'done', refused ? '' : reply, row.expires + KEEP_MS, kept);
    this.pushAfter(socket, row.seq);
  }

  async wakeBy(at) {
    const planned = await this.ctx.storage.getAlarm();
    if (planned === null || at < planned) await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    this.sql('DELETE FROM kept WHERE expires<=?', Date.now());
    const [{ next }] = this.sql('SELECT min(expires) AS next FROM kept');
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  webSocketMessage(socket, data) {
    try {
      const message = JSON.parse(data);
      if (message.kept) return this.take(socket, message);
      this.waiting.get(message.id)?.resolve(String(message.sealed));
    } catch { /* ignore */ }
  }

  // Senders learn at once that the computer went away instead of waiting for the timeout.
  webSocketClose(socket) {
    for (const waiting of this.waiting.values()) if (waiting.socket === socket) waiting.resolve(null);
  }

  webSocketError(socket) { this.webSocketClose(socket); }
}
