import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, Bot, Code2, Compass, Diamond, Search, Settings2, Sparkles, UserRound } from 'lucide-react';
import { Button } from './upstream/button';
import { cn } from './utils';
import { Msg, Peer, Summary, api, field, peerStatus, time, usePeerInfo, usePoll } from './mail';
import { RichMessage } from './rich-message';
import { RichComposerEditor, ActiveThreadTag, buildOutgoingParts, hasDraftContent, threadMeta, useMediaDraft } from './composer-editor';
import { ThreadWorkspace, MessageThreadBadge, filterThreadMessages, scopeOf, useConversationThreads, type ThreadSummary } from './threads';
import {presentMessage,matchesMessage,deliveryLabel,stateLabel,MessageActions,GitEventBody,TaskMessageDetails,type MessageScope,type Presented} from './message-presentation';
import {useWorkspace,WorkspaceInspector} from './agent-workspace';
import {ExecutionView,relatedRuns} from './execution-flow';
import type {Run} from './data';

const agentMarks = [Bot, Diamond, Compass, Code2, Sparkles];
const agentHues = [205, 315, 155, 260, 70];
const runtimeMarks: Record<string, number> = {claude:1, hermes:2, codex:3, antigravity:4};

function resolveHeaderProfile(messages: Msg[] | undefined, agents: { id: string; peer?: string; busy?: boolean; runtime?: string }[], activeName: string) {
  let speakingProfile: string | undefined;
  if (messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.box === 'in' && (m.fromAgent || m.senderProfile)) {
        speakingProfile = m.fromAgent ?? m.senderProfile;
        break;
      }
    }
  }
  const activeProfiles = agents.filter(a => a.peer === activeName && a.busy);
  const currentProfile = activeProfiles.find(a => a.id === speakingProfile) ?? (activeProfiles.length === 1 ? activeProfiles[0] : undefined);
  return { profile: currentProfile?.id ?? speakingProfile, runtime: currentProfile?.runtime };
}

function AgentIdentity({profile,runtime}:{profile:string;runtime?:string}){
 const key = (runtime ?? profile).toLowerCase();
 const mark = Object.hasOwn(runtimeMarks,key) ? runtimeMarks[key] :
  [...profile].reduce((hash,char)=>(hash*31+char.charCodeAt(0))>>>0,0)%agentMarks.length;
 const Icon=agentMarks[mark];
 return <span className="nw-profile" title={profile}>
  <Icon size={14} aria-hidden="true" style={{color:`light-dark(oklch(.45 .13 ${agentHues[mark]}), oklch(.82 .12 ${agentHues[mark]}))`}}/>
  <span className="truncate">{profile}</span>
 </span>;
}

function useMessageControls(){
 const [messageQuery,setMessageQuery]=useState('');
 const [saved,setSaved]=useState<Set<string>>(()=>{try{const v=JSON.parse(localStorage.getItem('nexus.saved-messages')??'[]');return new Set(Array.isArray(v)?v.filter(x=>typeof x==='string'):[])}catch{return new Set()}});
 const toggleSaved=(id:string)=>setSaved(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else next.add(id);try{localStorage.setItem('nexus.saved-messages',JSON.stringify([...next]));}catch{}return next;});
 return {messageQuery,setMessageQuery,saved,toggleSaved};
}
function useMessageFilter(messages:Msg[]|undefined,scope:MessageScope,agent:string,query:string,saved:Set<string>){
 const presented=useMemo(()=>new Map((messages??[]).map(m=>[m.id,presentMessage(m)])),[messages]);
 const filter={scope,agent,query:query.trim().toLowerCase(),saved};
 const shown=messages?.filter(m=>matchesMessage(m,presented.get(m.id)!,filter));
 const importantCount=messages?.filter(m=>matchesMessage(m,presented.get(m.id)!,{...filter,scope:'important',query:''})).length??0;
 const savedCount=messages?.filter(m=>saved.has(m.id)).length??0;
 return {presented,filter,shown,importantCount,savedCount};
}
function useThreadScroll(peer:string,newest:string|undefined,visible:boolean,filter:string,mobile:boolean){
 const history=useRef<HTMLDivElement>(null),last=useRef(''),follow=useRef(true);
 const [atBottom,setAtBottom]=useState(true);
 const sync=()=>{const box=history.current;if(!box?.clientHeight)return;follow.current=box.scrollHeight-box.scrollTop-box.clientHeight<80;setAtBottom(follow.current);};
 const jumpLatest=()=>{const box=history.current;if(box){box.scrollTop=box.scrollHeight;sync();}};
 const resetScroll=()=>{follow.current=true;setAtBottom(true);};
 useLayoutEffect(()=>{
  const box=history.current;if(!visible||!box?.clientHeight)return;
  const key=peer+':'+(newest??'');
  if(last.current!==key&&follow.current)box.scrollTop=box.scrollHeight;
  last.current=key;sync();
 },[peer,newest,visible,filter,mobile]);
 return {history,atBottom,jumpLatest,onScroll:sync,resetScroll};
}

