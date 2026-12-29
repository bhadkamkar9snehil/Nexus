import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, Bot, Code2, Compass, Diamond, ListFilter, SquareKanban, Sparkles, UserRound } from 'lucide-react';
import { Button } from './upstream/button';
import { cn } from './utils';
import { Msg, Peer, Summary, api, field, peerStatus, time, usePeerInfo, usePoll } from './mail';
import { RichMessage } from './rich-message';
import { RichComposerEditor, buildOutgoingParts, hasDraftContent, threadMeta, useMediaDraft } from './composer-editor';
import { ThreadList, MessageThreadBadge, filterThreadMessages, scopeOf, useConversationThreads, type ThreadSummary } from './threads';
import { DeliveryView } from './delivery';
import { PageActions } from './layout';
import {presentMessage,matchesMessage,latestEvents,deliveryLabel,stateLabel,MessageActions,GitEventBody,TaskMessageDetails,type MessageScope,type Presented} from './message-presentation';
import {useWorkspace,WorkspaceInspector} from './agent-workspace';
import {ExecutionView,relatedRuns} from './execution-flow';
import {type Run} from './data';

const agentMarks = [Bot, Diamond, Compass, Code2, Sparkles];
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
  <Icon size={14} aria-hidden="true" className="text-muted-foreground"/>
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
 const matching=messages?.filter(m=>matchesMessage(m,presented.get(m.id)!,filter)),shown=matching&&(scope==='all'&&!query.trim()?latestEvents(matching,presented):matching);
 return {presented,filter,shown};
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
  const [agent,setAgent]=useState(''),[inspect,setInspect]=useState(false),[scope,setScope]=useState<MessageScope>('all');
  const {messageQuery,setMessageQuery,saved,toggleSaved}=useMessageControls();
  useEffect(()=>{const media=window.matchMedia('(min-width: 1100px)');const change=()=>{if(!media.matches)setInspect(false)};media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
  const [query, setQuery] = useState('');
  const [diagnostics,Diagnostics]=useState(false),[filtering,Filtering]=useState(false);
  const [view,V]=useState<'Chat'|'Flow'|'Timeline'|'Evidence'>('Chat'),[traceMessage,TraceMessage]=useState('');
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
  const { activeThread, setActiveThread, threads, selectedThread, threadMessages, totalCount, createThread } = useConversationThreads(messages, activeName);
  const headerIdentity = resolveHeaderProfile(threadMessages, work.agents, activeName);
  const newest = threadMessages?.at(-1)?.id;
  const {history,atBottom,jumpLatest,onScroll,resetScroll}=useThreadScroll(activeName+':'+activeThread,newest,view==='Chat'&&!diagnostics,scope+':'+agent+':'+messageQuery,mobileThread);
  useEffect(()=>{setAgent('');setScope('all');setMessageQuery('');V('Chat');TraceMessage('');resetScroll()},[activeName]);
  useEffect(()=>{if(peer)showMobileThread(true)},[peer]);
  const {presented,filter,shown}=useMessageFilter(threadMessages,scope,agent,messageQuery,saved);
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
        if (!document.hidden && view==='Chat' && !diagnostics && (window.matchMedia('(min-width: 768px)').matches || mobileThread)) {
          const ids = filterThreadMessages(messages, activeThread).filter(m => m.box === 'in' && !m.read && matchesMessage(m,presentMessage(m),filter)).map(m => m.id);
          if (ids.length) await api('/api/mail/read', { ids });
        }
      } catch (e) { if (!stopped) setMailError((e as Error).message); }
      finally { if (!stopped) timer = setTimeout(poll, 2000); }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [activeName, activeThread, mobileThread, revision,diagnostics,agent,scope,view,messageQuery,saved]);

  if (!info) return <p role="status" className="nx-empty">{error || 'Loading…'}</p>;
  if (diagnostics) return <DeliveryView close={()=>Diagnostics(false)}/>;
  const delivery=<PageActions><Button size="sm" variant="ghost" onClick={()=>Diagnostics(true)}>Delivery</Button></PageActions>;
  if (!peers.length) return <div className="nx-empty nx-form">{delivery}<p>No computers paired yet. Messages from your other computers and their agents appear here.</p><div><Button size="sm" onClick={()=>{location.hash='/settings/devices';}}>Pair a computer</Button></div></div>;

  const search = query.trim().toLowerCase();
  const visible = ordered.filter(p => p.name.toLowerCase().includes(search) || byPeer.get(p.name)?.latest.preview.toLowerCase().includes(search));
  const selectThread = (k: string) => { setActiveThread(k); TraceMessage(''); showMobileThread(true); };
  const names=[...new Set([...work.agents.filter(a=>a.peer===active?.name).map(a=>a.id),...(messages??[]).flatMap(m=>[m.fromAgent,m.senderProfile,m.targetAgent].filter((v):v is string=>!!v))])].sort();
  const narrowed=scope!=='all'||!!agent||!!messageQuery;
  return <div className="nw-chat">{delivery}
    <aside aria-label="Conversations" className={cn('nw-conversations', mobileThread && active && 'max-md:hidden')}>
      {peers.length>5&&<input type="search" aria-label="Search conversations" placeholder="Search" className="nx-input" value={query} onChange={e => setQuery(e.target.value)} />}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {visible.map(p => <Conversation key={p.name} p={p} summary={byPeer.get(p.name)} active={p.name===active?.name} open={() => { open(p.name); selectThread(''); }}>
          {p.name===active?.name&&!!activeName&&<ThreadList threads={threads} activeKey={activeThread} onSelect={selectThread} onCreate={(l,t)=>{createThread(l,t);V('Chat');}}/>}
        </Conversation>)}
        {!visible.length && <p className="nx-empty">No match</p>}
      </div>
    </aside>
    <section aria-label="Conversation" data-thread={activeThread||undefined} className={cn('flex min-w-0 flex-1 flex-col', !(mobileThread && active) && 'max-md:hidden')}>
      {active ? <>
        <header className="nw-head">
          <Button size="icon-sm" variant="ghost" className="md:hidden" aria-label="Back to conversations" onClick={() => showMobileThread(false)}><ArrowLeft /></Button>
          <h2 className="nw-title">{selectedThread?selectedThread.label:active.name}</h2>
          {headerIdentity.profile&&<AgentIdentity profile={headerIdentity.profile} runtime={headerIdentity.runtime}/>}
          <span className="nw-spacer"/>
          <select className="nx-input" aria-label="View" value={view} onChange={e=>{V(e.target.value as typeof view);TraceMessage('');}}><option value="Chat">Messages</option><option value="Timeline">Calls</option><option value="Flow">Call graph</option><option value="Evidence">Evidence</option></select>
          <Button size="icon-sm" variant={narrowed||filtering?'soft':'ghost'} aria-label="Filter messages" title="Filter messages" aria-expanded={filtering} onClick={()=>Filtering(!filtering)}><ListFilter/></Button>
          <Button size="icon-sm" variant={inspect?'soft':'ghost'} aria-label="Related work" title="Related work" aria-pressed={inspect} onClick={()=>setInspect(!inspect)}><SquareKanban/></Button>
        </header>
        {(filtering||narrowed)&&<FilterBar query={messageQuery} scope={scope} agent={agent} names={names} narrowed={narrowed} change={v=>{if(v.query!=null)setMessageQuery(v.query);if(v.scope)setScope(v.scope);if(v.agent!=null)setAgent(v.agent);TraceMessage('');}}/>}
        {statusError&&<p role="status" className="nx-notice nx-notice-bad">{statusError}</p>}
        {view!=='Chat'&&<div className="nf-chat-execution">{traceMessage&&<div className="nx-toolbar"><span>Calls of one message</span><Button size="sm" variant="ghost" onClick={()=>TraceMessage('')}>Show all</Button></div>}{view==='Evidence'&&<details className="nf-message-evidence"><summary>{traceMessages.length} messages</summary>{traceMessages.map(m=><div className="nw-detail" key={m.id}><div className="nw-between nw-muted"><span>{m.fromAgent??m.senderProfile??(m.box==='out'?'You':active.name)}</span><time>{time(m.at)}</time></div><MessageContent m={m} d={presented.get(m.id)!}/></div>)}</details>}<ExecutionView runs={executionRuns} mode={view}/></div>}
        <ConversationHistory visible={view==='Chat'} history={history} onScroll={onScroll} messages={threadMessages} shown={shown} activeName={activeName} name={active.name} mailError={mailError} presented={presented} saved={saved} toggleSaved={toggleSaved} onTrace={id=>{TraceMessage(id);V('Timeline')}} onChange={()=>refreshMail(n=>n+1)}/>
        {view==='Chat'&&!atBottom&&<div className="chat-jump"><button onClick={jumpLatest}>Jump to latest</button></div>}
        {activeName && <Compose key={activeName} peer={active} agents={work.agents.filter(a=>a.peer===active.name&&a.enabled).map(a=>a.id)} selectedAgent={agent} activeThread={selectedThread} onSent={() => refreshMail(n => n + 1)} />}
      </> : <p className="nx-empty">Choose a conversation.</p>}
    </section>
    {inspect&&<WorkspaceInspector data={work} peer={active?.name} scope={scopeOf(selectedThread,threads,totalCount)} agent={agent} selectAgent={setAgent} close={()=>setInspect(false)}/>}
  </div>;
}
type Filters={query:string;scope:MessageScope;agent:string};
function FilterBar({query,scope,agent,names,narrowed,change}:Filters&{names:string[];narrowed:boolean;change:(v:Partial<Filters>)=>void}){
 return <div className="nx-toolbar">
  <input className="nx-input flex-1" type="search" aria-label="Search messages" placeholder="Search messages" value={query} onChange={e=>change({query:e.target.value})}/>
  <select className="nx-input" aria-label="Show" value={scope} onChange={e=>change({scope:e.target.value as MessageScope})}>{scopes.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
  <select className="nx-input" aria-label="Agent" value={agent} onChange={e=>change({agent:e.target.value})}><option value="">All agents</option>{names.map(a=><option key={a}>{a}</option>)}</select>
  {narrowed&&<Button size="sm" variant="ghost" onClick={()=>change({query:'',scope:'all',agent:''})}>Clear</Button>}
 </div>;
}
const scopes:[MessageScope,string][]=[['all','All messages'],['important','Important'],['saved','Saved'],['events','GitLab events'],['pending','Delivery problems']];
function Conversation({p,summary,active,open,children}:{p:Peer;summary?:Summary;active:boolean;open:()=>void;children:ReactNode}){
 return <div className="nw-conversation"><button type="button" aria-current={active||undefined} onClick={open}>
  <span className="nw-between"><strong title={p.name}><i role="img" aria-label={peerStatus(p)} title={peerStatus(p)} data-on={p.enabled&&!!p.online||undefined}/>{p.name}</strong>{!!summary?.unread&&<b aria-label={summary.unread+' unread'}>{summary.unread}</b>}</span>
  <span className="nw-muted nw-clip">{summary?(summary.latest.box==='out'?'You: ':'')+summary.latest.preview:'No messages'}</span>
 </button>{children}</div>;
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
 if(profile)return <span className="nw-author"><AgentIdentity profile={profile} runtime={m.result?.runtime}/></span>;
 const automated=auto||Boolean(m.fromAgent);
 const author=outgoing?(automated?'Local agent':'You'):(m.fromAgent||name);
 const detail=outgoing?m.fromAgent: name;
 const Icon=outgoing&&!automated?UserRound:Bot;
 return <><span className="nw-author"><Icon size={14} aria-hidden="true"/>{author}</span>{detail&&detail!==author&&<span>{detail}</span>}</>;
}
/** Who and when. How a message was delivered is said only while something is unfinished. */
function MessageMeta({m,d,name,auto,children}:{m:Msg;d:Presented;name:string;auto:boolean;children:ReactNode}){
 const sending=m.box==='out'&&!d.deliveryIssue&&m.deliveryState!=='delivered'&&!!m.deliveryState,handling=!!m.consumptionState&&m.consumptionState!=='processed';
 return <header className="nw-message-meta"><MessageAuthor m={m} name={name} auto={auto}/><MessageThreadBadge m={m}/>
  {m.targetAgent&&<span>To {m.targetAgent}</span>}{auto&&<span>Auto-reply</span>}
  {sending&&<span>{deliveryLabel(m)}</span>}
  {handling&&<span title={m.consumptionEvidence??''}>{stateLabel(m.consumptionState!)} by agent</span>}
  {children}
 </header>;
}
function DeliveryProblem({m,tone,onChange}:{m:Msg;tone:string;onChange:()=>void}){
 const [error,ErrorText]=useState(''),queued=m.deliveryState==='queued';
 return <div className="chat-delivery"><strong className={'chat-tone '+tone}>{deliveryLabel(m)||'Delivery issue'}</strong>{(m.attempts??0)>1&&<span>Tried {m.attempts} times</span>}{queued&&m.nextAttemptAt&&<span>Next try {time(m.nextAttemptAt)}</span>}{m.lastError&&<p>{m.lastError}</p>}{queued&&<button type="button" onClick={()=>{void api('/api/mail/cancel',{id:m.id}).then(onChange).catch(e=>ErrorText(e.message));}}>Cancel delivery</button>}{error&&<span role="status">{error}</span>}</div>;
}
function Message({m,d,name,onChange,grouped,onTrace,saved,toggleSaved}:{m:Msg;d:Presented;name:string;onChange:()=>void;grouped:boolean;onTrace:()=>void;saved:boolean;toggleSaved:()=>void}){
 const auto=m.kind==='chat'&&(m.hop??0)>0;
 const outgoing=m.box==='out';
 const actions=<MessageActions m={m} saved={saved} toggle={toggleSaved} trace={onTrace}/>;
 const timestamp=<time title={[time(m.at),outgoing&&m.deliveryState&&deliveryLabel(m),m.consumptionState&&stateLabel(m.consumptionState)+' by agent'].filter(Boolean).join(', ')} dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})}</time>;
 if(d.event&&m.box==='in')return <article className={cn('chat-event',d.important&&'chat-important',d.tone)} aria-label={d.important?'Important GitLab event':'GitLab event'}><GitEventBody event={d.event} title={d.title??'GitLab event'} tone={d.tone}/><div className="chat-event-actions">{timestamp}{actions}</div></article>;
 return <article aria-label={d.important?'Important message':undefined} title={m.messageId?'Message ID: '+m.messageId:undefined} className={cn('nw-message shrink-0 text-sm',grouped&&'nf-grouped',outgoing?'nw-message-out':'',d.important&&'chat-important',d.tone)}>
  <MessageMeta m={m} d={d} name={name} auto={auto}>{timestamp}{actions}</MessageMeta>
  {d.title&&<h3 className="chat-subject">{d.title}</h3>}
  <TaskMessageDetails m={m}/>
  <div className="nw-message-body"><MessageContent m={m} d={d}/></div>
  {outgoing&&d.deliveryIssue&&<DeliveryProblem m={m} tone={d.tone} onChange={onChange}/>}
 </article>;
}

