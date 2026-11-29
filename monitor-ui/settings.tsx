import {useCallback,useEffect,useState} from 'react';
import {BookOpen,Check,ExternalLink,History,KeyRound,Palette,Settings} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api} from './mail';
import {cn} from './utils';

const swatches=['#4ceea8','#4cd9ee','#6aa8ff','#a78bfa','#f472b6','#fbbf24','#fb923c'];
const steps=[{title:'Install once',body:'Extract the deployment outside AppData. Run Setup.ps1 and enroll your TypeSafe key at the masked prompt. Setup registers missing agent connections and managed monitor startup.'},{title:'Connect Codex and Claude',body:'Reconnect the agents to discover shared_jev. Both use the same tool contracts, desktop service and search backend. Read AGENTS.md or load the bundled shared-harness skill before the first task.'},{title:'Choose the right capability',body:'Find names with UFFS, content with ripgrep, websites with the browser tool and Windows controls with the desktop tool. Use Jev for uncertain choices, result ranking, failure classification and evidence checks.'},{title:'Verify the outcome',body:'Use an explicit end condition. Read the final application state; a successful tool call or configured credential is not proof of the requested outcome.'}];

type Host={postMessage:(m:unknown)=>void;addEventListener:(t:'message',f:(e:{data:any})=>void)=>void;removeEventListener:(t:'message',f:(e:{data:any})=>void)=>void};
export const host=():Host|undefined=>(window as any).chrome?.webview;
type Info={root:string;keySaved:boolean;tools:string[];keys:string[];mapping:Record<string,string>};
export type Reply={ok:boolean;message?:string;info?:Info;[k:string]:any};
let seq=0;
export const call=(msg:Record<string,unknown>,timeout=300000):Promise<Reply>=>new Promise(resolve=>{
 const h=host();if(!h){resolve({ok:false,message:'Key and setup actions need the Nexus desktop app.'});return;}
 const id=++seq;const done=(e:{data:any})=>{if(e.data?.id!==id)return;h.removeEventListener('message',done);clearTimeout(t);resolve(e.data);};
 const t=setTimeout(()=>{h.removeEventListener('message',done);resolve({ok:false,message:'The desktop app did not respond.'});},timeout);
 h.addEventListener('message',done);h.postMessage({...msg,id});
});

const management=[["Agent fleet","fleet","Agent profiles and routing"],["Devices","peers","Pairing and permissions"],["Runtime health","health","Service checks"],["Updates","updates","Installed version and updates"]];
const field='w-full min-w-0 rounded-none border bg-surface px-3 py-2 text-sm';
const Note=({text}:{text:string})=>text?<p role="status" className="text-xs text-muted-foreground">{text}</p>:null;

