// Pages read when Nexus says something changed. Without that word they ask at their own pace, and a hidden window asks nothing.
import {apiUrl} from './data';

const SETTLE=150,CHECK=30_000;
// No change in the data folder announces these.
const live=/^\/(tasks|sessions|runtime|webhook-events|api\/fleet\/capacity)\b/,fromCalls=/^\/(runs|api\/review)\b/;
type Reader={calls:boolean;due:()=>void};
const readers=new Set<Reader>();
let source:EventSource|undefined,told=false;

const hear=(calls:boolean)=>{for(const reader of [...readers])if(!calls||reader.calls)reader.due();};
function listen(){
 if(document.hidden||!readers.size){source?.close();source=undefined;told=false;return;}
 if(source)return;
 const own=source=new EventSource(apiUrl('/changes'));
 own.onopen=()=>{told=true;hear(false);};
 own.onerror=()=>{if(told){told=false;hear(false);}}; // the browser connects again by itself
 own.onmessage=e=>hear(e.data==='calls');
}
if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{listen();if(!document.hidden)hear(false);});

/** Reads now, after every change and at least every half minute, but never more often than every `ms`, except when `read` itself asks to look again sooner. */
export function follow(path:string,ms:number,read:()=>Promise<number|void>){
 let stopped=false,busy=false,waiting=false,last=0,timer:ReturnType<typeof setTimeout>|undefined;
 const plan=(wait:number,change=false)=>{clearTimeout(timer);waiting=change;timer=setTimeout(()=>void go(),wait);};
 const soonest=()=>Math.max(SETTLE,last+ms-Date.now());
 async function go(){
  if(document.hidden){waiting=false;return;}
  busy=true;waiting=false;last=Date.now();
  let sooner:number|void=undefined;
  try{sooner=await read();}finally{
   busy=false;
   if(!stopped)waiting?plan(soonest(),true):plan(sooner??(told&&!live.test(path)?Math.max(ms,CHECK):ms));
  }
 }
 const reader={calls:fromCalls.test(path),due:()=>{if(waiting)return;if(busy){waiting=true;return;}plan(soonest(),true);}};
 readers.add(reader);listen();void go();
 return()=>{stopped=true;clearTimeout(timer);readers.delete(reader);listen();};
}
