// What Tailscale offers on this computer: its devices, shared apps, folders and files, the route to the internet and its settings.
// The window (tailscale-api.mjs) and the tailscale_network tool both use this; with `device` the tool runs on another computer.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const mac = process.platform === 'darwin';
const places = process.platform === 'win32' ? ['C:\\Program Files\\Tailscale\\tailscale.exe']
  : ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/bin/tailscale'];
export const tailscaleExe = () => process.env.NEXUS_TAILSCALE || (places.find(existsSync) ?? places[0]);

const PAGE = /https:\/\/login\.tailscale\.com\/\S+/;
/** Runs one command. Never rejects: `ok` is false on an error, on a stop after `timeout`, and when Tailscale is not installed. */
export function cli(args, { timeout = 15_000, exe = tailscaleExe() } = {}) {
  return new Promise(resolve => {
    const result = { ok: false, missing: false, stopped: false, out: '', err: '' }, group = process.platform !== 'win32';
    const child = spawn(exe, args, { windowsHide: true, detached: group, stdio: ['ignore', 'pipe', 'pipe'] });
    // On a Mac the command starts the app's own program, so the whole group ends. A share left waiting would go live later by itself.
    const end = () => { try { if (group) process.kill(-child.pid, 'SIGKILL'); else child.kill(); } catch { /* already ended */ } };
    const timer = setTimeout(() => { result.stopped = true; end(); }, timeout);
    for (const [key, stream] of [['out', child.stdout], ['err', child.stderr]]) stream.setEncoding('utf8').on('data', text => {
      result[key] += text;
      // serve and funnel name the page that turns them on, then wait for it.
      if (['serve', 'funnel'].includes(args[0]) && /\s$/.test(result[key]) && PAGE.test(result[key])) end();
    });
    child.once('error', error => { clearTimeout(timer); resolve({ ...result, missing: error.code === 'ENOENT' }); });
    child.once('close', code => { clearTimeout(timer); resolve({ ...result, ok: code === 0 }); });
  });
}
const json = text => { try { return JSON.parse(text); } catch { return null; } };
/** The reason Tailscale gave, with the page that turns the feature on when it names one. */
function why(result) {
  if (result.missing) return 'Tailscale is not installed on this computer.';
  const text = (result.err + '\n' + result.out).trim(), link = PAGE.exec(text)?.[0];
  if (link) return `Tailscale needs this turned on once. Open ${link}`;
  if (result.stopped) return 'Tailscale did not answer in time.';
  return text.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 3).join(' ').slice(0, 400) || 'Tailscale refused this.';
}
const must = async (run, args, options) => { const result = await run(args, options); if (!result.ok) throw new Error(why(result)); return result.out; };

