import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Bell, Bot, Monitor, Search, Send, Settings2 } from 'lucide-react';
import { Button } from './upstream/button';
import { cn } from './utils';
import { Chip, Kind, Msg, Peer, Summary, api, describe, field, peerStatus, time, usePeerInfo } from './mail';
import { RichMessage } from './rich-message';

// A messaging page: the list and the thread fill the window, the thread scrolls inside, the composer stays put.
export function InboxView({ peer, open }: { peer: string; open: (name: string) => void }) {
  const { info, error } = usePeerInfo('inbox');
  const [query, setQuery] = useState('');
  const [showOutbox,setShowOutbox]=useState(false);
  const [showProcessing,setShowProcessing]=useState(false);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [thread, setThread] = useState<{ peer: string; messages: Msg[] }>();
  const [mailError, setMailError] = useState('');
  const [mobileThread, showMobileThread] = useState(false);
  const [revision, refreshMail] = useState(0);
  const history = useRef<HTMLDivElement>(null);
  const last = useRef('');

  const peers = info?.peers ?? [];
  const byPeer = new Map(summaries.map(s => [s.peer, s]));
  const recent = (p: Peer) => byPeer.get(p.name)?.latest.at ?? 0;
  const ordered = [...peers].sort((a, b) => recent(b) - recent(a));
  const active = peers.find(p => p.name === peer) ?? (info && window.matchMedia('(min-width: 768px)').matches ? ordered[0] : undefined);
  const activeName = active?.paired ? active.name : '';
  const messages = activeName && thread?.peer === activeName ? thread.messages : undefined;
  const newest = messages?.at(-1)?.id;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (activeName) {
          const { messages }: { messages: Msg[] } = await api('/api/mail?peer=' + encodeURIComponent(activeName));
          if (stopped) return;
          setThread({ peer: activeName, messages });
          if (!document.hidden && (window.matchMedia('(min-width: 768px)').matches || mobileThread)) {
            const ids = messages.filter(m => m.box === 'in' && !m.read).map(m => m.id);
            if (ids.length) await api('/api/mail/read', { ids });
          }
        }
        const { threads } = await api('/api/mail?summary');
        if (!stopped) { setSummaries(threads); setMailError(''); }
      } catch (e) { if (!stopped) setMailError((e as Error).message); }
      finally { if (!stopped) timer = setTimeout(poll, 2000); }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [activeName, mobileThread, revision]);

  // A refresh must never move the page or interrupt reading older messages: only a new newest message scrolls to the bottom.
  useEffect(() => {
    const key = activeName + ':' + (newest ?? '');
    const box = history.current;
    if (box?.clientHeight && key !== last.current) { last.current = key; box.scrollTop = box.scrollHeight; }
  }, [activeName, newest, mobileThread]);

  if(showProcessing)return <ProcessingPanel close={()=>setShowProcessing(false)}/>;
  if(showOutbox)return <OutboxPanel close={()=>setShowOutbox(false)}/>;
  if (!info) return <p role="status" className="text-sm text-muted-foreground">{error || 'Loading…'}</p>;
  if (!peers.length) return <div className="rounded-2xl border bg-canvas p-8 text-center">
    <p className="text-sm font-medium">No computers paired yet</p>
    <p className="mt-1 text-xs text-muted-foreground">Messages from paired computers appear here.</p>
    <button type="button" className="mr-3 underline" onClick={()=>setShowOutbox(true)}>Outgoing delivery</button><button type="button" className="border-b p-3 text-left text-sm font-medium hover:bg-surface-2" onClick={()=>setShowProcessing(true)}>Agent processing</button>
    <a href="#/peers" className="mt-4 inline-flex h-8 items-center rounded-lg border px-3 text-xs font-medium hover:bg-surface-2">Pair a computer</a>
  </div>;

  const search = query.trim().toLowerCase();
  const visible = ordered.filter(p => p.name.toLowerCase().includes(search) || byPeer.get(p.name)?.latest.preview.toLowerCase().includes(search));

  return <div className="flex h-[calc(100dvh-11.5rem)] min-h-[24rem] min-w-0 overflow-hidden rounded-2xl border bg-canvas md:h-[calc(100dvh-7.5rem)]">
    <aside aria-label="Conversations" className={cn('flex w-full min-w-0 flex-col md:w-72 md:shrink-0 md:border-r', mobileThread && active && 'hidden md:flex')}>
      <button type="button" className="border-b p-3 text-left text-sm font-medium hover:bg-surface-2" onClick={()=>setShowOutbox(true)}>Outgoing delivery</button><button type="button" className="border-b p-3 text-left text-sm font-medium hover:bg-surface-2" onClick={()=>setShowProcessing(true)}>Agent processing</button>
      <div className="relative border-b p-3">
        <Search aria-hidden="true" className="pointer-events-none absolute left-6 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input type="search" aria-label="Search inbox" placeholder="Search inbox" className={cn(field, 'pl-9')} value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 divide-y overflow-y-auto">
        {visible.map(p => {
          const summary = byPeer.get(p.name);
          return <button key={p.name} type="button" aria-current={p.name === active?.name ? 'true' : undefined}
            className={cn('flex w-full min-w-0 items-start gap-2.5 px-3 py-3 text-left hover:bg-surface-2', p.name === active?.name && 'bg-surface-2')}
            onClick={() => { open(p.name); showMobileThread(true); }}>
            <Monitor className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2"><span className="truncate text-sm font-medium">{p.name}</span><span className={cn('size-1.5 shrink-0 rounded-full', p.enabled && p.online ? 'bg-success' : 'bg-border-strong')} role="img" aria-label={peerStatus(p)} /></span>
              <span className="block truncate text-xs text-muted-foreground">{summary ? (summary.latest.box === 'out' ? 'You: ' : '') + summary.latest.preview : 'No messages'}</span>
            </span>
            {!!summary?.unread && <span className="rounded-full bg-signal-soft px-2 text-2xs font-semibold text-signal" aria-label={`${summary.unread} unread`}>{summary.unread}</span>}
          </button>;
        })}
        {!visible.length && <p className="p-4 text-sm text-muted-foreground">No matching devices</p>}
      </div>
    </aside>
    <section aria-label="Conversation" className={cn('flex min-w-0 flex-1 flex-col', !(mobileThread && active) && 'hidden md:flex')}>
      {active ? <>
        <header className="flex min-w-0 shrink-0 items-center gap-2 border-b px-4 py-2.5">
          <Button size="icon-sm" variant="ghost" className="md:hidden" aria-label="Back to inbox" onClick={() => showMobileThread(false)}><ArrowLeft /></Button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{active.name}</h2>
          <Chip active={active.enabled && active.online === true}>{peerStatus(active)}</Chip>
          <a href="#/peers" aria-label={`Settings for ${active.name}`} title="Device settings" className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-2 hover:text-foreground"><Settings2 className="size-4" aria-hidden="true" /></a>
        </header>
        {mailError && <p role="status" className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">{mailError}</p>}
        <div ref={history} role="log" aria-label="Messages" tabIndex={0} className="scrollbar-thin flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3">
          {!messages?.length && <p className="text-sm text-muted-foreground">{!activeName ? 'Pairing pending' : messages ? 'No messages yet' : mailError ? 'Messages unavailable' : 'Loading messages…'}</p>}
          {messages?.map(m => <Message key={m.id} m={m} name={active.name} onChange={()=>refreshMail(n=>n+1)} />)}
        </div>
        {activeName && <Compose key={activeName} peer={active} onSent={() => refreshMail(n => n + 1)} />}
      </> : <p className="p-4 text-sm text-muted-foreground">Select a computer to read its messages.</p>}
    </section>
  </div>;
}

