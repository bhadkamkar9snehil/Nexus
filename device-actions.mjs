// What the owner can do with one device from the Devices page. Only the window uses this; agents have the tools themselves.
import { execFile, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { peersFolder } from './data-folder.mjs';
import { callDevice } from './jev-use/devices.mjs';
import { toolPeers } from './peers.mjs';
import { tailscale } from './tailscale.mjs';

const mac = process.platform === 'darwin', MAX_FILE = 4 * 1024 ** 3;
const start = (file, args, options) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', ...options });
  child.once('error', reject).once('spawn', () => { child.unref(); resolve(); });
});
/** Opens an address or program for the person at this computer. */
export const openers = {
  link: url => mac ? start('/usr/bin/open', [url]) : start('rundll32.exe', ['url.dll,FileProtocolHandler', url]),
  remoteDesktop: address => start('mstsc.exe', ['/v:' + address]),
  // Nexus runs without a window, so `start` opens one, and /k keeps it when ssh ends with an error.
  ssh: to => mac ? start('/usr/bin/open', ['ssh://' + to]) : start('cmd.exe', ['/d', '/c', 'start', 'cmd.exe', '/d', '/k', 'ssh.exe', to], { detached: false, windowsHide: true }),
};
// Without LC_CTYPE a Mac reads and writes accents and other scripts wrongly.
const clipboard = () => new Promise((resolve, reject) => {
  const [file, args] = mac ? ['/usr/bin/pbpaste', []] : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw']];
  execFile(file, args, { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, LC_CTYPE: 'UTF-8' } }, (error, out) => error ? reject(new Error('The clipboard could not be read.')) : resolve(mac ? out : out.replace(/\r?\n$/, '')));
});

const SCRIPTS = {
  windows: {
    clipboard: ['powershell', 'Set-Clipboard -Value ([Console]::In.ReadToEnd())'], lock: ['powershell', 'rundll32.exe user32.dll,LockWorkStation'],
    sleep: ['powershell', "Start-Process rundll32.exe 'powrprof.dll,SetSuspendState 0,1,0'"], restart: ['powershell', 'shutdown.exe /r /t 5'], shutdown: ['powershell', 'shutdown.exe /s /t 5'],
  },
  macOS: {
    clipboard: ['zsh', 'LC_CTYPE=UTF-8 pbcopy'], lock: ['zsh', 'pmset displaysleepnow'], sleep: ['zsh', '(sleep 2; pmset sleepnow) >/dev/null 2>&1 &!'],
    restart: ['zsh', `osascript -e 'tell application "System Events" to restart'`], shutdown: ['zsh', `osascript -e 'tell application "System Events" to shut down'`],
  },
};
const ASK = { restart: 'Restart', shutdown: 'Shut down', sleep: 'Put to sleep' };
/** The question for an action that ends what is open there. */
export const deviceQuestion = ({ action, name }) => ASK[action] && `${ASK[action]} ${name}?${action === 'sleep' ? '' : ' Work that is not saved there is lost.'}`;