// ---- Devices -------------------------------------------------------------------------------------------------------------
const label = node => String(node.DNSName ?? '').split('.')[0].toLowerCase() || String(node.HostName).toLowerCase();
const real = date => date && !date.startsWith('0001') ? date : null;
function device(node, self) {
  return {
    name: label(node), os: node.OS, address: (node.TailscaleIPs ?? []).find(ip => ip.includes('.')) ?? null, online: Boolean(node.Online),
    mine: node.UserID === self.UserID && !node.Tags?.length, tags: node.Tags ?? [],
    // Tailscale opens a path only when there is traffic, so without one the path is unknown, not relayed.
    path: node.CurAddr ? 'direct' : node.PeerRelay ? 'peer relay' : node.Active && node.Relay ? 'relayed' : null,
    received: node.RxBytes ?? 0, sent: node.TxBytes ?? 0, networks: node.PrimaryRoutes ?? [],
    offers_exit: Boolean(node.ExitNodeOption), is_exit: Boolean(node.ExitNode), takes_files: node.TaildropTarget === 1,
    last_seen: node.Online ? null : real(node.LastSeen), sign_in_expires: real(node.KeyExpiry), expired: Boolean(node.Expired),
  };
}
async function read(run) {
  const result = await run(['status', '--json'], { timeout: 8000 }), status = result.ok ? json(result.out) : null;
  if (!status?.Self) throw new Error(result.ok ? 'Tailscale is not signed in on this computer.' : why(result));
  if (status.BackendState !== 'Running') throw new Error(`Tailscale is not connected on this computer (${status.BackendState}).`);
  return { status, peers: Object.values(status.Peer ?? {}).map(node => device(node, status.Self)) };
}
/** `tailscale get` prints a table of name and value. */
const table = text => Object.fromEntries(text.split('\n').slice(1).map(line => /^(\S+)\s*(.*?)\s*$/.exec(line)).filter(Boolean).map(([, key, value]) => [key, value]));
const SWITCHES = {
  use_names: ['accept-dns'], use_networks: ['accept-routes'], offer_exit: ['advertise-exit-node'], keep_local_network: ['exit-node-allow-lan-access'],
  block_incoming: ['shields-up'], auto_update: ['auto-update'], web_settings: ['webclient'], ssh: ['ssh'], app_connector: ['advertise-connector'], report_posture: ['report-posture'],
};
/** What the Tailscale app on a Mac cannot do: it refuses both. */
const missing = mac ? ['app_connector', ...(existsSync('/Applications/Tailscale.app') ? ['ssh'] : [])] : [];
async function settings(run) {
  const found = table(await must(run, ['get']));
  return {
    ...Object.fromEntries(Object.entries(SWITCHES).filter(([key]) => !missing.includes(key)).map(([key, [flag]]) => [key, found[flag] === 'true'])),
    exit: found['exit-node'] || null, relay_port: found['relay-server-port'] || null, networks: (found['advertise-routes'] || '').split(',').filter(Boolean),
  };
}

// ---- Shared apps -----------------------------------------------------------------------------------------------------------
const INTERNET_PORTS = [443, 8443, 10000];
/** Everything this computer shares, from `serve status --json`. */
export function sharesOf(config) {
  const rows = [];
  for (const [host, site] of Object.entries(config?.Web ?? {})) {
    const at = host.lastIndexOf(':'), port = Number(host.slice(at + 1)), secure = config.TCP?.[port]?.HTTPS !== false && !config.TCP?.[port]?.HTTP;
    for (const [path, handler] of Object.entries(site.Handlers ?? {})) rows.push({
      port, path, target: handler.Proxy ?? handler.Path ?? 'text', reach: config.AllowFunnel?.[host] ? 'internet' : 'devices',
      url: `${secure ? 'https' : 'http'}://${host.slice(0, at)}${port === (secure ? 443 : 80) ? '' : ':' + port}${path}`,
    });
  }
  for (const [port, entry] of Object.entries(config?.TCP ?? {})) if (entry.TCPForward) rows.push({ port: Number(port), path: null, target: entry.TCPForward, reach: Object.keys(config.AllowFunnel ?? {}).some(host => host.endsWith(':' + port)) ? 'internet' : 'devices', url: null });
  return rows;
}
const shares = async run => sharesOf(json(await must(run, ['serve', 'status', '--json'])) ?? {});
/** A port number, a page on this computer, or a folder or file. Never another computer, and never something that reads as an option. */
export function shareTarget(value) {
  const text = String(value ?? '').trim();
  if (/^\d{1,5}$/.test(text) && Number(text) > 0 && Number(text) < 65536) return 'http://127.0.0.1:' + text;
  if (/^https?(\+insecure)?:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?(\/[\w.~/-]*)?$/.test(text)) return text;
  if (isAbsolute(text) && existsSync(text)) return text;
  throw new Error('Share a port such as 3000, a page such as http://localhost:3000, or the full path of a folder or file on this computer.');
}
async function share(run, { target, path = '/', reach = 'devices' }) {
  const to = shareTarget(target);
  if (!/^\/[\w.~/-]*$/.test(path)) throw new Error('The path starts with / and has only letters, digits, dots and dashes.');
  if (!['devices', 'internet'].includes(reach)) throw new Error('reach is devices or internet.');
  const now = await shares(run), same = row => row.path === path && row.target === to;
  let port = 443;
  if (reach === 'internet') {
    // Tailscale opens a whole port to the internet, with everything on it. So an app goes public only on a port that holds nothing private.
    port = INTERNET_PORTS.find(p => now.some(row => row.port === p && row.reach === 'internet')) ?? INTERNET_PORTS.find(p => !now.some(row => row.port === p));
    if (!port) throw new Error('Ports 443, 8443 and 10000 already share something with your devices only, and opening one would publish that too. Stop sharing everything on one of them first.');
  }
  const taken = now.find(row => row.port === port && (row.path === path || row.path === null));
  if (taken && !same(taken)) throw new Error(`${path} is already used for ${taken.target}. Choose another path.`);
  await must(run, [reach === 'internet' ? 'funnel' : 'serve', '--bg', '--yes', '--https=' + port, '--set-path=' + path, to]);
  const made = (await shares(run)).find(row => row.port === port && same(row));
  if (!made) throw new Error('Tailscale accepted this but does not list the shared app.');
  return { shared: made };
}
async function unshare(run, { port, path }) {
  const row = (await shares(run)).find(r => r.port === Number(port) && (r.path ?? '') === (path ?? ''));
  if (!row) throw new Error('Nothing is shared there.');
  if (row.path === null) await must(run, ['serve', '--tcp=' + row.port, 'off']);
  else await must(run, [row.reach === 'internet' ? 'funnel' : 'serve', (row.url.startsWith('http://') ? '--http=' : '--https=') + row.port, '--set-path=' + row.path, 'off']);
  if ((await shares(run)).some(r => r.port === row.port && r.path === row.path)) throw new Error('Tailscale still lists the shared app.');
  return { stopped: row };
}

