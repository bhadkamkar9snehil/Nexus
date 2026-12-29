import {useState,type ReactNode} from 'react';
import {Check,Copy,Folder,Globe,Laptop,MonitorSmartphone,Plus,Router} from 'lucide-react';
import {Close,PageActions,ScrollRegion} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {Toggle} from './pickers';
import {many,type Run} from './data';
import {api,field,usePoll} from './mail';
import {act,bytes,computerOf,daysLeft,deviceIcon,isNode,onDevice,onTailscale,pathName,signIn,stateOf,systems,traceOf,useNetwork,type Network,type Settings,type Share} from './network';
import {Inspector} from './inspector';
import {Trace} from './trace';
import {useNow} from './home';

type Do=(work:()=>Promise<unknown>,done?:string)=>Promise<void>;
/** One action at a time; its error or result stays on the page until the next one. */
function useDo(after:()=>void){
 const [busy,Busy]=useState(false),[note,Note]=useState<{text:string;bad?:boolean}|null>(null);
 const run:Do=async(work,done)=>{Busy(true);Note(null);try{const r=await work();if(r!==undefined&&done)Note({text:done});after();}catch(e){Note({text:(e as Error).message,bad:true});}finally{Busy(false);}};
 return {busy,run,note:note&&<p role="status" className={note.bad?'nx-notice nx-notice-bad':'nx-notice'}>{note.text}</p>};
}
export function DevicesView({view,runs}:{view:string;runs:Run[]}){
 const network=useNetwork(),work=useDo(network.refresh);
 if(!network.ready)return <p role="status" className="nx-empty">Loading…</p>;
 if(view==='all')return <All network={network} runs={runs}/>;
 if(!network.net)return <p role="alert" className="nx-notice nx-notice-bad">{network.problem}</p>;
 return <div className="dv-pad">{work.note}{view==='sharing'?<Sharing network={network} {...work}/>:view==='network'?<Route network={network} {...work}/>:<Access network={network} {...work}/>}</div>;
}
type PartProps={network:Network;busy:boolean;run:Do};

function All({network,runs}:{network:Network;runs:Run[]}){
 const [selected,Select]=useState(''),[pairing,Pairing]=useState(false),now=useNow(runs),{busy,run,note}=useDo(network.refresh),node=network.nodes.find(n=>n.id===selected);
 return <div className="dv-page" data-open={!!node||undefined}><div className="dv-main dv-pad">
  <PageActions><Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(()=>api('/api/peers/refresh',{}))}>Look for devices</Button><Button size="sm" aria-expanded={pairing} onClick={()=>Pairing(!pairing)}><Plus/>Pair a computer</Button></PageActions>
  {note}{network.problem&&<p role="alert" className="nx-notice">{network.problem}</p>}{network.net?.warnings.map(w=><p key={w} className="nx-notice">{w}</p>)}
  {pairing&&<PairForm busy={busy} run={run} close={()=>Pairing(false)}/>}
  <section className="nexus-panel" aria-label="Devices"><ScrollRegion primary aria-label="Devices"><table className="w-full"><thead><tr><th>Computer</th><th>Connection</th><th>Calls, last hour</th><th className="num nx-wide">Received</th><th className="num nx-wide">Sent</th><th className="nx-wide">Sign-in left</th></tr></thead><tbody>{network.nodes.map(n=>{
    const Icon=deviceIcon(n.os,n.id),trace=traceOf(runs.filter(r=>isNode(n,computerOf(r))),now),d=n.device,days=d?daysLeft(d):null;
    return <tr key={n.id} aria-selected={n.id===selected} onClick={()=>Select(n.id===selected?'':n.id)}><td><span className="dv-name"><Icon/><span><button className="nx-open">{n.id}</button><small>{systems[n.os]??n.os}</small></span></span></td><td><span className="dv-dot" data-on={n.online||undefined}>{n.online?pathName(n):stateOf(n)}</span></td><td>{n.online&&<span className="dv-name"><span className="dv-count">{trace.count||''}</span><Trace trace={trace} step={4} height={20}/></span>}</td><td className="num nx-wide">{d?.received?bytes(d.received):''}</td><td className="num nx-wide">{d?.sent?bytes(d.sent):''}</td><td className={'nx-wide'+(days!=null&&days<14?' text-warning':'')}>{d&&signIn(d)}</td></tr>;})}</tbody></table>{!network.nodes.length&&<p className="nx-empty">No other computer yet</p>}</ScrollRegion></section>
 </div>{node&&<Inspector key={node.id} node={node} network={network} runs={runs} now={now} close={()=>Select('')}/>}</div>;
}
function PairForm({busy,run,close}:{busy:boolean;run:Do;close:()=>void}){
 const [code,Code]=useState<{code:string;expiresInMinutes:number}|null>(null),[entered,Entered]=useState('');
 return <Panel title="Pair a computer" actions={<Close onClick={close}/>}><div className="nx-grid">
  <div>{code?<div className="flex items-center gap-2"><code className="nx-code" aria-label="Pairing code">{code.code}</code><CopyButton text={code.code}/><span className="nw-muted">Valid for {code.expiresInMinutes} min</span></div>:<Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(async()=>{Code(await api('/api/peers/code',{}));})}>Make a code</Button>}</div>
  <form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run(async()=>{await api('/api/peers/pair',{code:entered});close();});}}><input aria-label="Code from the other computer" className={field} placeholder="Code from the other computer" autoComplete="off" value={entered} onChange={e=>Entered(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!entered.trim()}>Pair</Button></form>
 </div></Panel>;
}
function CopyButton({text}:{text:string}){
 const [copied,Copied]=useState(false);
 return <Button size="icon-sm" variant="ghost" aria-label={copied?'Copied':'Copy'} title={copied?'Copied':'Copy'} onClick={()=>void navigator.clipboard.writeText(text).then(()=>Copied(true))}>{copied?<Check/>:<Copy/>}</Button>;
}

