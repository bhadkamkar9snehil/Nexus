import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, sep } from 'node:path';
import { SkillsExtension, skillEntry, type SkillFileEntry, type SkillFiles, type SkillReadResult, type SkillSource } from '@modelcontextprotocol/server/ext/skills';
import { accountFolder, peersFolder } from '../data-folder.mjs';
import { deviceSkills, ownDevices } from './devices.mjs';
import { skillFiles } from './skill-files.js';

type Entry = Awaited<ReturnType<SkillSource['list']>>['skills'][number];
/** Skill files, with a mark that changes when a file does (size and time), so an unchanged file is not read again. */
export type MarkedFiles = SkillFiles & { mark(path: string): string };
const BASE = 'skill://', PAGE = 100, FRESH_MS = 30_000, WAIT_MS = 6000;
const MIME: Record<string, string> = { '.md': 'text/markdown', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf' };

/** The folders where Codex and Claude keep the owner's skills. The first one that has a name wins. */
export const installedRoots = (home = homedir()) => ['.agents', '.claude', '.codex'].map(folder => join(home, folder, 'skills'));
const hidden = (name: string) => name.startsWith('.') || name === 'node_modules' || name === '__pycache__';
const isFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };
const names = (folder: string) => { try { return readdirSync(folder).filter(name => !hidden(name)); } catch { return []; } };

/** Installed skills as one folder. A skill may itself be a link (the shared library is linked); links inside one are not followed. */
export function installedSkillFiles(roots = installedRoots()): MarkedFiles {
  const folders = new Map<string, string>();
  const locate = (path: string) => {
    const [skill, ...rest] = path.split('/'), folder = folders.get(skill);
    if (!folder || rest.some(part => !part || part === '..' || part.includes('\\') || hidden(part))) throw new Error('No such skill file: ' + path);
    const full = join(folder, ...rest);
    if (rest.length && !realpathSync(full).startsWith(folder + sep)) throw new Error('A skill file must stay inside its skill');
    return full;
  };
  return {
    async list(dir) {
      if (!dir) {
        folders.clear();
        for (const root of roots) for (const name of names(root)) if (!folders.has(name) && isFile(join(root, name, 'SKILL.md'))) folders.set(name, realpathSync(join(root, name)));
        return [...folders.keys()].map(name => ({ name, kind: 'directory' }) as SkillFileEntry);
      }
      return readdirSync(locate(dir), { withFileTypes: true }).filter(entry => !hidden(entry.name))
        .map(entry => ({ name: entry.name, kind: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'unsupported' }));
    },
    async read(path) {
      const full = locate(path);
      if (!lstatSync(full).isFile()) throw new Error(path + ' is not a regular file');
      return new Uint8Array(readFileSync(full));
    },
    mark(path) { const full = locate(path), { size, mtimeMs } = statSync(full); return `${full}|${size}|${mtimeMs}`; },
  };
}

const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function content(uri: string, bytes: Uint8Array): SkillReadResult {
  const mimeType = MIME[extname(uri).toLowerCase()];
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return { text, mimeType: mimeType ?? 'text/plain' };
  } catch { /* not text */ }
  return { bytes, mimeType: mimeType ?? 'application/octet-stream' };
}
const filesOf = (entry: Entry) => Array.isArray(entry.resources) ? entry.resources : [];
const fileOf = (entries: readonly Entry[], uri: string) => entries.flatMap(filesOf).find(file => file.uri === uri);

interface Shelf { entries(): Promise<readonly Entry[]>; read(uri: string): Promise<SkillReadResult | undefined>; }

function save(path: string, folder: string, value: string) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { mkdirSync(folder, { recursive: true }); writeFileSync(temporary, value, { mode: 0o600 }); renameSync(temporary, path); }
  catch (error) { rmSync(temporary, { force: true }); console.error('Skill list not saved: ' + String(error)); }
}
function saved<T>(path: string): T | undefined { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } }

type Print = { digest: string; size: number };
async function under(files: SkillFiles, folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const { name, kind } of await files.list(folder)) {
    if (kind === 'file') found.push(`${folder}/${name}`);
    else if (kind === 'directory') found.push(...await under(files, `${folder}/${name}`));
    else throw new Error(`${folder}/${name} is a link or special file`);
  }
  return found;
}
/** One skill's entry. The SDK checks SKILL.md; the other files are read only when their mark is new. */
async function scan(files: MarkedFiles, name: string, print: (path: string) => Promise<Print>): Promise<Entry> {
  const main = name + '/SKILL.md', entry = await skillEntry(name, { 'SKILL.md': await files.read(main) }), rest = [];
  for (const path of await under(files, name)) if (path !== main) rest.push({ uri: BASE + path.split('/').map(encodeURIComponent).join('/'), ...await print(path) });
  return { ...entry, resources: [...filesOf(entry), ...rest] } as Entry;
}

/** The skills in a folder, each top-level folder one skill. An edited file gets a new digest, so digests always match what is read. */
export function folderShelf(files: MarkedFiles, prints = join(accountFolder(), 'skill-digests.json'), fresh = FRESH_MS): Shelf {
  let known: Entry[] | undefined, at = 0, running: Promise<Entry[]> | undefined, marks: Record<string, Print> | undefined;
  const load = async () => {
    marks ??= saved<Record<string, Print>>(prints) ?? {};
    const before = marks, now: Record<string, Print> = {}, found: Entry[] = [];
    let added = false;
    const print = async (path: string) => {
      const mark = files.mark(path);
      if (!before[mark]) { const bytes = await files.read(path); now[mark] = { digest: digest(bytes), size: bytes.byteLength }; added = true; }
      return now[mark] ??= before[mark];
    };
    for (const { name } of await files.list('')) {
      try { found.push(await scan(files, name, print)); }
      catch (error) { console.error(`Skill not served: ${name}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (added || Object.keys(now).length !== Object.keys(before).length) save(prints, dirname(prints), JSON.stringify(now));
    marks = now;
    return known = found;
  };
  const refresh = () => running ??= load().finally(() => { at = Date.now(); running = undefined; });
  const entries = async () => known && Date.now() - at < fresh ? known : refresh();
  return {
    entries,
    async read(uri) {
      for (const look of [entries, refresh]) {
        const file = fileOf(await look(), uri);
        if (!file) continue;
        const bytes = await files.read(decodeURIComponent(uri.slice(BASE.length))).catch(() => undefined);
        if (bytes && digest(bytes) === file.digest) return content(uri, bytes);
      }
      return undefined;
    },
  };
}

type Ask = (device: string, method: string, params: object) => Promise<any>;
const moved = (entry: Entry, from: string, to: string): Entry => {
  const move = (uri: string) => to + uri.slice(from.length);
  return { ...entry, uri: move(entry.uri), ...(Array.isArray(entry.resources) ? { resources: entry.resources.map(file => ({ ...file, uri: move(file.uri) })) } : {}) } as Entry;
};

/** The skills of another computer, under skill://<computer>/. The last known list is kept on disk, so a slow or sleeping computer never holds up a start. */
export function deviceShelf(device: string, ask: Ask, folder: string, changed: () => void, wait = WAIT_MS): Shelf {
  const base = `${BASE}${encodeURIComponent(device)}/`, list = join(folder, encodeURIComponent(device) + '.json');
  let known = saved<Entry[]>(list), at = 0, running: Promise<Entry[]> | undefined;
  const load = async () => {
    const found: Entry[] = [];
    let cursor: string | undefined;
    do {
      const page = await ask(device, 'skills/list', cursor ? { cursor } : {});
      found.push(...page.skills.filter((entry: Entry) => entry.uri.startsWith(BASE)).map((entry: Entry) => moved(entry, BASE, base)));
      cursor = page.nextCursor;
    } while (cursor);
    const before = JSON.stringify(known), after = JSON.stringify(found);
    known = found;
    if (before !== after) {
      save(list, folder, after);
      changed();
    }
    return found;
  };
  const refresh = () => running ??= load().finally(() => { at = Date.now(); running = undefined; });
  return {
    async entries() {
      if (Date.now() - at < FRESH_MS) return known ?? [];
      const answer = refresh().catch(() => known ?? []);
      if (known) return known;
      let timer: NodeJS.Timeout | undefined;
      try { return await Promise.race([answer, new Promise<Entry[]>(resolve => { timer = setTimeout(resolve, wait, []); })]); } finally { clearTimeout(timer); }
    },
    async read(uri) {
      if (!uri.startsWith(base)) return undefined;
      const answer = await ask(device, 'resources/read', { uri: BASE + uri.slice(base.length) }), file = answer.contents?.[0];
      if (!file) return undefined;
      const bytes = typeof file.blob === 'string' ? new Uint8Array(Buffer.from(file.blob, 'base64')) : new TextEncoder().encode(file.text);
      let published = fileOf(known ?? [], uri);
      if (published?.digest !== digest(bytes)) published = fileOf(await refresh(), uri); // edited there since it was listed
      if (published?.digest !== digest(bytes)) throw new Error(`${uri} changed on ${device} while it was read. Read it again.`);
      return typeof file.blob === 'string' ? { bytes, mimeType: file.mimeType } : { text: file.text, mimeType: file.mimeType };
    },
  };
}

function page<T>(items: T[], cursor?: string) {
  const start = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(start) || start < 0) throw new Error('Invalid cursor');
  return { items: items.slice(start, start + PAGE), ...(start + PAGE < items.length ? { nextCursor: String(start + PAGE) } : {}) };
}

/** Joins shelves into one catalog. A name is listed once, from the first shelf that has it and only when this computer lacks it; every skill can still be opened by its address. */
export function joinShelves(shelves: Shelf[], here: () => Set<string> = () => new Set()): SkillSource {
  const everything = async () => (await Promise.all(shelves.map(shelf => shelf.entries()))).flat();
  const listed = async () => {
    const own = new Set((await shelves[0].entries()).map(entry => entry.uri)), local = here(), seen = new Set<string>();
    return (await everything()).filter(entry => {
      const name = String(entry.frontmatter.name);
      if (seen.has(name) || (!own.has(entry.uri) && local.has(name))) return false;
      seen.add(name);
      return true;
    });
  };
  return {
    async list({ cursor }) { const { items, ...next } = page(await listed(), cursor); return { skills: items, ...next }; },
    async get(uri) { return (await everything()).find(entry => entry.uri === uri); },
    async read(uri) {
      for (const shelf of shelves) { const found = await shelf.read(uri); if (found) return found; }
      return undefined;
    },
    async readDirectory(uri, { cursor }) {
      const folder = uri.replace(/\/$/, '') + '/', children = new Map<string, any>();
      const entry = (await everything()).find(skill => folder.startsWith(skill.uri.slice(0, -'SKILL.md'.length)));
      for (const file of entry ? filesOf(entry) : []) {
        if (!file.uri.startsWith(folder)) continue;
        const [part, deeper] = file.uri.slice(folder.length).split('/'), name = decodeURIComponent(part);
        children.set(part, deeper === undefined ? { uri: file.uri, name, mimeType: MIME[extname(name).toLowerCase()] ?? 'application/octet-stream', size: file.size } : { uri: folder + part, name, mimeType: 'inode/directory' });
      }
      if (!children.size) return undefined;
      const { items, ...next } = page([...children.values()], cursor);
      return { resources: items, ...next };
    },
    async listResources() {
      return (await listed()).map(entry => ({ uri: entry.uri, name: String(entry.frontmatter.name), description: String(entry.frontmatter.description), mimeType: 'text/markdown', size: fileOf([entry], entry.uri)?.size }));
    },
  };
}

/** The skills that ship with Nexus. They change only with an update, so they are scanned once. */
function packagedShelf(files: SkillFiles): Shelf {
  const catalog = SkillsExtension.load(files), entries = async () => (await catalog).entries;
  catalog.catch(error => console.error('WARNING: the packaged skills are unavailable: ' + String(error)));
  return {
    entries: () => entries().catch(() => []),
    async read(uri) { return fileOf(await entries().catch(() => []), uri) ? content(uri, await files.read(decodeURIComponent(uri.slice(BASE.length)))) : undefined; },
  };
}

/** What this server serves: its own guide, and the skills of the owner's other computers. Another computer that asks gets the skills installed here. */
export function nexusSkills(root: string, changed: () => void): SkillsExtension {
  const packaged = packagedShelf(skillFiles(join(root, 'skills')));
  const others = process.env.NEXUS_REMOTE_CALL ? [folderShelf(installedSkillFiles())]
    : ownDevices(root).map((device: string) => deviceShelf(device, (name, method, params) => deviceSkills(root, name, method, params), join(peersFolder(root), 'skills'), changed));
  return new SkillsExtension({ source: joinShelves([packaged, ...others], () => process.env.NEXUS_REMOTE_CALL ? new Set() : new Set(installedRoots().flatMap(names))), cacheHint: { ttlMs: FRESH_MS, cacheScope: 'private' } });
}
