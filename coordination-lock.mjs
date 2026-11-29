import {randomUUID} from 'node:crypto';
import {mkdir,open,rename,rm,link} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {dirname} from 'node:path';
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
