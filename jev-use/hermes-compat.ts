/**
 * Hermes plugin compatibility preflight.
 * Parses the public reviewed catalog and inspects local plugin packages.
 * Inspection is read-only: no Python imports, shell execution, dependency installation
 * or plugin activation occurs here. The executable adapters are separate milestones.
 */
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseDocument } from 'yaml';
import { z } from 'zod';

const maxCatalogBytes = 12 * 1024 * 1024;
const maxManifestBytes = 128 * 1024;
const maxSkills = 200;
const shaSchema = z.string().regex(/^[a-f0-9]{40}$/i);
const slugSchema = z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
const catalogSchema = z.object({
  name: slugSchema,
  repo: z.string().min(12).max(500),
  sha: shaSchema,
  subdir: z.string().max(300).optional().nullable(),
  description: z.string().max(10_000).optional(),
  category: z.string().max(80).optional(),
  tier: z.enum(['official', 'verified', 'community']).optional(),
  platforms: z.array(z.string().max(32)).max(8).default([]),
  requires_hermes: z.string().max(80).optional().nullable(),
}).passthrough();

export type HermesCatalogEntry = z.infer<typeof catalogSchema> & {
  repoHost: string;
  safeSubdir: string;
  availableOnWindows: boolean;
};
export type HermesCatalogIndex = {
  generatedAt: string | null;
  entries: HermesCatalogEntry[];
  removed: string[];
  rejected: Array<{ index: number; reason: string }>;
};

