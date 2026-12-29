// What only an administrator of the Tailscale network can do: let devices in, keep them signed in, allow their networks, invite people.
// It uses the owner's own access key, saved in Settings under the name "tailscale". Only the window uses this, never an agent.
import { hasSavedKey, readSavedKey } from './jev-use/credential.mjs';

export const ADMIN_KEY = 'tailscale';
const API = 'https://api.tailscale.com/api/v2/';
const id = value => { if (!/^[\w-]{1,64}$/.test(value ?? '')) throw new Error('Unknown device.'); return value; };
const label = name => String(name ?? '').split('.')[0].toLowerCase();

async function ask({ key, fetcher }, method, path, body) {
  const response = await fetcher(API + path, { method, signal: AbortSignal.timeout(20_000), redirect: 'error', headers: { Authorization: 'Bearer ' + key, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  const text = await response.text(), json = (() => { try { return JSON.parse(text); } catch { return null; } })();
  if (response.status === 401) throw new Error('Tailscale does not accept the saved access key. It may have expired; make a new one and save it in Settings.');
  if (!response.ok) throw new Error('Tailscale: ' + (json?.message ?? 'HTTP ' + response.status));
  return json ?? {};
}
const ACTIONS = {
  async overview(to) {
    const [{ devices = [] }, settings] = await Promise.all([ask(to, 'GET', 'tailnet/-/devices?fields=all'), ask(to, 'GET', 'tailnet/-/settings').catch(() => null)]);
    return {
      devices: devices.map(d => ({ id: d.nodeId ?? d.id, name: label(d.name), host: d.hostname, os: d.os, user: d.user, created: d.created || null, waiting: d.authorized === false, never_expires: Boolean(d.keyExpiryDisabled), expires: d.keyExpiryDisabled ? null : d.expires || null,
        old_version: Boolean(d.updateAvailable), networks: (d.advertisedRoutes ?? []).map(network => ({ network, allowed: (d.enabledRoutes ?? []).includes(network) })) })),
      settings: settings && { approve_new_devices: Boolean(settings.devicesApprovalOn), update_devices: Boolean(settings.devicesAutoUpdatesOn), sign_in_days: settings.devicesKeyDurationDays ?? null },
    };
  },
  approve: (to, { device }) => ask(to, 'POST', `device/${id(device)}/authorized`, { authorized: true }),
  never_expire: (to, { device, on }) => ask(to, 'POST', `device/${id(device)}/key`, { keyExpiryDisabled: on === true }),
  sign_out: (to, { device }) => ask(to, 'POST', `device/${id(device)}/expire`),
  remove: (to, { device }) => ask(to, 'DELETE', `device/${id(device)}`),
  async network(to, { device, network, on }) {
    const now = await ask(to, 'GET', `device/${id(device)}/routes`);
    if (!now.advertisedRoutes?.includes(network)) throw new Error('This device no longer offers that network.');
    const rest = (now.enabledRoutes ?? []).filter(route => route !== network);
    return ask(to, 'POST', `device/${id(device)}/routes`, { routes: on === true ? [...rest, network] : rest });
  },
  async set(to, { setting, on }) {
    const field = { approve_new_devices: 'devicesApprovalOn', update_devices: 'devicesAutoUpdatesOn' }[setting];
    if (!field) throw new Error('Unknown setting.');
    return ask(to, 'PATCH', 'tailnet/-/settings', { [field]: on === true });
  },
  async invite(to, { device }) {
    const [made] = device ? await ask(to, 'POST', `device/${id(device)}/device-invites`, [{ multiUse: false, allowExitNode: false }]) : await ask(to, 'POST', 'tailnet/-/user-invites', [{ role: 'member' }]);
    return { link: made?.inviteUrl ?? null };
  },
  /** For a computer without a browser. It works once, for one day. */
  async join_key(to) {
    const made = await ask(to, 'POST', 'tailnet/-/keys', { description: 'Made in Nexus', expirySeconds: 86_400, capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true } } } });
    return { key: made.key, expires: made.expires };
  },
};
/** What the owner is asked first. */
export function adminQuestion({ action, name, network, on, setting }) {
  if (action === 'remove') return `Remove ${name} from your Tailscale network? It has to join again to come back.`;
  if (action === 'sign_out') return `Sign ${name} out of Tailscale? Nobody can reach it until someone signs in there again.`;
  if (action === 'network' && on) return `Let your devices reach ${network} through ${name}?`;
  if (action === 'never_expire' && on) return `Keep ${name} signed in without an end date?`;
  if (action === 'approve') return `Let ${name} join your Tailscale network?`;
  if (action === 'set' && setting === 'approve_new_devices' && !on) return 'Let new devices join without your approval?';
  return undefined;
}
export async function admin(args, { fetcher = fetch, has = () => hasSavedKey(ADMIN_KEY), read = () => readSavedKey(ADMIN_KEY) } = {}) {
  if (!Object.hasOwn(ACTIONS, args?.action)) throw new Error('Unknown action.');
  if (!has()) return { key_saved: false };
  const key = read();
  if (!key) throw new Error('The saved Tailscale access key cannot be read.');
  return { key_saved: true, ...await ACTIONS[args.action]({ key, fetcher }, args) };
}
