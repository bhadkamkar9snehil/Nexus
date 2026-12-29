import {useEffect,useState} from 'react';
import {Check,Copy,Plus} from 'lucide-react';
import {Close,More,PageActions} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {State} from './widgets';
import {Field,Toggle} from './pickers';
import {Peer,Responder,api,field,peerStatus,usePeerInfo} from './mail';

const routes={lan:'local network',tailscale:'Tailscale',relay:'the internet relay'};
type Run=(action:()=>Promise<unknown>,done?:string)=>Promise<void>;
export function DevicesView(){
 const {info,error,reload}=usePeerInfo(),[agents,Agents]=useState<string[]>([]),[note,Note]=useState(''),[busy,Busy]=useState(false),[pairing,Pairing]=useState(false);
 useEffect(()=>{api('/api/fleet?local=1').then(r=>Agents(r.config.profiles.filter((a:{enabled:boolean})=>a.enabled).map((a:{id:string})=>a.id))).catch(()=>{});},[]);
 const run:Run=async(action,done='')=>{Busy(true);Note('');try{await action();Note(done);await reload();}catch(e){Note((e as Error).message);}finally{Busy(false);}};
 if(!info)return <p role="status" className="nx-empty">{error||'Loading…'}</p>;
 return <>
  <PageActions><Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(()=>api('/api/peers/refresh',{}))}>Look for devices</Button><Button size="sm" aria-expanded={pairing} onClick={()=>Pairing(!pairing)}><Plus/>Pair a computer</Button></PageActions>
  {(error||note)&&<p role="status" className="nx-notice">{error||note}</p>}
  {pairing&&<PairForm busy={busy} run={run} close={()=>Pairing(false)}/>}
  {info.peers.length>0&&<div className="nx-group">{info.peers.map(p=><Device key={p.name} p={p} responder={info.responder} agents={agents} busy={busy} run={run}/>)}</div>}
  {!info.peers.length&&!pairing&&<p className="nx-empty">No computers paired yet. Pair one to send messages and use its tools.</p>}
  <Panel title={info.self.name} meta={'This computer. '+(info.self.tailscale?'Connected to Tailscale':'Not connected to Tailscale')}><div className="nx-form">
   <Toggle checked={info.responder.enabled} disabled={busy} label="Let agents answer messages" hint="Agents here reply when a message arrives" onChange={enabled=>void run(()=>api('/api/responder',{enabled}))}/>
   {info.responder.enabled&&<Toggle checked={info.responder.autonomy==='full'} disabled={busy} label="Answers may use Full execution" hint="Agents can run commands and change files while they answer" onChange={full=>void run(()=>api('/api/responder',{autonomy:full?'full':'safe'}))}/>}
   {info.self.addresses.length>0&&<p className="nw-muted break-all">{info.self.addresses.join(', ')}</p>}
  </div></Panel>
 </>;
}
type DeviceProps={p:Peer;responder:Responder;agents:string[];busy:boolean;run:Run};
function Device({p,responder,agents,busy,run}:DeviceProps){
 const set=(change:object)=>void run(()=>api('/api/peers/set',{name:p.name,...change})),reply=(change:object)=>void run(()=>api('/api/responder',{peer:p.name,...change}));
 const messages=p.allow.chat||p.allow.mail;
 const remote=(tools:boolean)=>{if(!tools||confirm(`Let ${p.name} control this computer? Agents there can run commands and use files and apps here with your account.`))set({allow:{tools}});};
 return <More title={p.name} note={<><State value={peerStatus(p).toLowerCase()}/>{p.route&&'over '+routes[p.route]}{!p.own&&' · belongs to someone else'}</>}><div className="nx-form">
  <Toggle checked={p.enabled} disabled={busy} label="Connected" hint="Off stops everything between the two computers" onChange={enabled=>set({enabled})}/>
  <Toggle checked={messages} disabled={busy} label="Messages" onChange={on=>set({allow:{chat:on,mail:on}})}/>
  {p.own&&<Toggle checked={p.allow.tools!==false} disabled={busy} label="May use this computer's tools" hint="Agents there can run commands and use files and apps here" onChange={remote}/>}
  {responder.enabled&&<Toggle checked={p.responder?.enabled!==false} disabled={busy} label="Agents here answer its messages" onChange={enabled=>reply({enabled})}/>}
  {responder.enabled&&p.responder?.enabled!==false&&<div className="nx-grid">
   {p.own&&<Field label="Agent that answers"><select className={field} value={p.responder?.agentId??''} disabled={busy} onChange={e=>reply({agentId:e.target.value||null})}><option value="">Default agent</option>{agents.map(a=><option key={a}>{a}</option>)}</select></Field>}
   <Field label="Answers may use"><select className={field} value={p.responder?.autonomy??''} disabled={busy} onChange={e=>reply({autonomy:e.target.value||null})}><option value="">Same as this computer</option><option value="safe">Reading only</option><option value="full">Full execution</option></select></Field>
  </div>}
  <div className="nw-between"><a href={'#/messages/'+encodeURIComponent(p.name)}>Open messages</a><Button size="sm" variant="ghost" disabled={busy} onClick={()=>{if(confirm(`Remove ${p.name}? It can be paired again later.`))void run(()=>api('/api/peers/remove',{name:p.name}));}}>Remove</Button></div>
 </div></More>;
}
function PairForm({busy,run,close}:{busy:boolean;run:Run;close:()=>void}){
 const [code,Code]=useState<{code:string;expiresInMinutes:number}|null>(null),[entered,Entered]=useState(''),[autoReply,AutoReply]=useState(false),[copied,Copied]=useState(false);
 return <Panel title="Pair a computer" meta="Make a code on one computer and enter it on the other" actions={<Close onClick={close}/>}><div className="nx-form">
  <div className="nx-grid">
   <div>{code?<div className="flex items-center gap-2"><code className="nx-code" aria-label="Pairing code">{code.code}</code><Button size="icon-sm" variant="ghost" aria-label={copied?'Code copied':'Copy code'} onClick={()=>void run(async()=>{await navigator.clipboard.writeText(code.code);Copied(true);})}>{copied?<Check/>:<Copy/>}</Button><span className="nw-muted">Valid for {code.expiresInMinutes} min</span></div>:<Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(async()=>{Code(await api('/api/peers/code',{autoReply}));Copied(false);})}>Make a code</Button>}</div>
   <form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run(async()=>{await api('/api/peers/pair',{code:entered,autoReply});close();},'Computer paired');}}><input aria-label="Code from the other computer" className={field} placeholder="Code from the other computer" autoComplete="off" value={entered} onChange={e=>Entered(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!entered.trim()}>Pair</Button></form>
  </div>
  <Toggle checked={autoReply} label="Agents here answer its messages" onChange={AutoReply}/>
 </div></Panel>;
}
