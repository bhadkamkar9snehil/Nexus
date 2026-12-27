import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiUrl } from './data';
import { cn } from './utils';

export type Kind = 'chat' | 'mail';
export type Autonomy = 'safe' | 'full';
export type Responder = { enabled: boolean; autonomy: Autonomy; agentId?: string };
export type Peer = { name: string; url: string; enabled: boolean; paired: boolean; own: boolean; route?: 'lan' | 'tailscale' | 'relay'; online: boolean | null; allow: Record<Kind, boolean> & {fleet?:boolean;tools?:boolean}; responder?: Partial<Responder> };
export type Info = { self: { name: string; addresses: string[]; tailscale: boolean }; peers: Peer[]; responder: Responder };
type InboxPeerInfo = Pick<Info, 'peers' | 'responder'>;
export type Msg = { id: string; trace?:string;thread?:string;project?:string;task?:{id:string;kind?:string;acceptance?:string;deadline?:string|null;project?:string;full?:boolean;effort?:string};result?:{id:string;state?:string;runtime?:string;model?:string|null;executionMs?:number|null;usage?:{status?:string;inputTokens?:number|null;outputTokens?:number|null;reportedCostUsd?:number};workspaceEvidence?:{head?:string|null;branch?:string|null;dirty?:boolean};resumeAvailable?:boolean}; messageId?:string; requestKey?:string;deliveryState?:string; consumptionState?:string;consumptionEvidence?:string; confirmation?:string; attempts?:number; nextAttemptAt?:number;lastError?:string;expiresAt?:number; box: 'in' | 'out'; at: number; kind: Kind; subject?: string; body: string; read: boolean; hop?: number; targetAgent?: string; fromAgent?: string; senderProfile?: string };
export type Summary = { peer: string; unread: number; latest: { at: number; box: Msg['box']; preview: string } };

export const field = 'w-full min-w-0 rounded-none border bg-surface px-2 py-1.5 text-sm';
export const time = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const peerStatus = (p: Peer) => !p.enabled ? 'Disabled' : !p.paired ? 'Pairing' : p.online === null ? 'Paired' : p.online ? 'Online' : 'Offline';

// The last answer of every read. A page that is opened again shows it at once and refreshes behind it.
const lastAnswers = new Map<string, unknown>();
export const lastAnswer = (path: string) => lastAnswers.get(path) as any;
/** Shows the last answer to these reads before the first paint of a page. */
export function useLastAnswers(shown: Record<string, (value: any) => void>) {
  useLayoutEffect(() => { for (const [path, show] of Object.entries(shown)) if (lastAnswers.has(path)) show(lastAnswers.get(path)); }, []);
}
export async function api(path: string, body?: object) {
  const response = await fetch(apiUrl(path), body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nexus': '1' }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Request failed');
  if (body === undefined) lastAnswers.set(path, result);
  return result;
}

export function Chip({ children, active = false }: { children: string; active?: boolean }) {
  return <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium', active ? 'bg-success-soft text-success' : 'bg-surface-3 text-muted-foreground')}>{children}</span>;
}

// Read-only polling never overlaps requests or publishes a response after the view changes.
export function usePoll(path:string,ms:number,onData:(value:any)=>void,onError:(error:unknown)=>void=()=>{},revision?:unknown){
  const show=useRef(onData),failed=useRef(onError);show.current=onData;failed.current=onError;
  useLayoutEffect(()=>{if(lastAnswers.has(path))show.current(lastAnswers.get(path));},[path]);
  useEffect(()=>{
    let stopped=false,timer:ReturnType<typeof setTimeout>;
    // While the monitor still asks other computers, the page shows what is known and looks again soon.
    const poll=async()=>{let next=ms;try{const value=await api(path);if(value?.checking)next=Math.min(ms,700);if(!stopped)show.current(value);}catch(e){if(!stopped)failed.current(e);}finally{if(!stopped)timer=setTimeout(poll,next);}};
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

export type GitEvent={kind:string;project:string;title?:string;status?:string;pipelineId?:number;sha?:string;tag?:string;mrIid?:number;iid?:number;action?:string;labels?:string[];jobs?:{name:string;status:string;stage?:string}[]};
export function describe(m:Msg):{event:GitEvent|null;title?:string;detail:string}{
 if(m.kind==='mail'&&m.body.trimStart().startsWith('{')){
  try{
   const e=JSON.parse(m.body) as GitEvent;
   if(e&&typeof e.kind==='string'&&typeof e.project==='string')return {event:e,title:typeof e.title==='string'?e.title:m.subject,detail:e.kind.replaceAll('_',' ')+' · '+e.project};
  }catch{/* Ordinary mail, not an event. */}
 }
 return {event:null,title:m.kind==='mail'?m.subject:undefined,detail:m.body};
}