// A messaging page: the list and the thread fill the window, the thread scrolls inside, the composer stays put.
function selectActivePeer(peers: Peer[], peer: string, hasInfo: boolean, ordered: Peer[]) {
  return peers.find(p => p.name === peer) ?? (hasInfo && window.matchMedia('(min-width: 768px)').matches ? ordered[0] : undefined);
}

export function InboxView({ peer, open,runs=[] }: { peer: string; open: (name: string) => void;runs?:Run[] }) {
  const { info, error } = usePeerInfo('inbox');
  const work=useWorkspace();
  const [agent,setAgent]=useState(''),[inspect,setInspect]=useState(()=>window.innerWidth>=1100),[scope,setScope]=useState<MessageScope>('all');
  const {messageQuery,setMessageQuery,saved,toggleSaved}=useMessageControls();
  useEffect(()=>{const media=window.matchMedia('(min-width: 1100px)');const change=()=>{if(!media.matches)setInspect(false)};media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
  const [query, setQuery] = useState('');
  const [showOutbox,setShowOutbox]=useState(false);
  const [view,V]=useState<'Chat'|'Flow'|'Timeline'|'Evidence'>('Chat'),[traceMessage,TraceMessage]=useState('');
  const [showProcessing,setShowProcessing]=useState(false);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [thread, setThread] = useState<{ peer: string; messages: Msg[] }>();
  const [mailError, setMailError] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const statusError=[mailError,summaryError,error].find(Boolean);
  const [mobileThread, showMobileThread] = useState(Boolean(peer));
  const [revision, refreshMail] = useState(0);
  usePoll('/api/mail?summary',2000,({threads})=>{setSummaries(threads);setSummaryError('');},
    e=>setSummaryError((e as Error).message),revision);

  const peers = info?.peers ?? [];
  const byPeer = new Map(summaries.map(s => [s.peer, s]));
  const recent = (p: Peer) => byPeer.get(p.name)?.latest.at ?? 0;
  const ordered = [...peers].sort((a, b) => recent(b) - recent(a));
  const active = selectActivePeer(peers, peer, Boolean(info), ordered);
  const activeName = active?.paired ? active.name : '';
  const messages = activeName && thread?.peer === activeName ? thread.messages : undefined;
  const { activeThread, setActiveThread, threads, selectedThread, threadMessages, totalCount, totalUnread, createThread } = useConversationThreads(messages, activeName);
  const headerIdentity = resolveHeaderProfile(threadMessages, work.agents, activeName);
  const newest = threadMessages?.at(-1)?.id;
  const {history,atBottom,jumpLatest,onScroll,resetScroll}=useThreadScroll(activeName+':'+activeThread,newest,view==='Chat'&&!showOutbox&&!showProcessing,scope+':'+agent+':'+messageQuery,mobileThread);
  useEffect(()=>{setAgent('');setScope('all');setMessageQuery('');V('Chat');TraceMessage('');resetScroll()},[activeName]);
  useEffect(()=>{if(peer)showMobileThread(true)},[peer]);
  const {presented,filter,shown,importantCount,savedCount}=useMessageFilter(threadMessages,scope,agent,messageQuery,saved);
  const traceMessages=(shown??[]).filter(m=>!traceMessage||m.id===traceMessage);
  const executionRuns=view==='Chat'?[]:relatedRuns(runs,{tasks:traceMessages.flatMap(m=>[m.task?.id,m.result?.id].filter((x):x is string=>!!x)),messages:traceMessages.flatMap(m=>m.messageId?[m.messageId]:[]),traceIds:traceMessages.flatMap(m=>m.trace?[m.trace]:[])});
  useEffect(() => {
    if (!activeName) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { messages }: { messages: Msg[] } = await api('/api/mail?peer=' + encodeURIComponent(activeName));
        if (stopped) return;
        setThread({ peer: activeName, messages });
        setMailError('');
        if (!document.hidden && view==='Chat' && !showOutbox && !showProcessing && (window.matchMedia('(min-width: 768px)').matches || mobileThread)) {
          const ids = filterThreadMessages(messages, activeThread).filter(m => m.box === 'in' && !m.read && matchesMessage(m,presentMessage(m),filter)).map(m => m.id);
          if (ids.length) await api('/api/mail/read', { ids });
        }
      } catch (e) { if (!stopped) setMailError((e as Error).message); }
      finally { if (!stopped) timer = setTimeout(poll, 2000); }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [activeName, activeThread, mobileThread, revision,showOutbox,showProcessing,agent,scope,view,messageQuery,saved]);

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

  const selectThread = (k: string) => { setActiveThread(k); TraceMessage(''); };
  const addThread = (l: string, p?: string) => { createThread(l, p); V('Chat'); };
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
          <div className="nw-conversation-identity">
            <h2 className="nw-title min-w-0 truncate">{active.name}</h2>
            {headerIdentity.profile&&<AgentIdentity profile={headerIdentity.profile} runtime={headerIdentity.runtime}/>}
          </div>
          <span className="nw-muted">{peerStatus(active)}</span><button className="nw-control" onClick={()=>setInspect(x=>!x)} aria-pressed={inspect}>{inspect?'Hide work':'Show work'}</button>
          <a href="#/peers" aria-label={`Settings for ${active.name}`} title="Device settings" className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-2 hover:text-foreground"><Settings2 className="size-4" aria-hidden="true" /></a>
        </header>
        <ThreadWorkspace activeName={activeName} threads={threads} totalCount={totalCount} totalUnread={totalUnread} activeKey={activeThread} onSelect={selectThread} onCreate={addThread}>
            <div className="nf-tools nf-chat-modes"><div className="nw-tabs">{(['Chat','Flow','Timeline','Evidence'] as const).map(v=><button key={v} aria-current={view===v} onClick={()=>{V(v);TraceMessage('')}} >{v==='Chat'?'Messages':v}</button>)}</div>{view!=='Chat'&&(traceMessage?<button onClick={()=>TraceMessage('')}>Show conversation operations</button>:<span className="nw-muted">All correlated operations</span>)}</div>
            <div className="nw-toolbar chat-filterbar"><div className="nw-tabs chat-scopes">{([['all','All'],['important','Important '+importantCount],['saved','Saved '+savedCount],['events','Events'],['pending','Delivery issues']] as const).map(([s,label])=><button key={s} aria-current={scope===s} onClick={()=>{setScope(s);TraceMessage('')}}>{label}</button>)}</div><div className="chat-filter-controls"><input aria-label="Search messages" placeholder="Search messages" type="search" value={messageQuery} onChange={e=>{setMessageQuery(e.target.value);TraceMessage('')}}/><select aria-label="Filter conversation by agent" value={agent} onChange={e=>{setAgent(e.target.value);TraceMessage('')}}><option value="">All agents</option>{[...new Set([...work.agents.filter(a=>a.peer===active.name).map(a=>a.id),...(messages??[]).flatMap(m=>[m.fromAgent,m.senderProfile,m.targetAgent].filter((v):v is string=>!!v))])].sort().map(a=><option key={a}>{a}</option>)}</select></div></div>
            {statusError&&<p role="status" className="shrink-0 border-b px-3 py-1.5 text-xs text-destructive">{statusError}</p>}
            {view!=='Chat'&&<div className="nf-chat-execution">{view==='Evidence'&&<details className="nf-message-evidence"><summary>Message evidence ({traceMessages.length} messages)</summary>{traceMessages.map(m=><div className="nw-detail" key={m.id}><div className="nw-between nw-muted"><span>{m.fromAgent??m.senderProfile??(m.box==='out'?'You':active.name)}</span><time>{time(m.at)}</time></div><MessageContent m={m} d={presented.get(m.id)!}/></div>)}</details>}<ExecutionView runs={executionRuns} mode={view==='Flow'?'Flow':view==='Evidence'?'Evidence':'Timeline'}/></div>}
            <ConversationHistory visible={view==='Chat'} history={history} onScroll={onScroll} messages={threadMessages} shown={shown} activeName={activeName} name={active.name} mailError={mailError} presented={presented} saved={saved} toggleSaved={toggleSaved} onTrace={id=>{TraceMessage(id);V('Timeline')}} onChange={()=>refreshMail(n=>n+1)}/>
            {view==='Chat'&&!atBottom&&<div className="chat-jump"><span>{shown?.length??0} messages in view</span><button onClick={jumpLatest}>Jump to latest</button></div>}
            {activeName && <Compose key={activeName} peer={active} agents={work.agents.filter(a=>a.peer===active.name&&a.enabled).map(a=>a.id)} selectedAgent={agent} activeThread={selectedThread} onSent={() => refreshMail(n => n + 1)} />}
        </ThreadWorkspace>
      </> : <p className="p-4 text-sm text-muted-foreground">Select a computer to read its messages.</p>}
    </section>
    {inspect&&<WorkspaceInspector data={work} peer={active?.name} scope={scopeOf(selectedThread,threads,totalCount)} agent={agent} selectAgent={setAgent} close={()=>setInspect(false)}/>}
  </div>{diagnostics&&<div className="min-h-0 flex-1 overflow-auto">{showProcessing?<ProcessingPanel close={()=>setShowProcessing(false)}/>:<OutboxPanel close={()=>setShowOutbox(false)}/>}</div>}</>;
}

function ConversationHistory({visible,history,onScroll,messages,shown,activeName,name,mailError,presented,saved,toggleSaved,onTrace,onChange}:{visible:boolean;history:RefObject<HTMLDivElement|null>;onScroll:()=>void;messages:Msg[]|undefined;shown:Msg[]|undefined;activeName:string;name:string;mailError:string;presented:Map<string,Presented>;saved:Set<string>;toggleSaved:(id:string)=>void;onTrace:(id:string)=>void;onChange:()=>void}){
 return <div hidden={!visible} ref={history} onScroll={onScroll} role="log" aria-label="Messages" tabIndex={0} className="nw-history scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
  {!messages?.length&&<p className="nw-empty">{!activeName?'Pairing pending':messages?'No messages yet':mailError?'Messages unavailable':'Loading messages.'}</p>}
  {messages?.length&&!shown?.length?<p className="nw-empty">No messages match this filter.</p>:null}
  {shown?.map((m,i)=><div key={m.id} className="nw-message-wrap">{(i===0||new Date(shown[i-1].at).toDateString()!==new Date(m.at).toDateString())&&<div className="nw-date">{new Date(m.at).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'})}</div>}<Message m={m} name={name} d={presented.get(m.id)!} saved={saved.has(m.id)} toggleSaved={()=>toggleSaved(m.id)} grouped={i>0&&sameAuthor(shown[i-1],m,presented.get(shown[i-1].id)!,presented.get(m.id)!)} onTrace={()=>onTrace(m.id)} onChange={onChange}/></div>)}
 </div>;
}
function MessageContent({m,d}:{m:Msg;d:Presented}){
 return d.event?<GitEventBody event={d.event} title={d.title??'GitLab event'} tone={d.tone}/>:<RichMessage text={m.body}/>;
}
function sameAuthor(a:Msg,b:Msg,da:Presented,db:Presented){
 return !da.important&&!db.important&&!da.event&&!db.event&&!a.subject&&!b.subject&&a.box===b.box&&a.fromAgent===b.fromAgent&&a.targetAgent===b.targetAgent&&a.kind===b.kind&&b.at-a.at<120000&&new Date(a.at).toDateString()===new Date(b.at).toDateString();
}
function MessageAuthor({m,name,auto}:{m:Msg;name:string;auto:boolean}){
 const outgoing=m.box==='out';
 const profile=m.fromAgent??m.senderProfile;
 if(profile)return <><span className="nw-author"><AgentIdentity profile={profile} runtime={m.result?.runtime}/></span>{!outgoing&&<span>{name}</span>}</>;
 const automated=auto||Boolean(m.fromAgent);
 const author=outgoing?(automated?'Local agent':'You'):(m.fromAgent||name);
 const detail=outgoing?m.fromAgent: name;
 const Icon=outgoing&&!automated?UserRound:Bot;
 return <><span className="nw-author"><Icon size={14} aria-hidden="true"/>{author}</span>{detail&&detail!==author&&<span>{detail}</span>}</>;
}
function Message({m,d,name,onChange,grouped,onTrace,saved,toggleSaved}:{m:Msg;d:Presented;name:string;onChange:()=>void;grouped:boolean;onTrace:()=>void;saved:boolean;toggleSaved:()=>void}){
 const [deliveryError,setDeliveryError]=useState('');
 const auto=m.kind==='chat'&&(m.hop??0)>0;
 const outgoing=m.box==='out';
 const actions=<MessageActions m={m} saved={saved} toggle={toggleSaved} trace={onTrace}/>;
 const timestamp=<time title={time(m.at)} dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})}</time>;
 if(d.event&&m.box==='in')return <article className={cn('chat-event',d.important&&'chat-important',d.tone)} aria-label={d.important?'Important GitLab event':'GitLab event'}><GitEventBody event={d.event} title={d.title??'GitLab event'} tone={d.tone}/><div className="chat-event-actions">{timestamp}{actions}</div></article>;
 return <article aria-label={d.important?'Important message':undefined} title={m.messageId?'Message ID: '+m.messageId:undefined} className={cn('nw-message shrink-0 text-sm',grouped&&'nf-grouped',m.box==='out'?'nw-message-out':'nw-message-in',d.important&&'chat-important',d.tone)}>
  <header className="nw-message-meta">
   <MessageAuthor m={m} name={name} auto={auto}/>
   <MessageThreadBadge m={m}/>
   {m.targetAgent&&<span>To {m.targetAgent}</span>}{auto&&<span>Auto-reply</span>}
   {outgoing&&m.deliveryState&&!d.deliveryIssue&&<span>{deliveryLabel(m)}</span>}
   {m.consumptionState&&<span title={m.consumptionEvidence??''}>Agent: {stateLabel(m.consumptionState)}</span>}
   {timestamp}{actions}
  </header>
  {d.title&&<h3 className="chat-subject">{d.title}</h3>}
  <TaskMessageDetails m={m}/>
  <div className="nw-message-body"><MessageContent m={m} d={d}/></div>
  {m.box==='out'&&(d.deliveryIssue||deliveryError)&&<div className="chat-delivery"><strong className={'chat-tone '+d.tone}>{deliveryLabel(m)||'Delivery issue'}</strong>{m.attempts!==undefined&&<span>Attempts: {m.attempts}</span>}{m.deliveryState==='queued'&&m.nextAttemptAt&&<span>Next: {time(m.nextAttemptAt)}</span>}{m.lastError&&<p>{m.lastError}</p>}{m.deliveryState==='queued'&&<button type="button" onClick={()=>{void api('/api/mail/cancel',{id:m.id}).then(onChange).catch(e=>setDeliveryError(e.message));}}>Cancel delivery</button>}{deliveryError&&<span role="status">{deliveryError}</span>}</div>}
 </article>;
}

function DraftPreviewButton({preview,disabled,toggle}:{preview:boolean;disabled:boolean;toggle:()=>void}){
 return <Button type="button" variant="ghost" size="sm" aria-pressed={preview} disabled={disabled} onClick={toggle}>{preview?'Edit message':'Preview Markdown'}</Button>;
}

function Compose({ peer, agents,selectedAgent,activeThread,onSent }: { peer: Peer; agents:string[];selectedAgent:string;activeThread?:ThreadSummary;onSent: () => void }) {
  const [targets,setTargets]=useState<string[]>([]),[multi,setMulti]=useState(false);
  useEffect(()=>{setTargets(selectedAgent?[selectedAgent]:[]);setMulti(false)},[selectedAgent]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState(false);
  const [sending, setSending] = useState(false);
  // One request key per exact message, so a retry resends only what failed and an edited message is never taken for the old one.
  const intents=useRef(new Map<string,{key:string;accepted:boolean}>());
  const [error, setError] = useState('');
  const { attachments, mediaNotice, addFiles, removeAttachment } = useMediaDraft(setError);
  const canTarget=peer.allow.chat&&(peer.own||peer.allow.fleet);
  const available=peer.enabled&&(peer.allow.chat||peer.allow.mail);
  const needsTarget=canTarget&&multi&&!targets.length;
  const hasContent = hasDraftContent(body, attachments);

  async function send() {
    if (!available||sending||!hasContent||needsTarget) return;
    setSending(true);
    setError('');
    try {
      const recipients=canTarget&&targets.length?targets.map(t=>peer.name+'/'+t):[peer.name];
      const parts=buildOutgoingParts(body, attachments);
      const base={subject:subject.trim()||undefined,...threadMeta(activeThread)};
      const jobs=recipients.flatMap(to=>parts.map(p=>{
        const message={...base,subject:p.id==='text'?base.subject:undefined,to,body:p.body},slot=JSON.stringify([p.id,message]);
        const intent=intents.current.get(slot)??{key:crypto.randomUUID(),accepted:false};
        intents.current.set(slot,intent);
        return {id:p.id,message,intent};
      }));
      const results=await Promise.allSettled(jobs.map(async j=>{if(j.intent.accepted)return;await api('/api/mail/send',{...j.message,requestKey:j.intent.key});j.intent.accepted=true}));
      const failed=results.flatMap((r,i)=>r.status==='rejected'?[(jobs[i].id==='text'?'text':'file')+' to '+jobs[i].message.to+': '+String(r.reason?.message??r.reason)]:[]);
      const sentAll=(id:string)=>jobs.every(j=>j.id!==id||j.intent.accepted);
      if(parts.some(p=>p.id==='text')&&sentAll('text'))setBody('');
      attachments.filter(a=>sentAll(a.id)).forEach(a=>removeAttachment(a.id));
      if(failed.length)throw Error('Some parts were not sent; text and files are independent. Press Send to retry only those. '+failed.join('; '));
      intents.current.clear();
      setPreview(false);
      setSubject('');
      onSent();
    } catch (e) { setError((e as Error).message);onSent(); }
    finally { setSending(false); }
  }

  return <form className="nw-composer" onSubmit={e => { e.preventDefault(); void send(); }}>
    {!available && <p className="text-xs text-muted-foreground">{peer.enabled ? 'Messaging is turned off for this computer in Devices.' : 'This computer is turned off in Devices.'}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <p role="status" className="sr-only">{mediaNotice}</p>
    <div className="nw-compose-options">
      {canTarget&&<select aria-label="Send to agent" value={multi?'@multiple':targets[0]??''} disabled={sending||!available} onChange={e=>{setMulti(e.target.value==='@multiple');setTargets(e.target.value==='@multiple'?[]:e.target.value?[e.target.value]:[])}}><option value="">Default responder</option>{[...new Set([...agents,...targets])].map(a=><option key={a}>{a}</option>)}{agents.length>1&&<option value="@multiple">Select multiple agents</option>}</select>}
      <ActiveThreadTag thread={activeThread}/>
      <input aria-label="Subject" className={field+' nw-compose-subject'} placeholder="Subject (optional)" maxLength={200} disabled={!available||sending} value={subject} onChange={e=>setSubject(e.target.value)} />
    </div>
    {canTarget&&multi&&<div className="nw-recipient-list">{agents.map(a=><label key={a}><input type="checkbox" checked={targets.includes(a)} disabled={sending} onChange={e=>setTargets(old=>e.target.checked?[...old,a].sort():old.filter(x=>x!==a))}/>{a}</label>)}<span className="nw-muted">{targets.length} separate messages</span></div>}
    <RichComposerEditor preview={preview} body={body} attachments={attachments} disabled={!available||sending} change={setBody} onAddFiles={f => void addFiles(f)} onRemoveAttachment={removeAttachment} send={()=>void send()}/>
    <div className="nw-compose-actions">
      <DraftPreviewButton preview={preview} disabled={!hasContent} toggle={()=>setPreview(!preview)}/>
      <Button type="submit" size="sm" className="nw-send" disabled={!available||sending||!hasContent||needsTarget}>{sending ? 'Sending…' : 'Send'}</Button>
    </div>
  </form>;
}

type Delivery={id:string;peer?:string;state:string;consumptionState?:string;consumptionEvidence?:string;confirmation?:string;attempts?:number;createdAt?:number;nextAttemptAt?:number;lastError?:string;expiresAt?:number};
type Outbox={queues:{peer:string;depth:number;oldestAt:number;nextAttemptAt:number}[];messages:Delivery[];nextBefore:number|null};
function OutboxPanel({close}:{close:()=>void}){
 const [receiptHistory,setReceiptHistory]=useState<{id:string;history:ProcessingHistory[]}|null>(null);
 const [data,setData]=useState<Outbox|null>(null),[before,setBefore]=useState<number|null>(null),[error,setError]=useState(''),[revision,refresh]=useState(0);
 usePoll('/api/mail/outbox'+(before?'?before='+before:''),2500,r=>{setData(r);setError('');},e=>setError((e as Error).message),revision);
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
 usePoll('/api/mail/consumption'+(selected?'?id='+encodeURIComponent(selected):before?'?before='+before:''),2500,setData,e=>setError((e as Error).message),revision);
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
