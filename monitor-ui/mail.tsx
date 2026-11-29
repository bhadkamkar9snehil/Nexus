import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from './data';
import { cn } from './utils';

export type Kind = 'chat' | 'mail';
export type Autonomy = 'safe' | 'full';
export type Responder = { enabled: boolean; autonomy: Autonomy; agentId?: string };
export type Peer = { name: string; url: string; enabled: boolean; paired: boolean; own: boolean; route?: 'lan' | 'tailscale' | 'relay'; online: boolean | null; allow: Record<Kind, boolean>; responder?: Partial<Responder> };
export type Info = { self: { name: string; addresses: string[]; tailscale: boolean }; peers: Peer[]; responder: Responder };
type InboxPeerInfo = Pick<Info, 'peers' | 'responder'>;
export type Msg = { id: string; trace?:string;task?:{id:string};result?:{id:string}; messageId?:string; requestKey?:string;deliveryState?:string; consumptionState?:string;consumptionEvidence?:string; confirmation?:string; attempts?:number; nextAttemptAt?:number;lastError?:string;expiresAt?:number; box: 'in' | 'out'; at: number; kind: Kind; subject?: string; body: string; read: boolean; hop?: number; targetAgent?: string; fromAgent?: string };
export type Summary = { peer: string; unread: number; latest: { at: number; box: Msg['box']; preview: string } };

export const field = 'w-full min-w-0 rounded-none border bg-surface px-2 py-1.5 text-sm';
export const time = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const peerStatus = (p: Peer) => !p.enabled ? 'Disabled' : !p.paired ? 'Pairing' : p.online === null ? 'Paired' : p.online ? 'Online' : 'Offline';

export async function api(path: string, body?: object) {
  const response = await fetch(apiUrl(path), body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nexus': '1' }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Request failed');
  return result;
}

export function Chip({ children, active = false }: { children: string; active?: boolean }) {
  return <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium', active ? 'bg-success-soft text-success' : 'bg-surface-3 text-muted-foreground')}>{children}</span>;
}

// Read-only polling never overlaps requests or publishes a response after the view changes.
export function usePoll(path:string,ms:number,onData:(value:any)=>void,onError:(error:unknown)=>void=()=>{},revision?:unknown){
  useEffect(()=>{
    let stopped=false,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{try{const value=await api(path);if(!stopped)onData(value);}catch(e){if(!stopped)onError(e);}finally{if(!stopped)timer=setTimeout(poll,ms);}};
    void poll();return()=>{stopped=true;clearTimeout(timer);};
  },[path,ms,revision]);
}

/** Computers known to this Nexus, refreshed every five seconds. */
export function usePeerInfo<View extends 'devices' | 'inbox' = 'devices'>(view?: View) {
  const [info, setInfo] = useState<(View extends 'inbox' ? InboxPeerInfo : Info) | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try { setInfo(await api(view === 'inbox' ? '/api/peers?view=inbox' : '/api/peers')); setError(''); } catch (e) { setError((e as Error).message); }
  }, [view]);
  usePoll(view === 'inbox' ? '/api/peers?view=inbox' : '/api/peers',5000,v=>{setInfo(v);setError('');},e=>setError((e as Error).message));
  return { info, error, reload };
}

/** Forwarded GitLab events arrive as mail whose body is a small JSON record; show them as one line, not as JSON. */
export function describe(m: Msg): { event: boolean; title?: string; detail: string } {
  const text = m.body.trim();
  if (m.kind === 'mail' && text.startsWith('{')) {
    try {
      const e = JSON.parse(text) as Record<string, unknown>;
      if (typeof e.kind === 'string' && typeof e.project === 'string') return { event: true, title: m.subject || String(e.title ?? 'Event'), detail: `${e.kind.replaceAll('_', ' ')} · ${e.project}` };
    } catch { /* not an event record: show the text */ }
  }
  return { event: false, title: m.kind === 'mail' ? m.subject : undefined, detail: m.body };
}
