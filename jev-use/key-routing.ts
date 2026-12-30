import {secretsFolder} from '../data-folder.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readSavedKey } from './credential.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TypeSafeClient, type RequestOptions, type SystemOneRequest, type SystemOneResult, type Questions } from '@typesafe-ai/sdk';
import { JEV_MODEL, LIMITS } from './jev-policy.js';
import { noteVersion } from '../jev-version.mjs';

const context = new AsyncLocalStorage<{ tool: string; model?: string }>();
const root = join(import.meta.dirname, '..');

export function resolveToolKey(tool: string, mapping: Record<string, unknown>, fallback: string | undefined, load: (alias: string) => string | undefined) {
  const alias = mapping[tool];
  if (alias === undefined) return fallback;
  if (typeof alias !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(alias)) throw new Error('Invalid key alias for ' + tool);
  const key = load(alias);
  if (!key) throw new Error('Could not load configured key for ' + tool);
  return key;
}

export function toolKey(tool = context.getStore()?.tool ?? '') {
  const path = join(secretsFolder(root),'tool-keys.json');
  let mapping: unknown = {};
  try { if (existsSync(path)) mapping = JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new Error('Could not read tool key mapping'); }
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('Invalid tool key mapping');
  return resolveToolKey(tool, mapping as Record<string, unknown>, process.env.TYPESAFE_API_KEY, readSavedKey);
}

export function withToolKey<T>(tool: string, task: () => T): T { return context.run({ ...context.getStore(), tool }, task); }
/** Runs a task against a named model. Only the quality check compares versions; every tool uses the newest. */
export function withModel<T>(model: string, task: () => T): T { return context.run({ tool: '', ...context.getStore(), model }, task); }
export function requireJevKey() { const key=toolKey(); if(!key?.trim())throw new Error('Jev key not configured. Use deterministic Nexus tools or configure a TypeSafe key.');return key; }

/** The state is checked by the callers' own limits; its fields are plain JSON or images. */
type JevRequest<Q extends Questions> = Omit<SystemOneRequest<Q>, 'state'> & { state: unknown };
export type JevClient = { systemOne<const Q extends Questions>(request: JevRequest<Q>, options?: RequestOptions): PromiseLike<SystemOneResult<Q>> };
/** One client for every Jev call: the newest model, the SDK's own retries, and one time limit for the call as a whole. */
export function jevClient(totalMs: number = LIMITS.quickMs): JevClient {
  const chosen = context.getStore()?.model;
  const client = new TypeSafeClient({ apiKey: requireJevKey(), defaultModel: chosen ?? JEV_MODEL, timeout: totalMs, logLevel: 'off' });
  return { async systemOne(request, options) {
    // Image requests bring their own header and have their own limits.
    const long = !options?.headers && Buffer.byteLength(JSON.stringify(request)) > LIMITS.longBytes ? { headers: { 'TypeSafe-Danger-Zone-Long-Context': 'true' } } : {};
    const response = await client.systemOne(request as SystemOneRequest, { signal: AbortSignal.timeout(totalMs), ...long, ...options });
    if (!chosen) noteVersion(root, response.model);
    return response as any;
  } };
}
export async function optionalJev<T>(work:()=>Promise<T>):Promise<{status:'ranked';result:T}|{status:'unavailable';reason:string}>{
 try{return {status:'ranked',result:await work()};}catch{return {status:'unavailable',reason:'Jev key or service unavailable; returning local results'};}
}