// ---- Sharing -------------------------------------------------------------------------------------------------------------------
const appName=(s:Share)=>s.path&&s.path!=='/'?s.path.slice(1):s.target.replace(/^https?(\+insecure)?:\/\/(127\.0\.0\.1|localhost)/,'Port ').replace('Port :','Port ');
function Sharing({network,busy,run}:PartProps){
 const [target,Target]=useState(''),[path,Path]=useState(''),[over,Over]=useState(''),shared=network.net!.shared;
 const [folders,Folders]=useState<{folders:{name:string;path:string}[];note?:string}|null>(null),[name,Name]=useState(''),[folder,Folder_]=useState('');
 const readFolders=async()=>{const r=await onTailscale('folders');Folders(r);return r;};
 const share=(to:string,at:string,reach:Share['reach'])=>onTailscale('share',{target:to.trim(),path:at.trim()?'/'+at.trim().replace(/^\/+/,''):'/',reach});
 const stop=(s:Share)=>onTailscale('unshare',{port:s.port,path:s.path??undefined});
 /** Dropping an app on another lane shares it there and stops it here. */
 const move=(id:string,reach:Share['reach'])=>{Over('');const s=shared.find(x=>x.port+(x.path??'')===id);if(!s||s.reach===reach||s.path===null)return;void run(async()=>{const r=await share(s.target,s.path!.slice(1),reach);if(r)await stop(s);return r;});};
 const lanes:[Share['reach'],string,typeof Globe][]=[['devices','My devices',MonitorSmartphone],['internet','Anyone on the internet',Globe]];
 return <>
  <section className="dv-lanes" aria-label="Who can open your apps">
   <form className="dv-lane" onSubmit={e=>{e.preventDefault();void run(async()=>{const r=await share(target,path,'devices');if(r){Target('');Path('');}return r;});}}><h2><Laptop/>Only this computer</h2>
    <label className="nx-field"><span className="nx-label">Port, page or folder</span><input className={field} placeholder="3000" value={target} onChange={e=>Target(e.target.value)}/></label>
    <label className="nx-field"><span className="nx-label">Address ending</span><input className={field} placeholder="/" value={path} onChange={e=>Path(e.target.value)}/></label>
    <div className="flex flex-wrap gap-2"><Button type="submit" size="sm" disabled={busy||!target.trim()}>Share with my devices</Button><Button type="button" size="sm" variant="outline" disabled={busy||!target.trim()} onClick={()=>void run(async()=>{const r=await share(target,path,'internet');if(r){Target('');Path('');}return r;})}>Share publicly</Button></div></form>
   {lanes.map(([reach,title,Icon])=><div key={reach} className="dv-lane" data-reach={reach} data-over={over===reach||undefined} onDragOver={e=>{e.preventDefault();if(over!==reach)Over(reach);}} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as globalThis.Node))Over('');}} onDrop={e=>{e.preventDefault();move(e.dataTransfer.getData('text/plain'),reach);}}><h2><Icon/>{title}</h2>
    {shared.filter(s=>s.reach===reach).map(s=><article key={s.port+(s.path??'')} className="dv-app" draggable={s.path!==null} onDragStart={e=>e.dataTransfer.setData('text/plain',s.port+(s.path??''))}><div><b>{appName(s)}</b><span>{s.target.replace(/^https?:\/\//,'')}</span></div>{s.url&&<p>{s.url.replace('https://','')}</p>}<div>{s.url&&<><Button size="sm" variant="outline" onClick={()=>void run(()=>api('/api/open',{url:s.url}))}>Open</Button><CopyButton text={s.url}/></>}<span className="nw-spacer"/><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void run(()=>stop(s))}>Stop</Button></div></article>)}
    {!shared.some(s=>s.reach===reach)&&<p className="dv-none">Nothing shared</p>}</div>)}
  </section>
  <Panel title="Folders" actions={!folders&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(readFolders)}>Show</Button>}>
   {folders?.note?<Note text={folders.note}/>:folders&&<div className="nx-form"><ul className="dv-rows">{folders.folders.map(f=><li key={f.name}><div><Folder/><span><b>{f.name}</b> <span className="nw-muted">{f.path}</span></span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void run(async()=>Folders((await onTailscale('unshare_folder',{name:f.name}))??null))}>Stop</Button></div></li>)}</ul>
    <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void run(async()=>{const r=await onTailscale('share_folder',{name,path:folder});if(r){Folders(r);Name('');Folder_('');}return r;});}}><input className="nx-input" aria-label="Name" placeholder="Name" value={name} onChange={e=>Name(e.target.value)}/><input className="nx-input flex-1" aria-label="Folder" placeholder="Full path of the folder" value={folder} onChange={e=>Folder_(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!name.trim()||!folder.trim()}>Share</Button></form></div>}
  </Panel>
 </>;
}
/** A reason from Tailscale; the page it names opens in the browser. */
function Note({text}:{text:string}){
 const link=/https:\/\/\S+/.exec(text)?.[0];
 return <p className="nw-muted">{text.replace(link??'','').replace(/\s+(at|Open)\s*$/,'.')} {link&&<button type="button" className="nw-link" onClick={()=>void api('/api/open',{url:link})}>Open the page</button>}</p>;
}

