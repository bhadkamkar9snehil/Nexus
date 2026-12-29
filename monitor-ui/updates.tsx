import {useCallback,useEffect,useState} from 'react';
import {More} from './layout';
import {usePoll,field} from './mail';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {Toggle} from './pickers';
import {call,host} from './host';

type Rel={tag:string;name:string;date:string;notes:string;source?:'github'|'gitlab';installable:boolean;isCurrent:boolean;newer:boolean};
type SourceState={ok:boolean;error?:string|null};
type Sources={github?:SourceState;gitlab?:SourceState};
type Installing={tag:string;source?:string;message:string;percent:number|null;receivedBytes?:number|null;totalBytes?:number|null;bytesPerSecond?:number|null;etaSeconds?:number|null};
type Group={tag:string;date:string;notes:string;isCurrent:boolean;newer:boolean;entries:Rel[]};
const day=(v:string)=>v?new Date(v).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}):'';
const sourceName=(s?:string)=>s==='github'?'GitHub':s==='gitlab'?'GitLab':'';
const version=(tag:string)=>tag.replace(/^v/,'');
const size=(b:number)=>b>=1048576?`${(b/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(b/1024))} KB`;
const left=(s:number)=>s<60?`${s} s left`:`${Math.ceil(s/60)} min left`;
const num=(v:unknown)=>typeof v==='number'?v:null;
// Release notes are Markdown from the release job: "## What's new" bullets, then "## Checksums". Show only the changes.
const changes=(notes:string)=>notes.split(/^##\s+Checksums/m)[0].replace(/^##\s+What's new\s*/m,'').split('\n').map(l=>l.replace(/^[-*]\s*/,'').trim()).filter(Boolean);
/** One row per version; GitLab and GitHub publish the same ones. */
function byVersion(rels:Rel[]):Group[]{
 const groups=new Map<string,Group>();
 for(const r of rels){
  const g=groups.get(r.tag);
  if(!g){groups.set(r.tag,{tag:r.tag,date:r.date,notes:r.notes,isCurrent:r.isCurrent,newer:r.newer,entries:[r]});continue;}
  g.entries.push(r);g.isCurrent||=r.isCurrent;g.newer||=r.newer;g.notes||=r.notes;g.date||=r.date;
 }
 return [...groups.values()];
}
const installable=(g?:Group)=>g?.entries.filter(e=>e.installable)??[];
const preferred=(g?:Group)=>{const all=installable(g);return all.find(e=>e.source==='gitlab')??all[0];};
function useUpdates(){
 const [state,State]=useState<{current:string|null;rels:Rel[];sources:Sources|null;tokenSaved:boolean;autoUpdate:boolean;autoUpdateAvailable:boolean}|null>(null);
 const [note,Note]=useState(''),[busy,Busy]=useState(false),[installing,Installing]=useState<Installing|null>(null),[failed,Failed]=useState('');
 const load=useCallback(async()=>{Busy(true);const r=await call({type:'updates.list'});Busy(false);Note(r.ok?'':r.message??'');State(old=>({current:r.current??null,rels:r.ok?r.releases:old?.rels??[],sources:r.sources??null,tokenSaved:r.tokenSaved===true,autoUpdate:r.autoUpdate===true,autoUpdateAvailable:r.autoUpdateAvailable===true}));},[]);
 useEffect(()=>{
  const h=host();if(!h)return;void load();
  const on=({data:d}:{data:any})=>{
   if(d?.type==='updateAvailable')void load();
   if(d?.type==='updateProgress')Installing(old=>old&&old.tag===d.tag&&(!d.source||!old.source||old.source===d.source)?{tag:old.tag,source:old.source,message:d.message,percent:num(d.percent),receivedBytes:num(d.receivedBytes),totalBytes:num(d.totalBytes),bytesPerSecond:num(d.bytesPerSecond),etaSeconds:num(d.etaSeconds)}:old);
  };
  h.addEventListener('message',on);return()=>h.removeEventListener('message',on);
 },[load]);
 const install=async(r:Rel)=>{
  if(!r.newer&&!confirm(`Go back to ${version(r.tag)}? This turns off automatic updates.`))return;
  Failed('');Note('');Installing({tag:r.tag,source:r.source,message:'Preparing the update',percent:null});
  const result=await call({type:'updates.install',tag:r.tag,source:r.source},20*60*1000);
  Installing(null);
  if(!result.ok){Failed(result.message??'The update could not be installed.');return;}
  await load();Note(result.message??'');
 };
 const ask=async(msg:Record<string,unknown>)=>{Busy(true);const r=await call(msg);Busy(false);if(!r.ok||r.message)Note(r.message??'');return r;};
 return {state,note,busy:busy||!!installing,installing,failed,load,install,ask};
}
export function UpdatesView(){
 const u=useUpdates(),{state,busy,installing}=u;
 if(!host())return <p className="nx-empty">Open the Nexus app to see versions, update or go back to an older one.</p>;
 const groups=byVersion(state?.rels??[]),latest=groups.find(g=>installable(g).length),next=latest?.newer?latest:undefined,first=preferred(next);
 const problems=[state?.sources?.github?.ok===false&&'GitHub: '+(state.sources.github.error||'not available'),state?.sources?.gitlab?.ok===false&&'GitLab: '+(state.sources.gitlab.error||'not available')].filter(Boolean);
 return <>
  <Panel title={!state?'Checking for updates…':next?'Version '+version(next.tag)+' is available':latest?'Nexus is up to date':'No releases found'} meta={state?state.current?'Installed: '+version(state.current):'Running from a source folder':undefined} actions={<><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void u.load()}>Check now</Button>{first&&<Button size="sm" disabled={busy} onClick={()=>void u.install(first)}>{installing?'Updating…':'Update'}</Button>}</>}><div className="nx-form">
   {installing&&<Progress i={installing}/>}
   {u.failed&&<p role="alert" className="text-destructive">{u.failed}</p>}
   {next&&<Notes notes={next.notes}/>}
   {state?.autoUpdateAvailable&&<Toggle checked={state.autoUpdate} disabled={busy} label="Update by itself" hint="Installs new versions while you are away" onChange={enabled=>void u.ask({type:'updates.autoUpdate',enabled}).then(u.load)}/>}
   {[...problems,u.note].filter(Boolean).map(t=><p key={String(t)} role="status" className="nw-muted">{t}</p>)}
  </div></Panel>
  <div className="nx-group">
   <More title="All versions" note={groups.length||undefined}>{groups.map(g=><Version key={g.tag} g={g} busy={busy} install={r=>void u.install(r)}/>)}{state&&!groups.length&&<p className="nw-muted">No releases to show.</p>}</More>
   <More title="GitLab access" note={state?.tokenSaved?'Token saved':'Needed to see releases on GitLab'}><TokenForm busy={busy} save={async token=>{const r=await u.ask({type:'updates.saveToken',token});if(r.ok)await u.load();return r.ok;}}/></More>
   <More title="Instant update news" note="A GitLab webhook" lazy><Webhook ask={u.ask}/></More>
  </div>
 </>;
}
function Progress({i}:{i:Installing}){
 const facts=[i.receivedBytes!=null&&size(i.receivedBytes)+(i.totalBytes?' of '+size(i.totalBytes):''),i.bytesPerSecond&&size(i.bytesPerSecond)+'/s',i.etaSeconds&&left(i.etaSeconds)].filter(Boolean).join(' · ');
 return <div role="status"><div className="nw-between"><span>{i.message}</span><span className="nw-muted nw-numeric">{facts}</span></div><progress aria-label="Update progress" className="mt-1 block h-2 w-full accent-signal" max={100} value={i.percent??undefined}/></div>;
}
function Notes({notes}:{notes:string}){
 const list=changes(notes);
 return list.length?<ul className="nx-bullets">{list.map((c,i)=><li key={i}>{c}</li>)}</ul>:<p className="nw-muted">No release notes.</p>;
}
function Version({g,busy,install}:{g:Group;busy:boolean;install:(r:Rel)=>void}){
 const choices=installable(g),verb=g.newer?'Update':'Go back';
 return <More title={version(g.tag)} note={g.isCurrent?day(g.date)+', installed':day(g.date)}><Notes notes={g.notes}/>{!g.isCurrent&&<div className="flex gap-2">{choices.map(r=><Button key={r.source??'one'} size="sm" variant="outline" disabled={busy} onClick={()=>install(r)}>{verb}{choices.length>1&&' from '+sourceName(r.source)}</Button>)}{!choices.length&&<p className="nw-muted">This version has no installer.</p>}</div>}</More>;
}
function TokenForm({busy,save}:{busy:boolean;save:(token:string)=>Promise<boolean>}){
 const [token,Token]=useState('');
 return <><p>The GitLab project is private. Save an access token with the read_api scope.</p><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void save(token).then(ok=>ok&&Token(''));}}><input type="password" aria-label="GitLab access token" autoComplete="off" className={field} value={token} onChange={e=>Token(e.target.value)}/><Button type="submit" size="sm" disabled={busy||!token.trim()}>Save token</Button></form></>;
}
type HookEvent={id:string;at:number;title:string};
function Webhook({ask}:{ask:(msg:Record<string,unknown>)=>Promise<{ok:boolean;[k:string]:any}>}){
 const [events,Events]=useState<HookEvent[]>([]),[hook,Hook]=useState<{url:string;secret:string}|null>(null),[copied,Copied]=useState('');
 usePoll('/webhook-events',10000,r=>Events(r.events));
 const copy=(what:string,text:string)=>void navigator.clipboard.writeText(text).then(()=>Copied(what));
 return <><p>With this address in the GitLab project, new versions show up at once. Without it, Nexus looks every 30 minutes.</p>
  {hook?<><code className="nx-code">{hook.url}</code><div className="flex gap-2"><Button size="sm" variant="outline" onClick={()=>copy('url',hook.url)}>{copied==='url'?'Copied':'Copy address'}</Button><Button size="sm" variant="outline" onClick={()=>copy('secret',hook.secret)}>{copied==='secret'?'Copied':'Copy secret'}</Button></div></>:<div><Button size="sm" variant="outline" onClick={()=>void ask({type:'updates.webhook'}).then(x=>x.ok&&Hook({url:x.url,secret:x.secret}))}>Show address</Button></div>}
  {events.slice(0,8).map(e=><p key={e.id}><span className="nw-muted nw-numeric">{new Date(e.at).toLocaleTimeString()}</span> {e.title}</p>)}</>;
}