// ---- Folders, files, accounts -----------------------------------------------------------------------------------------------
const APP_FOLDERS = 'The Tailscale app on a Mac shares folders only from its own window: Tailscale menu, Settings, File sharing.';
async function folders(run) {
  if (mac) return { folders: [], note: APP_FOLDERS };
  const result = await run(['drive', 'list']);
  if (!result.ok) return { folders: [], note: /drive:share/.test(result.err + result.out) ? 'Folder sharing is off for your Tailscale network. Turn on drive:share and drive:access for your devices at https://login.tailscale.com/admin/acls' : why(result) };
  const lines = result.out.split('\n').filter(line => /[\\/]/.test(line) && !/^-+/.test(line));
  return { folders: lines.map(line => { const [name, ...rest] = line.trim().split(/\s{2,}/); return { name, path: rest.at(0) ?? '' }; }) };
}
async function accounts(run) {
  const result = await run(['switch', '--list']);
  return !result.ok ? [] : result.out.split('\n').slice(1).map(line => /^(\S+)\s+(\S+)\s+(.+?)(\*?)\s*$/.exec(line)).filter(Boolean).map(([, id, tailnet, account, active]) => ({ id, tailnet, account, active: active === '*' }));
}
const known = (peers, name) => {
  const wanted = String(name ?? '').toLowerCase(), found = peers.find(p => p.name === wanted || p.address === wanted);
  if (!found) throw new Error(`Unknown device ${wanted || '(none given)'}. Use action status to see the names.`);
  return found;
};
const network = value => /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(value) || /^[0-9a-f:]+\/\d{1,3}$/i.test(value);

