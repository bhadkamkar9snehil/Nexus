import {follow} from './changes';
import {useEffect,useCallback,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {PageFrame} from './layout';
import {SettingsView,type Theme} from './settings';
import {host} from './host';
import {InboxView} from './inbox';
import {ToolsView} from './views';
import {CommandCentre} from './command-centre';
import {HomeView} from './home';
import {DevicesView} from './devices';
import {Segmented} from './pickers';
import {api,lastAnswer,usePoll} from './mail';
import {Button} from './upstream/button';
import {Run,Runtime,apiUrl} from './data';
import {locate,places,type Place} from './routes';
const safe=<T,>(fn:()=>T,fallback:T):T=>{try{return fn();}catch{return fallback;}};
// What each place reads first. Pointing at it fetches that, so the page is filled when the click arrives.
const firstReads:Partial<Record<Place,string[]>>={messages:['/api/mail?summary','/api/peers?view=inbox'],tools:['/tools'],settings:['/api/mail/settings','/api/apps']};
const warm=(id:Place)=>{for(const path of firstReads[id]??[])if(!lastAnswer(path))void api(path).catch(()=>{});};
// macOS keeps Ctrl+1..6 for switching desktops.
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
 // Cmd or Ctrl with 1 to 6 opens the tabs in order.
 useEffect(()=>{const jump=(e:KeyboardEvent)=>{if(!(onMac?e.metaKey&&!e.ctrlKey:e.ctrlKey&&!e.metaKey)||e.altKey||e.shiftKey)return;const place=/^[1-6]$/.test(e.key)&&places[Number(e.key)-1];if(place){e.preventDefault();location.hash='/'+place.id;}};window.addEventListener('keydown',jump);return()=>window.removeEventListener('keydown',jump);},[]);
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
function useRuntime(place:Place){
 const wanted=place==='home'||place==='settings',every=place==='home'?300000:30000;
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
function Offline(){
 return <div role="alert" className="nx-notice nx-notice-bad"><span>Nexus is not answering. It is being started again; Settings still work.</span><Button size="sm" variant="outline" onClick={()=>(window as {chrome?:{webview?:{postMessage:(m:unknown)=>void}}}).chrome?.webview?.postMessage({type:'service.start',id:Date.now()})}>Start now</Button></div>;
}
function App(){
 const {place,view,arg}=useWhere(),{runs,offline,loaded}=useRuns(),look=useLook();
 const {runtime,error,checking,check}=useRuntime(place);
 const [unread,Unread]=useState(0),[version,Version]=useState<{version:string;latest:string|null;newer:boolean}|null>(null);
 // An update restarts Nexus, so look at the version again as soon as it answers.
 usePoll('/version',600000,Version,undefined,offline);
 useNewScreens(version?.version);
 usePoll('/api/mail?summary',5000,({threads})=>Unread(threads.reduce((n:number,t:{unread:number})=>n+t.unread,0)));
 const current=places.find(p=>p.id===place)!,go=(v:string)=>{location.hash='/'+place+'/'+v;};
 const badges:Partial<Record<Place,{text:string;label:string}>>={...(unread?{messages:{text:unread>99?'99+':String(unread),label:unread+' unread'}}:{}),...(version?.newer?{settings:{text:'1',label:'Version '+version.latest+' is available'}}:{})};
 const tabs=places.map((p,i)=>({id:p.id,label:p.label,badge:badges[p.id],hint:`${onMac?'\u2318':'Ctrl+'}${i+1}`,warm:()=>warm(p.id)}));
 return <main className="nx-app"><PageFrame tabs={tabs} tab={place} views={current.views.length>0&&<Segmented label={current.label} value={view} options={current.views.map(([value,label])=>({value,label}))} onChange={go}/>} fill={place==='messages'||place==='home'||place==='devices'}>
  {offline&&<Offline/>}
  {place==='home'&&<HomeView runs={runs} runtime={runtime} newer={version?.newer?version.latest:null} loading={!loaded} chosen={arg}/>}
  {place==='devices'&&<DevicesView view={view} runs={runs}/>}
  {place==='messages'&&<InboxView peer={arg} open={name=>{location.hash='/messages/'+encodeURIComponent(name);}}/>}
  {place==='calls'&&<CommandCentre view={view} query={arg} runs={runs} loading={!loaded}/>}
  {place==='tools'&&<ToolsView runs={runs}/>}
  {place==='settings'&&<SettingsView part={arg} runtime={runtime} runtimeError={error} checking={checking} check={check} {...look}/>}
 </PageFrame></main>;
}
createRoot(document.getElementById('app')!).render(<App/>);