function Keys(){
 const [info,Info]=useState<Info|null>(null),[note,Note1]=useState(''),[busy,Busy]=useState(false);
 const [key,Key]=useState(''),[alias,Alias]=useState(''),[named,Named]=useState(''),[tool,Tool]=useState(''),[assigned,Assigned]=useState('');
 const apply=(r:Reply)=>{if(r.info){Info(r.info);Tool(t=>t||r.info!.tools[0]||'');}if(r.message)Note1(r.message);};
 const load=useCallback(async()=>apply(await call({type:'status'})),[]);
 useEffect(()=>{load();},[load]);
 useEffect(()=>{if(info&&tool)Assigned(info.mapping[tool]??'');},[info,tool]);
 const run=async(msg:Record<string,unknown>,clear?:()=>void)=>{Busy(true);const r=await call(msg);Busy(false);if(r.ok)clear?.();apply(r);};
 if(!host())return <Panel icon={KeyRound} title="Keys and setup" meta="Desktop app only"><p className="text-sm text-muted-foreground">Open the Nexus desktop app to save TypeSafe keys, assign keys to tools, or set up and repair the harness.</p></Panel>;
 return <Panel icon={KeyRound} title="Keys and setup" meta={info?info.root:'Reading installation'}><div className="divide-y">
  <section className="grid gap-2 py-3 lg:grid-cols-[minmax(160px,1fr)_minmax(240px,2fr)]"><div><h3 className="text-sm font-medium">TypeSafe API key</h3><p className="text-xs text-muted-foreground">{!info?'Installation status unavailable. Refresh installation to check.':info.keySaved?'A key is saved for this Windows account. Saving a new key replaces it.':'No key is saved for this installation.'}</p></div><div className="flex flex-wrap items-center gap-2">
   <input type="password" aria-label="TypeSafe API key" autoComplete="off" className={cn(field,"flex-1 basis-48")} value={key} onChange={e=>Key(e.target.value)}/>
   <Button size="sm" disabled={busy||!key.trim()} onClick={()=>run({type:'saveKey',key},()=>Key(''))}>Save API key</Button></div></section>
  <section className="grid gap-2 py-3 lg:grid-cols-[minmax(160px,1fr)_minmax(240px,2fr)]"><div><h3 className="text-sm font-medium">Keys for individual tools</h3><p className="text-xs text-muted-foreground">Save a named key, then assign it to a tool. Other tools use the default key.</p></div><div className="space-y-2">
   <input aria-label="Key name" maxLength={40} placeholder="Key name" className={field} value={alias} onChange={e=>Alias(e.target.value)}/>
   <input type="password" aria-label="Named TypeSafe API key" autoComplete="off" placeholder="API key" className={field} value={named} onChange={e=>Named(e.target.value)}/>
   <Button size="sm" disabled={busy||!alias.trim()||!named.trim()} onClick={()=>run({type:'saveNamedKey',alias:alias.trim(),key:named},()=>{Named('');Alias('');})}>Save named key</Button>
   <div className="grid gap-2 pt-2 sm:grid-cols-2"><select aria-label="Tool" className={field} value={tool} onChange={e=>Tool(e.target.value)}>{info?.tools.map(t=><option key={t}>{t}</option>)}</select>
    <select aria-label="Key for selected tool" className={field} value={assigned} onChange={e=>Assigned(e.target.value)}><option value="">Use default key</option>{info?.keys.map(k=><option key={k}>{k}</option>)}</select></div>
   <Button size="sm" variant="outline" disabled={busy||!tool||assigned===(info?.mapping[tool]??'')} onClick={()=>run({type:'assign',tool,alias:assigned})}>Save tool assignment</Button></div></section>
  <section className="grid gap-2 py-3 lg:grid-cols-[minmax(160px,1fr)_minmax(240px,2fr)]"><div><h3 className="text-sm font-medium">Harness and agents</h3><p className="text-xs text-muted-foreground">Sets up the monitor, search, desktop driver and available Codex and Claude registrations. Registrations belonging to another installation are preserved.</p></div><div className="flex flex-wrap items-center gap-2">
   <Button size="sm" variant="outline" disabled={busy} onClick={()=>run({type:'setup'})}>Set up or repair</Button><Button size="sm" variant="ghost" disabled={busy} onClick={load}>Refresh installation</Button></div></section>
  <Note text={note}/></div></Panel>;
}

type MailSettings={retentionDays:number;maxMessages:number};
type MailStats={totalMessages:number;fileBytes:number;oldestAt:number|null;newestAt:number|null;schemaVersion?:number;eventCount?:number;migration?:{malformed?:number;duplicates?:number};eventMigration?:{malformed?:number;duplicates?:number}};

function formatBytes(bytes:number){
 if(bytes<1024)return `${bytes} B`;
 if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;
 return `${(bytes/(1024*1024)).toFixed(2)} MB`;
}

