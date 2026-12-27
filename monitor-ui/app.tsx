import {PageFrame} from './layout';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SettingsView} from './settings';
import {UpdatesView} from './updates';
import {InboxView} from './inbox';
import {Workboard} from './agent-workspace';
import {DevicesView} from './devices';
import {api,lastAnswer,usePoll} from './mail';
import {Activity,Bot,Download,Gauge,MessagesSquare,Moon,Network,PanelLeftClose,PanelLeftOpen,Settings,Sun,Wrench} from 'lucide-react';
import {Button} from './upstream/button';
import {Run,Runtime,Tool,apiUrl} from './data';
import {State} from './widgets';
import {ToolsView} from './views';
import {CommandCentre,type ConsoleTab} from './command-centre';
import {TasksView} from './tasks';
import {FleetView} from './fleet';
import {WorkflowsView} from './workflows';
import {cn} from './utils';
const routes=[{id:'overview',label:'Command centre',icon:Gauge},{id:'tasks',label:'Tasks',icon:Activity},{id:'fleet',label:'Agent fleet',icon:Bot},{id:'workflows',label:'Workflows',icon:Network},{id:'inbox',label:'Conversations',icon:MessagesSquare},{id:'workboard',label:'Workboard',icon:Activity},{id:'tools',label:'Agents & tools',icon:Wrench},{id:'peers',label:'Devices',icon:Network},{id:'updates',label:'Updates',icon:Download},{id:'settings',label:'Settings',icon:Settings}];
const Mark=({className}:{className?:string})=><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" className={className} aria-hidden><circle cx="12" cy="12" r="2.6"/><path d="M12 9.4V4.6M14.3 10.7l4-2.4M14.3 13.3l3.4 2.4M12 14.6v4.8M9.7 13.3l-3.4 2.4M9.7 10.7l-4-2.4"/><circle cx="12" cy="3.6" r="1.4" fill="currentColor"/><circle cx="19" cy="7.6" r="1.4" fill="currentColor"/><circle cx="18" cy="16.6" r="1.4" fill="currentColor"/><circle cx="12" cy="20.4" r="1.4" fill="currentColor"/><circle cx="6" cy="16.6" r="1.4" fill="currentColor"/><circle cx="5" cy="7.6" r="1.4" fill="currentColor"/></svg>;
const safe=<T,>(fn:()=>T,fallback:T):T=>{try{return fn();}catch{return fallback;}};
const segment=(n:number)=>location.hash.slice(2).split('/')[n]??'';
const parse=()=>routes.some(r=>r.id===segment(0))?segment(0):'overview';
// What each page reads first. Pointing at a menu item fetches it, so the page is filled when the click arrives.
const firstReads:Record<string,string[]>={tasks:['/tasks'],fleet:['/api/fleet?local=1','/api/fleet/jobs'],workflows:['/api/workflows'],inbox:['/api/mail?summary','/api/peers?view=inbox'],workboard:['/api/workflows','/api/fleet/jobs','/api/fleet?public=1'],tools:['/tools'],peers:['/api/peers','/api/fleet?local=1'],updates:['/webhook-events'],settings:['/api/mail/settings']};
const warm=(id:string)=>{for(const path of firstReads[id]??[])if(!lastAnswer(path))void api(path).catch(()=>{});};
const consoleTab=():ConsoleTab=>segment(1)==='review'?'review':segment(0)==='health'||segment(1)==='health'?'health':segment(0)==='usage'||segment(1)==='usage'?'usage':'activity';
const consoleQuery=()=>{try{return decodeURIComponent(segment(0)==='observability'?segment(1):segment(1)==='activity'?segment(2):'')}catch{return ''}};
const parseArg=()=>{try{return decodeURIComponent(segment(1));}catch{return '';}};
function App(){
 const [view,View]=useState(parse),[arg,Arg]=useState(parseArg),[tab,Tab]=useState(consoleTab),[query,Query]=useState(consoleQuery),[unread,Unread]=useState(0),[collapsed,Collapse]=useState(safe(()=>localStorage.getItem('desk.nav.collapsed')!=='0',true)),[dark,Dark]=useState(document.documentElement.classList.contains('dark')),[accent,Accent]=useState(safe(()=>localStorage.getItem('harness.accent')||'#4ceea8','#4ceea8'));
 const [ver,Ver]=useState<{version:string;ahead:number;source:string;latest:string|null;newer:boolean}|null>(null);
 usePoll('/version',600000,Ver);
 const [runs,Runs]=useState<Run[]>([]),[error,SetError]=useState(''),[loaded,Loaded]=useState(false),[synced,Synced]=useState(0);
 const [tools,Tools]=useState<Tool[]>([]),[toolError,ToolError]=useState(''),[runtime,RuntimeState]=useState<Runtime|null>(null),[runtimeError,RuntimeError]=useState(''),[checking,Checking]=useState(false);
 useEffect(()=>{document.documentElement.style.setProperty('--brand',accent);safe(()=>localStorage.setItem('harness.accent',accent),undefined);},[accent]);
 const checkHealth=useCallback(async()=>{Checking(true);try{const r=await fetch(apiUrl('/runtime'));if(!r.ok)throw new Error();RuntimeState(await r.json());RuntimeError('');}catch{RuntimeError('Runtime observations are unavailable. The monitor can still show recorded calls.');}finally{Checking(false);}},[]);
 useEffect(()=>{if(view!=='tools'&&view!=='overview')return;checkHealth();const timer=setInterval(checkHealth,30000);return()=>clearInterval(timer);},[checkHealth,view]);
 usePoll('/api/mail?summary',5000,({threads})=>Unread(threads.reduce((n:number,t:{unread:number})=>n+t.unread,0)));
 useEffect(()=>{if(view!=='tools')return;ToolError('');api('/tools').then(r=>Tools(r.tools)).catch(()=>ToolError('Tool catalog unavailable. Check the local launcher and dependencies.'));},[view]);
 useEffect(()=>{
  const sync=()=>{View(parse());Arg(parseArg());Tab(consoleTab());Query(consoleQuery());};window.addEventListener('hashchange',sync);
  let stopped=false,timer:ReturnType<typeof setTimeout>;
  let last='',etag='',data:Run[]=[];
  const refresh=async()=>{try{const r=await fetch(apiUrl('/runs'),{headers:etag?{'If-None-Match':etag}:{}});let raw=last;if(r.status!==304){if(!r.ok)throw new Error();raw=await r.text();data=JSON.parse(raw);etag=r.headers.get('ETag')??'';}if(!stopped){if(raw!==last||data.some((v:Run)=>v.status==='running')){last=raw;Runs(data.map((v:Run)=>({...v,status:v.status==='running'&&Date.now()-v.started>150000?'unconfirmed':v.status})));}Loaded(true);Synced(Date.now());SetError('');}}catch{if(!stopped)SetError('Background service is offline. Reconnecting…');}if(!stopped)timer=setTimeout(refresh,2000);};refresh();return()=>{stopped=true;clearTimeout(timer);window.removeEventListener('hashchange',sync);};
 },[]);
 const go=(id:string)=>{location.hash='/'+id;};
 // Ctrl+1 to Ctrl+0 open the pages in menu order.
 useEffect(()=>{const jump=(e:KeyboardEvent)=>{if(!e.ctrlKey||e.altKey||e.shiftKey||e.metaKey||!/^[0-9]$/.test(e.key))return;const page=routes[(Number(e.key)+9)%10];if(page){e.preventDefault();go(page.id);}};window.addEventListener('keydown',jump);return()=>window.removeEventListener('keydown',jump);},[]);
 const theme=()=>{Dark(!dark);document.documentElement.classList.toggle('dark',!dark);safe(()=>localStorage.setItem('l1.theme',!dark?'dark':'light'),undefined);};
 const title=routes.find(r=>r.id===view)!.label;
 const workspaceView=view==='inbox'||view==='workboard';
 const compactNav=collapsed;
 const mcpRuns=useMemo(()=>runs.filter(r=>r.source!=='peer'),[runs]);
 const attention=runtime?.checks.filter(c=>c.state==='attention').length??0;
 return <div className="flex h-dvh overflow-hidden bg-background">
  <nav aria-label="Harness" className={cn('nexus-nav scrollbar-thin hidden w-12 shrink-0 flex-col md:flex items-center overflow-y-auto border-r bg-canvas py-2 *:shrink-0',!compactNav&&'xl:w-44 xl:items-stretch xl:px-1')}>
   <div className={cn('flex w-full items-center justify-center gap-2.5 pb-3',!compactNav&&'xl:justify-start xl:px-3')}><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground text-background"><Mark className="size-5"/></span>{!compactNav&&<span className="hidden min-w-0 flex-1 xl:block"><span className="block truncate text-sm font-semibold leading-tight">Nexus</span><span className="block truncate text-2xs text-subtle-foreground">Agent workspace</span></span>}</div>
   {routes.map(n=><div key={n.id} className={cn('w-full',(n.id==='overview'||n.id==='tools')&&'mt-2')}>{!compactNav&&(n.id==='overview'||n.id==='tools')&&<p className="hidden px-2.5 pb-1 pt-2 text-2xs font-semibold uppercase tracking-wider text-subtle-foreground xl:block">{n.id==='overview'?'Operate':'System'}</p>}<button onClick={()=>go(n.id)} onPointerEnter={()=>warm(n.id)} onFocus={()=>warm(n.id)} aria-label={n.id==='inbox'&&unread?`${n.label}, ${unread} unread`:n.label} title={(n.id==='inbox'&&unread?`${n.label}, ${unread} unread`:n.label)+` (Ctrl+${(routes.indexOf(n)+1)%10})`} aria-current={view===n.id?'page':undefined} className={cn('mx-auto flex size-10 items-center justify-center gap-2 rounded-none text-sm font-medium text-muted-foreground hover:bg-surface-2 hover:text-foreground',!compactNav&&'xl:h-9 xl:w-full xl:justify-start xl:px-2.5',view===n.id&&(compactNav?'bg-signal-soft text-signal':'bg-surface-2 text-foreground'))}><n.icon className="size-4.5 xl:size-4" aria-hidden/>{!compactNav&&<><span className="hidden xl:inline">{n.label}</span>{n.id==='overview'&&attention>0&&<span className="ml-auto hidden rounded bg-warning-soft px-1.5 text-2xs text-warning xl:block">{attention}</span>}{n.id==='inbox'&&unread>0&&<span aria-label={`${unread} unread messages`} className="ml-auto hidden rounded-full bg-signal-soft px-1.5 text-2xs font-semibold text-signal xl:block">{unread}</span>}</>}</button></div>)}
   <div className="mt-auto w-full space-y-0.5 pt-3"><button onClick={()=>{Collapse(!collapsed);safe(()=>localStorage.setItem('desk.nav.collapsed',collapsed?'0':'1'),undefined);}} aria-label={collapsed?'Expand navigation':'Collapse navigation'} className={cn('mx-auto hidden size-10 items-center justify-center gap-2.5 rounded-lg text-sm text-muted-foreground hover:bg-surface-2','xl:flex',!compactNav&&'xl:h-9 xl:w-full xl:justify-start xl:px-2.5')}>{collapsed?<PanelLeftOpen className="size-4"/>:<PanelLeftClose className="size-4"/>}{!compactNav&&'Collapse'}</button><button onClick={theme} aria-label="Switch theme" className={cn('mx-auto flex size-10 items-center justify-center gap-2.5 rounded-lg text-sm text-muted-foreground hover:bg-surface-2',!compactNav&&'xl:h-9 xl:w-full xl:justify-start xl:px-2.5')}>{dark?<Sun className="size-4"/>:<Moon className="size-4"/>}{!compactNav&&<span className="hidden xl:inline">{dark?'Light theme':'Dark theme'}</span>}</button></div>
  </nav>
  <main className="flex min-w-0 flex-1 flex-col"><div className="flex items-center gap-3 border-b bg-canvas px-4 py-2 md:hidden"><Mark className="size-5"/><select aria-label="Page" className="min-w-0 flex-1 bg-canvas text-sm" value={view} onChange={e=>go(e.target.value)}>{routes.map(r=><option key={r.id} value={r.id}>{r.label}</option>)}</select><Button variant="ghost" size="icon-sm" onClick={theme} aria-label="Switch theme">{dark?<Sun/>:<Moon/>}</Button></div>
   <PageFrame workspace={workspaceView} header={
    !workspaceView&&<header className="nexus-page-head"><div className="min-w-0 flex-1"><h1 className="text-title font-semibold tracking-tight">{title}</h1>{(view==='overview'||view==='tools')&&<p className="text-xs text-subtle-foreground">{view==='overview'?'Recorded activity · up to 500 calls · live refresh':'Computer, browser, search and decision tools'}</p>}</div><span role="status"><State value={error?'error':loaded?'healthy':'unknown'} label={error?'Reconnecting':loaded?'Monitor online':'Connecting'}/></span></header>}>
    {error&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-destructive-soft px-4 py-3 text-sm text-destructive"><span>{error} Settings, Updates and Setup still work offline.</span><Button size="sm" variant="outline" onClick={()=>(window as {chrome?:{webview?:{postMessage:(m:unknown)=>void}}}).chrome?.webview?.postMessage({type:'service.start',id:Date.now()})}>Start service</Button></div>}
    {view==='overview'&&<CommandCentre tab={tab} query={query} runs={runs} runtime={runtime} runtimeError={runtimeError} checking={checking} refresh={checkHealth} loading={!loaded} disconnected={!!error}/>}
    {view==='tasks'&&<TasksView/>}
    {view==='fleet'&&<FleetView/>}
    {view==='workflows'&&<WorkflowsView initialId={arg}/>}
    {view==='tools'&&<ToolsView tools={tools} runs={runs} runtime={runtime} error={toolError}/>}
    {view==='updates'&&<UpdatesView/>}
    {view==='workboard'&&<Workboard task={arg} runs={runs}/> }
    {view==='inbox'&&<InboxView peer={arg} runs={runs} open={name=>go('inbox/'+encodeURIComponent(name))}/>}
    {view==='peers'&&<DevicesView/>}
    {view==='settings'&&<SettingsView accent={accent} setAccent={Accent} dark={dark} theme={theme}/>}
   </PageFrame>
   <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-canvas px-4 py-1.5 text-2xs text-subtle-foreground"><span className="flex items-center gap-1.5"><span className={cn('size-1.5 rounded-full',error?'bg-destructive':'bg-signal')}/>Local runtime</span>{ver&&<a href="#/updates" title={ver.source==='source'?'Running from a source checkout'+(ver.ahead?`, ${ver.ahead} commit(s) after this release`:''):'Installed version'} className="font-mono hover:text-foreground">v{ver.version}{ver.ahead?`+${ver.ahead}`:''}</a>}{ver?.newer&&<a href="#/updates" className="rounded-full bg-warning-soft px-2 py-0.5 font-medium text-warning hover:opacity-80">Update available · v{ver.latest}</a>}<span>{mcpRuns.length} live MCP calls</span><span>{runs.filter(r=>r.status==='running').length} running</span><span className="ml-auto">{synced?'Updated '+new Date(synced).toLocaleTimeString():'Waiting for activity'}</span></footer>
  </main>
 </div>;
}
createRoot(document.getElementById('app')!).render(<App/>);