// ---- Network -------------------------------------------------------------------------------------------------------------------
type Line={udp:boolean;ipv6:boolean;router_opens_ports:boolean;nearest_relay_ms:number|null;note:string|null};
const switches:[keyof Settings,string][]=[['use_names','Use computer names'],['use_networks','Reach networks of other devices'],['offer_exit','Offer this internet connection'],['keep_local_network','Keep the local network while using another connection'],['block_incoming','Block incoming connections'],['auto_update','Update Tailscale automatically'],['ssh','Accept SSH from my devices'],['web_settings','Settings page for my devices'],['app_connector','Route apps for my devices'],['report_posture','Report system details for access rules']];
function Route({network,busy,run}:PartProps){
 const net=network.net!,{settings,this_device:me}=net,[line,Line_]=useState<Line|null>(null),[networks,Networks]=useState<string|null>(null),[accounts,Accounts]=useState<{id:string;account:string;tailnet:string;active:boolean}[]|null>(null),[facts,Facts]=useState<[string,string][]|null>(null);
 const exits=net.devices.filter(d=>d.offers_exit),through=net.devices.find(d=>d.is_exit),Me=deviceIcon(me.os,me.name),Mid=through?deviceIcon(through.os,through.name):Router;
 const set=(change:object)=>void run(()=>onTailscale('set',{settings:change})),offered=net.devices.filter(d=>d.networks.length);
 return <>
  <section className="dv-route" aria-label="Way to the internet"><div><Me/>{me.name}</div><i/><div><Mid/>{through?.name??'Local network'}</div><i/><div><Globe/>Internet</div></section>
  <div className="nx-chips" role="group" aria-label="Send internet traffic through"><button type="button" aria-pressed={!through} disabled={busy} onClick={()=>{if(through)void run(()=>onTailscale('exit'));}}>Local network</button>{exits.map(d=><button key={d.name} type="button" aria-pressed={d.is_exit} disabled={busy||!d.online} onClick={()=>{if(!d.is_exit)void run(()=>onTailscale('exit',{name:d.name}));}}>{d.name}</button>)}</div>
  <div className="nx-split">
   <div className="nx-stack">
    <Panel title="Connections" pad="none" actions={<Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(async()=>Line_((await onTailscale('connection'))??null))}>Test this network</Button>}>
     {line&&<p className="nx-text">{line.note??'Direct connections are possible.'}{line.nearest_relay_ms!=null&&` Nearest relay ${line.nearest_relay_ms} ms.`}</p>}
     <ScrollRegion aria-label="Connections"><table className="w-full"><thead><tr><th>Computer</th><th>Path</th><th className="num">Received</th><th className="num">Sent</th></tr></thead><tbody>{network.nodes.filter(n=>n.online&&n.device).map(n=><Ping key={n.id} name={n.id} path={pathName(n)} received={n.device!.received} sent={n.device!.sent}/>)}</tbody></table></ScrollRegion></Panel>
    <Panel title="Networks you can reach">{offered.length?<ul className="dv-rows">{offered.flatMap(d=>d.networks.map(n=><li key={d.name+n}><div><span>{n}</span><span className="nw-muted">{d.name}</span></div></li>))}</ul>:<p className="nw-muted">None offered</p>}</Panel>
   </div>
   <Panel title="This computer"><div className="nx-form">{settings?<>{switches.filter(([key])=>key in settings).map(([key,text])=><Toggle key={key} checked={settings[key]===true} disabled={busy} label={text} onChange={on=>set({[key]:on})}/>)}
     <Toggle checked={!!settings.relay_port} disabled={busy} label="Relay for my other devices" onChange={relay=>set({relay})}/>
     <form className="nx-field" onSubmit={e=>{e.preventDefault();set({networks:(networks??'').split(/[\s,]+/).filter(Boolean)});Networks(null);}}><span className="nx-label">Networks this computer offers</span><span className="flex w-full gap-2"><input className={field} aria-label="Networks this computer offers" placeholder="192.168.1.0/24" value={networks??settings.networks.join(', ')} onChange={e=>Networks(e.target.value)}/><Button type="submit" size="sm" disabled={busy||networks==null||networks===settings.networks.join(', ')}>Save</Button></span></form></>:<p className="nw-muted">The settings of Tailscale could not be read.</p>}</div></Panel>
  </div>
  <Panel title={'Tailscale '+me.version} meta={me.network??undefined} actions={<>{me.newer&&<Button size="sm" disabled={busy} onClick={()=>void run(()=>onTailscale('update'),'Tailscale is updated')}>Update to {me.newer}</Button>}{!accounts&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(async()=>{
     const [a,l,s]=await Promise.all([onTailscale('accounts'),onTailscale('lock').catch(()=>null),onTailscale('services').catch(()=>null)]);Accounts(a.accounts);
     Facts([['Network lock',!l?'Not known':!l.on?'Off':l.waiting.length?'On, waiting: '+l.waiting.join(', '):'On'],['Services',s?.text||'None']]);})}>Accounts and lock</Button>}</>}>
   {accounts&&<div className="nx-form"><div className="nx-chips" role="group" aria-label="Account">{accounts.map(a=><button key={a.id} type="button" aria-pressed={a.active} disabled={busy} onClick={()=>{if(!a.active)void run(async()=>{const r=await onTailscale('switch_account',{name:a.id});if(r)Accounts(r.accounts);return r;});}}>{a.account}</button>)}</div><dl className="dv-facts">{facts?.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></div>}
  </Panel>
 </>;
}
function Ping({name,path,received,sent}:{name:string;path:string;received:number;sent:number}){
 const [seen,Seen]=useState('');
 const test=()=>{Seen('Testing…');void onDevice(name,'test').then(r=>Seen(!r.answered?'No answer':(r.path==='direct'?'Direct':r.path==='relayed'?'Relayed':'Through a device')+', '+r.delay_ms+' ms')).catch(e=>Seen((e as Error).message));};
 return <tr><td><button className="nx-open" title="Test link" onClick={test}>{name}</button></td><td>{seen||path}</td><td className="num">{bytes(received)}</td><td className="num">{bytes(sent)}</td></tr>;
}

