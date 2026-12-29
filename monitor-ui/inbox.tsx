import { follow } from './changes';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Bot, Code2, Compass, Diamond, ListFilter, Sparkles, UserRound } from 'lucide-react';
import { Button } from './upstream/button';
import { cn } from './utils';
import { Msg, Peer, Summary, api, field, peerStatus, time, usePeerInfo, usePoll } from './mail';
import { RichMessage } from './rich-message';
import { RichComposerEditor, buildOutgoingParts, hasDraftContent, threadMeta, useMediaDraft } from './composer-editor';
import { TopicPicker, MessageThreadBadge, filterThreadMessages, useConversationThreads, type ThreadSummary } from './threads';
import {presentMessage,matchesMessage,latestEvents,deliveryLabel,stateLabel,MessageActions,GitEventBody,type MessageScope,type Presented} from './message-presentation';

const agentMarks = [Bot, Diamond, Compass, Code2, Sparkles];
const appMarks: Record<string, number> = {claude:1,'claude-code':1,hermes:2,codex:3,'t3-code':4};
/** "claude-code-3fa2c1" is one session of claude-code. */
const appOf=(agent:string)=>agent.replace(/-[0-9a-f]{6}$/,'');
type Agents={computer:string;agents:{address:string;app:string;folder?:string}[]}[];

function AgentIdentity({profile}:{profile:string}){
 const key = appOf(profile);
 const mark = Object.hasOwn(appMarks,key) ? appMarks[key] :
  [...key].reduce((hash,char)=>(hash*31+char.charCodeAt(0))>>>0,0)%agentMarks.length;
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
function useThreadScroll(peer:string,newest:string|undefined,visible:boolean,filter:string){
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
 },[peer,newest,visible,filter]);
 return {history,atBottom,jumpLatest,onScroll:sync,resetScroll};
}

const computerLabel = (peer: Peer) => peer.local ? 'This computer' : peer.name;

function useActiveConversation(peers: Peer[], peer: string, summaries: Summary[]) {
  const byPeer = new Map(summaries.map(summary => [summary.peer, summary]));
  const recent = (computer: Peer) => byPeer.get(computer.name)?.latest.at ?? 0;
  const ordered = [...peers].sort((a, b) => recent(b) - recent(a));
  const opened = useRef('');
  const active = peers.find(p => p.name === peer) ?? peers.find(p => p.name === opened.current) ?? ordered[0];
  useEffect(() => { if (active) opened.current = active.name; }, [active]);
  return { active, ordered, byPeer };
}