function Message({ m, name,onChange }: { m: Msg; name: string;onChange:()=>void }) {
  const [deliveryError,setDeliveryError]=useState('');
  const d = describe(m);
  if (d.event && m.box==='in') return <p className="mx-auto flex max-w-full shrink-0 items-center gap-2 rounded-full bg-surface-2 px-3 py-1 text-xs text-muted-foreground">
    <Bell className="size-3 shrink-0" aria-hidden="true" /><span className="truncate"><span className="font-medium text-foreground">{d.title}</span> · {d.detail}</span>
    <time className="shrink-0" dateTime={new Date(m.at).toISOString()}>{time(m.at)}</time>
  </p>;
  const auto = m.kind === 'chat' && (m.hop ?? 0) > 0;
  return <article title={m.messageId?'Message ID: '+m.messageId:undefined} className={cn('max-w-[85%] shrink-0 rounded-xl border px-3 py-2 text-sm', m.box === 'out' ? 'self-end bg-surface-2' : 'self-start bg-surface')}>
    <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
      <span className="font-medium">{m.box === 'out' ? 'You' : name}{m.fromAgent?' / '+m.fromAgent:''}</span>{m.targetAgent&&<span>To {m.targetAgent}</span>}
      {m.kind === 'mail' && <Chip>Mail</Chip>}{m.box==='out'&&m.deliveryState&&<span>{m.deliveryState==='stored'||m.deliveryState==='delivered'&&m.confirmation==='stored'?'Stored':m.deliveryState==='legacy-http'||m.deliveryState==='delivered'&&m.confirmation==='legacy-http'?'HTTP accepted':m.deliveryState==='pending'?'Delivery unconfirmed':m.deliveryState}</span>}
      {m.consumptionState&&<span title={m.consumptionEvidence??''}>Agent: {m.consumptionState}</span>}
      <time dateTime={new Date(m.at).toISOString()}>{time(m.at)}</time>
      {auto && <span className="inline-flex items-center gap-1"><Bot className="size-3" aria-hidden="true" />Agent replied automatically</span>}
    </header>
    {d.title && <p className="mb-1 break-words font-medium">{d.title}</p>}
    <RichMessage text={d.detail} />
    {m.box==='out'&&m.attempts!==undefined&&<div className="mt-2 text-xs text-muted-foreground">Attempts: {m.attempts}{m.deliveryState==='queued'&&m.nextAttemptAt?` Â· Next: ${time(m.nextAttemptAt)}`:''}{m.lastError?` Â· ${m.lastError}`:''}{m.deliveryState==='queued'&&<button type="button" className="ml-2 underline" onClick={()=>{void api('/api/mail/cancel',{id:m.id}).then(onChange).catch(e=>setDeliveryError(e.message));}}>Cancel</button>}{deliveryError&&<span role="status"> {deliveryError}</span>}</div>}
  </article>;
}

