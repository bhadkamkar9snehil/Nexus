import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export type Args = Record<string, unknown>;
export type Op = (args: Args) => Promise<unknown>;
export type Adapter = Record<string, Op>;

export const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SCHEME = { 'ws:': 'http:', 'wss:': 'https:', 'http:': 'http:', 'https:': 'https:' } as Record<string, string>;

// Every adapter attaches to a browser that already runs. It never launches one per request.
export function cdpUrl(args: Args): string {
  const raw = args.cdpUrl ?? process.env.NEXUS_CDP_URL ?? process.env.JEV_CDP_URL;
  if (typeof raw !== 'string') throw new Error('cdpUrl is required (or set NEXUS_CDP_URL)');
  const url = new URL(raw);
  if (!SCHEME[url.protocol] || !LOOPBACK.has(url.hostname)) throw new Error('cdpUrl must be a loopback http or ws URL');
  return `${SCHEME[url.protocol]}//${url.host}`;
}

export function text(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value) throw new Error(`${key} is required`);
  return value;
}

// Output files stay in one folder. The caller supplies a file name, never a path.
export function outputPath(name: unknown, fallback: string): string {
  const dir = process.env.NEXUS_BROWSER_TOOLS_OUT ?? join(tmpdir(), 'nexus-browser-tools');
  mkdirSync(dir, { recursive: true });
  return join(dir, basename(typeof name === 'string' && name ? name : fallback));
}

export function pageUrl(value: unknown): string {
  const url = new URL(typeof value === 'string' ? value : '');
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https URLs are allowed');
  return url.href;
}

export const clip = (value: string, max = 200_000) => (value.length > max ? `${value.slice(0, max)}...[truncated]` : value);
