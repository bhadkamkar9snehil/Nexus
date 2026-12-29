import {useState} from 'react';
import {More,PageActions} from './layout';
import {Button} from './upstream/button';
import {State as StateLabel} from './widgets';
import {api,field,time,usePoll} from './mail';
import {Field,Segmented,Toggle} from './pickers';
import {many,words} from './data';

type Delivery={id:string;peer?:string;state:string;consumptionState?:string;consumptionEvidence?:string;confirmation?:string;attempts?:number;createdAt?:number;nextAttemptAt?:number;lastError?:string;expiresAt?:number};
type Outbox={queues:{peer:string;depth:number;oldestAt:number;nextAttemptAt:number}[];messages:Delivery[];nextBefore:number|null};
function Receipts({history}:{history:ProcessingHistory[]}){
 return <ol className="space-y-1">{history.map(h=><li key={h.seq} className="flex flex-wrap items-center gap-x-3"><span className="text-muted-foreground">{time(h.at)}</span><StateLabel value={h.state}/>{h.evidence&&<span>{h.evidence}</span>}</li>)}</ol>;
}
function Pages({before,next,go}:{before:number|null;next?:number|null;go:(before:number|null)=>void}){
 if(!before&&!next)return null;
 return <div className="flex gap-2 border-t p-3">{before&&<Button size="sm" variant="outline" onClick={()=>go(null)}>Newest</Button>}{next&&<Button size="sm" variant="outline" onClick={()=>go(next)}>Older</Button>}</div>;
}
function Sent(){
 const [receiptHistory,setReceiptHistory]=useState<{id:string;history:ProcessingHistory[]}|null>(null);
 const [data,setData]=useState<Outbox|null>(null),[before,setBefore]=useState<number|null>(null),[error,setError]=useState(''),[revision,refresh]=useState(0);
 usePoll('/api/mail/outbox'+(before?'?before='+before:''),2500,r=>{setData(r);setError('');},e=>setError((e as Error).message),revision);
 const control=(id:string,action:'cancel'|'retry')=>{void api('/api/mail/'+action,{id}).then(()=>refresh(n=>n+1)).catch(e=>setError(e.message));};
 return <section className="nexus-panel" aria-label="Sent messages">
  {error&&<p role="status" className="nx-empty text-destructive">{error}</p>}
  {data?.queues.map(q=><div key={q.peer} className="nx-entry"><p className="nw-between"><strong>{many(q.depth,'message')} waiting for {q.peer}</strong><span className="nw-muted">Next try {time(q.nextAttemptAt)}</span></p></div>)}
  {data&&!data.queues.length&&!data.messages.length&&<p className="nx-empty">Nothing is waiting to be sent.</p>}
  {data?.messages.map(m=><div key={m.id} title={"Message "+m.id} className="nx-entry">
   <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><strong className="font-medium">{m.peer??'Previous pairing'}</strong><StateLabel value={m.state}/><span className="ml-auto text-xs text-muted-foreground">{m.createdAt?time(m.createdAt):''}</span></div>
   <p className="text-xs text-muted-foreground">{[(m.attempts??0)>1&&'Tried '+m.attempts+' times',m.confirmation&&words(m.confirmation),m.consumptionState&&'Agent: '+words(m.consumptionState).toLowerCase(),m.consumptionEvidence,m.nextAttemptAt&&'Next try '+time(m.nextAttemptAt),m.expiresAt&&'Expires '+time(m.expiresAt)].filter(Boolean).join(' · ')}</p>
   {m.lastError&&<p className="text-xs text-destructive">{m.lastError}</p>}
   <div className="flex flex-wrap gap-2 empty:hidden">
    {m.consumptionState&&<Button size="sm" variant="outline" onClick={()=>{void api('/api/mail/receipts?id='+encodeURIComponent(m.id)).then(r=>setReceiptHistory({id:m.id,history:r.history})).catch(e=>setError(e.message));}}>Show history</Button>}
    {m.state==='queued'&&<Button size="sm" variant="outline" onClick={()=>control(m.id,'cancel')}>Cancel message</Button>}
    {m.state==='failed'&&m.expiresAt&&m.expiresAt>Date.now()&&<Button size="sm" variant="outline" title="Correct the settings of that computer first" onClick={()=>control(m.id,'retry')}>Try again</Button>}
   </div>
   {receiptHistory?.id===m.id&&<div className="space-y-1 text-xs"><Receipts history={receiptHistory.history}/><Button size="sm" variant="ghost" onClick={()=>setReceiptHistory(null)}>Hide history</Button></div>}
  </div>)}
  <Pages before={before} next={data?.nextBefore} go={setBefore}/>
 </section>;
}

