// Tailscale in Nexus, against a stand-in for its command line, its web API and the other computers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { cli, sharesOf, shareTarget, tailscale, tailscaleQuestion, type Run } from '../../tailscale.mjs';
import { broadcasts, deviceAction, offered, sendUpload, wakePacket, wakeTargets, withNexus } from '../../device-actions.mjs';
import { admin, adminQuestion } from '../../tailscale-admin.mjs';
import { addPeer } from '../../peers.mjs';
import { createApprovals } from '../approvals.js';

const node = (name: string, last: number, more = {}) => ({ HostName: name, DNSName: name + '.net.ts.net.', OS: 'windows', UserID: 1, TailscaleIPs: ['100.64.0.' + last], Online: true, TaildropTarget: 1, LastSeen: '0001-01-01T00:00:00Z', ...more });
const STATUS = { Version: '1.104.7-t1', BackendState: 'Running', CertDomains: ['pc.net.ts.net'], CurrentTailnet: { Name: 'net', MagicDNSEnabled: true }, Self: node('pc', 1, { CapMap: { 'https://tailscale.com/cap/is-admin': null } }),
  Peer: { a: node('mac', 2, { OS: 'macOS', CurAddr: '1.2.3.4:41641' }), b: node('server', 3, { OS: 'linux', Tags: ['tag:x'], TaildropTarget: 9, ExitNodeOption: true }), c: node('phone', 4, { OS: 'iOS' }), d: node('old', 5, { Online: false, LastSeen: '2026-12-01T00:00:00Z', ExitNodeOption: true }) } };
const GET = 'NAME VALUE\naccept-dns   false\naccept-routes   true\nexit-node   \nrelay-server-port   \nadvertise-routes   10.1.0.0/24\n';
/** A Tailscale that keeps what it is told. */
function fake(web: Record<string, any> = {}) {
  const calls: string[][] = [], state: any = { TCP: {}, Web: web, AllowFunnel: {} };
  const answer = (out: string) => ({ ok: true, missing: false, stopped: false, out, err: '' });
  const run: Run = async args => {
    calls.push(args);
    if (args[0] === 'status') return answer(JSON.stringify(STATUS));
    if (args[0] === 'get') return answer(GET);
    if (args[0] === 'serve' && args[1] === 'status') return answer(JSON.stringify(state));
    if (args[0] === 'serve' || args[0] === 'funnel') {
      const port = args.find(a => a.startsWith('--https='))!.slice(8), path = args.find(a => a.startsWith('--set-path='))!.slice(11), host = 'pc.net.ts.net:' + port;
      if (args.at(-1) === 'off') { delete state.Web[host].Handlers[path]; if (!Object.keys(state.Web[host].Handlers).length) { delete state.Web[host]; delete state.AllowFunnel[host]; } return answer(''); }
      (state.Web[host] ??= { Handlers: {} }).Handlers[path] = { Proxy: args.at(-1) };
      if (args[0] === 'funnel') state.AllowFunnel[host] = true;
    }
    return answer('');
  };
  return { run, calls, last: () => calls.filter(c => c[1] !== 'status' && !['status', 'get'].includes(c[0])).at(-1) };
}

test('devices show how they are reached and what they accept', async () => {
  const { run } = fake(), found = await tailscale({ action: 'status' }, { run });
  assert.deepEqual(found.devices.map((d: any) => [d.name, d.path, d.takes_files, d.mine, d.last_seen]), [['mac', 'direct', true, true, null], ['server', null, false, false, null], ['phone', null, true, true, null], ['old', null, true, true, '2026-12-01T00:00:00Z']]);
  assert.equal(found.this_device.admin, true);
  assert.deepEqual([found.settings.use_networks, found.settings.use_names, found.settings.exit, found.settings.networks], [true, false, null, ['10.1.0.0/24']]);
});