// ---- Access --------------------------------------------------------------------------------------------------------------------
type AdminDevice={id:string;name:string;host:string;os:string;user:string;created:string|null;waiting:boolean;never_expires:boolean;expires:string|null;old_version:boolean;networks:{network:string;allowed:boolean}[]};
type Admin={key_saved:boolean;devices?:AdminDevice[];settings?:{approve_new_devices:boolean;update_devices:boolean;sign_in_days:number|null}|null};
function Access({network,busy,run}:PartProps){
 const [admin,Admin_]=useState<Admin|null>(null),[asked,Asked]=useState(0),[problem,Problem]=useState(''),[link,Link]=useState<{label:string;text:string}|null>(null);
 usePoll('/api/tailscale/admin',60000,(r:Admin)=>{Admin_(r);Problem('');},e=>Problem((e as Error).message),asked);
 const manage=(body:object)=>void run(async()=>{const r=await act('/api/tailscale/admin',body);Asked(n=>n+1);return r;});
 const paired=network.nodes.filter(n=>n.peer),save=(name:string,change:object)=>void run(()=>api('/api/peers/set',{name,...change}));
 const devices=admin?.devices??[],waiting=devices.filter(d=>d.waiting),offers=devices.flatMap(d=>d.networks.map(n=>({...n,device:d})));
 const tools=(name:string,on:boolean)=>{if(!on||confirm(`Let ${name} control this computer? Agents there can run commands and use files and apps here with your account.`))save(name,{allow:{tools:on}});};
 const left=network.nodes.flatMap(n=>n.device&&(n.device.sign_in_expires||n.device.expired)?[{name:n.id,days:daysLeft(n.device)!}]:[]).sort((a,b)=>a.days-b.days);
 return <>
  {paired.length>0&&<section className="nexus-panel" aria-label="What each computer may do here"><ScrollRegion aria-label="What each computer may do here"><table className="w-full"><thead><tr><th>Computer</th><th>Connected</th><th>Messages</th><th>Tools of this computer</th></tr></thead><tbody>{paired.map(({id,peer:p})=><tr key={id}><td>{id}{!p!.own&&<span className="nw-muted"> someone else's</span>}</td><td><Switch label={'Connected: '+id} on={p!.enabled} busy={busy} set={enabled=>save(p!.name,{enabled})}/></td><td><Switch label={'Messages: '+id} on={p!.allow.chat||p!.allow.mail} busy={busy} set={on=>save(p!.name,{allow:{chat:on,mail:on}})}/></td><td>{p!.own?<Switch label={'Tools: '+id} on={p!.allow.tools!==false} busy={busy} set={on=>tools(p!.name,on)}/>:'Never'}</td></tr>)}</tbody></table></ScrollRegion></section>}
  <div className="nx-split">
   <Panel title="Sign-in left">{left.length?<ul className="dv-rows">{left.map(d=>{const its=devices.find(x=>x.name===d.name);return <li key={d.name}><div><span>{d.name}</span><meter min={0} max={180} low={14} value={Math.max(0,d.days)}/><span className={'dv-days'+(d.days<14?' text-warning':'')}>{d.days>0?many(d.days,'day'):'Expired'}</span>{its&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>manage({action:'never_expire',device:its.id,name:its.name,on:true})}>Keep signed in</Button>}</div></li>;})}</ul>:<p className="nw-muted">No device has an end date</p>}</Panel>
   {!admin?<Panel title="Your Tailscale network"><p className={problem?'text-destructive':'nw-muted'}>{problem||'Loading…'}</p></Panel>:!admin.key_saved?<Panel title="Your Tailscale network"><div className="nx-form"><p>Approving devices, allowing networks and inviting people need an access key of your Tailscale account.</p><div className="flex flex-wrap gap-2"><Button size="sm" onClick={()=>void run(()=>api('/api/open',{url:'https://login.tailscale.com/admin/settings/keys'}))}>Make a key</Button><Button size="sm" variant="outline" onClick={()=>{location.hash='/settings/keys';}}>Save it in Settings</Button></div></div></Panel>:
   <Panel title="Your Tailscale network"><div className="nx-form">{problem&&<p role="alert" className="text-destructive">{problem}</p>}
    {waiting.length>0&&<ul className="dv-rows">{waiting.map(d=><li key={d.id}><div><span><b>{d.name}</b> wants to join</span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>manage({action:'remove',device:d.id,name:d.name})}>Refuse</Button><Button size="sm" disabled={busy} onClick={()=>manage({action:'approve',device:d.id,name:d.name})}>Approve</Button></div></li>)}</ul>}
    {admin.settings&&<><Toggle checked={admin.settings.approve_new_devices} disabled={busy} label="Approve every new device" onChange={on=>manage({action:'set',setting:'approve_new_devices',on})}/><Toggle checked={admin.settings.update_devices} disabled={busy} label="Keep Tailscale up to date on every device" onChange={on=>manage({action:'set',setting:'update_devices',on})}/></>}
    <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(async()=>Link({label:'Invitation',text:(await act('/api/tailscale/admin',{action:'invite'})).link}))}>Invite a person</Button><Button size="sm" variant="outline" disabled={busy} onClick={()=>void run(async()=>Link({label:'Join key, valid once for one day',text:(await act('/api/tailscale/admin',{action:'join_key'})).key}))}>Key for a new computer</Button></div>
    {link&&<div className="flex items-center gap-2"><code className="nx-code" aria-label={link.label}>{link.text}</code><CopyButton text={link.text}/></div>}
   </div></Panel>}
  </div>
  {devices.length>0&&<section className="nexus-panel" aria-label="Devices of your Tailscale network"><ScrollRegion aria-label="Devices of your Tailscale network"><table className="w-full"><thead><tr><th>Device</th><th>Person</th><th>Never signs out</th><th/></tr></thead><tbody>{devices.filter(d=>!d.waiting).map(d=><tr key={d.id}><td>{d.name}{d.old_version&&<span className="text-warning"> old version</span>}</td><td>{d.user}</td><td><Switch label={'Never signs out: '+d.name} on={d.never_expires} busy={busy} set={on=>manage({action:'never_expire',device:d.id,name:d.name,on})}/></td><td className="num"><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void run(async()=>Link({label:'Share '+d.name,text:(await act('/api/tailscale/admin',{action:'invite',device:d.id})).link}))}>Share</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>manage({action:'sign_out',device:d.id,name:d.name})}>Sign out</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>manage({action:'remove',device:d.id,name:d.name})}>Remove</Button></td></tr>)}</tbody></table></ScrollRegion></section>}
  {offers.length>0&&<Panel title="Offered networks"><ul className="dv-rows">{offers.map(o=><li key={o.device.id+o.network}><div><span>{/^(0\.0\.0\.0|::)\/0$/.test(o.network)?'Internet connection':o.network} <span className="nw-muted">{o.device.name}</span></span><Switch label={o.network} on={o.allowed} busy={busy} set={on=>manage({action:'network',device:o.device.id,name:o.device.name,network:o.network,on})}/></div></li>)}</ul></Panel>}
 </>;
}
const Switch=({label,on,busy,set}:{label:string;on:boolean;busy:boolean;set:(on:boolean)=>void}):ReactNode=><input type="checkbox" role="switch" aria-label={label} checked={on} disabled={busy} onChange={e=>set(e.target.checked)}/>;