function Compose({ peer, onSent }: { peer: Peer; onSent: () => void }) {
  const [kind, setKind] = useState<Kind>(peer.allow.chat ? 'chat' : 'mail');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const intent=useRef<{fingerprint:string;key:string}|null>(null);
  const [error, setError] = useState('');
  const channel = peer.allow[kind] ? kind : peer.allow.chat ? 'chat' : 'mail';
  const available = peer.enabled && peer.allow[channel];

  async function send() {
    if (!available || sending || !body.trim()) return;
    setSending(true);
    setError('');
    try {
      const message={to:peer.name,kind:channel,subject:channel==='mail'?subject.trim():undefined,body:body.trim()};
      const fingerprint=JSON.stringify(message);
      if(intent.current?.fingerprint!==fingerprint)intent.current={fingerprint,key:crypto.randomUUID()};
      await api('/api/mail/send',{...message,requestKey:intent.current.key});
      intent.current=null;
      setBody('');
      setSubject('');
      onSent();
    } catch (e) { setError((e as Error).message);onSent(); }
    finally { setSending(false); }
  }

  return <form className="shrink-0 space-y-2 border-t p-3" onSubmit={e => { e.preventDefault(); void send(); }}>
    {!available && <p className="text-xs text-muted-foreground">{peer.enabled ? 'Chat and mail are turned off for this computer in Devices.' : 'This computer is turned off in Devices.'}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex gap-2">
      <select aria-label="Message type" className="rounded-lg border bg-surface px-2 text-sm" value={channel} disabled={!available || sending}
        onChange={e => setKind(e.target.value as Kind)}>
        <option value="chat" disabled={!peer.allow.chat}>Chat</option><option value="mail" disabled={!peer.allow.mail}>Mail</option>
      </select>
      {channel === 'mail' && <input aria-label="Subject" className={field} placeholder="Subject" maxLength={200} disabled={!available || sending} value={subject} onChange={e => setSubject(e.target.value)} />}
    </div>
    <div className="flex items-end gap-2">
      <textarea aria-label="Message" className={field} placeholder="Write a message" rows={2} maxLength={65536} disabled={!available || sending} value={body} onChange={e => setBody(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
      <Button type="submit" size="sm" disabled={!available || sending || !body.trim()}><Send />{sending ? 'Sending…' : 'Send'}</Button>
    </div>
  </form>;
}

type Delivery={id:string;peer?:string;state:string;consumptionState?:string;consumptionEvidence?:string;confirmation?:string;attempts?:number;createdAt?:number;nextAttemptAt?:number;lastError?:string;expiresAt?:number};
type Outbox={queues:{peer:string;depth:number;oldestAt:number;nextAttemptAt:number}[];messages:Delivery[];nextBefore:number|null};
function OutboxPanel({close}:{close:()=>void}){
 const [receiptHistory,setReceiptHistory]=useState<{id:string;history:ProcessingHistory[]}|null>(null);
 const [data,setData]=useState<Outbox|null>(null),[before,setBefore]=useState<number|null>(null),[error,setError]=useState(''),[revision,refresh]=useState(0);
 useEffect(()=>{let stopped=false;let timer:ReturnType<typeof setTimeout>;async function poll(){try{const r=await api('/api/mail/outbox'+(before?'?before='+before:''));if(!stopped){setData(r);setError('');}}catch(e){if(!stopped)setError((e as Error).message);}finally{if(!stopped)timer=setTimeout(poll,2500);}}void poll();return()=>{stopped=true;clearTimeout(timer);};},[before,revision]);
 const control=(id:string,action:'cancel'|'retry')=>{void api('/api/mail/'+action,{id}).then(()=>refresh(n=>n+1)).catch(e=>setError(e.message));};
 return <section className="min-w-0 border bg-canvas p-4 space-y-4">
  <header className="flex items-center justify-between gap-3"><h2 className="text-base font-semibold">Outgoing delivery</h2><button className="underline text-sm" onClick={close}>Back to inbox</button></header>
  {error&&<p role="status" className="text-sm">{error}</p>}
  {data?.queues.map(q=><div key={q.peer} className="border p-3 text-sm"><strong>{q.peer}</strong> — {q.depth} pending<br/>Oldest: {time(q.oldestAt)} · Next: {time(q.nextAttemptAt)}</div>)}
  {data&&!data.queues.length&&<p className="text-sm">No pending messages.</p>}
  <div className="divide-y border">{data?.messages.map(m=><div key={m.id} className="p-3 text-sm">
   <div className="flex flex-wrap justify-between gap-2"><strong>{m.peer??'Previous pairing'} — {m.state}</strong><span>{m.createdAt?time(m.createdAt):''}</span></div>
   <div className="break-all text-xs text-muted-foreground">{m.id}</div>
   <div className="text-xs">{m.attempts!==undefined?'Attempts: '+m.attempts:''}{m.confirmation?' · '+m.confirmation:''}{m.consumptionState?' · Agent: '+m.consumptionState:''}{m.consumptionEvidence?' · '+m.consumptionEvidence:''}{m.nextAttemptAt?' · Next: '+time(m.nextAttemptAt):''}{m.expiresAt?' · Expiry: '+time(m.expiresAt):''}</div>
   {m.lastError&&<p className="text-xs">{m.lastError}</p>}
   {m.consumptionState&&<button type="button" className="underline text-xs" onClick={()=>{void api('/api/mail/receipts?id='+encodeURIComponent(m.id)).then(r=>setReceiptHistory({id:m.id,history:r.history})).catch(e=>setError(e.message));}}>Processing receipts</button>}
   {receiptHistory?.id===m.id&&<div className="border p-2 text-xs">{receiptHistory.history.map(h=><p key={h.seq}>{time(h.at)} | {h.state} | {h.evidence??''}</p>)}<button className="underline" onClick={()=>setReceiptHistory(null)}>Close history</button></div>}
   {m.state==='queued'&&<button className="underline text-xs" onClick={()=>control(m.id,'cancel')}>Cancel</button>}
   {m.state==='failed'&&m.expiresAt&&m.expiresAt>Date.now()&&<button className="underline text-xs" onClick={()=>control(m.id,'retry')}>Retry after correcting peer settings</button>}
  </div>)}</div>
  <div className="flex gap-4 text-sm">{before&&<button className="underline" onClick={()=>setBefore(null)}>Newest</button>}{data?.nextBefore&&<button className="underline" onClick={()=>setBefore(data.nextBefore)}>Older</button>}</div>
 </section>;
}

type ProcessingRow={recordId:string;messageId:string;taskId?:string;agent:string;peer:string;state:string;sequence:number;generation:number;updatedAt:number;evidence?:string;attempts:number};
type ProcessingHistory={seq:number;state:string;generation:number;at:number;evidence?:string};
type ProcessingView={rows:ProcessingRow[];history?:ProcessingHistory[];cursors:{agent:string;seq:number;generation:number}[];legacyHistoryBefore:number;nextBefore:number|null;consumers:{agent:string;enabled:number;replay_safe:number}[]};
function ProcessingPanel({close}:{close:()=>void}){
 const [data,setData]=useState<ProcessingView|null>(null),[error,setError]=useState(''),[before,setBefore]=useState<number|null>(null),[selected,setSelected]=useState(''),[agent,setAgent]=useState('@inbox'),[token,setToken]=useState(''),[safe,setSafe]=useState(false),[evidence,setEvidence]=useState(''),[revision,refresh]=useState(0);
 useEffect(()=>{let cancelled=false;let timer:ReturnType<typeof setTimeout>;async function poll(){try{const r=await api('/api/mail/consumption'+(selected?'?id='+encodeURIComponent(selected):before?'?before='+before:''));if(!cancelled)setData(r);}catch(e){if(!cancelled)setError((e as Error).message);}finally{if(!cancelled)timer=setTimeout(poll,2500);}}void poll();return()=>{cancelled=true;clearTimeout(timer);};},[selected,before,revision]);
 const configure=(enabled:boolean,rotate=false)=>{setToken('');setError('');void api('/api/mail/consumer',{agent,enabled,replaySafe:safe,rotate}).then(r=>{setToken(r.token??'');refresh(n=>n+1);}).catch(e=>setError(e.message));};
 const resolve=(id:string,state:'processed'|'failed')=>{void api('/api/mail/resolve',{recordId:id,state,evidence}).then(()=>{setEvidence('');refresh(n=>n+1);}).catch(e=>setError(e.message));};
 return <section className="border bg-canvas p-4 space-y-4 text-sm">
  <header className="flex items-center justify-between"><h2 className="text-base font-semibold">Agent processing</h2><button className="underline" onClick={close}>Back to inbox</button></header>
  {error&&<p role="status">{error}</p>}
  <div className="border p-3 space-y-2"><h3 className="font-medium">Consumer subscription</h3><p>Use @inbox for untargeted mail, or an existing agent profile ID. Set the issued token as NEXUS_CONSUMER_TOKEN in the agent host and its MCP process.</p>
   <input className={field} value={agent} onChange={e=>{setAgent(e.target.value);setToken('');}} aria-label="Agent identity"/>
   <label className="flex items-center gap-2"><input type="checkbox" checked={safe} onChange={e=>setSafe(e.target.checked)}/> Work is read-only or idempotent; permit interrupted replay</label>
   <div className="flex flex-wrap gap-4"><button className="underline" onClick={()=>configure(true)}>Enable</button><button className="underline" onClick={()=>configure(true,true)}>Rotate token</button><button className="underline" onClick={()=>configure(false)}>Revoke</button></div>
   {token&&<div className="space-y-1"><p>Copy the token now. Nexus stores only its digest.</p><input className={field} type="password" readOnly value={token} aria-label="Consumer token"/><button className="underline" onClick={()=>void navigator.clipboard.writeText(token).catch(e=>setError(e.message))}>Copy token</button><button className="underline ml-3" onClick={()=>setToken('')}>Hide token</button></div>}
   {data?.consumers.map(c=><p key={c.agent}>{c.agent}: {c.enabled?'enabled':'revoked'}; replay {c.replay_safe?'permitted':'not permitted'}</p>)}
  </div>
  {!!data?.legacyHistoryBefore&&<p>Messages through sequence {data.legacyHistoryBefore} predate processing receipts. Their processing state is unknown.</p>}
  {data?.cursors.map(c=><p key={c.agent}>{c.agent}: checkpoint {c.seq}, generation {c.generation}</p>)}
  <div className="divide-y border">{data?.rows.map(r=><div key={r.recordId} className="p-3 space-y-1">
   <div className="flex flex-wrap justify-between"><strong>{r.agent} / {r.state}</strong><span>{time(r.updatedAt)}</span></div>
   <p className="break-all text-xs">{r.peer} / {r.messageId}{r.taskId?' / Task '+r.taskId:''}</p><p>Sequence {r.sequence}; generation {r.generation}; attempts {r.attempts}</p>
   {r.evidence&&<p>Evidence: {r.evidence}</p>}
   <button className="underline" onClick={()=>setSelected(r.recordId)}>Receipt history</button>
   {['uncertain','agent_claimed','gap'].includes(r.state)&&selected===r.recordId&&<div className="space-y-2"><p>Reconcile only after checking the external outcome.</p><input className={field} value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder="Evidence identifier"/><button disabled={!evidence} className="underline" onClick={()=>resolve(r.recordId,'processed')}>Record processed</button><button disabled={!evidence} className="ml-4 underline" onClick={()=>resolve(r.recordId,'failed')}>Record failed</button></div>}
  </div>)}</div>
  {selected&&<div className="border p-3"><button className="underline" onClick={()=>setSelected('')}>All records</button>{data?.history?.map(h=><p key={h.seq}>{time(h.at)} | {h.state} | generation {h.generation}{h.evidence?' | '+h.evidence:''}</p>)}</div>}
  {!selected&&<div className="flex gap-4">{before&&<button className="underline" onClick={()=>setBefore(null)}>Newest</button>}{data?.nextBefore&&<button className="underline" onClick={()=>setBefore(data.nextBefore)}>Older</button>}</div>}
 </section>;
}
