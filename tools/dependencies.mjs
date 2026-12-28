// Keeps everything Nexus ships on its newest stable release: npm packages, Node, ripgrep, UFFS, the Cua driver and WebView2.
// A release counts once it is a day old, which leaves time for a bad or hijacked one to be withdrawn.
//   node tools/dependencies.mjs check                 table of installed and newest versions
//   node tools/dependencies.mjs update                write the newest versions, lock file and checksums
//   node tools/dependencies.mjs update --test <cmd>   the same, and keep back only what makes <cmd> fail
//   node tools/dependencies.mjs carry <folder>        start from the versions of the last release, saved there, where they are newer
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.NEXUS_DEPENDENCY_ROOT ?? join(import.meta.dirname, '..'), DAY = 86_400_000;
const files = { package: join(root, 'jev-use/package.json'), lock: join(root, 'jev-use/package-lock.json'), runtimes: join(root, 'runtimes.json'), desktop: join(root, 'desktop/Nexus.Desktop.csproj') };
// Packages that only work together move, and are held back, as one.
const GROUPS = [['react', 'react-dom', '@types/react', '@types/react-dom'], ['tailwindcss', '@tailwindcss/cli'], ['@modelcontextprotocol/client', '@modelcontextprotocol/server'],
  ['@fontsource-variable/geist', '@fontsource-variable/geist-mono'], ['node', '@types/node']];