test('an app goes to the owner\'s devices, and to the internet only on a port that holds nothing private', async () => {
  const mine = { 'pc.net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } }, 'pc.net.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:1' } } } };
  const { run } = fake(mine);
  assert.equal((await tailscale({ action: 'share', target: '3000', path: '/dev' }, { run })).shared.url, 'https://pc.net.ts.net/dev');
  await assert.rejects(tailscale({ action: 'share', target: '3000' }, { run }), /already used for http:\/\/127\.0\.0\.1:8787/);
  await assert.rejects(tailscale({ action: 'share', target: '3000', reach: 'internet' }, { run }), /needs the user's yes/);
  const open = (await tailscale({ action: 'share', target: '3000', reach: 'internet' }, { run, confirmed: true })).shared;
  assert.deepEqual([open.port, open.reach, open.url], [10000, 'internet', 'https://pc.net.ts.net:10000/']);
  const listed = (await tailscale({ action: 'status' }, { run })).shared;
  assert.deepEqual(listed.filter((r: any) => r.reach === 'internet').map((r: any) => r.port), [10000], 'nothing that was private became public');
  await tailscale({ action: 'unshare', port: 10000, path: '/' }, { run });
  assert.equal((await tailscale({ action: 'status' }, { run })).shared.length, 3);
  mine['pc.net.ts.net:10000' as keyof typeof mine] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:2' } } } as any;
  await assert.rejects(tailscale({ action: 'share', target: '3000', reach: 'internet' }, { run, confirmed: true }), /would publish that too/);
});

test('a target is something on this computer and never reads as an option', () => {
  assert.equal(shareTarget('3000'), 'http://127.0.0.1:3000');
  assert.equal(shareTarget('http://localhost:3000/a'), 'http://localhost:3000/a');
  for (const bad of ['', '0', '70000', '--bg', 'http://10.0.0.1:80', 'http://localhost.evil.com', 'relative/file', 'tcp://localhost:1']) assert.throws(() => shareTarget(bad), /Share a port/, bad);
  assert.deepEqual(sharesOf(null), []);
});

test('the internet route, settings and files are checked before Tailscale is told', async () => {
  const { run, last } = fake(), yes = { run, confirmed: true };
  await tailscale({ action: 'exit', name: 'server' }, yes);
  assert.deepEqual(last(), ['set', '--exit-node=100.64.0.3', '--exit-node-allow-lan-access=true']);
  await assert.rejects(tailscale({ action: 'exit', name: 'mac' }, yes), /does not offer/);
  await assert.rejects(tailscale({ action: 'exit', name: 'old' }, yes), /offline/);
  await tailscale({ action: 'exit' }, yes);
  assert.deepEqual(last(), ['set', '--exit-node=']);
  await tailscale({ action: 'set', settings: { use_names: true, relay: true, networks: ['192.168.1.0/24'] } }, yes);
  assert.deepEqual(last(), ['set', '--accept-dns=true', '--relay-server-port=40000', '--advertise-routes=192.168.1.0/24']);
  await assert.rejects(tailscale({ action: 'set', settings: { networks: ['--ssh'] } }, yes), /Unknown setting or value/);
  await assert.rejects(tailscale({ action: 'set', settings: { nonsense: true } }, yes), /Unknown setting/);
  const file = join(await mkdtemp(join(tmpdir(), 'nexus-ts-')), 'a.txt'); await writeFile(file, 'x');
  assert.deepEqual(await tailscale({ action: 'send_file', name: 'phone', path: file }, { run }), { sent: file, to: 'phone', bytes: 1 });
  await assert.rejects(tailscale({ action: 'send_file', name: 'server', path: file }, { run }), /only between your own devices/);
});

test('a refusal says why, with the page that turns the feature on', async () => {
  const says = (result: object): Run => async () => ({ ok: false, missing: false, stopped: false, out: '', err: '', ...result });
  await assert.rejects(tailscale({}, { run: says({ missing: true }) }), /not installed/);
  await assert.rejects(tailscale({ action: 'connection' }, { run: says({ stopped: true, out: 'Funnel is not enabled.\nhttps://login.tailscale.com/f/funnel?node=n1\n' }) }), /turned on once\. Open https:\/\/login\.tailscale\.com\/f\/funnel\?node=n1/);
});

test('an agent\'s risky call asks the person, a harmless one does not', () => {
  const approve = createApprovals(), form = { elicitation: { form: {} } };
  assert.ok('ask' in approve('tailscale_network', { action: 'share', target: '3000', reach: 'internet' }, form, undefined, undefined));
  for (const args of [{ action: 'status' }, { action: 'share', target: '3000' }, { action: 'test', name: 'mac' }]) assert.ok('args' in approve('tailscale_network', args, form, undefined, undefined));
  assert.match(tailscaleQuestion({ action: 'set', settings: { offer_exit: true } })!, /offer exit on/);
});

test('each device offers only what works with it', () => {
  const windows = process.platform === 'win32', on = { online: true, takes_files: true };
  assert.equal(offered({ ...on, os: 'windows' }, 'b').includes('screen'), windows);
  assert.deepEqual(offered({ ...on, os: 'iOS' }, null), ['file', 'test']);
  assert.deepEqual(offered({ online: true, takes_files: false, os: 'linux' }, null), ['terminal', 'test']);
  assert.deepEqual([offered({ online: false }, null), offered({ online: false }, null, ['aa'])], [[], ['wake']]);
});

test('actions on a paired computer go through Nexus, and it can be woken later', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nexus-dev-')), calls: any[] = [], opened: string[] = [], woken: string[][] = [];
  await addPeer(root, { name: 'macbook', url: 'http://100.64.0.2:8770', outbound: 'x'.repeat(24), own: true });
  let online = true;
  const list = async () => { const s = await tailscale({ action: 'status' }, { run: fake().run }); return { devices: s.devices.map((d: any) => d.name === 'mac' ? { ...d, online } : d) }; };
  const text = (value: unknown, isError = false) => ({ isError, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
  const call = async (_: string, device: string, name: string, args: any) => {
    calls.push([device, name, args]);
    if (name === 'tailscale_network') return text({ shared: [{ port: 443, url: 'https://mac/' }] });
    if (args.language === 'node') return text({ outcome: 'succeeded', output: JSON.stringify({ home: '/Users/x', user: 'x', cards: [{ mac: 'aa:bb:cc:dd:ee:ff', address: '10.9.0.4', netmask: '255.255.255.0' }, { mac: '00:00:00:00:00:00', address: '10.9.0.5', netmask: '255.255.255.0' }] }) });
    if (args.script === 'pmset displaysleepnow') return text({ outcome: 'failed', output: 'not allowed' });
    return text({ outcome: 'succeeded', output: 'ok', exit_code: 0 });
  };
  const options = { list, call, read: async () => 'copied', open: { link: async (u: string) => { opened.push(u); }, ssh: async (a: string) => { opened.push('ssh ' + a); } }, signal: async (c: string[]) => { woken.push(c); } };
  const act = (action: string, more = {}) => deviceAction(root, { action, name: 'mac', ...more }, options);
  assert.equal((await withNexus(root, (await list()).devices))[0].nexus, 'macbook');
  assert.deepEqual(await act('details'), { home: '/Users/x', shared: [{ port: 443, url: 'https://mac/' }] });
  await act('clipboard');
  assert.deepEqual([calls.at(-1)[0], calls.at(-1)[2].script, calls.at(-1)[2].stdin], ['macbook', 'LC_CTYPE=UTF-8 pbcopy', 'copied']);
  await act('terminal');
  assert.deepEqual(opened, ['ssh x@100.64.0.2'], 'as the user of that computer');
  assert.equal((await act('command', { text: 'uname' })).output, 'ok');
  await assert.rejects(act('lock'), /mac: not allowed/);
  await assert.rejects(act('wake'), /not possible/);
  await assert.rejects(deviceAction(root, { action: 'command', name: 'server', text: 'x' }, options), /not possible/);
  online = false;
  await assert.rejects(act('restart'), /offline/);
  await assert.rejects(act('wake'), /another network/);
  assert.deepEqual(woken, []);
  assert.deepEqual(wakeTargets(['aa:bb:cc:dd:ee:ff 10.9.0.255', 'old'], ['10.9.0.255', '10.8.0.255']), [['aa:bb:cc:dd:ee:ff', '10.9.0.255'], ['old', '10.9.0.255'], ['old', '10.8.0.255']]);
  online = true;
  assert.equal((await withNexus(root, (await list()).devices))[0].actions.includes('wake'), false);
  await act('sleep');
  assert.equal((await withNexus(root, (await list()).devices))[0].actions[0], 'wake', 'Tailscale still calls it online');
  assert.equal(wakePacket('aa:bb:cc:dd:ee:ff').length, 102);
  assert.deepEqual(broadcasts({ a: [{ family: 'IPv4', internal: false, address: '192.168.4.7', netmask: '255.255.254.0' }, { family: 'IPv4', internal: false, address: '100.64.0.1', netmask: '255.255.255.255' }] }), ['192.168.5.255']);
});

test('a share that waits for a page to be opened ends at once and leaves nothing running', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nexus-wait-')), here = process.cwd(), began = Date.now();
  // node stands in for Tailscale: `node funnel` runs funnel.js.
  await writeFile(join(folder, 'funnel.js'), "console.log('Open https://login.tailscale.com/f/funnel?node=x');setTimeout(()=>require('fs').writeFileSync('late',''),2500)");
  process.chdir(folder);
  try { const found = await cli(['funnel'], { exe: process.execPath }); assert.equal(found.ok, false); assert.match(found.out, /login\.tailscale/); } finally { process.chdir(here); }
  assert.ok(Date.now() - began < 2400);
  await new Promise(resolve => setTimeout(resolve, 3000));
  assert.equal(existsSync(join(folder, 'late')), false);
});

test('a dropped file is sent under its own name and leaves nothing behind', async () => {
  let path = '', body = '';
  const send = async (args: any) => { path = args.path; body = readFileSync(path, 'utf8'); return { to: args.name, bytes: body.length }; };
  assert.deepEqual(await sendUpload(Readable.from([Buffer.from('hello')]), { name: 'phone', file: '..\\..\\plan: 1.txt' }, { send }), { sent: 'plan_ 1.txt', to: 'phone', bytes: 5 });
  assert.equal(body, 'hello');
  assert.ok(!existsSync(dirname(path)));
  await assert.rejects(sendUpload(Readable.from([]), { name: 'phone', file: '..' }, { send }), /no usable name/);
});

test('administrator actions use the owner\'s key and ask first', async () => {
  const asked: any[] = [], key = { has: () => true, read: () => 'tskey-test' };
  const fetcher = (async (url: string, init: any) => {
    asked.push([init.method, url.slice(32), init.body && JSON.parse(init.body)]);
    assert.equal(init.headers.Authorization, 'Bearer tskey-test');
    if (url.includes('fields=all')) return Response.json({ devices: [{ nodeId: 'n1', name: 'New.net.ts.net', authorized: false, advertisedRoutes: ['10.0.0.0/24', '10.1.0.0/24'], enabledRoutes: ['10.1.0.0/24'], expires: '2027-01-01T00:00:00Z' }] });
    if (url.endsWith('/routes')) return Response.json({ advertisedRoutes: ['10.0.0.0/24', '10.1.0.0/24'], enabledRoutes: ['10.1.0.0/24'] });
    if (url.endsWith('/settings') && init.method === 'GET') return Response.json({ devicesApprovalOn: true });
    if (url.includes('n404')) return Response.json({ message: 'not found' }, { status: 404 });
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  const overview = await admin({ action: 'overview' }, { fetcher, ...key });
  assert.deepEqual([overview.devices[0].name, overview.devices[0].waiting, overview.settings.approve_new_devices], ['new', true, true]);
  assert.deepEqual(overview.devices[0].networks.map((n: any) => n.allowed), [false, true]);
  await admin({ action: 'network', device: 'n1', network: '10.0.0.0/24', on: true }, { fetcher, ...key });
  assert.deepEqual(asked.at(-1)[2], { routes: ['10.1.0.0/24', '10.0.0.0/24'] }, 'networks that were allowed stay allowed');
  await assert.rejects(admin({ action: 'network', device: 'n1', network: '9.9.9.0/24', on: true }, { fetcher, ...key }), /no longer offers/);
  await assert.rejects(admin({ action: 'approve', device: 'n404' }, { fetcher, ...key }), /not found/);
  await assert.rejects(admin({ action: 'remove', device: '../x' }, { fetcher, ...key }), /Unknown device/);
  assert.deepEqual(await admin({ action: 'overview' }, { fetcher, has: () => false }), { key_saved: false });
  assert.match(adminQuestion({ action: 'remove', name: 'new' })!, /Remove new/);
});