// A messaging page: the computers in a row, the open conversation below, and the composer stays put.
export function InboxView({ peer, open }: { peer: string; open: (name: string) => void }) {
  const { info, error } = usePeerInfo('inbox');
  const [agent,setAgent]=useState(''),[scope,setScope]=useState<MessageScope>('all'),[agents,Agents]=useState<Agents>([]);
  const {messageQuery,setMessageQuery,saved,toggleSaved}=useMessageControls();
  const [filtering,Filtering]=useState(false);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [thread, setThread] = useState<{ peer: string; messages: Msg[] }>();
  const [mailError, setMailError] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const statusError=[mailError,summaryError,error].find(Boolean);
  const [revision, refreshMail] = useState(0);
  usePoll('/api/mail?summary',2000,({threads})=>{setSummaries(threads);setSummaryError('');},
    e=>setSummaryError((e as Error).message),revision);
  usePoll('/api/agents',30000,r=>Agents(r.computers??[]));

  const { active, ordered, byPeer } = useActiveConversation(info?.peers ?? [], peer, summaries);
  const activeName = active?.paired ? active.name : '';
  const messages = activeName && thread?.peer === activeName ? thread.messages : undefined;
  const { activeThread, setActiveThread, threads, selectedThread, threadMessages, createThread } = useConversationThreads(messages, activeName);
  const newest = threadMessages?.at(-1)?.id;
  const {history,atBottom,jumpLatest,onScroll,resetScroll}=useThreadScroll(activeName+':'+activeThread,newest,true,scope+':'+agent+':'+messageQuery);
  useEffect(()=>{setAgent('');setScope('all');setMessageQuery('');resetScroll()},[activeName]);
  const {presented,filter,shown}=useMessageFilter(threadMessages,scope,agent,messageQuery,saved);
  useEffect(() => {
    if (!activeName) return;
    let stopped = false;
    const path = '/api/mail?peer=' + encodeURIComponent(activeName);
    async function poll() {
      try {
        const { messages }: { messages: Msg[] } = await api(path);
        if (stopped) return;
        setThread({ peer: activeName, messages });
        setMailError('');
        if (!document.hidden) {
          const ids = filterThreadMessages(messages, activeThread).filter(m => m.box === 'in' && !m.read && matchesMessage(m,presentMessage(m),filter)).map(m => m.id);
          if (ids.length) await api('/api/mail/read', { ids });
        }
      } catch (e) { if (!stopped) setMailError((e as Error).message); }
    }
    const stop = follow(path, 2000, poll);
    return () => { stopped = true; stop(); };
  }, [activeName, activeThread, revision,agent,scope,messageQuery,saved]);

  if (!info) return <p role="status" className="nx-empty">{error || 'Loading…'}</p>;
  if (!active) return <div className="nx-empty nx-form"><p>No other computer yet</p><div><Button size="sm" onClick={()=>{location.hash='/devices';}}>Pair a computer</Button></div></div>;

  const running=agents.find(c=>c.computer===active.name)?.agents??[];
  const names=[...new Set((messages??[]).flatMap(m=>[m.fromAgent,m.toAgent].filter((v):v is string=>!!v)))].sort();
  const narrowed=scope!=='all'||!!agent||!!messageQuery;
  return <section aria-label="Messages" data-thread={activeThread||undefined} className="nw-chat">
    <header className="nw-head">
      <nav aria-label="Computers" className="nw-computers">{ordered.map(p=><Computer key={p.name} p={p} summary={byPeer.get(p.name)} active={p.name===active.name} open={()=>{open(p.name);setActiveThread('');}}/>)}</nav>
      <TopicPicker threads={threads} activeKey={activeThread} onSelect={setActiveThread} onCreate={createThread}/>
      <Button size="icon-sm" variant={narrowed||filtering?'soft':'ghost'} aria-label="Filter messages" title="Filter messages" aria-expanded={filtering} onClick={()=>Filtering(!filtering)}><ListFilter/></Button>
    </header>
    {(filtering||narrowed)&&<FilterBar query={messageQuery} scope={scope} agent={agent} names={names} narrowed={narrowed} change={v=>{if(v.query!=null)setMessageQuery(v.query);if(v.scope)setScope(v.scope);if(v.agent!=null)setAgent(v.agent);}}/>}
    {statusError&&<p role="status" className="nx-notice nx-notice-bad">{statusError}</p>}
    <ConversationHistory history={history} onScroll={onScroll} messages={threadMessages} shown={shown} activeName={activeName} name={computerLabel(active)} mailError={mailError} presented={presented} saved={saved} toggleSaved={toggleSaved} onChange={()=>refreshMail(n=>n+1)}/>
    {!atBottom&&<div className="chat-jump"><button onClick={jumpLatest}>Jump to latest</button></div>}
    {activeName && <Compose key={activeName} peer={active} agents={running} selectedAgent={agent} activeThread={selectedThread} onSent={() => refreshMail(n => n + 1)} />}
  </section>;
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
function Computer({p,summary,active,open}:{p:Peer;summary?:Summary;active:boolean;open:()=>void}){
 return <button type="button" aria-current={active||undefined} title={peerStatus(p)} onClick={open}><i role="img" aria-label={peerStatus(p)} data-on={p.enabled&&!!p.online||undefined}/>{computerLabel(p)}{!!summary?.unread&&<b aria-label={summary.unread+' unread'}>{summary.unread}</b>}</button>;
}

function ConversationHistory({history,onScroll,messages,shown,activeName,name,mailError,presented,saved,toggleSaved,onChange}:{history:RefObject<HTMLDivElement|null>;onScroll:()=>void;messages:Msg[]|undefined;shown:Msg[]|undefined;activeName:string;name:string;mailError:string;presented:Map<string,Presented>;saved:Set<string>;toggleSaved:(id:string)=>void;onChange:()=>void}){
 return <div ref={history} onScroll={onScroll} role="log" aria-label="Messages" tabIndex={0} className="nw-history scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
  {!messages?.length&&<p className="nw-empty">{!activeName?'Pairing pending':messages?'No messages yet':mailError?'Messages unavailable':'Loading messages.'}</p>}
  {messages?.length&&!shown?.length?<p className="nw-empty">No messages match this filter.</p>:null}
  {shown?.map((m,i)=><div key={m.id} className="nw-message-wrap">{(i===0||new Date(shown[i-1].at).toDateString()!==new Date(m.at).toDateString())&&<div className="nw-date">{new Date(m.at).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'})}</div>}<Message m={m} name={name} d={presented.get(m.id)!} saved={saved.has(m.id)} toggleSaved={()=>toggleSaved(m.id)} grouped={i>0&&sameAuthor(shown[i-1],m,presented.get(shown[i-1].id)!,presented.get(m.id)!)} onChange={onChange}/></div>)}
 </div>;
}
function MessageContent({m,d}:{m:Msg;d:Presented}){
 return d.event?<GitEventBody event={d.event} title={d.title??'GitLab event'} tone={d.tone}/>:<RichMessage text={m.body}/>;
}
function sameAuthor(a:Msg,b:Msg,da:Presented,db:Presented){
 return !da.important&&!db.important&&!da.event&&!db.event&&!a.subject&&!b.subject&&a.box===b.box&&a.fromAgent===b.fromAgent&&a.by===b.by&&a.toAgent===b.toAgent&&a.kind===b.kind&&b.at-a.at<120000&&new Date(a.at).toDateString()===new Date(b.at).toDateString();
}
/** Who, to whom and when. How a message was delivered is said only while something is unfinished. */
function MessageMeta({m,d,name,children}:{m:Msg;d:Presented;name:string;children:ReactNode}){
 const outgoing=m.box==='out',sending=outgoing&&!d.deliveryIssue&&m.deliveryState!=='delivered'&&!!m.deliveryState,Icon=outgoing?UserRound:Bot;
 return <header className="nw-message-meta"><span className="nw-author">{m.fromAgent?<AgentIdentity profile={m.fromAgent}/>:<><Icon size={14} aria-hidden="true"/>{outgoing?'You':name}</>}</span><MessageThreadBadge m={m}/>
  {m.fromAgent&&m.by==='user'&&<span>You asked</span>}
  {m.toAgent&&<span>To {m.toAgent}</span>}
  {sending&&<span>{deliveryLabel(m)}</span>}
  {m.readBy&&<span>Read by {m.readBy}</span>}
  {children}
 </header>;
}
function DeliveryProblem({m,tone,onChange}:{m:Msg;tone:string;onChange:()=>void}){
 const [error,ErrorText]=useState(''),queued=m.deliveryState==='queued';
 return <div className="chat-delivery"><strong className={'chat-tone '+tone}>{deliveryLabel(m)||'Delivery issue'}</strong>{(m.attempts??0)>1&&<span>Tried {m.attempts} times</span>}{queued&&m.nextAttemptAt&&<span>Next try {time(m.nextAttemptAt)}</span>}{m.lastError&&<p>{m.lastError}</p>}{queued&&<button type="button" onClick={()=>{void api('/api/mail/cancel',{id:m.id}).then(onChange).catch(e=>ErrorText(e.message));}}>Cancel delivery</button>}{error&&<span role="status">{error}</span>}</div>;
}
function Message({m,d,name,onChange,grouped,saved,toggleSaved}:{m:Msg;d:Presented;name:string;onChange:()=>void;grouped:boolean;saved:boolean;toggleSaved:()=>void}){
 const outgoing=m.box==='out';
 const actions=<MessageActions m={m} saved={saved} toggle={toggleSaved}/>;
 const timestamp=<time title={[time(m.at),outgoing&&m.deliveryState&&deliveryLabel(m)].filter(Boolean).join(', ')} dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})}</time>;
 if(d.event&&m.box==='in')return <article className={cn('chat-event',d.important&&'chat-important',d.tone)} aria-label={d.important?'Important GitLab event':'GitLab event'}><GitEventBody event={d.event} title={d.title??'GitLab event'} tone={d.tone}/><div className="chat-event-actions">{timestamp}{actions}</div></article>;
 return <article aria-label={d.important?'Important message':undefined} title={m.messageId?'Message ID: '+m.messageId:undefined} className={cn('nw-message shrink-0 text-sm',grouped&&'nf-grouped',outgoing?'nw-message-out':'',d.important&&'chat-important',d.tone)}>
  <MessageMeta m={m} d={d} name={name}>{timestamp}{actions}</MessageMeta>
  {d.title&&<h3 className="chat-subject">{d.title}</h3>}
  <div className="nw-message-body"><MessageContent m={m} d={d}/></div>
  {outgoing&&d.deliveryIssue&&<DeliveryProblem m={m} tone={d.tone} onChange={onChange}/>}
 </article>;
}

/** Any agent there, every agent of one app, or one running agent. */
function AgentChoice({value,agents,computer,disabled,choose}:{value:string;agents:Agents[number]['agents'];computer:string;disabled:boolean;choose:(value:string)=>void}){
 const apps=[...new Set([...agents.map(a=>a.app),...(value?[appOf(value)]:[])])].sort(),ids=[...new Set([...agents.map(a=>a.address.slice(computer.length+1)),...(value&&appOf(value)!==value?[value]:[])])];
 return <select className="nx-input" aria-label="Send to agent" value={value} disabled={disabled} onChange={e=>choose(e.target.value)}><option value="">Any agent</option>{apps.map(a=><option key={a} value={a}>{a}</option>)}{ids.length>0&&<optgroup label="Running now">{ids.map(id=><option key={id} value={id}>{id+(agents.find(a=>a.address.endsWith('/'+id))?.folder?' in '+agents.find(a=>a.address.endsWith('/'+id))!.folder:'')}</option>)}</optgroup>}</select>;
}
function Compose({ peer, agents,selectedAgent,activeThread,onSent }: { peer: Peer; agents:Agents[number]['agents'];selectedAgent:string;activeThread?:ThreadSummary;onSent: () => void }) {
  const [target,setTarget]=useState('');
  useEffect(()=>setTarget(selectedAgent),[selectedAgent]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState(false),[titled,setTitled]=useState(false);
  const [sending, setSending] = useState(false);
  // One request key per exact message, so a retry resends only what failed and an edited message is never taken for the old one.
  const intents=useRef(new Map<string,{key:string;accepted:boolean}>());
  const [error, setError] = useState('');
  const { attachments, mediaNotice, addFiles, removeAttachment } = useMediaDraft(setError);
  const available=peer.enabled&&(peer.allow.chat||peer.allow.mail);
  const hasContent=hasDraftContent(body,attachments),locked=!available||sending,ready=!locked&&hasContent;

  async function send() {
    if (!ready) return;
    setSending(true);
    setError('');
    try {
      const to=target?peer.name+'/'+target:peer.name;
      const parts=buildOutgoingParts(body, attachments);
      const base={subject:subject.trim()||undefined,...threadMeta(activeThread)};
      const jobs=parts.map(p=>{
        const message={...base,subject:p.id==='text'?base.subject:undefined,to,body:p.body},slot=JSON.stringify([p.id,message]);
        const intent=intents.current.get(slot)??{key:crypto.randomUUID(),accepted:false};
        intents.current.set(slot,intent);
        return {id:p.id,message,intent};
      });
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
    <RichComposerEditor preview={preview} body={body} attachments={attachments} disabled={locked} change={setBody} onAddFiles={f => void addFiles(f)} onRemoveAttachment={removeAttachment} send={()=>void send()}>
      <button type="button" aria-pressed={titled} disabled={locked} onClick={()=>{setTitled(!titled);setSubject('');}}>Subject</button>
      {hasContent&&<button type="button" aria-pressed={preview} onClick={()=>setPreview(!preview)}>Preview</button>}
      <span className="nw-spacer"/>
      <AgentChoice value={target} agents={agents} computer={peer.name} disabled={locked} choose={setTarget}/>
      <Button type="submit" size="sm" disabled={!ready}>{sending ? 'Sending…' : 'Send'}</Button>
    </RichComposerEditor>
  </form>;
}