function historyDraft(saved:MailSettings|null,retention:string,maximum:string,busy:boolean){
 const inRange=(text:string,min:number,max:number)=>text.trim()!==''&&Number.isInteger(Number(text))&&Number(text)>=min&&Number(text)<=max;
 const value={retentionDays:Number(retention),maxMessages:Number(maximum)};
 const valid=inRange(retention,0,3650)&&inRange(maximum,50,2000);
 const dirty=!!saved&&(!valid||value.retentionDays!==saved.retentionDays||value.maxMessages!==saved.maxMessages);
 const locked=busy||!saved;
 return {value,dirty,locked,canSave:!locked&&valid&&dirty,canPrune:!locked&&!dirty,message:valid?'Unsaved changes':'Enter valid whole numbers within the stated limits.'};
}
function MailboxHistory(){
 const [retentionDays,setRetentionDays]=useState('');
 const [maxMessages,setMaxMessages]=useState('');
 const [stats,setStats]=useState<MailStats|null>(null);
 const [saved,Saved]=useState<MailSettings|null>(null);
 const [note,setNote]=useState('');
 const [busy,setBusy]=useState(false);

 const load=useCallback(async()=>{
  setNote('');
  try{
   const r=await api('/api/mail/settings') as {settings:MailSettings;stats:MailStats};
   Saved(r.settings);
   setRetentionDays(String(r.settings.retentionDays));
   setMaxMessages(String(r.settings.maxMessages));
   setStats(r.stats);
  }catch(e){setNote((e as Error).message);}
 },[]);

 useEffect(()=>{void load();},[load]);

 const draft=historyDraft(saved,retentionDays,maxMessages,busy);
 async function save(){
  if(!draft.canSave)return;
  setBusy(true);setNote('');
  try{
   const r=await api('/api/mail/settings',draft.value) as {settings:MailSettings;stats:MailStats;pruned:number};
   Saved(r.settings);
   setRetentionDays(String(r.settings.retentionDays));
   setMaxMessages(String(r.settings.maxMessages));
   setStats(r.stats);
   setNote(r.pruned>0?`Saved. Pruned ${r.pruned} expired message(s).`:'Chat history settings saved.');
  }catch(e){setNote((e as Error).message);}
  finally{setBusy(false);}
 }

 async function compact(){
  setBusy(true);setNote('');
  try{
   const r=await api('/api/mail/compact',{}) as {stats:MailStats;pruned:number};
   setStats(r.stats);
   setNote(r.pruned>0?`Pruned ${r.pruned} expired message(s).`:'No expired messages to prune.');
  }catch(e){setNote((e as Error).message);}
  finally{setBusy(false);}
 }

 return <Panel icon={History} title="Chat & mailbox history" meta={stats?`${stats.totalMessages} stored · ${formatBytes(stats.fileBytes)}`:'Server-managed'}>
  <div className="space-y-3">
   <p className="text-xs text-muted-foreground">Messages and events use the local coordination database. Retention prunes expired message contents but preserves delivery identities. Display limit controls the recent messages loaded per conversation.</p>
   <div className="grid gap-3 sm:grid-cols-2">
    <label className="space-y-1.5 text-sm">
     <span className="block font-medium">Keep history (days)</span>
     <input type="number" min={0} max={3650} className={field} value={retentionDays} onChange={e=>setRetentionDays(e.target.value)} disabled={draft.locked}/>
     <span className="block text-2xs text-muted-foreground">0 = keep forever (default 30 days)</span>
    </label>
    <label className="space-y-1.5 text-sm">
     <span className="block font-medium">Messages per conversation</span>
     <input type="number" min={50} max={2000} className={field} value={maxMessages} onChange={e=>setMaxMessages(e.target.value)} disabled={draft.locked}/>
     <span className="block text-2xs text-muted-foreground">50 to 2000 (default 200)</span>
    </label>
   </div>
   {stats?.schemaVersion&&<p className="text-xs text-muted-foreground">Database schema {stats.schemaVersion} · {stats.eventCount??0} retained events · {(stats.migration?.malformed??0)+(stats.eventMigration?.malformed??0)} rejected legacy rows (source preserved)</p>}
   {stats?.oldestAt&&<p className="text-2xs text-muted-foreground">Oldest stored message: {new Date(stats.oldestAt).toLocaleString()}</p>}
   <div className="flex flex-wrap gap-2">
    <Button size="sm" disabled={!draft.canSave} onClick={()=>void save()}>Save history settings</Button>
    {draft.dirty&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>{setRetentionDays(String(saved!.retentionDays));setMaxMessages(String(saved!.maxMessages));setNote('')}}>Discard changes</Button>}
    <Button size="sm" variant="outline" disabled={!draft.canPrune} onClick={()=>void compact()}>Prune expired now</Button>
   </div>
   {draft.dirty&&<p role="status" className="text-xs text-muted-foreground">{draft.message}</p>}
   {!saved&&<Button size="sm" variant="outline" onClick={()=>void load()}>Reload history settings</Button>}
   <Note text={note}/>
  </div>
 </Panel>;
}

