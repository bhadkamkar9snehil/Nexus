// One device: what can be done with it, what it shares, and what it may do here.
import {useRef,useState,type ComponentType} from 'react';
import {Activity,AppWindow,ArrowUp,ArrowUpRight,Clipboard,Download,Folder,FolderOpen,File as FileIcon,Lock,MessageSquare,MonitorUp,Moon,Power,RotateCw,Send,SlidersHorizontal,SquareTerminal,Terminal} from 'lucide-react';
import {Close,More} from './layout';
import {Button} from './upstream/button';
import {Toggle} from './pickers';
import {many,time,toolName,type Run} from './data';
import {api,field} from './mail';
import {bytes,computerOf,daysLeft,deviceIcon,isNode,onDevice,pathName,sendFile,signIn,stateOf,systems,traceOf,type Network,type Node,type Share} from './network';
import {Trace} from './trace';

const icons:Record<string,ComponentType>={screen:MonitorUp,terminal:SquareTerminal,file:Send,files:FolderOpen,command:Terminal,clipboard:Clipboard,test:Activity,details:AppWindow,settings:SlidersHorizontal,lock:Lock,sleep:Moon,restart:RotateCw,shutdown:Power,wake:Power};
const names:Record<string,string>={terminal:'Terminal',file:'Send file',files:'Browse files',command:'Run a command',clipboard:'Send clipboard',test:'Test link',details:'Shared apps',settings:'Tailscale settings',lock:'Lock',sleep:'Sleep',restart:'Restart',shutdown:'Shut down',wake:'Wake'};
const label=(action:string,os:string)=>action==='screen'?(os==='macOS'?'Screen Sharing':'Remote Desktop'):names[action]??action;
const power=['lock','sleep','restart','shutdown'],order=['screen','terminal','files','file','clipboard','command','details','test','settings','wake'];
const done:Record<string,string>={screen:'Opening',terminal:'Opening',clipboard:'Clipboard sent',settings:'Opening',lock:'Locked',sleep:'Going to sleep',restart:'Restarting',shutdown:'Shutting down',wake:'Wake signal sent'};
type Panel='files'|'command'|'details'|'power'|'';

