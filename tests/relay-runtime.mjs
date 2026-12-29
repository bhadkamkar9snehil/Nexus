// Runs relay/worker.mjs under Node: the few parts of the Cloudflare runtime the Worker uses, over node:sqlite and a WebSocket
// pair in memory. No package is needed. `relayRuntime()` answers like the deployed Worker.
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({
  resolve: (specifier, context, next) => specifier === 'cloudflare:workers'
    ? { url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true }
    : next(specifier, context),
});

class Socket {
  readyState = 1;
  /** What the Worker sent to the receiver and the test has not read yet. */
  sent = [];
  onSend = () => {};
  send(data) { this.sent.push(data); this.onSend(data); }
  close() { this.readyState = 3; this.onClose?.(); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new Socket(); this[1] = new Socket(); } };
globalThis.WebSocketRequestResponsePair = class {};
// Node refuses a 101 answer, which the Worker gives for a WebSocket.
const RealResponse = globalThis.Response;
globalThis.Response = class extends RealResponse {
  constructor(body, init) {
    super(body, init?.status === 101 ? { ...init, status: 200 } : init);
    if (init?.status === 101) Object.defineProperties(this, { status: { value: 101 }, webSocket: { value: init.webSocket } });
  }
};

function context() {
  const database = new DatabaseSync(':memory:'), values = new Map(), sockets = [];
  let alarm = null;
  return {
    database,
    values,
    setWebSocketAutoResponse() {},
    acceptWebSocket: (socket, tags = []) => sockets.push({ socket, tags }),
    getWebSockets: tag => sockets.filter(s => !tag || s.tags.includes(tag)).map(s => s.socket),
    storage: {
      sql: {
        exec(query, ...args) {
          const statement = database.prepare(query);
          const rows = statement.all(...args);
          return { toArray: () => rows };
        },
      },
      get: async key => values.get(key),
      put: async (key, value) => { values.set(key, value); },
      getAlarm: async () => alarm,
      setAlarm: async at => { alarm = at; },
    },
  };
}

export async function relayRuntime() {
  const { default: worker, Mailbox } = await import('../relay/worker.mjs');
  const boxes = new Map();
  const env = {
    MAILBOX: {
      idFromName: name => name,
      get(name) {
        if (!boxes.has(name)) { const ctx = context(); boxes.set(name, { ctx, object: new Mailbox(ctx, env) }); }
        const { object } = boxes.get(name);
        return { fetch: request => object.fetch(request) };
      },
    },
  };
  return {
    boxes,
    /** fetch() against the relay. */
    fetch: (url, init = {}) => {
      const headers = new Headers(init.headers);
      if (init.body !== undefined) headers.set('Content-Length', String(Buffer.byteLength(init.body)));
      return worker.fetch(new Request(url, { method: init.method, headers, body: init.body }), env);
    },
    /** A stand-in for the WebSocket of relay-client.mjs, connected to this relay. */
    WebSocket: class {
      static OPEN = 1;
      constructor(url, [protocol, secret]) {
        const address = new URL(url.replace(/^ws/, 'http'));
        const id = /\/box\/([0-9a-f]{64})\/connect/.exec(address.pathname)[1];
        const connected = worker.fetch(new Request(address, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `${protocol}, ${secret}` } }), env);
        connected.then(response => {
          if (response.status !== 101) return this.onclose?.();
          const { ctx, object } = boxes.get(id);
          const server = ctx.getWebSockets().at(-1);
          this.server = server;
          const deliver = data => queueMicrotask(() => { if (server.readyState === 1) this.onmessage?.({ data }); });
          server.onSend = deliver;
          server.onClose = () => queueMicrotask(() => this.onclose?.());
          this.receive = data => (data === 'ping' ? deliver('pong') : object.webSocketMessage(server, data));
          this.object = object;
          this.onopen?.();
          for (const data of server.sent) deliver(data);
        });
      }
      send(data) { if (this.server?.readyState === 1) this.receive(data); }
      close() {
        if (!this.server || this.server.readyState !== 1) return;
        this.server.readyState = 3;
        this.object.webSocketClose(this.server);
        queueMicrotask(() => this.onclose?.());
      }
    },
  };
}
