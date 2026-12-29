// Made-up devices, shared apps, Tailscale settings and apps for Home, Devices and Settings.
const now = Date.now(), hour = 3_600_000, day = 24 * hour, iso = ms => new Date(now + ms).toISOString();
const device = (name, os, last, extra = {}) => ({ name, os, address: '100.64.0.' + last, online: true, mine: true, tags: [], path: 'direct', received: 4_200_000 * last, sent: 1_100_000 * last, networks: [], offers_exit: false, is_exit: false,
  takes_files: true, last_seen: iso(-last * hour), sign_in_expires: iso(last * 9 * day), expired: false, nexus: null, actions: ['screen', 'file', 'test'], ...extra });
const nexus = ['screen', 'file', 'test', 'files', 'command', 'clipboard', 'details', 'settings', 'lock', 'sleep', 'restart', 'shutdown'];
const devices = [
  device('studio-pc', 'windows', 2, { nexus: 'studio-pc', actions: nexus, sign_in_expires: iso(9 * day) }),
  device('home-pc', 'windows', 3, { nexus: 'home-pc', online: false, path: null, actions: ['wake'] }),
  device('maria-laptop', 'windows', 4, { nexus: 'maria-laptop', mine: false, takes_files: false, path: 'relayed', actions: ['test'] }),
  device('garage-server', 'linux', 5, { networks: ['192.168.40.0/24'], offers_exit: true, actions: ['terminal', 'file', 'test'], sign_in_expires: null }),
  device('sample-ipad', 'iOS', 6, { actions: ['file', 'test'], path: null }), device('sample-phone', 'android', 7, { online: false, path: null, actions: [] })];
const settings = { use_names: true, use_networks: true, offer_exit: false, keep_local_network: true, block_incoming: false, auto_update: true, web_settings: false, ssh: false, app_connector: false, report_posture: false, exit: null, relay_port: null, networks: [] };
const accounts = [{ id: 'a1', account: 'owner@example.com', active: true }, { id: 'a2', account: 'team@example.com', active: false }];
export default {
  'GET /api/tailscale': { this_device: { ...device('my-mac', 'macOS', 1), version: '1.106.5', newer: null, network: 'example.ts.net', names_ready: true, https_ready: true, admin: true }, settings, warnings: [], devices,
    shared: [{ port: 443, path: '/', target: 'http://127.0.0.1:3000', reach: 'devices', url: 'https://my-mac.example.ts.net/' }, { port: 8443, path: '/demo', target: 'http://127.0.0.1:5173', reach: 'internet', url: 'https://my-mac.example.ts.net:8443/demo' }] },
  'POST /api/tailscale': ({ body }) => ({ connection: { note: 'Direct connections are possible.', nearest_relay_ms: 21 }, accounts: { accounts }, lock: { on: false, waiting: [] }, services: { text: '' },
    folders: { folders: [], note: 'Folder sharing is off for this network. Open https://login.tailscale.com/admin/acls' } })[body.action] ?? { ok: true },
  'GET /api/tailscale/admin': { key_saved: true, settings: { approve_new_devices: false, update_devices: true }, devices: [
    { id: 'n1', name: 'studio-pc', user: 'owner@example.com', waiting: false, never_expires: false, old_version: false, networks: [] },
    { id: 'n5', name: 'garage-server', user: 'owner@example.com', waiting: false, never_expires: true, old_version: true, networks: [{ network: '192.168.40.0/24', allowed: true }, { network: '0.0.0.0/0', allowed: false }] },
    { id: 'n9', name: 'new-tablet', user: 'maria@example.com', waiting: true, never_expires: false, old_version: false, networks: [] }] },
  'POST /api/tailscale/admin': { link: 'https://login.example.com/invite/made-up', key: 'made-up-key' },
  'POST /api/device': ({ body }) => ({ test: { answered: true, path: 'direct', delay_ms: 12 }, details: { home: 'C:\\Users\\sample', shared: [] }, command: { output: 'made-up output', exit_code: 0 },
    files: { path: body.path, entries: [{ name: 'Documents', type: 'directory' }, { name: 'notes.txt', type: 'file' }] } })[body.action] ?? { ok: true },
  'POST /api/device/file': { sent: 'notes.txt' },
  'GET /api/apps': { apps: [{ id: 'claude', name: 'Claude Code', installed: true, connected: true }, { id: 'codex', name: 'Codex', installed: true, connected: false }, { id: 'hermes', name: 'Hermes', installed: true, connected: false }, { id: 't3', name: 'T3 Code', installed: false, connected: false }] },
  'POST /api/apps': { message: 'Codex is connected. Restart it to see the Nexus tools.' },
};