export function Inspector({node,network,runs,now,close}:{node:Node;network:Network;runs:Run[];now:number;close:()=>void}){
 const {device,peer}=node,[panel,Open]=useState<Panel>(''),[note,Note]=useState<{text:string;bad?:boolean}|null>(null),[busy,Busy]=useState('');
 const picker=useRef<HTMLInputElement>(null),Icon=deviceIcon(node.os,node.id);
 const offered=order.filter(a=>device?.actions.includes(a)),canPower=power.filter(a=>device?.actions.includes(a));
 const mine=runs.filter(r=>isNode(node,computerOf(r))),trace=traceOf(mine,now);
 const run=async(what:string,work:()=>Promise<string|undefined>)=>{Busy(what);Note(null);try{const text=await work();if(text)Note({text});}catch(e){Note({text:(e as Error).message,bad:true});}finally{Busy('');}};
 const send=(files:FileList|null)=>{const list=[...files??[]];if(list.length)void run('file',async()=>{let last;for(const f of list){Note({text:'Sending '+f.name});last=await sendFile(node.id,f);}return list.length===1?last!.sent+' sent, '+bytes(last!.bytes):list.length+' files sent';});};
 const go=(action:string)=>{
  if(action==='file')return picker.current?.click();
  if(action==='files'||action==='command'||action==='details')return Open(panel===action?'':action);
  void run(action,async()=>{
   const r=await onDevice(node.id,action);if(!r)return;
   if(action==='test')return !r.answered?'No answer':({direct:'Direct',relayed:'Relayed','peer relay':'Through a device'} as Record<string,string>)[r.path]+', '+r.delay_ms+' ms';
   return done[action];
  });
 };
 const [first,...rest]=offered,write=()=>{location.hash='/messages/'+encodeURIComponent(peer!.name);};
 return <aside className="dv-side" aria-label={node.id} onDragOver={e=>{if(device?.takes_files)e.preventDefault();}} onDrop={e=>{if(device?.takes_files){e.preventDefault();send(e.dataTransfer.files);}}}>
  <header><span className="dv-hw"><Icon/></span><div><h2>{node.id}</h2><p>{systems[node.os]??node.os}<span className="dv-dot" data-on={node.online||undefined}>{stateOf(node)}</span></p></div><Close onClick={close}/></header>
  <div>
   {first&&<Button size="sm" className="w-full" disabled={!!busy} onClick={()=>go(first)}>{label(first,node.os)}</Button>}
   <div className="dv-tools" role="toolbar" aria-label="Actions">
    {rest.map(a=>{const I=icons[a];return <button key={a} type="button" aria-label={label(a,node.os)} title={label(a,node.os)} aria-pressed={panel===a} disabled={!!busy} onClick={()=>go(a)}><I/></button>;})}
    {peer&&<button type="button" aria-label="Messages" title="Messages" onClick={write}><MessageSquare/></button>}
    {canPower.length>0&&<button type="button" aria-label="Power" title="Power" aria-pressed={panel==='power'} disabled={!!busy} onClick={()=>Open(panel==='power'?'':'power')}><Power/></button>}
   </div>
   <input ref={picker} type="file" multiple hidden onChange={e=>{send(e.target.files);e.target.value='';}}/>
   {panel==='power'&&<div className="dv-power">{canPower.map(a=>{const I=icons[a];return <Button key={a} size="sm" variant="outline" disabled={!!busy} onClick={()=>go(a)}><I/>{label(a,node.os)}</Button>;})}</div>}
   {(note||busy)&&<p role="status" className={note?.bad?'dv-note text-destructive':'dv-note'}>{note?.text??'Working…'}</p>}
  </div>
  {panel==='files'&&<Files node={node} run={run} busy={!!busy}/>}
  {panel==='command'&&<Command node={node}/>}
  {panel==='details'&&<Apps node={node}/>}
  <div className="dv-calls"><a href={'#/calls/calls/'+encodeURIComponent(peer?.name??node.id)}>{trace.count?many(trace.count,'call'):'No calls'}</a><Trace trace={trace} step={4} height={22}/><span>1 h</span></div>
  {mine.length>0&&<div><h3>Lately</h3><ul className="dv-rows">{latest(mine).map(r=><li key={r.id}><a href={'#/calls/calls/'+encodeURIComponent(r.id)}><span>{toolName(r.tool)}</span><time>{time(r.started)}</time></a></li>)}</ul></div>}
  <Facts node={node}/>
  {peer&&<Allowed peer={peer} refresh={network.refresh} run={run} busy={!!busy}/>}
 </aside>;
}
/** The newest call of each tool. */
function latest(runs:Run[]){const seen=new Set<string>();return [...runs].sort((a,b)=>b.started-a.started).filter(r=>!r.tool.startsWith('peer_')&&!seen.has(r.tool)&&!!seen.add(r.tool)).slice(0,4);}
function Facts({node}:{node:Node}){
 const {device:d}=node,left=d?daysLeft(d):null;
 const rows=[['Address',d?.address],['Path',node.online?pathName(node):null],['Received',d?.received?bytes(d.received):null],['Sent',d?.sent?bytes(d.sent):null],['Networks',d?.networks.join(', ')],['Sign-in left',d&&signIn(d)],['Owner',node.peer&&!node.peer.own||d&&!d.mine&&!d.tags.length?'Someone else':null]];
 return <dl className="dv-facts">{rows.filter(([,v])=>v).map(([k,v])=><div key={k}><dt>{k}</dt><dd className={k==='Sign-in left'&&left!=null&&left<14?'text-warning':undefined}>{v}</dd></div>)}</dl>;
}
type RunWork=(what:string,work:()=>Promise<string|undefined>)=>Promise<void>;
type Entry={name:string;type?:string;kind?:string;size?:number;path?:string};
/** The folders of the other computer; a file there is copied to Downloads here. */
function Files({node,run,busy}:{node:Node;run:RunWork;busy:boolean}){
 const [at,At]=useState<{path:string;entries:Entry[];next?:number|null}|null>(null),[typed,Typed]=useState(''),started=useRef(false);
 const slash=node.os==='windows'?'\\':'/';
 const show=(path:string)=>run('files',async()=>{const to=path||(await onDevice(node.id,'details')).home;if(!to)throw new Error('The home folder is not known. Type a folder.');const r=await onDevice(node.id,'files',{path:to});At(r);Typed(r.path);return undefined;});
 if(!started.current){started.current=true;queueMicrotask(()=>void show(''));}
 const up=at&&at.path.replace(/[\\/]+$/,'').replace(/[\\/][^\\/]*$/,''),join=(name:string)=>at!.path.replace(/[\\/]+$/,'')+slash+name;
 const folder=(e:Entry)=>/dir|folder/.test(e.type??e.kind??'');
 return <div><form className="dv-path" onSubmit={e=>{e.preventDefault();void show(typed);}}><Button type="button" size="icon-sm" variant="ghost" aria-label="Up" title="Up" disabled={busy||!at} onClick={()=>void show(up?(/^[a-z]:$/i.test(up)?up+'\\':up):slash)}><ArrowUp/></Button><input className={field} aria-label="Folder" value={typed} onChange={e=>Typed(e.target.value)}/></form>
  {at&&<ul className="dv-rows dv-files">{[...at.entries].sort((a,b)=>Number(folder(b))-Number(folder(a))||a.name.localeCompare(b.name)).map(e=><li key={e.name}><button type="button" disabled={busy} title={folder(e)?'Open':'Copy to Downloads'} onClick={()=>folder(e)?void show(join(e.name)):void run('files',async()=>{const r=await onDevice(node.id,'get_file',{path:join(e.name)});return r?'Saved in Downloads':undefined;})}>{folder(e)?<Folder/>:<FileIcon/>}<span>{e.name}</span>{!folder(e)&&<Download/>}</button></li>)}{!at.entries.length&&<li className="nw-muted">Empty folder</li>}</ul>}
 </div>;
}
function Command({node}:{node:Node}){
 const [text,Text]=useState(''),[out,Out]=useState(''),[busy,Busy]=useState(false);
 const go=async()=>{Busy(true);Out('');try{const r=await onDevice(node.id,'command',{text});Out((r.output||'').trim()||(r.exit_code?'Exit code '+r.exit_code:'Done'));}catch(e){Out((e as Error).message);}finally{Busy(false);}};
 return <form className="dv-command" onSubmit={e=>{e.preventDefault();if(text.trim()&&!busy)void go();}}><textarea className={field} rows={2} aria-label={(node.os==='windows'?'PowerShell':'Shell')+' command'} placeholder={node.os==='windows'?'PowerShell':'zsh'} value={text} onChange={e=>Text(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(text.trim()&&!busy)void go();}}}/><Button type="submit" size="sm" disabled={busy||!text.trim()}>{busy?'Running…':'Run'}</Button>{out&&<pre>{out}</pre>}</form>;
}
function Apps({node}:{node:Node}){
 const [shared,Shared]=useState<Share[]|null>(null),[error,Problem]=useState(''),started=useRef(false);
 if(!started.current){started.current=true;queueMicrotask(()=>void onDevice(node.id,'details').then(r=>Shared(r.shared)).catch(e=>Problem((e as Error).message)));}
 return <div><h3>Shared apps</h3>{error&&<p role="alert" className="text-destructive">{error}</p>}{!shared?!error&&<p className="nw-muted">Reading…</p>:<ul className="dv-rows">{shared.filter(s=>s.url).map(s=><li key={s.url}><button type="button" title={s.url!} onClick={()=>{Problem('');api('/api/open',{url:s.url}).catch(e=>Problem((e as Error).message));}}><span>{s.path==='/'?s.target.replace(/^https?:\/\//,''):s.path}</span><ArrowUpRight/></button></li>)}{!shared.some(s=>s.url)&&<li className="nw-muted">Nothing shared</li>}</ul>}</div>;
}
/** What the other computer may do here. */
function Allowed({peer,refresh,run,busy}:{peer:NonNullable<Node['peer']>;refresh:()=>void;run:RunWork;busy:boolean}){
 const save=(work:()=>Promise<unknown>)=>void run('save',async()=>{await work();refresh();return undefined;}),set=(change:object)=>save(()=>api('/api/peers/set',{name:peer.name,...change}));
 const tools=(on:boolean)=>{if(!on||confirm(`Let ${peer.name} control this computer? Agents there can run commands and use files and apps here with your account.`))set({allow:{tools:on}});};
 return <More title="Allowed" open><Toggle checked={peer.enabled} disabled={busy} label="Connected" onChange={enabled=>set({enabled})}/>
  <Toggle checked={peer.allow.chat||peer.allow.mail} disabled={busy} label="Messages" onChange={on=>set({allow:{chat:on,mail:on}})}/>
  {peer.own&&<Toggle checked={peer.allow.tools!==false} disabled={busy} label="Tools of this computer" onChange={tools}/>}
  <div><Button size="sm" variant="ghost" disabled={busy} onClick={()=>{if(confirm(`Remove ${peer.name}? It can be paired again later.`))save(()=>api('/api/peers/remove',{name:peer.name}));}}>Remove pairing</Button></div></More>;
}
