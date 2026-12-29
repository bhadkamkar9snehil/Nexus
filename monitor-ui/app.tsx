import {follow} from './changes';
import {useEffect,useCallback,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Bot,House,MessagesSquare,Settings,SquareKanban} from 'lucide-react';
import {PageFrame} from './layout';
import {SettingsView,type Theme} from './settings';
import {host} from './host';
import {InboxView} from './inbox';
import {WorkView} from './work';
import {AgentsView} from './agents';
import {CommandCentre} from './command-centre';
import {HomeView} from './home';
import {api,lastAnswer,usePoll} from './mail';
import {Button} from './upstream/button';
import {Run,Runtime,apiUrl} from './data';
import {locate,places,type Place} from './routes';
import {cn} from './utils';
const icons:Record<Place,typeof Bot>={activity:House,messages:MessagesSquare,work:SquareKanban,agents:Bot,settings:Settings};
const safe=<T,>(fn:()=>T,fallback:T):T=>{try{return fn();}catch{return fallback;}};
// What each place reads first. Pointing at it fetches that, so the page is filled when the click arrives.
const firstReads:Record<Place,string[]>={activity:['/api/peers','/api/mail?summary'],messages:['/api/mail?summary','/api/peers?view=inbox'],work:['/api/workflows','/api/fleet/jobs','/api/fleet?public=1'],agents:['/api/fleet'],settings:['/api/mail/settings','/api/peers']};
const warm=(id:Place)=>{for(const path of firstReads[id])if(!lastAnswer(path))void api(path).catch(()=>{});};
// macOS keeps Ctrl+1..5 for switching desktops.
const onMac=navigator.platform.startsWith('Mac');
/** After an update an open window loads the new screens, but never while text is being written. */
function useNewScreens(version?:string){
 const shown=useRef(version);
 useEffect(()=>{
  shown.current??=version;
  if(!version||version===shown.current)return;
  const writing=()=>document.activeElement?.matches('input:not([type=checkbox]),select')||[...document.querySelectorAll('textarea,[contenteditable=true]')].some(e=>((e as HTMLTextAreaElement).value??e.textContent??'').trim());
  const load=()=>{if(!writing())location.reload();};
  load();const timer=setInterval(load,5000);return()=>clearInterval(timer);
 },[version]);
}
function useWhere(){
 const [where,Where]=useState(()=>locate(location.hash));
 useEffect(()=>{const sync=()=>Where(locate(location.hash));window.addEventListener('hashchange',sync);return()=>window.removeEventListener('hashchange',sync);},[]);
 // Cmd or Ctrl with 1 to 5 opens the places in order.
 useEffect(()=>{const jump=(e:KeyboardEvent)=>{if(!(onMac?e.metaKey&&!e.ctrlKey:e.ctrlKey&&!e.metaKey)||e.altKey||e.shiftKey)return;const place=/^[1-5]$/.test(e.key)&&places[Number(e.key)-1];if(place){e.preventDefault();location.hash='/'+place.id;}};window.addEventListener('keydown',jump);return()=>window.removeEventListener('keydown',jump);},[]);
 return where;
}
function useRuns(){
 const [runs,Runs]=useState<Run[]>([]),[offline,Offline]=useState(false),[loaded,Loaded]=useState(false);
 useEffect(()=>{
  let stopped=false,last='',etag='',data:Run[]=[];
  const show=(raw:string)=>{if(raw===last&&!data.some(v=>v.status==='running'))return;last=raw;Runs(data.map(v=>({...v,status:v.status==='running'&&Date.now()-v.started>150000?'unconfirmed':v.status})));};
  const refresh=async()=>{
   try{
    const r=await fetch(apiUrl('/runs'),{headers:etag?{'If-None-Match':etag}:{}});let raw=last;
    if(r.status!==304){if(!r.ok)throw new Error();raw=await r.text();data=JSON.parse(raw);etag=r.headers.get('ETag')??'';}
    if(!stopped){show(raw);Loaded(true);Offline(false);}
   }catch{if(!stopped)Offline(true);}
  };
  const stop=follow('/runs',2000,refresh);return()=>{stopped=true;stop();};
 },[]);
 return {runs,offline,loaded};
}
/** The checks start helper programs, so they run often only while their own page is open. */
function useRuntime(place:Place,tab:string){
 const wanted=place==='activity'||place==='agents'&&tab==='tools',every=place==='activity'&&tab!=='health'?300000:30000;
 const [runtime,SetRuntime]=useState<Runtime|null>(null),[error,SetError]=useState(''),[checking,Checking]=useState(false);
 const check=useCallback(async()=>{Checking(true);try{const r=await fetch(apiUrl('/runtime'));if(!r.ok)throw new Error();SetRuntime(await r.json());SetError('');}catch{SetError('The checks are not answering. Recorded calls still show.');}finally{Checking(false);}},[]);
 useEffect(()=>wanted?follow('/runtime',every,check):undefined,[check,wanted,every]);
 return {runtime,error,checking,check};
}
const standardAccent='#0088ff',systemDark=matchMedia('(prefers-color-scheme: dark)');
const storedTheme=()=>(new URLSearchParams(location.search).get('theme')??safe(()=>localStorage.getItem('l1.theme'),null)??'auto') as Theme;
/** Without a choice the screens follow the system, also while they are open. The Mac window gets the same choice. */
function useTheme(){
 const [theme,Set]=useState(storedTheme);
 useEffect(()=>{
  const show=()=>document.documentElement.classList.toggle('dark',theme==='auto'?systemDark.matches:theme==='dark');
  show();if(onMac)host()?.postMessage({type:'theme',value:theme});
  systemDark.addEventListener('change',show);return()=>systemDark.removeEventListener('change',show);
 },[theme]);
 return {theme,setTheme:(t:Theme)=>{Set(t);safe(()=>t==='auto'?localStorage.removeItem('l1.theme'):localStorage.setItem('l1.theme',t),undefined);}};
}
function useLook(){
 const [accent,Accent]=useState(safe(()=>localStorage.getItem('nexus.accent')||standardAccent,standardAccent));
 useEffect(()=>{document.documentElement.style.setProperty('--brand',accent);safe(()=>localStorage.setItem('nexus.accent',accent),undefined);},[accent]);
 return {...useTheme(),accent,setAccent:Accent};
}
function Rail({place,badges}:{place:Place;badges:Partial<Record<Place,{text:string;label:string}>>}){
 return <nav aria-label="Nexus" className="nx-rail">{places.map((p,i)=>{const Icon=icons[p.id],badge=badges[p.id];return <a key={p.id} href={'#/'+p.id} onPointerEnter={()=>warm(p.id)} onFocus={()=>warm(p.id)} aria-current={place===p.id?'page':undefined} aria-label={badge?p.label+', '+badge.label:undefined} title={(badge?badge.label+' ':'')+`${onMac?'⌘':'Ctrl+'}${i+1}`}><span className="nx-rail-icon"><Icon aria-hidden/>{badge&&<b aria-hidden>{badge.text}</b>}</span>{p.label}</a>;})}</nav>;
}
function Offline(){
 return <div role="alert" className="nx-notice nx-notice-bad"><span>Nexus is not answering. It is being started again; Settings still work.</span><Button size="sm" variant="outline" onClick={()=>(window as {chrome?:{webview?:{postMessage:(m:unknown)=>void}}}).chrome?.webview?.postMessage({type:'service.start',id:Date.now()})}>Start now</Button></div>;
}
function App(){
 const {place,tab,arg}=useWhere(),{runs,offline,loaded}=useRuns(),look=useLook();
 const {runtime,error,checking,check}=useRuntime(place,tab);
 const [unread,Unread]=useState(0),[version,Version]=useState<{version:string;latest:string|null;newer:boolean}|null>(null);
 // An update restarts Nexus, so look at the version again as soon as it answers.
 usePoll('/version',600000,Version,undefined,offline);
 useNewScreens(version?.version);
 usePoll('/api/mail?summary',5000,({threads})=>Unread(threads.reduce((n:number,t:{unread:number})=>n+t.unread,0)));
 const current=places.find(p=>p.id===place)!;
 const attention=runtime?.checks.filter(c=>c.state==='attention'||c.state==='error').length??0;
 const badges={...(unread?{messages:{text:unread>99?'99+':String(unread),label:unread+' unread'}}:{}),...(version?.newer?{settings:{text:'1',label:'Version '+version.latest+' is available'}}:{})};
 const marks={health:attention>0&&<b title={attention+' need attention'}>{attention}</b>,updates:version?.newer&&<b title={'Version '+version.latest}>1</b>};
 return <div className="nx-app"><Rail place={place} badges={badges}/>
  <main><PageFrame title={current.label} tabs={current.tabs} tab={tab} href={t=>`#/${place}/${t}`} marks={marks} fill={place==='messages'||place==='work'&&tab==='tasks'&&arg!=='new'}>
   {offline&&<Offline/>}
   {place==='activity'&&(tab==='now'?<HomeView runs={runs} runtime={runtime} newer={version?.newer?version.latest:null} loading={!loaded}/>:<CommandCentre tab={tab} query={arg} runs={runs} runtime={runtime} runtimeError={error} checking={checking} refresh={check} loading={!loaded}/>)}
   {place==='messages'&&<InboxView peer={arg} runs={runs} open={name=>{location.hash='/messages/'+encodeURIComponent(name);}}/>}
   {place==='work'&&<WorkView tab={tab} arg={arg} runs={runs}/>}
   {place==='agents'&&<AgentsView tab={tab} runs={runs} runtime={runtime}/>}
   {place==='settings'&&<SettingsView tab={tab} {...look}/>}
  </PageFrame></main>
 </div>;
}
createRoot(document.getElementById('app')!).render(<App/>);
