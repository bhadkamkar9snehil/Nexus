import {randomUUID} from 'node:crypto';
import {mkdir,open,rename,rm,link} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {dirname,join} from 'node:path';
import {mkdirSync,statSync,watch} from 'node:fs';
import {databaseVersion,signalOf} from './database.mjs';
// Serialize operations for one key; unrelated keys and domain queues remain independent.
// A failed operation must not prevent the next queued operation from running.
export function serialize(queue, key, operation) {
  const next = (queue.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  queue.set(key, next);
  return next.finally(() => {
    if (queue.get(key) === next) queue.delete(key);
  });
}

// Fixed cadence, one in-flight tick per service; stopping prevents future ticks.
export function periodic(run,ms,onError,firstMs=0){
 let busy=false;
 const tick=async()=>{if(busy)return;busy=true;try{await run()}catch(e){onError(e)}finally{busy=false}};
 const timer=setInterval(tick,ms);timer.unref();
 const first=firstMs===0?(void tick(),null):firstMs===ms?null:setTimeout(tick,firstMs);first?.unref();
 return()=>{clearInterval(timer);if(first)clearTimeout(first)};
}

// One watcher per folder, shared by all services of this process.
const watched=new Map();
const DATABASE=/^(.+\.sqlite)(-wal|-shm|-journal)?$/,SIGNAL=/^(.+)\.changed$/,NOISE=/\.tmp$|\.log$|^coordination-storage\.jsonl$|^runs(\.|$)/;
// SQLite touches its files also without a change. Its own version tells, or without an open connection the content of the files.
function contentOf(path){
 const version=databaseVersion(path);if(version)return version;
 const one=p=>{try{const s=statSync(p);return s.size?s.mtimeMs+':'+s.size:''}catch{return ''}};
 return one(path)+'|'+one(path+'-wal')+'|'+one(signalOf(path));
}
/** Calls `changed` after another process or this one wrote something in the folder. Undefined when the folder cannot be watched. */
export function watchFolder(folder,changed){
 let entry=watched.get(folder);
 if(!entry){
  const seen=new Map(),listeners=new Set(),touched=new Set();let timer,watcher,other=false;
  // A burst of events costs one look at the files.
  const fire=()=>{
   timer=undefined;let news=other;other=false;
   for(const database of touched){const now=contentOf(join(folder,database));if(seen.get(database)!==now){seen.set(database,now);news=true}}
   touched.clear();
   if(news)for(const listener of listeners)listener();
  };
  try{
   mkdirSync(folder,{recursive:true});
   watcher=watch(folder,{persistent:false},(_,name)=>{
    const signal=SIGNAL.exec(name??'')?.[1],database=signal?signal+'.sqlite':DATABASE.exec(name??'')?.[1];
    if(name&&NOISE.test(name))return;
    if(database)touched.add(database);else other=true;
    timer??=setTimeout(fire,20);
   });
  }catch{return undefined}
  watcher.on('error',()=>{watched.delete(folder);watcher.close();other=true;fire()});
  watched.set(folder,entry={watcher,listeners});
 }
 entry.listeners.add(changed);
 return()=>{entry.listeners.delete(changed);if(!entry.listeners.size&&watched.get(folder)===entry){watched.delete(folder);entry.watcher.close()}};
}
const IDLE_MS=30_000,STORM_RUNS=5,STORM_MS=5000;
/** Runs at once when something in one of the folders changes, and then sleeps. While `run` still has work it returns true to run again
 * after `ms`, or the milliseconds until its next work is due. Otherwise it runs at each half minute of the clock, together with the
 * other services, so the computer wakes once for all of them.
 * A change is served at once. Only when changes keep coming are there at most five runs in five seconds. */
export function whenChanged(run,{folders,ms,onError,firstMs=0}){
 let timer,busy=false,again=false,stopped=false,woken=false;
 const next=delay=>{clearTimeout(timer);timer=setTimeout(tick,delay);timer.unref()};
 const served=[]; // when the last few changes were served
 const soon=()=>{woken=true;next(served.length<STORM_RUNS?0:Math.max(0,served[0]+STORM_MS-Date.now()))};
 async function tick(){
  if(busy){again=true;return}
  busy=true;let due;
  if(woken){woken=false;served.push(Date.now());if(served.length>STORM_RUNS)served.shift()}
  try{due=await run()}catch(e){onError(e)}finally{busy=false}
  if(stopped)return;
  if(again){again=false;return soon()}
  const idle=IDLE_MS-Date.now()%IDLE_MS+20;
  next(due===true||!stops.every(Boolean)?ms:typeof due==='number'?Math.min(idle,Math.max(ms,due)):idle);
 }
 const stops=folders.map(folder=>watchFolder(folder,()=>void (busy?again=true:soon())));
 next(firstMs);
 return()=>{stopped=true;clearTimeout(timer);for(const stop of stops)stop?.()};
}

// Publish a complete JSON record without deleting the previous record. Exclusive publication never overwrites.
export async function saveJSON(path,value,indent=2,exclusive=false){
 const tmp=path+'.'+randomUUID()+'.tmp';await mkdir(dirname(path),{recursive:true});
 const file=await open(tmp,'wx',0o600);
 try{
  try{await file.writeFile(JSON.stringify(value,null,indent))}finally{await file.close()}
  if(exclusive){await link(tmp,path);return}
  for(let attempt=0;;attempt++){
   try{await rename(tmp,path);return}catch(e){
    if(attempt>=9||!['EPERM','EACCES','EBUSY','EEXIST'].includes(e.code))throw e;
    await sleep(Math.min(250,20*2**attempt));
   }
  }
 }finally{await rm(tmp,{force:true}).catch(()=>{})}
}
