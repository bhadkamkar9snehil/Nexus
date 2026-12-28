// Nexus releases for the Mac: the list from GitHub and GitLab, and a verified download that prefers another of the owner's computers.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { accountFolder } from '../data-folder.mjs';
import { readSavedKey } from '../jev-use/credential.mjs';
import { isNewer } from '../version.mjs';

const GITHUB = 'https://api.github.com/repos/bhadkamkar9snehil/Nexus/releases?per_page=30', DOWNLOADS = 'https://github.com/bhadkamkar9snehil/Nexus/releases/download/';
const GITLAB = ['http://10.2.6.112:8080', 'http://100.110.236.122:8080'], PROJECT = '/api/v4/projects/ssm%2Fshared-computer-use/releases?per_page=30';
const TOKEN = 'gitlab', STALE_MS = 7 * 86_400_000;
const versionOf = tag => tag.replace(/^v/, '');
export const archiveName = version => `Nexus-Harness-Setup-${version}-macos-arm64.tar.gz`;
const gitlabToken = () => { const token = readSavedKey(TOKEN); return token ? { 'PRIVATE-TOKEN': token } : {}; };

/** One release as the Updates page shows it. It can be installed only with a file at the expected place and a published checksum. */
export function readRelease(row, source) {
  const github = source === 'github', tag = String(row.tag_name ?? ''), notes = String((github ? row.body : row.description) ?? ''), file = archiveName(versionOf(tag));
  const asset = (github ? row.assets : row.assets?.links)?.find(item => item.name === file);
  const url = github ? asset?.browser_download_url : asset?.url;
  let sha256 = notes.split('\n').map(line => line.trim()).find(line => line.startsWith(`- ${file}: SHA256 `))?.split(' ').at(-1).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? '') || (github && asset?.digest && asset.digest !== 'sha256:' + sha256)) sha256 = undefined;
  const trusted = url && (github ? url === DOWNLOADS + tag + '/' + file : GITLAB.includes(new URL(url).origin));
  return { tag, name: row.name ?? '', date: (github ? row.published_at : row.released_at) ?? '', notes, source, file, url: trusted ? url : undefined, sha256 };
}
async function json(url, headers = {}) {
  const reply = await fetch(url, { headers: { 'User-Agent': 'nexus-updater', ...headers }, signal: AbortSignal.timeout(7000) });
  if (!reply.ok) throw new Error(reply.status === 401 || reply.status === 404 ? 'GitLab refused the request. Save a GitLab access token with read_api scope below.' : `${new URL(url).host} returned HTTP ${reply.status}.`);
  return reply.json();
}
/** Both sources at the same time. One may fail. */
export async function listReleases() {
  const sources = {
    github: () => json(GITHUB, { Accept: 'application/vnd.github+json' }),
    gitlab: () => Promise.any(GITLAB.map(host => json(host + PROJECT, gitlabToken()))).catch(error => { throw error.errors?.find(e => /token/.test(e.message)) ?? new Error('GitLab is unavailable.'); }),
  };
  const state = {}, releases = [];
  await Promise.all(Object.entries(sources).map(async ([source, read]) => {
    try { releases.push(...(await read()).map(row => readRelease(row, source))); state[source] = { ok: true, error: null }; }
    catch (error) { state[source] = { ok: false, error: error.message }; }
  }));
  releases.sort((a, b) => isNewer(a.tag, b.tag) ? -1 : isNewer(b.tag, a.tag) ? 1 : a.source.localeCompare(b.source));
  return { releases, sources: state };
}
export const installable = release => Boolean(release?.url && release.sha256);

export async function fileHash(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}
async function openDownload(release, from) {
  const headers = from ? { Range: `bytes=${from}-` } : {};
  const peer = await fetch(`http://127.0.0.1:8769/peer-installer?file=${release.file}&sha256=${release.sha256}`, { headers, signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (peer?.ok) return peer;
  const places = release.source === 'github' ? [[release.url, headers]] : GITLAB.map(host => [host + new URL(release.url).pathname, { ...headers, ...gitlabToken() }]);
  for (const [url, sent] of places) {
    const reply = await fetch(url, { headers: sent }).catch(() => null);
    if (reply?.ok) return reply;
  }
  throw new Error('The release could not be downloaded.');
}
/** Downloads to the staged folder, continues a broken download, and returns the path once the checksum matches. */
export async function download(release, progress = () => {}) {
  const folder = join(accountFolder(), 'staged'), path = join(folder, release.file), part = path + '.' + release.sha256.slice(0, 12) + '.part';
  await mkdir(folder, { recursive: true });
  for (const name of await readdir(folder)) {
    const info = await stat(join(folder, name));
    if (join(folder, name) !== path && join(folder, name) !== part && Date.now() - info.mtimeMs > STALE_MS) await rm(join(folder, name), { recursive: true });
  }
  if (await stat(path).catch(() => null) && await fileHash(path) === release.sha256) return path;
  const had = (await stat(part).catch(() => null))?.size ?? 0;
  const reply = await openDownload(release, had), resumed = reply.status === 206, start = Date.now();
  let received = resumed ? had : 0, shown = 0;
  const total = Number(reply.headers.get('content-length')) + received || null, before = received;
  await pipeline(reply.body, new Transform({ transform(chunk, _, done) {
    received += chunk.length;
    if (Date.now() - shown > 500) {
      shown = Date.now();
      const speed = (received - before) / Math.max(0.5, (shown - start) / 1000);
      progress({ message: 'Downloading', percent: total && Math.floor(received / total * 100), receivedBytes: received, totalBytes: total, bytesPerSecond: Math.round(speed), etaSeconds: total && Math.round((total - received) / speed) });
    }
    done(null, chunk);
  } }), createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
  if (await fileHash(part) !== release.sha256) { await rm(part); throw new Error('The downloaded release does not match its published checksum, so it was not installed.'); }
  await rename(part, path);
  return path;
}