export function SettingsView({accent,setAccent,dark,theme}:{accent:string;setAccent:(c:string)=>void;dark:boolean;theme:()=>void}){
 const [section,Section]=useState(0);
 const sections=['Appearance','Chat & mailbox history','Keys and setup','Usage guide'];
 return <div className="grid min-w-0 items-start gap-3 lg:grid-cols-[180px_minmax(0,1fr)]"><div className="space-y-2"><div role="group" aria-label="Settings sections" className="flex flex-wrap border bg-surface lg:flex-col">{sections.map((label,i)=><button key={label} aria-current={i===section?'true':undefined} onClick={()=>Section(i)} className={cn('min-h-10 px-3 py-2 text-left text-sm hover:bg-surface-2',i===section?'bg-surface-3 font-semibold':'text-muted-foreground')}>{label}</button>)}</div><div className="border bg-surface"><p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">Related controls</p>{management.map(([label,route,detail])=><a key={route} href={"#/"+route} className="block border-b px-3 py-2 last:border-0 hover:bg-surface-2"><span className="block text-sm font-medium">{label}</span><span className="block text-xs text-muted-foreground">{detail}</span></a>)}</div></div><div className="min-w-0"><div hidden={section!==0}><Panel icon={Palette} title="Appearance" meta="Theme and accent colour"><div className="divide-y"><div className="flex flex-wrap items-center justify-between gap-4 py-3"><span className="text-sm">Theme</span><Button variant="outline" size="sm" onClick={theme}>{dark?'Use light theme':'Use dark theme'}</Button></div><fieldset className="py-3"><legend className="pt-3 text-sm font-medium">Accent colour</legend><div className="flex flex-wrap gap-2">{swatches.map(c=><button key={c} aria-label={`Use ${c}`} aria-pressed={accent===c} onClick={()=>setAccent(c)} className={cn('grid size-8 place-items-center rounded-none ring-offset-2 ring-offset-surface',accent===c&&'ring-2 ring-foreground')} style={{background:c}}>{accent===c&&<Check className="size-4 text-black"/>}</button>)}<input type="color" aria-label="Custom colour" value={accent} onChange={e=>setAccent(e.target.value)} className="size-8 rounded-none border bg-transparent"/></div></fieldset></div></Panel></div>
  <div hidden={section!==1}><MailboxHistory/></div>
  <div hidden={section!==2}><Keys/></div>
  <div hidden={section!==3}><Panel icon={BookOpen} title="Usage guide" meta="Keep credentials and sessions on this computer"><ol className="max-w-3xl space-y-5 text-sm">{steps.map((s,i)=><li className="flex gap-3" key={s.title}><span className="grid size-7 shrink-0 place-items-center rounded-lg bg-surface-2 text-xs tabular-nums text-muted-foreground">{i+1}</span><div><h3 className="font-medium">{s.title}</h3><p className="mt-1 text-meta leading-6 text-muted-foreground">{s.body}</p></div></li>)}</ol><a href="http://10.2.6.112:8080/ssm/shared-computer-use" target="_blank" rel="noreferrer" className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-signal underline-offset-4 hover:underline">Open the complete team guide<ExternalLink className="size-3.5"/></a></Panel></div></div></div>;
}
export const SettingsIcon=Settings;