const WEBVIEW = 'Microsoft.Web.WebView2', numbers = text => text.split('.').map(Number);
const stable = version => /^\d+(\.\d+){2,3}$/.test(version);
export const compare = (a, b) => { const x = numbers(a), y = numbers(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0; };
const newest = versions => versions.sort(compare).at(-1);
const old = (time, now) => now - Date.parse(time) >= DAY;

async function get(url, type = 'json') {
  for (let attempt = 0; ; attempt++) {
    const github = url.startsWith('https://api.github.com/') && process.env.GH_TOKEN ? { Authorization: 'Bearer ' + process.env.GH_TOKEN } : {};
    const reply = await fetch(url, { headers: { 'User-Agent': 'nexus-dependencies', ...github }, signal: AbortSignal.timeout(120_000) }).catch(error => { if (attempt > 2) throw error; });
    if (reply?.ok) return type === 'bytes' ? Buffer.from(await reply.arrayBuffer()) : reply[type]();
    if (attempt > 2 || (reply && reply.status < 500 && reply.status !== 429)) throw new Error(`HTTP ${reply?.status} from ${new URL(url).host}`);
    await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
  }
}

export function newestPackage({ versions, time, 'dist-tags': tags }, now) {
  const ceiling = stable(tags.latest) ? tags.latest : undefined; // some projects publish the next major before calling it the latest
  return newest(Object.keys(versions).filter(v => stable(v) && !versions[v].deprecated && old(time[v], now) && (!ceiling || compare(v, ceiling) <= 0)));
}
/** A GitHub release and the checksums GitHub recorded for the files Nexus uses. */
export function newestRelease(releases, tag, assets, now) {
  const usable = releases.flatMap(release => {
    const version = tag.exec(release.tag_name)?.[1];
    if (!version || !stable(version) || release.draft || !old(release.published_at, now)) return [];
    const found = Object.entries(assets).map(([platform, name]) => {
      const file = release.assets.find(asset => asset.name === name(version)), sha256 = /^sha256:([a-f0-9]{64})$/.exec(file?.digest ?? '')?.[1];
      return sha256 && [platform, { url: file.browser_download_url, sha256 }];
    });
    return found.every(Boolean) ? [{ version, ...Object.fromEntries(found) }] : [];
  });
  return usable.sort((a, b) => compare(a.version, b.version)).at(-1);
}
const github = (repo, tag, assets) => async now => newestRelease(await get(`https://api.github.com/repos/${repo}/releases?per_page=100`), tag, assets, now);
const RUNTIMES = {
  async node(now) {
    const { version } = (await get('https://nodejs.org/dist/index.json')).filter(r => stable(r.version.slice(1)) && old(r.date, now)).map(r => ({ version: r.version.slice(1) })).sort((a, b) => compare(a.version, b.version)).at(-1);
    const base = `https://nodejs.org/dist/v${version}/`, sums = await get(base + 'SHASUMS256.txt', 'text');
    const file = name => ({ url: base + name, sha256: sums.split('\n').find(line => line.endsWith('  ' + name)).slice(0, 64) });
    return { version, 'win-x64': file(`node-v${version}-win-x64.zip`), 'darwin-arm64': file(`node-v${version}-darwin-arm64.tar.gz`) };
  },
  ripgrep: github('BurntSushi/ripgrep', /^(.+)$/, { 'win-x64': v => `ripgrep-${v}-x86_64-pc-windows-msvc.zip`, 'darwin-arm64': v => `ripgrep-${v}-aarch64-apple-darwin.tar.gz` }),
  uffs: github('skyllc-ai/UltraFastFileSearch', /^v(.+)$/, { 'win-x64': () => 'uffs-windows-x64-full.zip' }),
  // Cua marks every driver release as a pre-release, so stable means a plain numbered tag.
  cua: github('trycua/cua', /^cua-driver-rs-v(.+)$/, { 'win-x64': v => `cua-driver-rs-${v}-windows-x86_64-cli.zip`, 'darwin-arm64': v => `cua-driver-rs-${v}-darwin-arm64-cli.tar.gz` }),
};

const readState = () => ({ package: JSON.parse(readFileSync(files.package, 'utf8')), runtimes: JSON.parse(readFileSync(files.runtimes, 'utf8')), desktop: readFileSync(files.desktop, 'utf8') });
const webview = text => new RegExp(`Include="${WEBVIEW}" Version="([^"]+)"`).exec(text)[1];
/** Every dependency as {name, kind, current, newest, detail}. */
export async function survey(state = readState(), now = Date.now()) {
  const { dependencies, devDependencies } = state.package;
  const npm = Object.entries({ ...dependencies, ...devDependencies }).map(async ([name, current]) =>
    ({ name, kind: 'npm', current, newest: newestPackage(await get('https://registry.npmjs.org/' + name.replace('/', '%2f')), now) }));
  const runtimes = Object.entries(RUNTIMES).map(async ([name, find]) => {
    const detail = await find(now), current = state.runtimes[name]?.version ?? '0.0.0';
    return { name, kind: 'runtime', current, newest: detail?.version ?? current, detail };
  });
  const nuget = async () => {
    const { items } = await get(`https://api.nuget.org/v3/registration5-semver1/${WEBVIEW.toLowerCase()}/index.json`);
    const pages = await Promise.all(items.slice(-2).map(page => page.items ? page : get(page['@id'])));
    const usable = pages.flatMap(page => page.items).map(item => item.catalogEntry).filter(entry => stable(entry.version) && entry.listed !== false && old(entry.published, now));
    return { name: WEBVIEW, kind: 'nuget', current: webview(state.desktop), newest: newest(usable.map(entry => entry.version)) };
  };
  return (await Promise.all([...npm, ...runtimes, nuget()])).map(row => ({ ...row, newest: compare(row.newest, row.current) < 0 ? row.current : row.newest }));
}

function write(state, rows) {
  const next = structuredClone(state);
  for (const { name, kind, newest: version, detail } of rows) {
    if (kind === 'npm') for (const part of ['dependencies', 'devDependencies']) { if (next.package[part][name]) next.package[part][name] = version; }
    if (kind === 'runtime') next.runtimes[name] = detail;
    if (kind === 'nuget') next.desktop = next.desktop.replace(/(Include="Microsoft\.Web\.WebView2" Version=")[^"]+/, `$1${version}`);
  }
  writeFileSync(files.package, JSON.stringify(next.package, null, 2) + '\n');
  writeFileSync(files.runtimes, JSON.stringify(next.runtimes, null, 2) + '\n');
  writeFileSync(files.desktop, next.desktop);
}
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024, ...options });
/** Resolves every package again, also the indirect ones, among releases that are a day old. */
function lock() {
  rmSync(files.lock, { force: true });
  const reply = run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--before=' + new Date(Date.now() - DAY).toISOString()], { cwd: join(root, 'jev-use') });
  if (reply.status !== 0) throw new Error('npm could not resolve the packages: ' + (reply.stderr || reply.stdout).slice(-2000));
}
export function units(rows) {
  const left = new Map(rows.map(row => [row.name, row])), grouped = [];
  for (const names of [...GROUPS, ...rows.map(row => [row.name])]) {
    const unit = names.flatMap(name => left.has(name) ? [left.get(name)] : []);
    unit.forEach(row => left.delete(row.name));
    if (unit.length) grouped.push(unit);
  }
  return grouped;
}
/** Finds the largest working set: all updates at once, then halves of a set that fails. Returns {kept, held}. */
export function select(all, works) {
  const kept = [], held = [];
  const add = part => {
    if (!part.length) return;
    const failure = works([...kept, ...part].flat());
    if (!failure) kept.push(...part);
    else if (part.length === 1) held.push({ unit: part[0], output: failure });
    else { const half = Math.ceil(part.length / 2); add(part.slice(0, half)); add(part.slice(half)); }
  };
  add(all);
  return { kept: kept.flat(), held };
}