const ACTIONS = {
  async status(run) {
    const { status, peers } = await read(run), self = device(status.Self, status.Self), [now, apps] = await Promise.all([settings(run).catch(() => null), shares(run).catch(() => [])]);
    return {
      this_device: { ...self, version: String(status.Version).split('-')[0], newer: status.ClientVersion?.LatestVersion && !status.ClientVersion.RunningLatest ? status.ClientVersion.LatestVersion : null,
        network: status.CurrentTailnet?.Name ?? null, names_ready: Boolean(status.CurrentTailnet?.MagicDNSEnabled), https_ready: Boolean(status.CertDomains?.length), admin: 'https://tailscale.com/cap/is-admin' in (status.Self.CapMap ?? {}) },
      settings: now, shared: apps, warnings: status.Health ?? [], devices: peers,
    };
  },
  async test(run, args) {
    const { peers } = await read(run), to = known(peers, args.name);
    const text = (await run(['ping', '--c=4', '--timeout=3s', to.address], { timeout: 20_000 })).out;
    const answers = [...text.matchAll(/pong from .*? via (\S+) in ([\d.]+)(ms|s|µs)/g)].map(([, via, n, unit]) => ({ via, ms: Number(n) * (unit === 's' ? 1000 : unit === 'ms' ? 1 : .001) }));
    if (!answers.length) return { name: to.name, answered: false };
    const last = answers.at(-1), relay = /^DERP\((\w+)\)/.exec(last.via)?.[1];
    return { name: to.name, answered: true, path: relay ? 'relayed' : last.via.startsWith('peer-relay') ? 'peer relay' : 'direct', ...(relay && { relay }), delay_ms: Math.round(last.ms * 10) / 10 };
  },
  async connection(run) {
    const found = json(await must(run, ['netcheck', '--format=json'], { timeout: 30_000 })) ?? {}, delay = found.RegionLatency?.[found.PreferredDERP];
    return { udp: Boolean(found.UDP), ipv4: Boolean(found.IPv4), ipv6: Boolean(found.IPv6), router_opens_ports: Boolean(found.UPnP || found.PMP || found.PCP),
      nearest_relay_ms: delay ? Math.round(delay / 1e5) / 10 : null, note: found.UDP ? null : 'This network blocks UDP, so connections go through a relay and are slower.' };
  },
  share, unshare,
  folders: run => folders(run),
  async share_folder(run, { name, path }) {
    if (mac) throw new Error(APP_FOLDERS);
    if (!/^[a-z_() ]{1,60}$/i.test(name ?? '') || !name.trim()) throw new Error('A folder name has only letters, spaces, _ and brackets.');
    if (!isAbsolute(String(path)) || !existsSync(path) || !statSync(path).isDirectory()) throw new Error('Give the full path of a folder on this computer.');
    const state = await folders(run);
    if (state.note) throw new Error(state.note);
    await must(run, ['drive', 'share', name.trim(), path]);
    return folders(run);
  },
  async unshare_folder(run, { name }) {
    if (mac) throw new Error(APP_FOLDERS);
    if (!(await folders(run)).folders.some(f => f.name === name)) throw new Error('No shared folder has this name.');
    await must(run, ['drive', 'unshare', name]);
    return folders(run);
  },
  async send_file(run, { name, path }) {
    const to = known((await read(run)).peers, name);
    if (!isAbsolute(String(path)) || !existsSync(path) || !statSync(path).isFile()) throw new Error('Give the full path of a file on this computer.');
    if (!to.takes_files) throw new Error(to.online ? `Tailscale sends files only between your own devices, and ${to.name} belongs to someone else or is a server.` : `${to.name} is offline.`);
    await must(run, ['file', 'cp', '--update-interval=0', path, to.address + ':'], { timeout: 30 * 60_000 });
    return { sent: path, to: to.name, bytes: statSync(path).size };
  },
  async exit(run, { name }) {
    if (!name) { await must(run, ['set', '--exit-node=']); return { settings: await settings(run) }; }
    const { peers } = await read(run), through = known(peers, name);
    if (!through.offers_exit) throw new Error(`${through.name} does not offer its internet connection. Turn that on there, then allow it at https://login.tailscale.com/admin/machines`);
    if (!through.online) throw new Error(`${through.name} is offline, so this computer would lose the internet.`);
    await must(run, ['set', '--exit-node=' + through.address, '--exit-node-allow-lan-access=true']);
    return { settings: await settings(run) };
  },
  async set(run, args) {
    const flags = [];
    for (const [key, value] of Object.entries(args.settings ?? {})) {
      if (missing.includes(key)) throw new Error(`The Tailscale app on a Mac cannot do this: ${key}.`);
      if (SWITCHES[key] && typeof value === 'boolean') flags.push(`--${SWITCHES[key][0]}=${value}`);
      else if (key === 'relay' && typeof value === 'boolean') flags.push('--relay-server-port=' + (value ? 40000 : ''));
      else if (key === 'networks' && Array.isArray(value) && value.every(network)) flags.push('--advertise-routes=' + value.join(','));
      else throw new Error(`Unknown setting or value: ${key}. Settings: ${[...Object.keys(SWITCHES), 'relay'].join(', ')} (true or false) and networks (a list such as 192.168.1.0/24).`);
    }
    if (!flags.length) throw new Error('settings names at least one setting.');
    await must(run, ['set', ...flags]);
    return { settings: await settings(run) };
  },
  async accounts(run) { return { accounts: await accounts(run) }; },
  async switch_account(run, { name }) {
    if (!(await accounts(run)).some(a => a.id === name)) throw new Error('Unknown account. Use action accounts to see the ids.');
    await must(run, ['switch', name], { timeout: 30_000 });
    return { accounts: await accounts(run) };
  },
  async who(run, { name }) {
    if (!/^[\d.]{7,15}$|^[0-9a-f:]{3,39}$/i.test(name ?? '')) throw new Error('name is a Tailscale address such as 100.64.0.5.');
    const found = json(await must(run, ['whois', '--json', name])) ?? {};
    return { address: name, device: found.Node?.ComputedName ?? null, os: found.Node?.Hostinfo?.OS ?? null, tags: found.Node?.Tags ?? [], user: found.UserProfile?.DisplayName ?? null };
  },
  async services(run) { return { text: (await must(run, ['service', 'list'])).trim().slice(0, 4000) }; },
  async lock(run) { const found = json(await must(run, ['lock', 'status', '--json'])) ?? {}; return { on: Boolean(found.Enabled), signed: found.NodeKeySigned ?? null, waiting: (found.FilteredPeers ?? []).map(p => p.Name) }; },
  async update(run) { await must(run, ['update', '--yes'], { timeout: 10 * 60_000 }); return { version: (await must(run, ['version'])).split('\n')[0].trim() }; },
};
export const TAILSCALE_ACTIONS = Object.keys(ACTIONS);