type ProcessingRow={recordId:string;messageId:string;taskId?:string;agent:string;peer:string;state:string;sequence:number;generation:number;updatedAt:number;evidence?:string;attempts:number};
type ProcessingHistory={seq:number;state:string;generation:number;at:number;evidence?:string};
type ProcessingView={rows:ProcessingRow[];history?:ProcessingHistory[];cursors:{agent:string;seq:number;generation:number}[];legacyHistoryBefore:number;nextBefore:number|null;consumers:{agent:string;enabled:number;replay_safe:number}[]};
function Received(){
 const [data,setData]=useState<ProcessingView|null>(null),[error,setError]=useState(''),[before,setBefore]=useState<number|null>(null),[selected,setSelected]=useState(''),[agent,setAgent]=useState('@inbox'),[token,setToken]=useState(''),[safe,setSafe]=useState(false),[evidence,setEvidence]=useState(''),[revision,refresh]=useState(0);
 usePoll('/api/mail/consumption'+(selected?'?id='+encodeURIComponent(selected):before?'?before='+before:''),2500,setData,e=>setError((e as Error).message),revision);
 const configure=(enabled:boolean,rotate=false)=>{setToken('');setError('');void api('/api/mail/consumer',{agent,enabled,replaySafe:safe,rotate}).then(r=>{setToken(r.token??'');refresh(n=>n+1);}).catch(e=>setError(e.message));};
 const resolve=(id:string,state:'processed'|'failed')=>{void api('/api/mail/resolve',{recordId:id,state,evidence}).then(()=>{setEvidence('');refresh(n=>n+1);}).catch(e=>setError(e.message));};
 return <><section className="nexus-panel" aria-label="Received messages">
   {error&&<p role="status" className="nx-empty text-destructive">{error}</p>}
   {selected&&<div className="nx-toolbar"><Button size="sm" variant="outline" onClick={()=>{setSelected('');setEvidence('');}}>All messages</Button></div>}
   {!!data?.legacyHistoryBefore&&<p className="nx-empty">Messages up to {data.legacyHistoryBefore} are older than receipts, so what happened to them is unknown.</p>}
   {data&&!data.rows.length&&<p className="nx-empty">No agent has received a message yet.</p>}
   {data?.rows.map(r=><div key={r.recordId} title={'Message '+r.messageId} className="nx-entry">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><strong className="font-medium">{r.agent}</strong><StateLabel value={r.state}/><span className="ml-auto text-xs text-muted-foreground">{time(r.updatedAt)}</span></div>
    <p className="text-xs text-muted-foreground">From {r.peer}{r.attempts>1?' · tried '+r.attempts+' times':''}{r.evidence?' · '+r.evidence:''}</p>
    {selected!==r.recordId&&<div><Button size="sm" variant="outline" onClick={()=>{setSelected(r.recordId);setEvidence('');}}>Show history</Button></div>}
    {['uncertain','agent_claimed','gap'].includes(r.state)&&selected===r.recordId&&<div className="space-y-2"><Field label="What you checked"><input className={field} value={evidence} onChange={e=>setEvidence(e.target.value)}/></Field><div className="flex gap-2"><Button size="sm" variant="outline" disabled={!evidence} onClick={()=>resolve(r.recordId,'processed')}>It was done</Button><Button size="sm" variant="outline" disabled={!evidence} onClick={()=>resolve(r.recordId,'failed')}>It failed</Button></div></div>}
   </div>)}
   {selected&&data?.history&&<div className="nx-entry text-xs"><Receipts history={data.history}/></div>}
   {!selected&&<Pages before={before} next={data?.nextBefore} go={setBefore}/>}
  </section>
  <More title="Let an agent collect its messages itself" note={data?.consumers.length||undefined}><div className="nx-form">
   <p>The agent signs in with a token, saved as NEXUS_CONSUMER_TOKEN for the agent and its Nexus connection.</p>
   {data?.consumers.map(c=><p key={c.agent} className="nw-between"><strong>{c.agent}</strong><StateLabel value={c.enabled?'enabled':'revoked'}/></p>)}
   <Field label="Agent"><input className={field} value={agent} onChange={e=>{setAgent(e.target.value);setToken('');}} title="@inbox stands for messages without a named agent"/></Field>
   <Toggle checked={safe} label="Work may run twice" hint="An interrupted message is then handed over again" onChange={setSafe}/>
   <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={()=>configure(true)}>Turn on</Button><Button size="sm" variant="ghost" onClick={()=>configure(true,true)}>New token</Button><Button size="sm" variant="ghost" onClick={()=>configure(false)}>Turn off</Button></div>
   {token&&<><Field label="Token, shown only now"><input className={field} type="password" readOnly value={token}/></Field><div><Button size="sm" variant="outline" onClick={()=>void navigator.clipboard.writeText(token).catch(e=>setError(e.message))}>Copy token</Button></div></>}
  </div></More></>;
}
type Waiting={queued:number;blocked:number;batches:{id:string;peer:string;agent:string;created:number;count:number;state:string;prior?:string;reason?:string}[];waiting:{peer:string;agent:string;count:number;oldest:number}[]};
function Grouped(){
 const [data,Data]=useState<Waiting|null>(null),[error,ErrorText]=useState('');
 usePoll('/api/fleet/chat-batches',5000,r=>{Data(r);ErrorText('');},e=>ErrorText((e as Error).message));
 return <section className="nexus-panel" aria-label="Grouped messages">
  {!data&&<p className="nx-empty">{error||'Loading…'}</p>}
  {!!data?.blocked&&<p className="nx-empty text-warning">{many(data.blocked,'message')} too long to group</p>}
  {data?.waiting.map(r=><div className="nx-entry" key={r.peer+'/'+r.agent}><div className="nw-between"><strong>{r.agent}</strong><StateLabel value="waiting"/></div><p className="nw-muted">{many(r.count,'message')} from {r.peer} since {time(r.oldest)}</p></div>)}
  {data?.batches.map(b=><div className="nx-entry" key={b.id}><div className="nw-between"><strong>{b.agent}</strong><StateLabel value={b.state}/></div><p className="nw-muted">{[many(b.count,'message')+' from '+b.peer,time(b.created),b.prior&&'same session as before',b.reason].filter(Boolean).join(' · ')}</p></div>)}
  {data&&!data.batches.length&&!data.waiting.length&&<p className="nx-empty">No grouped messages. Turn on grouping for an agent under How it runs.</p>}
 </section>;
}
const parts={sent:'Sent',received:'Received by agents',grouped:'Grouped'} as const;
/** What happened to messages after Send. */
export function DeliveryView({close}:{close:()=>void}){
 const [part,Part]=useState<keyof typeof parts>('sent');
 return <div className="nx-delivery"><PageActions><Button size="sm" variant="outline" onClick={close}>Back to messages</Button></PageActions>
  <div className="nx-form-page"><Segmented label="Show" value={part} options={Object.entries(parts).map(([value,label])=>({value:value as keyof typeof parts,label}))} onChange={Part}/>{part==='sent'?<Sent/>:part==='received'?<Received/>:<Grouped/>}</div></div>;
}
