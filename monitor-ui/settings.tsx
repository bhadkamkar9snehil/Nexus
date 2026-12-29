import {useCallback,useEffect,useState} from 'react';
import {Check,ExternalLink} from 'lucide-react';
import {More} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
import {number} from './data';
import {Field,Labeled,Segmented} from './pickers';
import {call,host,type KeyInfo,type Reply} from './host';
import {DevicesView} from './devices';
import {UpdatesView} from './updates';
import {cn} from './utils';

const swatches=['#0088ff','#cb30e0','#ff2d55','#ff8d28','#ffcc00','#34c759','#8e8e93'];
const steps=[['Save your key','Open Keys and save your TypeSafe key. Nexus connects Codex and Claude by itself.'],['Reconnect your agents','Start a new Codex or Claude session. Both then find the Nexus tools.'],['Ask in plain words','Agents pick the right tool: finding files, reading pages, using apps, or asking Jev when a choice is unclear.'],['Check the result','Say how to know the work is done. A finished call is not proof that the result is right.']];
export type Theme='auto'|'light'|'dark';
type Look={theme:Theme;setTheme:(t:Theme)=>void;accent:string;setAccent:(c:string)=>void};
export function SettingsView({tab,...look}:Look&{tab:string}){
 return <div className="nx-form-page">
  {tab==='general'&&<><Appearance {...look}/><MessageHistory/></>}
  {tab==='devices'&&<DevicesView/>}
  {tab==='updates'&&<UpdatesView/>}
  {tab==='keys'&&<Keys/>}
  {tab==='guide'&&<Guide/>}
 </div>;
}
function Appearance({theme,setTheme,accent,setAccent}:Look){
 return <Panel title="Appearance"><div className="nx-form">
  <Labeled label="Theme"><Segmented label="Theme" value={theme} options={[{value:'auto',label:'Automatic'},{value:'light',label:'Light'},{value:'dark',label:'Dark'}]} onChange={v=>setTheme(v as Theme)}/></Labeled>
  <Labeled label="Accent colour"><div role="group" aria-label="Accent colour" className="flex flex-wrap gap-2">{swatches.map(c=><button key={c} aria-label={`Use ${c}`} aria-pressed={accent===c} onClick={()=>setAccent(c)} className={cn('grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-surface',accent===c&&'ring-2 ring-foreground')} style={{background:c}}>{accent===c&&<Check className="size-4 text-white"/>}</button>)}<input type="color" aria-label="Another colour" title="Another colour" value={accent} onChange={e=>setAccent(e.target.value)} className="nx-swatch"/></div></Labeled>
 </div></Panel>;
}
function Guide(){
 return <Panel title="Getting started"><ol className="nx-steps">{steps.map(([title,body])=><li key={title}><h3>{title}</h3><p>{body}</p></li>)}</ol><p className="mt-4"><a href="http://10.2.6.112:8080/ssm/shared-computer-use" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5">Read the full guide<ExternalLink className="size-3.5"/></a></p></Panel>;
}
function Keys(){
 const [info,Info]=useState<KeyInfo|null>(null),[note,Note]=useState(''),[busy,Busy]=useState(false);
 const [key,Key]=useState(''),[alias,Alias]=useState(''),[named,Named]=useState(''),[tool,Tool]=useState(''),[assigned,Assigned]=useState('');
 const apply=(r:Reply)=>{if(r.info){Info(r.info);Tool(t=>t||r.info!.tools[0]||'');}if(r.message)Note(r.message);};
 useEffect(()=>{void call({type:'status'}).then(apply);},[]);
 useEffect(()=>{if(info&&tool)Assigned(info.mapping[tool]??'');},[info,tool]);
 const run=async(msg:Record<string,unknown>,clear?:()=>void)=>{Busy(true);const r=await call(msg);Busy(false);if(r.ok)clear?.();apply(r);};
 if(!host())return <p className="nx-empty">Open the Nexus app to save keys.</p>;
 return <>
  <Panel title="TypeSafe key" meta={!info?'Checking…':info.keySaved?'Saved. A new key replaces it.':'Not saved yet. Jev needs it.'}><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run({type:'saveKey',key},()=>Key(''));}}><input type="password" aria-label="TypeSafe key" autoComplete="off" className={field} value={key} onChange={e=>Key(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!key.trim()}>Save key</Button></form></Panel>
  {note&&<p role="status" className="nw-muted">{note}</p>}
  <div className="nx-group"><More title="Other keys for some tools" note={info?.keys.length||undefined}><div className="nx-form">
   <div className="nx-grid"><Field label="Key name"><input maxLength={40} className={field} value={alias} onChange={e=>Alias(e.target.value)}/></Field><Field label="Key"><input type="password" autoComplete="off" className={field} value={named} onChange={e=>Named(e.target.value)}/></Field></div>
   <div><Button size="sm" variant="outline" disabled={busy||!alias.trim()||!named.trim()} onClick={()=>void run({type:'saveNamedKey',alias:alias.trim(),key:named},()=>{Named('');Alias('');})}>Save this key</Button></div>
   {!!info?.keys.length&&<><div className="nx-grid"><Field label="Tool"><select className={field} value={tool} onChange={e=>Tool(e.target.value)}>{info.tools.map(t=><option key={t}>{t}</option>)}</select></Field><Field label="Uses key"><select className={field} value={assigned} onChange={e=>Assigned(e.target.value)}><option value="">The main key</option>{info.keys.map(k=><option key={k}>{k}</option>)}</select></Field></div>
   <div><Button size="sm" variant="outline" disabled={busy||!tool||assigned===(info.mapping[tool]??'')} onClick={()=>void run({type:'assign',tool,alias:assigned})}>Use this key</Button></div></>}
  </div></More>
  <More title="Repair Nexus"><p>Sets up search, desktop control and the connections to Codex and Claude again. Your own settings stay.</p>{info&&<p className="nw-muted break-all">{info.root}</p>}<div><Button size="sm" variant="outline" disabled={busy} onClick={()=>void run({type:'setup'})}>{busy?'Working…':'Repair'}</Button></div></More></div>
 </>;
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