// ---- Waking a computer -----------------------------------------------------------------------------------------------------
// A sleeping computer has no address, only its network card. The card numbers are kept from the last time it was looked at.
const cardsFile = root => join(peersFolder(root), 'device-cards.json');
const cards = root => readFile(cardsFile(root), 'utf8').then(JSON.parse).catch(() => ({}));
async function keepCards(root, name, found) {
  // Each card is kept with the broadcast address of its network: "aa:bb:cc:dd:ee:ff 192.168.1.255".
  const valid = found.filter(i => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(i?.mac) && !/^(00:){5}00$/.test(i.mac)).flatMap(i => broadcasts({ i: [{ ...i, family: 'IPv4' }] }).map(to => i.mac + ' ' + to)).slice(0, 8), known = await cards(root);
  if (!valid.length || JSON.stringify(known[name]) === JSON.stringify(valid)) return;
  await mkdir(peersFolder(root), { recursive: true });
  const temporary = `${cardsFile(root)}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ ...known, [name]: valid }));
  await rename(temporary, cardsFile(root));
}
export const wakePacket = card => Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(Buffer.from(card.replaceAll(':', ''), 'hex'))]);
/** The broadcast address of every network this computer is on. */
export const broadcasts = (interfaces = networkInterfaces()) => [...new Set(Object.values(interfaces).flat().filter(i => i?.family === 'IPv4' && !i.internal && !i.address.startsWith('100.'))
  .map(i => { const mask = i.netmask.split('.').map(Number); return i.address.split('.').map((part, n) => Number(part) | (255 ^ mask[n])).join('.'); }))];
/** Sends the signal to the networks a card was last on. A signal stays inside its network, so another one cannot be woken from here. */
export function wakeTargets(list, here = broadcasts()) {
  return list.flatMap(entry => { const [card, network] = entry.split(' '); return (network ? here.filter(to => to === network) : here).map(to => [card, to]); });
}
async function wake(targets) {
  const socket = createSocket('udp4');
  try {
    await new Promise((resolve, reject) => socket.once('error', reject).bind(0, resolve));
    socket.setBroadcast(true);
    for (const [card, address] of targets) await new Promise((resolve, reject) => socket.send(wakePacket(card), 9, address, error => error ? reject(error) : resolve()));
  } finally { socket.close(); }
}

/** Computers that were just put to sleep or shut down from here. Tailscale calls them online for some minutes more. */
const resting = new Map(), REST = 15 * 60_000;
/** What the Devices page offers for a device. `nexus` is its name in Nexus when it is the owner's own, paired computer. */
export function offered({ os, online, takes_files }, nexus, card, asleep = false) {
  if (!online) return card ? ['wake'] : [];
  const own = nexus && SCRIPTS[os] ? ['details', 'files', 'command', 'clipboard', 'settings', 'lock', 'sleep', 'restart', 'shutdown'] : [];
  // Remote Desktop comes with Windows and Screen Sharing with a Mac. From the other system neither opens without an extra app.
  const screen = os === 'windows' ? !mac : os === 'macOS' && mac;
  return [...(asleep && card ? ['wake'] : []), ...(screen ? ['screen'] : []), ...(os === 'linux' || os === 'macOS' ? ['terminal'] : []), ...(takes_files ? ['file'] : []), 'test', ...own];
}
export async function withNexus(root, devices) {
  const [peers, known] = await Promise.all([toolPeers(root), cards(root)]), hosts = peer => [peer.url, ...(peer.urls ?? [])].map(url => { try { return new URL(url).hostname; } catch { return ''; } });
  return devices.map(device => { const nexus = peers.find(p => hosts(p).includes(device.address))?.name ?? null; return { ...device, nexus, actions: offered(device, nexus, known[device.name], Date.now() - (resting.get(device.name) ?? 0) < REST) }; });
}

async function there(root, device, name, args, call = callDevice) {
  const answer = await call(root, device.nexus, name, args), text = answer?.content?.[0]?.text ?? '';
  if (!answer || answer.isError) throw new Error(text.slice(0, 300) || `${device.name}: it did not work`);
  resting.delete(device.name);
  try { return JSON.parse(text); } catch { return { text }; }
}
const ABOUT = "import{homedir,networkInterfaces,userInfo}from'node:os';console.log(JSON.stringify({home:homedir(),user:userInfo().username,cards:Object.values(networkInterfaces()).flat().filter(i=>!i.internal&&i.family==='IPv4'&&!i.address.startsWith('100.')).map(({mac,address,netmask})=>({mac,address,netmask}))}))";
/** The home folder, the user and the network cards of a computer. The cards are kept for waking it. */
async function about(root, device, call) {
  const { output } = await there(root, device, 'nexus_run_script', { language: 'node', script: ABOUT, label: 'Devices page' }, call);
  const { home = null, user = '', cards: found = [] } = (() => { try { return JSON.parse(output); } catch { return {}; } })();
  await keepCards(root, device.name, found);
  return { home, user };
}
/** A name in Downloads that is not taken yet. */
function inDownloads(name) {
  const folder = join(homedir(), 'Downloads'), end = extname(name), stem = basename(name, end);
  for (let n = 0; ; n++) { const path = join(folder, n ? `${stem} (${n})${end}` : name); if (!existsSync(path)) return path; }
}
const REMOTE = {
  async details(root, device, _, call) {
    const [apps, { home }] = await Promise.all([there(root, device, 'nexus_tailscale', { action: 'status' }, call).catch(() => null), about(root, device, call)]);
    return { home, shared: apps?.shared ?? [] };
  },
  async files(root, device, { path, offset }, call) {
    const { path: at, entries, next_offset } = await there(root, device, 'list_directory', { path: String(path ?? ''), offset: Number(offset) || 0, limit: 200 }, call);
    return { path: at, entries, next: next_offset };
  },
  async get_file(root, device, { path }, call) {
    const name = String(path ?? '').split(/[\\/]/).at(-1), local = inDownloads(name.replace(/[<>:"|?*\x00-\x1f]/g, '_') || 'file');
    await there(root, device, 'nexus_transfer_file', { action: 'download', path, local_path: local }, call);
    return { saved: local, folder: dirname(local) };
  },
  async command(root, device, { text }, call) {
    if (!String(text ?? '').trim()) throw new Error('Type a command.');
    const result = await there(root, device, 'nexus_run_script', { language: SCRIPTS[device.os].lock[0], script: String(text), wait_ms: 45_000, label: 'Devices page' }, call);
    return { output: result.output ?? '', outcome: result.outcome, exit_code: result.exit_code ?? null };
  },
};
/** What starts here: a program for the person at this computer, or the wake signal. */
const HERE = {
  async wake(root, { name }, { signal }) {
    const targets = wakeTargets((await cards(root))[name]);
    if (!targets.length) throw new Error(`${name} was last on another network, and a wake signal from this computer does not reach it.`);
    await signal(targets);
  },
  screen: (_, { os, address }, { open }) => os === 'macOS' ? open.link('vnc://' + address) : open.remoteDesktop(address),
  async terminal(root, device, { open, call }) {
    // Without a name ssh tries the user name of this computer.
    const { user } = device.nexus ? await about(root, device, call).catch(() => ({})) : {};
    await open.ssh((/^\w[\w.-]*$/.test(user ?? '') ? user + '@' : '') + device.address);
  },
  async settings(root, device, { open, call }) {
    await there(root, device, 'nexus_tailscale', { action: 'set', settings: { web_settings: true }, confirm: true }, call);
    await open.link(`http://${device.address}:5252`);
  },
};
/** Runs the script of an action on the other computer. */
async function runThere(root, device, action, { call, read }) {
  const [language, script] = SCRIPTS[device.os][action] ?? [], stdin = action === 'clipboard' ? await read() : undefined, rests = ['sleep', 'shutdown'].includes(action);
  if (!script) throw new Error('This is not possible with this device.');
  if (action === 'clipboard' && !stdin) throw new Error('The clipboard holds no text.');
  // The card is needed to wake it later, and can only be asked for now.
  if (rests) await about(root, device, call).catch(() => {});
  const result = await there(root, device, 'nexus_run_script', { language, script, ...(stdin && { stdin }), label: 'Devices page' }, call);
  if (result.outcome !== 'succeeded') throw new Error(`${device.name}: ${String(result.output ?? result.outcome).trim().slice(0, 300)}`);
  if (rests) resting.set(device.name, Date.now());
}
/** Runs one action on the device called `name`. */
export async function deviceAction(root, args, { list = () => tailscale({ action: 'status' }), open = openers, call, read = clipboard, signal = wake } = {}) {
  const { action, name } = args, [device] = await withNexus(root, (await list()).devices.filter(d => d.name === name)), use = { open, call, read, signal };
  if (!device) throw new Error('Unknown device.');
  if (!device.actions.includes(action === 'get_file' ? 'files' : action)) throw new Error(device.online ? 'This is not possible with this device.' : `${name} is offline.`);
  if (REMOTE[action]) return REMOTE[action](root, device, args, call);
  await (HERE[action] ? HERE[action](root, device, use) : runThere(root, device, action, use));
  return { done: true };
}

/** A file dropped on a device: kept in a new folder until Tailscale has sent it. */
export async function sendUpload(stream, { name, file }, { send = tailscale } = {}) {
  const safe = basename(String(file ?? '').replaceAll('\\', '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(0, 200);
  if (!safe || /^\.+$/.test(safe)) throw new Error('The file has no usable name.');
  const folder = await mkdtemp(join(tmpdir(), 'nexus-send-')), path = join(folder, safe);
  let size = 0;
  try {
    await pipeline(stream, async function* (chunks) { for await (const chunk of chunks) { if ((size += chunk.length) > MAX_FILE) throw new Error('Files up to 4 GB can be sent.'); yield chunk; } }, createWriteStream(path, { flags: 'wx' }));
    const { to, bytes } = await send({ action: 'send_file', name, path });
    return { sent: safe, to, bytes };
  } finally { await rm(folder, { recursive: true, force: true }); }
}
