import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Bell, Search, Settings2 } from 'lucide-react';
import { Button } from './upstream/button';
import { cn } from './utils';
import { Kind, Msg, Peer, Summary, api, describe, field, peerStatus, time, usePeerInfo } from './mail';
import { RichMessage } from './rich-message';
import {useWorkspace,WorkspaceInspector} from './agent-workspace';
import {ExecutionView,relatedRuns} from './execution-flow';
import type {Run} from './data';

// A messaging page: the list and the thread fill the window, the thread scrolls inside, the composer stays put.
export function InboxView({ peer, open,runs=[] }: { peer: string; open: (name: string) => void;runs?:Run[] }) {
  const { info, error } = usePeerInfo('inbox');
  const work=useWorkspace();
  const [agent,setAgent]=useState(''),[inspect,setInspect]=useState(()=>window.innerWidth>=1100),[scope,setScope]=useState('all');
  const [query, setQuery] = useState('');
  const [showOutbox,setShowOutbox]=useState(false);
  const [view,V]=useState<'Chat'|'Flow'|'Timeline'|'Evidence'>('Chat'),[traceMessage,TraceMessage]=useState('');
  const [showProcessing,setShowProcessing]=useState(false);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [thread, setThread] = useState<{ peer: string; messages: Msg[] }>();
  const [mailError, setMailError] = useState('');
  const [mobileThread, showMobileThread] = useState(Boolean(peer));
  const [revision, refreshMail] = useState(0);
  const history = useRef<HTMLDivElement>(null);
  const last = useRef('');
  const follow=useRef(true);

  const peers = info?.peers ?? [];
  const byPeer = new Map(summaries.map(s => [s.peer, s]));
  const recent = (p: Peer) => byPeer.get(p.name)?.latest.at ?? 0;
  const ordered = [...peers].sort((a, b) => recent(b) - recent(a));
  const active = peers.find(p => p.name === peer) ?? (info && window.matchMedia('(min-width: 768px)').matches ? ordered[0] : undefined);
  const activeName = active?.paired ? active.name : '';
  const messages = activeName && thread?.peer === activeName ? thread.messages : undefined;
  const newest = messages?.at(-1)?.id;
  useEffect(()=>{setAgent('');setScope('all');V('Chat');TraceMessage('');follow.current=true},[activeName]);
  useEffect(()=>{if(peer)showMobileThread(true)},[peer]);
  const shown=messages?.filter(m=>(!agent||m.fromAgent===agent||m.targetAgent===agent)&&(scope==='all'||scope==='chat'&&m.kind==='chat'||scope==='mail'&&m.kind==='mail'||scope==='pending'&&['queued','sending','failed','uncertain'].includes(m.deliveryState??'')));

  const traceMessages=(shown??[]).filter(m=>!traceMessage||m.id===traceMessage);
  const executionRuns=relatedRuns(runs,{tasks:traceMessages.flatMap(m=>[m.task?.id,m.result?.id].filter((x):x is string=>!!x)),messages:traceMessages.flatMap(m=>m.messageId?[m.messageId]:[]),traceIds:traceMessages.flatMap(m=>m.trace?[m.trace]:[])});
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (activeName) {
          const { messages }: { messages: Msg[] } = await api('/api/mail?peer=' + encodeURIComponent(activeName));
          if (stopped) return;
          setThread({ peer: activeName, messages });
          if (!document.hidden && view==='Chat' && !showOutbox && !showProcessing && (window.matchMedia('(min-width: 768px)').matches || mobileThread)) {
            const ids = messages.filter(m => m.box === 'in' && !m.read && (!agent||m.fromAgent===agent||m.targetAgent===agent) && (scope==='all'||scope===m.kind)).map(m => m.id);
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
  }, [activeName, mobileThread, revision,showOutbox,showProcessing,agent,scope,view]);

  // A refresh must never move the page or interrupt reading older messages: only a new newest message scrolls to the bottom.
  useLayoutEffect(()=>{
    const key=activeName+':'+(newest??'');const box=history.current;
    if(!box?.clientHeight||!newest||key===last.current)return;
    const changed=last.current.split(':')[0]!==activeName;last.current=key;
    if(changed||follow.current)box.scrollTop=box.scrollHeight;
  },[activeName,newest,mobileThread,showOutbox,showProcessing,view]);

  const diagnostics=showOutbox||showProcessing;
  if (!info) return <p role="status" className="text-sm text-muted-foreground">{error || 'Loading…'}</p>;
  if (!peers.length) return diagnostics?<div className="min-h-0 flex-1 overflow-auto">{showProcessing?<ProcessingPanel close={()=>setShowProcessing(false)}/>:<OutboxPanel close={()=>setShowOutbox(false)}/>}</div>:<div className="border bg-surface p-4">
    <p className="text-sm font-medium">No computers paired yet</p>
    <p className="mt-1 text-xs text-muted-foreground">Messages from paired computers appear here.</p>
    <button type="button" className="mr-3 underline" onClick={()=>setShowOutbox(true)}>Outgoing delivery</button><button type="button" className="border-b p-3 text-left text-sm font-medium hover:bg-surface-2" onClick={()=>setShowProcessing(true)}>Agent processing</button>
    <a href="#/peers" className="mt-4 inline-flex h-8 items-center rounded-lg border px-3 text-xs font-medium hover:bg-surface-2">Pair a computer</a>
  </div>;

  const search = query.trim().toLowerCase();
  const visible = ordered.filter(p => p.name.toLowerCase().includes(search) || byPeer.get(p.name)?.latest.preview.toLowerCase().includes(search));

  return <><div className="nw-chat" hidden={diagnostics}>
    <aside aria-label="Conversations" className={cn('nw-conversations flex w-full min-w-0 flex-col md:w-[196px] md:shrink-0 md:border-r', mobileThread && active && 'hidden md:flex')}>
      <div className="nw-list-head"><h2>Conversations</h2><span className="nw-muted">{peers.length}</span></div>
      <div className="relative border-b p-2">
        <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input type="search" aria-label="Search inbox" placeholder="Search inbox" className={cn(field, 'pl-9')} value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {visible.map(p => {
          const summary = byPeer.get(p.name);
          return <button key={p.name} type="button" aria-current={p.name === active?.name ? 'true' : undefined}
            className={cn('flex w-full min-w-0 items-start gap-2 px-3 py-1.5 text-left hover:bg-surface-2', p.name === active?.name && 'bg-surface-2')}
            onClick={() => { open(p.name); showMobileThread(true); }}>

            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2"><span className="truncate text-sm font-medium" title={p.name}>{p.name}</span><span className={cn('size-1.5 shrink-0 rounded-full', p.enabled && p.online ? 'bg-success' : 'bg-border-strong')} role="img" aria-label={peerStatus(p)} /></span>
              <span className="block truncate text-xs text-muted-foreground">{summary ? (summary.latest.box === 'out' ? 'You: ' : '') + summary.latest.preview : 'No messages'}</span>
            </span>
            {!!summary?.unread && <span className="text-xs font-semibold tabular-nums text-foreground" aria-label={`${summary.unread} unread`}>{summary.unread}</span>}
          </button>;
        })}
        {!visible.length && <p className="p-4 text-sm text-muted-foreground">No matching devices</p>}
      </div>
      <div className="nw-sidebar-actions"><button onClick={()=>setShowOutbox(true)}>Delivery</button><button onClick={()=>setShowProcessing(true)}>Processing</button><a href="#/workboard">Workboard</a></div>
    </aside>
    <section aria-label="Conversation" className={cn('flex min-w-0 flex-1 flex-col', !(mobileThread && active) && 'hidden md:flex')}>
      {active ? <>
        <header className="nw-head">
          <Button size="icon-sm" variant="ghost" className="md:hidden" aria-label="Back to inbox" onClick={() => showMobileThread(false)}><ArrowLeft /></Button>
          <h2 className="nw-title min-w-0 flex-1 truncate">{active.name}</h2>
          <span className="nw-muted">{peerStatus(active)}</span><button className="nw-control" onClick={()=>setInspect(x=>!x)} aria-pressed={inspect}>{inspect?'Hide work':'Show work'}</button>
          <a href="#/peers" aria-label={`Settings for ${active.name}`} title="Device settings" className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-2 hover:text-foreground"><Settings2 className="size-4" aria-hidden="true" /></a>
        </header>
        <div className="nf-tools nf-chat-modes"><div className="nw-tabs">{(['Chat','Flow','Timeline','Evidence'] as const).map(v=><button key={v} aria-current={view===v} onClick={()=>{V(v);TraceMessage('')}}>{v}</button>)}</div>{view!=='Chat'&&(traceMessage?<button onClick={()=>TraceMessage('')}>Show conversation operations</button>:<span className="nw-muted">All correlated operations</span>)}</div>
        <div className="nw-toolbar"><div className="nw-tabs">{['all','chat','mail','pending'].map(s=><button key={s} aria-current={scope===s} onClick={()=>{setScope(s);TraceMessage('')}}>{s==='all'?'All':s==='pending'?'Delivery issues':s==='chat'?'Chat':'Mail'}</button>)}</div><select aria-label="Filter conversation by agent" value={agent} onChange={e=>{setAgent(e.target.value);TraceMessage('')}}><option value="">All agents</option>{[...new Set([...work.agents.filter(a=>a.peer===active.name).map(a=>a.id),...(messages??[]).flatMap(m=>[m.fromAgent,m.targetAgent].filter((v):v is string=>!!v))])].sort().map(a=><option key={a}>{a}</option>)}</select></div>
        {(mailError||error)&&<p role="status" className="shrink-0 border-b px-3 py-1.5 text-xs text-destructive">{mailError||error}</p>}
        {view!=='Chat'&&<div className="nf-chat-execution">{view==='Evidence'&&<details className="nf-message-evidence"><summary>Message evidence ({traceMessages.length} messages)</summary>{traceMessages.map(m=><div className="nw-detail" key={m.id}><div className="nw-between nw-muted"><span>{m.fromAgent??(m.box==='out'?'You':active.name)}</span><time>{time(m.at)}</time></div><RichMessage text={m.body}/></div>)}</details>}<ExecutionView runs={executionRuns} mode={view==='Flow'?'Flow':view==='Evidence'?'Evidence':'Timeline'}/></div>}
        <div hidden={view!=='Chat'} ref={history} onScroll={e=>{const b=e.currentTarget;follow.current=b.scrollHeight-b.scrollTop-b.clientHeight<160}} role="log" aria-label="Messages" tabIndex={0} className="nw-history scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
          {!messages?.length && <p className="text-sm text-muted-foreground">{!activeName ? 'Pairing pending' : messages ? 'No messages yet' : mailError ? 'Messages unavailable' : 'Loading messages…'}</p>}
          {messages?.length&&!shown?.length?<p className="nw-empty">No messages match this filter.</p>:null}
          {shown?.map((m,i)=><div key={m.id} className="nw-message-wrap">{(i===0||new Date(shown[i-1].at).toDateString()!==new Date(m.at).toDateString())&&<div className="nw-date">{new Date(m.at).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'})}</div>}<Message m={m} name={active.name} grouped={i>0&&sameAuthor(shown[i-1],m)} onTrace={()=>{TraceMessage(m.id);V('Timeline')}} onChange={()=>refreshMail(n=>n+1)}/></div>)}
        </div>
        {activeName && <Compose key={activeName} peer={active} agents={work.agents.filter(a=>a.peer===active.name&&a.enabled).map(a=>a.id)} selectedAgent={agent} onSent={() => refreshMail(n => n + 1)} />}
      </> : <p className="p-4 text-sm text-muted-foreground">Select a computer to read its messages.</p>}
    </section>
    {inspect&&<WorkspaceInspector data={work} peer={active?.name} agent={agent} selectAgent={setAgent} close={()=>setInspect(false)}/>}
  </div>{diagnostics&&<div className="min-h-0 flex-1 overflow-auto">{showProcessing?<ProcessingPanel close={()=>setShowProcessing(false)}/>:<OutboxPanel close={()=>setShowOutbox(false)}/>}</div>}</>;
}

function sameAuthor(a:Msg,b:Msg){return a.box===b.box&&a.fromAgent===b.fromAgent&&a.targetAgent===b.targetAgent&&a.kind===b.kind&&b.at-a.at<120000&&new Date(a.at).toDateString()===new Date(b.at).toDateString()&&!a.subject&&!b.subject&&!describe(a).event&&!describe(b).event;}
function Message({ m, name,onChange,grouped,onTrace }: { m: Msg; name: string;onChange:()=>void;grouped:boolean;onTrace:()=>void }) {
  const [deliveryError,setDeliveryError]=useState('');
  const d = describe(m);
  if (d.event && m.box==='in') return <p className="nw-event flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
    <Bell className="size-3 shrink-0" aria-hidden="true" /><span className="truncate"><span className="font-medium text-foreground">{d.title}</span> · {d.detail}</span>
    <time className="shrink-0" dateTime={new Date(m.at).toISOString()}>{time(m.at)}</time>
  </p>;
  const auto = m.kind === 'chat' && (m.hop ?? 0) > 0;
  return <article title={m.messageId?'Message ID: '+m.messageId:undefined} className={cn('nw-message shrink-0 text-sm', grouped&&'nf-grouped',m.box === 'out' ? 'nw-message-out' : 'nw-message-in')}>
    <header className="nw-message-meta">
      <span className={cn('nw-author',grouped&&'nf-sr-only')} title={m.box==='out'?'Local sender':name}>{m.fromAgent|| (m.box==='out'?'You':name)}</span>{m.targetAgent&&<span>To {m.targetAgent}</span>}
      {m.kind === 'mail' && <span>Mail</span>}{m.box==='out'&&m.deliveryState&&<span>{m.deliveryState==='stored'||m.deliveryState==='delivered'&&m.confirmation==='stored'?'Stored':m.deliveryState==='legacy-http'||m.deliveryState==='delivered'&&m.confirmation==='legacy-http'?'HTTP accepted':m.deliveryState==='pending'?'Delivery unconfirmed':m.deliveryState}</span>}
      {m.consumptionState&&<span title={m.consumptionEvidence??''}>Agent: {m.consumptionState}</span>}
      {auto&&!grouped&&<span title="Agent replied automatically">Auto</span>}{(m.messageId||m.trace||m.task||m.result)&&<button className="nf-trace-link" onClick={onTrace}>Trace</button>}
      <time title={time(m.at)} dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})}</time>
    </header>
    {d.title && <p className="mb-1 break-words font-medium">{d.title}</p>}
    <div className="nw-message-body"><RichMessage text={d.detail}/></div>
    {m.box==='out'&&m.attempts!==undefined&&(['queued','sending','failed','uncertain','expired'].includes(m.deliveryState??'')||m.lastError||deliveryError)&&<div className="mt-1 text-xs text-muted-foreground">Attempts: {m.attempts}{m.deliveryState==='queued'&&m.nextAttemptAt?` Â· Next: ${time(m.nextAttemptAt)}`:''}{m.lastError?` Â· ${m.lastError}`:''}{m.deliveryState==='queued'&&<button type="button" className="ml-2 underline" onClick={()=>{void api('/api/mail/cancel',{id:m.id}).then(onChange).catch(e=>setDeliveryError(e.message));}}>Cancel</button>}{deliveryError&&<span role="status"> {deliveryError}</span>}</div>}
  </article>;
}

function Compose({ peer, agents,selectedAgent,onSent }: { peer: Peer; agents:string[];selectedAgent:string;onSent: () => void }) {
  const [targets,setTargets]=useState<string[]>([]),[multi,setMulti]=useState(false);
  useEffect(()=>{setTargets(selectedAgent?[selectedAgent]:[]);setMulti(false)},[selectedAgent]);
  const [kind, setKind] = useState<Kind>(peer.allow.chat ? 'chat' : 'mail');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const intent=useRef<{fingerprint:string;key:string;accepted:Set<string>}|null>(null);
  const [error, setError] = useState('');
  const channel = peer.allow[kind] ? kind : peer.allow.chat ? 'chat' : 'mail';
  const available = peer.enabled && peer.allow[channel];

  async function send() {
    if (!available || sending || !body.trim()||channel==='chat'&&peer.own&&multi&&!targets.length) return;
    setSending(true);
    setError('');
    try {
      const recipients=channel==='chat'&&peer.own&&targets.length?targets.map(t=>peer.name+'/'+t):[peer.name];
      const message={kind:channel,subject:channel==='mail'?subject.trim():undefined,body:body.trim()};
      const fingerprint=JSON.stringify([recipients,message]);
      if(intent.current?.fingerprint!==fingerprint)intent.current={fingerprint,key:crypto.randomUUID(),accepted:new Set()};
      const batch=intent.current;
      const results=await Promise.allSettled(recipients.map(async(to,i)=>{if(batch.accepted.has(to))return;await api('/api/mail/send',{...message,to,requestKey:batch.key+'-'+i});batch.accepted.add(to)}));
      const failed=results.flatMap((r,i)=>r.status==='rejected'?[recipients[i]+': '+String(r.reason?.message??r.reason)]:[]);
      if(failed.length)throw Error(batch.accepted.size+' / '+recipients.length+' saved. Retry unchanged message to resume. '+failed.join('; '));
      intent.current=null;
      setBody('');
      setSubject('');
      onSent();
    } catch (e) { setError((e as Error).message);onSent(); }
    finally { setSending(false); }
  }

  return <form className="nw-composer" onSubmit={e => { e.preventDefault(); void send(); }}>
    {!available && <p className="text-xs text-muted-foreground">{peer.enabled ? 'Chat and mail are turned off for this computer in Devices.' : 'This computer is turned off in Devices.'}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="nw-compose-options">
      <select aria-label="Message type" className="rounded-lg border bg-surface px-2 text-sm" value={channel} disabled={!available || sending}
        onChange={e => setKind(e.target.value as Kind)}>
        <option value="chat" disabled={!peer.allow.chat}>Chat</option><option value="mail" disabled={!peer.allow.mail}>Mail</option>
      </select>
      {channel==='chat'&&peer.own&&<><select aria-label="Send to agent" value={multi?'@multiple':targets[0]??''} disabled={sending} onChange={e=>{setMulti(e.target.value==='@multiple');setTargets(e.target.value==='@multiple'?[]:e.target.value?[e.target.value]:[])}}><option value="">Default responder</option>{[...new Set([...agents,...targets])].map(a=><option key={a}>{a}</option>)}{agents.length>1&&<option value="@multiple">Select multiple agents</option>}</select></>}
      {channel === 'mail' && <input aria-label="Subject" className={field} placeholder="Subject" maxLength={200} disabled={!available || sending} value={subject} onChange={e => setSubject(e.target.value)} />}
    </div>
    {channel==='chat'&&peer.own&&multi&&<div className="nw-recipient-list">{agents.map(a=><label key={a}><input type="checkbox" checked={targets.includes(a)} disabled={sending} onChange={e=>setTargets(old=>e.target.checked?[...old,a].sort():old.filter(x=>x!==a))}/>{a}</label>)}<span className="nw-muted">{targets.length} separate messages</span></div>}
    <div className="nw-compose-input">
      <textarea aria-label="Message" title="Ctrl+Enter to send" className={field} placeholder="Write a message" rows={2} maxLength={65536} disabled={!available || sending} value={body} onChange={e => setBody(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
      <Button type="submit" size="sm" className="nw-send" disabled={!available || sending || !body.trim()||channel==='chat'&&peer.own&&multi&&!targets.length}>{sending ? 'Sending…' : 'Send'}</Button>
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