function safeRepository(input: string): string {
  let parsed: URL;
  try { parsed = new URL(input); } catch { throw new Error('Invalid plugin repository URL'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      parsed.search || parsed.hash || parsed.port ||
      !['github.com', 'gitlab.com'].includes(parsed.hostname.toLowerCase())) {
    throw new Error('Repository must use an approved HTTPS Git host');
  }
  const segments = parsed.pathname.replace(/\/$/, '').split('/').filter(Boolean);
  if (segments.length < 2 || segments.some(part => !/^[A-Za-z0-9_.-]+$/.test(part) || part === '.' || part === '..')) {
    throw new Error('Invalid repository owner/name');
  }
  if (segments.length !== 2) throw new Error('Repository URL must identify one repository');
  return parsed.hostname.toLowerCase();
}

export function safeHermesSubdir(input: string | null | undefined): string {
  if (!input) return '';
  if (isAbsolute(input) || input.includes('\\') || input.startsWith('/') ||
      input.split('/').some(segment => segment === '' || segment === '.' || segment === '..' ||
        !/^[A-Za-z0-9_.-]+$/.test(segment))) {
    throw new Error('Unsafe Hermes plugin subdirectory');
  }
  return input;
}

export function normalizeHermesCatalogEntry(raw: unknown, removedNames: ReadonlySet<string> = new Set()): HermesCatalogEntry {
  const entry = catalogSchema.parse(raw);
  if (removedNames.has(entry.name.toLowerCase())) throw new Error('Plugin is on the Hermes removed list');
  const repoHost = safeRepository(entry.repo);
  const safeSubdir = safeHermesSubdir(entry.subdir);
  const platforms = entry.platforms.map(p => p.toLowerCase());
  const availableOnWindows = platforms.length === 0 || platforms.includes('windows');
  return { ...entry, repoHost, safeSubdir, availableOnWindows };
}

export function parseHermesCatalog(input: unknown): HermesCatalogIndex {
  const root = typeof input === 'string'
    ? (() => { if (Buffer.byteLength(input) > maxCatalogBytes) throw new Error('Catalog too large'); return JSON.parse(input); })()
    : input;
  if (!root || typeof root !== 'object' || Array.isArray(root) ||
      !Array.isArray((root as any).entries) || (root as any).entries.length > 10_000) {
    throw new Error('Invalid Hermes catalog structure');
  }
  const catalog = root as Record<string, any>;
  const removed = Array.isArray(catalog.removed)
    ? catalog.removed.filter((r: unknown) => r && typeof r === 'object' &&
        typeof (r as any).name === 'string').map((r: any) => String(r.name).toLowerCase()) : [];
  const removedNames = new Set(removed);
  const entries: HermesCatalogEntry[] = [];
  const rejected: Array<{ index: number; reason: string }> = [];
  const seen = new Set<string>();
  catalog.entries.forEach((raw: unknown, index: number) => {
    try {
      const entry = normalizeHermesCatalogEntry(raw, removedNames);
      if (seen.has(entry.name.toLowerCase())) throw new Error('Duplicate Hermes catalog name');
      seen.add(entry.name.toLowerCase());
      entries.push(entry);
    } catch (err) {
      const reason = err instanceof z.ZodError
        ? 'Invalid field: ' + (err.issues[0]?.path.join('.') || 'entry')
        : err instanceof Error ? err.message : 'Invalid catalog entry';
      rejected.push({ index, reason: reason.slice(0, 120) });
    }
  });
  return {
    generatedAt: typeof catalog.generated_at === 'string' ? catalog.generated_at.slice(0, 50) : null,
    entries, removed, rejected,
  };
}

export type HermesComponent = {
  kind: 'native-python' | 'portable-agent' | 'mcp' | 'skills' | 'desktop';
  state: 'requires_adapter' | 'unsupported' | 'invalid';
  detail: string;
};
export type HermesInspection = {
  root: string;
  name: string;
  components: HermesComponent[];
};

async function readInside(root: string, path: string): Promise<string | null> {
  const filename = resolve(root, path);
  if (!filename.startsWith(root + sep)) throw new Error('Manifest path escapes plugin root');
  try {
    const stat = await lstat(filename);
    if (stat.isSymbolicLink()) throw new Error('Symlinked plugin component refused');
    if (!stat.isFile()) throw new Error('Expected a regular plugin file');
    if (stat.size > maxManifestBytes) throw new Error('Plugin manifest too large');
    const real = await realpath(filename);
    if (!real.startsWith(root + sep)) throw new Error('Plugin component escapes installation root');
    return await readFile(filename, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function parseYamlManifest(text: string): Record<string, unknown> {
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) throw new Error('Invalid Hermes YAML manifest');
  const value = doc.toJS({ maxAliasCount: 0 });
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Hermes manifest must be an object');
  return value;
}

async function inspectSkills(root:string,components:HermesComponent[]){
  try {
    const directory = join(root, 'skills');
    const skillRoot = await lstat(directory);
    if (skillRoot.isSymbolicLink() || !skillRoot.isDirectory()) throw new Error('Invalid plugin skills directory');
    const entries = await readdir(directory, { withFileTypes: true });
    if (entries.length > maxSkills) throw new Error('Too many plugin skills');
    let skillCount = 0;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw new Error('Symlinked plugin skill refused');
      if (!entry.isDirectory() || !slugSchema.safeParse(entry.name).success) continue;
      const skill = await readInside(root, join('skills', entry.name, 'SKILL.md'));
      if (skill !== null) skillCount++;
    }
    if (skillCount) components.push({ kind: 'skills', state: 'requires_adapter', detail: skillCount + ' portable skill(s)' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
export async function inspectHermesPluginDirectory(path: string): Promise<HermesInspection> {
  const root = await realpath(path);
  const stats = await lstat(path);
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error('Invalid Hermes plugin folder');
  const components: HermesComponent[] = [];
  const native = await readInside(root, 'plugin.yaml');
  const portable = await readInside(root, 'plugin.json');
  const mcp = await readInside(root, 'mcp.json');
  const desktop = await readInside(root, 'desktop/plugin.js');
  const name = root.split(/[\\/]/).filter(Boolean).at(-1) || 'unknown';
  if (native !== null) {
    try {
      const parsed = parseYamlManifest(native);
      if (typeof parsed.name !== 'string' || !slugSchema.safeParse(parsed.name).success) {
        throw new Error('Missing valid native plugin name');
      }
      const moduleFile = await readInside(root, '__init__.py');
      components.push(moduleFile === null
        ? { kind: 'native-python', state: 'invalid', detail: 'Python register module missing' }
        : { kind: 'native-python', state: 'requires_adapter', detail: 'Requires a compatible Hermes Python process' });
    } catch { components.push({ kind: 'native-python', state: 'invalid', detail: 'Invalid native plugin manifest' }); }
  }
  if (portable !== null) {
    try {
      const parsed = JSON.parse(portable);
      if (!parsed || typeof parsed !== 'object' || !slugSchema.safeParse(parsed.name).success) {
        throw new Error('Invalid portable plugin name');
      }
      components.push({ kind: 'portable-agent', state: 'requires_adapter', detail: 'Agent Plugins v1 adapter required' });
    } catch { components.push({ kind: 'portable-agent', state: 'invalid', detail: 'Invalid portable plugin manifest' }); }
  }
  if (mcp !== null) {
    try {
      const cfg = JSON.parse(mcp);
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) ||
          !Object.keys(cfg).some(key => ['mcpServers','servers'].includes(key))) {
        throw new Error('Invalid portable MCP manifest');
      }
      components.push({ kind: 'mcp', state: 'requires_adapter', detail: 'MCP provider adapter required' });
    } catch { components.push({ kind: 'mcp', state: 'invalid', detail: 'Invalid portable MCP manifest' }); }
  }
  await inspectSkills(root,components);
  if (desktop !== null) {
    components.push({ kind: 'desktop', state: 'unsupported', detail: 'Hermes Desktop SDK requires a separate Nexus UI adapter' });
  }
  if (!components.length) throw new Error('No Hermes plugin components found');
  return { root, name, components };
}