export async function update({ test, only, log = console.log } = {}) {
  const state = readState(), before = { lock: readFileSync(files.lock, 'utf8') };
  const rows = (await survey(state)).filter(row => compare(row.newest, row.current) > 0 && (!only || only.includes(row.name)));
  let lastTried, soundWithout;
  const works = part => {
    lastTried = part;
    try { write(state, part); lock(); } catch (error) { return String(error.message); }
    if (!test) return '';
    log(`Testing ${part.map(row => row.name).join(', ')}`);
    const reply = run(test, [], { shell: true, cwd: root, timeout: 30 * 60_000 });
    if (reply.status === 0) return '';
    const all = (reply.stdout + reply.stderr).trim() || 'exit code ' + reply.status;
    log(all);
    const output = all.slice(-3000);
    // An update is only to blame when Nexus passes without it.
    if (part.length && soundWithout === undefined) { const failure = works([]); soundWithout = !failure; if (failure) throw new Error('Nexus fails its checks without any update:\n' + failure); }
    return output;
  };
  const { kept, held } = select(units(rows), works);
  if (lastTried !== undefined && JSON.stringify(lastTried.map(r => r.name)) !== JSON.stringify(kept.map(r => r.name))) {
    write(state, kept);
    if (kept.length) lock(); else writeFileSync(files.lock, before.lock);
  }
  const brief = row => ({ name: row.name, from: row.current, to: row.newest });
  return { updated: kept.map(brief), held: held.map(({ unit, output }) => ({ packages: unit.map(brief), output })) };
}
/** A scheduled release cannot write to the repository, so its versions travel with the release and later ones start from them. */
export function carry(folder) {
  const state = readState(), read = name => readFileSync(join(folder, name), 'utf8'), shipped = { package: JSON.parse(read('package.json')), runtimes: JSON.parse(read('runtimes.json')), desktop: read('Nexus.Desktop.csproj') };
  const newer = (name, kind, current, version, detail) => version && compare(version, current) > 0 ? [{ name, kind, newest: version, detail }] : [];
  const versions = ({ dependencies, devDependencies }) => ({ ...dependencies, ...devDependencies });
  const rows = [...Object.entries(versions(state.package)).flatMap(([name, current]) => newer(name, 'npm', current, versions(shipped.package)[name])),
    ...Object.entries(state.runtimes).flatMap(([name, { version }]) => newer(name, 'runtime', version, shipped.runtimes[name]?.version, shipped.runtimes[name])),
    ...newer(WEBVIEW, 'nuget', webview(state.desktop), webview(shipped.desktop))];
  if (!rows.length) return rows;
  write(state, rows);
  if (JSON.stringify(readState().package) === JSON.stringify(shipped.package)) writeFileSync(files.lock, read('package-lock.json')); else lock();
  return rows;
}
export const checksum = () => createHash('sha256').update(['package', 'lock', 'runtimes'].map(name => readFileSync(files[name], 'utf8').replaceAll('\r\n', '\n')).join('\0')).digest('hex');

if (process.argv[1] === import.meta.filename) {
  const value = flag => { const at = process.argv.indexOf(flag); return at < 0 ? undefined : process.argv[at + 1]; };
  if (process.argv[2] === 'check') {
    const rows = await survey();
    for (const row of rows) console.log(row.name.padEnd(34), row.current.padEnd(14), row.newest.padEnd(14), compare(row.newest, row.current) > 0 ? 'UPDATE' : 'latest');
  } else if (process.argv[2] === 'update') {
    const result = await update({ test: value('--test'), only: value('--only')?.split(',') });
    const report = value('--report');
    if (report) writeFileSync(report, JSON.stringify(result, null, 1));
    for (const row of result.updated) console.log(`UPDATED ${row.name} ${row.from} -> ${row.to}`);
    for (const { packages, output } of result.held) console.log(`HELD ${packages.map(p => `${p.name} ${p.to}`).join(', ')}\n${output}`);
    if (!result.updated.length && !result.held.length) console.log('Everything is on its newest stable release.');
  } else if (process.argv[2] === 'carry') for (const row of carry(process.argv[3])) console.log(`CARRIED ${row.name} ${row.newest}`);
  else throw new Error('Use check, update or carry');
}
