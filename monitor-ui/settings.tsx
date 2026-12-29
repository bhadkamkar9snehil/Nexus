import {useCallback,useEffect,useState} from 'react';
import {Check} from 'lucide-react';
import {More} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
import {number,type Runtime} from './data';
import {Field,Labeled,Segmented} from './pickers';
import {call,host,type KeyInfo,type Reply} from './host';
import {HealthView} from './command-centre';
import {ConnectApps} from './connect-apps';
import {UpdatesView} from './updates';
import {cn} from './utils';

const swatches=['#0088ff','#cb30e0','#ff2d55','#ff8d28','#ffcc00','#34c759','#8e8e93'];
export type Theme='auto'|'light'|'dark';
type Look={theme:Theme;setTheme:(t:Theme)=>void;accent:string;setAccent:(c:string)=>void};
type Props=Look&{part:string;runtime:Runtime|null;runtimeError:string;checking:boolean;check:()=>void};
/** One page. An address such as settings/keys opens it at that part. */
export function SettingsView({part,runtime,runtimeError,checking,check,...look}:Props){
 useEffect(()=>{if(part)document.getElementById('settings-'+part)?.scrollIntoView();},[part]);
 return <div className="nx-settings"><div>
  <div id="settings-apps"><ConnectApps/></div>
  <div id="settings-updates" className="nx-stack"><UpdatesView/></div>
  <div id="settings-keys" className="nx-stack"><Keys/></div>
 </div><div>
  <div id="settings-health"><HealthView runtime={runtime} error={runtimeError} checking={checking} check={check}/></div>
  <MessageHistory/>
  <Appearance {...look}/>
 </div></div>;
}
function Appearance({theme,setTheme,accent,setAccent}:Look){
 return <Panel title="Appearance"><div className="nx-form">
  <Labeled label="Theme"><Segmented label="Theme" value={theme} options={[{value:'auto',label:'Automatic'},{value:'light',label:'Light'},{value:'dark',label:'Dark'}]} onChange={v=>setTheme(v as Theme)}/></Labeled>
  <Labeled label="Accent colour"><div role="group" aria-label="Accent colour" className="flex flex-wrap gap-2">{swatches.map(c=><button key={c} aria-label={`Use ${c}`} aria-pressed={accent===c} onClick={()=>setAccent(c)} className={cn('grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-surface',accent===c&&'ring-2 ring-foreground')} style={{background:c}}>{accent===c&&<Check className="size-4 text-white"/>}</button>)}<input type="color" aria-label="Another colour" title="Another colour" value={accent} onChange={e=>setAccent(e.target.value)} className="nx-swatch"/></div></Labeled>
 </div></Panel>;
}
function Keys(){
 const [info,Info]=useState<KeyInfo|null>(null),[note,Note]=useState(''),[busy,Busy]=useState(false);
 const [key,Key]=useState(''),[alias,Alias]=useState(''),[named,Named]=useState(''),[tool,Tool]=useState(''),[assigned,Assigned]=useState('');
 const apply=(r:Reply)=>{if(r.info){Info(r.info);Tool(t=>t||r.info!.tools[0]||'');}if(r.message)Note(r.message);};
 useEffect(()=>{void call({type:'status'}).then(apply);},[]);
 useEffect(()=>{if(info&&tool)Assigned(info.mapping[tool]??'');},[info,tool]);
 const run=async(msg:Record<string,unknown>,clear?:()=>void)=>{Busy(true);const r=await call(msg);Busy(false);if(r.ok)clear?.();apply(r);};
 const keys=info?.keys.filter(k=>k!==TAILSCALE)??[];
 if(!host())return <p className="nx-empty">Open the Nexus app to save keys.</p>;
 return <>
  <Panel title="TypeSafe key" meta={!info?'Checking…':info.keySaved?'Saved. A new key replaces it.':'Not saved yet. Jev needs it.'}><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run({type:'saveKey',key},()=>Key(''));}}><input type="password" aria-label="TypeSafe key" autoComplete="off" className={field} value={key} onChange={e=>Key(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!key.trim()}>Save key</Button></form></Panel>
  <TailscaleKey saved={!!info?.keys.includes(TAILSCALE)} busy={busy||!info} save={(value,clear)=>void run({type:'saveNamedKey',alias:TAILSCALE,key:value},clear)}/>
  {note&&<p role="status" className="nw-muted">{note}</p>}
  <div className="nx-group"><More title="Other keys for some tools" note={keys.length||undefined}><div className="nx-form">
   <div className="nx-grid"><Field label="Key name"><input maxLength={40} className={field} value={alias} onChange={e=>Alias(e.target.value)}/></Field><Field label="Key"><input type="password" autoComplete="off" className={field} value={named} onChange={e=>Named(e.target.value)}/></Field></div>
   <div><Button size="sm" variant="outline" disabled={busy||!alias.trim()||!named.trim()} onClick={()=>void run({type:'saveNamedKey',alias:alias.trim(),key:named},()=>{Named('');Alias('');})}>Save this key</Button></div>
   {!!info&&keys.length>0&&<><div className="nx-grid"><Field label="Tool"><select className={field} value={tool} onChange={e=>Tool(e.target.value)}>{info.tools.map(t=><option key={t}>{t}</option>)}</select></Field><Field label="Uses key"><select className={field} value={assigned} onChange={e=>Assigned(e.target.value)}><option value="">The main key</option>{keys.map(k=><option key={k}>{k}</option>)}</select></Field></div>
   <div><Button size="sm" variant="outline" disabled={busy||!tool||assigned===(info.mapping[tool]??'')} onClick={()=>void run({type:'assign',tool,alias:assigned})}>Use this key</Button></div></>}
  </div></More>
  <More title="Repair Nexus"><p>Sets up search, desktop control and the connections to Codex and Claude again. Your own settings stay.</p>{info&&<p className="nw-muted break-all">{info.root}</p>}<div><Button size="sm" variant="outline" disabled={busy} onClick={()=>void run({type:'setup'})}>{busy?'Working…':'Repair'}</Button></div></More></div>
 </>;
}
const TAILSCALE='tailscale';
/** For the Access view of Devices. Tailscale ends such a key after at most 90 days. */
function TailscaleKey({saved,busy,save}:{saved:boolean;busy:boolean;save:(key:string,clear:()=>void)=>void}){
 const [key,Key]=useState('');
 return <Panel title="Tailscale access key" meta={saved?'Saved. A new key replaces it.':'Not saved'} actions={<Button size="sm" variant="ghost" onClick={()=>void api('/api/open',{url:'https://login.tailscale.com/admin/settings/keys'}).catch(()=>{})}>Make a key</Button>}><form className="flex gap-2" onSubmit={e=>{e.preventDefault();save(key,()=>Key(''));}}><input type="password" aria-label="Tailscale access key" autoComplete="off" className={field} value={key} onChange={e=>Key(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!key.trim()}>Save key</Button></form></Panel>;
}
type MailSettings={retentionDays:number;maxMessages:number};
type MailStats={totalMessages:number;fileBytes:number;oldestAt:number|null};
type MailAnswer={settings:MailSettings;stats:MailStats;pruned?:number};
const size=(bytes:number)=>bytes<1048576?Math.max(1,Math.round(bytes/1024))+' KB':(bytes/1048576).toFixed(1)+' MB';
const within=(text:string,min:number,max:number)=>text.trim()!==''&&Number.isInteger(Number(text))&&Number(text)>=min&&Number(text)<=max;
function MessageHistory(){
 const [days,Days]=useState(''),[most,Most]=useState(''),[saved,Saved]=useState<MailSettings|null>(null),[stats,Stats]=useState<MailStats|null>(null),[note,Note]=useState(''),[busy,Busy]=useState(false);
 const show=useCallback((r:Partial<MailAnswer>)=>{if(r.settings){Saved(r.settings);Days(String(r.settings.retentionDays));Most(String(r.settings.maxMessages));}if(r.stats)Stats(r.stats);},[]);
 const act=async(fn:()=>Promise<void>)=>{Busy(true);Note('');try{await fn();}catch(e){Note((e as Error).message);}finally{Busy(false);}};
 useEffect(()=>{void act(async()=>show(await api('/api/mail/settings')));},[show]);
 const daysOk=within(days,0,3650),mostOk=within(most,50,2000),dirty=!!saved&&(days!==String(saved.retentionDays)||most!==String(saved.maxMessages));
 const removed=(n=0)=>n?` ${number(n)} old messages removed.`:'';
 return <Panel title="Message history" meta={stats?`${number(stats.totalMessages)} messages, ${size(stats.fileBytes)}${stats.oldestAt?', since '+new Date(stats.oldestAt).toLocaleDateString():''}`:undefined}><div className="nx-form">
  <div className="nx-grid"><Field label="Keep for days (0 keeps all)"><input type="number" min={0} max={3650} className={field} aria-invalid={!!saved&&!daysOk} value={days} disabled={busy||!saved} onChange={e=>Days(e.target.value)}/></Field>
   <Field label="Show per conversation (50 to 2000)"><input type="number" min={50} max={2000} className={field} aria-invalid={!!saved&&!mostOk} value={most} disabled={busy||!saved} onChange={e=>Most(e.target.value)}/></Field></div>
  {dirty&&<div className="flex gap-2"><Button size="sm" disabled={busy||!daysOk||!mostOk} onClick={()=>void act(async()=>{const r:MailAnswer=await api('/api/mail/settings',{retentionDays:Number(days),maxMessages:Number(most)});show(r);Note('Saved.'+removed(r.pruned));})}>Save</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>show({settings:saved!})}>Discard</Button></div>}
  {!dirty&&!!saved?.retentionDays&&<div><Button size="sm" variant="outline" disabled={busy} onClick={()=>void act(async()=>{const r:MailAnswer=await api('/api/mail/compact',{});show({stats:r.stats});Note(removed(r.pruned).trim()||'Nothing old to remove.');})}>Remove old messages now</Button></div>}
  {!saved&&!busy&&<div><Button size="sm" variant="outline" onClick={()=>void act(async()=>show(await api('/api/mail/settings')))}>Try again</Button></div>}
  {note&&<p role="status" className="nw-muted">{note}</p>}
 </div></Panel>;
}