/** What the person is asked before it runs. Undefined for reading and for what is easily undone and stays between the owner's devices. */
export function tailscaleQuestion({ action, name, target, path, reach, settings: wanted = {} } = {}) {
  if (action === 'share' && reach === 'internet') return `Let anyone on the internet open ${target}${path && path !== '/' ? ' at ' + path : ''}?`;
  if (action === 'exit') return name ? `Send all internet traffic of this computer through ${name}?` : 'Stop sending internet traffic through another device?';
  if (action === 'share_folder') return `Share the folder ${path} on your Tailscale network?`;
  if (action === 'switch_account') return 'Switch Tailscale to another account? Devices of the current one can no longer reach this computer.';
  if (action === 'update') return 'Update Tailscale now? Connections drop for a moment.';
  if (action === 'set') return `Change these Tailscale settings: ${Object.entries(wanted).map(([key, value]) => key.replaceAll('_', ' ') + ' ' + (value === true ? 'on' : value === false ? 'off' : [value].flat().join(', '))).join('; ')}?`;
  return undefined;
}

/** Runs one action. `confirmed` says the person agreed to what tailscaleQuestion asks. */
export async function tailscale(args, { run = cli, confirmed = false } = {}) {
  const action = args?.action ?? 'status';
  if (!Object.hasOwn(ACTIONS, action)) throw new Error('Unknown action. Use ' + TAILSCALE_ACTIONS.join(', ') + '.');
  const question = tailscaleQuestion({ ...args, action });
  if (question && !confirmed) throw new Error('This needs the user\'s yes first: ' + question + ' Set confirm only when they agreed.');
  return ACTIONS[action](run, args);
}