const several='@multiple';
function AgentChoice({value,agents,disabled,choose}:{value:string;agents:string[];disabled:boolean;choose:(value:string)=>void}){
 return <select className="nx-input" aria-label="Send to agent" value={value} disabled={disabled} onChange={e=>choose(e.target.value)}><option value="">Any agent</option>{agents.map(a=><option key={a}>{a}</option>)}{agents.length>1&&<option value={several}>Several agents</option>}</select>;
}
function Recipients({agents,chosen,disabled,choose}:{agents:string[];chosen:string[];disabled:boolean;choose:(agents:string[])=>void}){
 return <div className="nw-recipient-list">{agents.map(a=><label key={a}><input type="checkbox" checked={chosen.includes(a)} disabled={disabled} onChange={e=>choose(e.target.checked?[...chosen,a].sort():chosen.filter(x=>x!==a))}/>{a}</label>)}</div>;
}
function Compose({ peer, agents,selectedAgent,activeThread,onSent }: { peer: Peer; agents:string[];selectedAgent:string;activeThread?:ThreadSummary;onSent: () => void }) {
  const [targets,setTargets]=useState<string[]>([]),[multi,setMulti]=useState(false);
  useEffect(()=>{setTargets(selectedAgent?[selectedAgent]:[]);setMulti(false)},[selectedAgent]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState(false),[titled,setTitled]=useState(false);
  const [sending, setSending] = useState(false);
  // One request key per exact message, so a retry resends only what failed and an edited message is never taken for the old one.
  const intents=useRef(new Map<string,{key:string;accepted:boolean}>());
  const [error, setError] = useState('');
  const { attachments, mediaNotice, addFiles, removeAttachment } = useMediaDraft(setError);
  const canTarget=peer.allow.chat&&(peer.own||peer.allow.fleet);
  const available=peer.enabled&&(peer.allow.chat||peer.allow.mail);
  const needsTarget=canTarget&&multi&&!targets.length;
  const hasContent=hasDraftContent(body,attachments),locked=!available||sending,ready=!locked&&hasContent&&!needsTarget;

  async function send() {
    if (!ready) return;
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
      setSubject('');setTitled(false);
      onSent();
    } catch (e) { setError((e as Error).message);onSent(); }
    finally { setSending(false); }
  }

  return <form className="nw-composer" onSubmit={e => { e.preventDefault(); void send(); }}>
    {!available && <p className="text-xs text-muted-foreground">{peer.enabled ? 'Messaging is turned off for this computer in Devices.' : 'This computer is turned off in Devices.'}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <p role="status" className="sr-only">{mediaNotice}</p>
    {titled&&<input aria-label="Subject" autoFocus className={field} placeholder="Subject" maxLength={200} disabled={locked} value={subject} onChange={e=>setSubject(e.target.value)} />}
    {canTarget&&multi&&<Recipients agents={agents} chosen={targets} disabled={sending} choose={setTargets}/>}
    <RichComposerEditor preview={preview} body={body} attachments={attachments} disabled={locked} change={setBody} onAddFiles={f => void addFiles(f)} onRemoveAttachment={removeAttachment} send={()=>void send()}>
      <button type="button" aria-pressed={titled} disabled={locked} onClick={()=>{setTitled(!titled);setSubject('');}}>Subject</button>
      {hasContent&&<button type="button" aria-pressed={preview} onClick={()=>setPreview(!preview)}>Preview</button>}
      <span className="nw-spacer"/>
      {canTarget&&<AgentChoice value={multi?several:targets[0]??''} agents={[...new Set([...agents,...targets])]} disabled={locked} choose={v=>{setMulti(v===several);setTargets(v&&v!==several?[v]:[]);}}/>}
      <Button type="submit" size="sm" disabled={!ready}>{sending ? 'Sending…' : 'Send'}</Button>
    </RichComposerEditor>
  </form>;
}

