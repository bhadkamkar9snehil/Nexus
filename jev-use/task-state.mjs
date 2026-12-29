import {saveJSON} from '../coordination-lock.mjs';
import {readFile,readdir,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {userInfo,hostname} from 'node:os';
import {accountFolder} from '../data-folder.mjs';
export const taskBase=()=>process.env.NEXUS_TERMINAL_DIR??join(accountFolder(),'terminal-sessions');
/** One line per finished managed run. Workers append to it; list_runs reads it. */
export const ledgerPath=()=>join(taskBase(),'runs-ledger.jsonl');
export const principal=()=>userInfo().username.toLowerCase();
export const HEARTBEAT_STALE_MS=10000;
export const liveSession=s=>['starting','running'].includes(s.status);
const sessionHeartbeat=async(dir,started)=>stat(join(dir,'heartbeat')).then(s=>s.mtimeMs,()=>started);
export const staleSession=async(dir,started)=>Date.now()-await sessionHeartbeat(dir,started)>HEARTBEAT_STALE_MS;
export const readSessionState=async dir=>JSON.parse(await readFile(join(dir,'state.json'),'utf8'));
// Preserve the worker's output and mark a stale heartbeat as an unconfirmed loss, not a confirmed kill.
export async function reconcileSession(dir){
 const state=await readSessionState(dir);
 if(!liveSession(state)||!await staleSession(dir,state.started_at))return state;
 const lost={...state,status:'error',ended_at:Date.now(),error:'Worker stopped unexpectedly; output written so far is kept. The command process may still be running: check list_processes.'};
 await saveJSON(join(dir,'state.json'),lost,0).catch(()=>{});
 return lost;
}
// The second file wakes the worker, which sleeps until something arrives in its inbox.
export const stopSession=async dir=>{await writeFile(join(dir,'stop'),'',{flag:'w'});await writeFile(join(dir,'inbox','wake'),'').catch(()=>{});};
export const validTaskId=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export async function taskMeta(id){
 if(!validTaskId(id))throw Error('Task not found');
 const m=JSON.parse(await readFile(join(taskBase(),id,'task.json'),'utf8'));
 if(m.version!==1||m.owner!==principal()||m.taskId!==id)throw Error('Task not found');
 return m;
}
export function taskStatus(state,stale=false){
 if(stale)return 'unconfirmed';
 if(state==='terminated')return 'cancelled';
 if(state==='exited')return 'completed';
 if(state==='error')return 'error';
 return 'working';
}
export async function listTaskViews(){
 let entries;
 try{entries=await readdir(taskBase(),{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
 const rows=await Promise.all(entries.filter(x=>x.isDirectory()&&validTaskId(x.name)).slice(0,164).map(async x=>{
  try{
   const m=await taskMeta(x.name),dir=join(taskBase(),x.name);
   const s=await readSessionState(dir).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
   const live=!s||liveSession(s);
   const state=taskStatus(s?.status,live&&await staleSession(dir,s?.started_at??m.createdAt));
   const cancelPending=live&&await stat(join(dir,'stop')).then(()=>true,()=>false);
   return {taskId:m.taskId,owner:m.owner,client:m.client,device:hostname(),type:typeof m.title==='string'?m.title:'Terminal command',traceId:m.traceId,createdAt:m.createdAt,updatedAt:s?.ended_at??s?.started_at??m.createdAt,state,exitCode:s?.exit_code??null,pid:s?.pid??null,cancelPending,outputLimited:s?.output_limited??false};
  }catch{return null;}
 }));
 return rows.filter(Boolean).sort((a,b)=>b.createdAt-a.createdAt);
}

export async function requestTaskStop(id){
 const m=await taskMeta(id),dir=join(taskBase(),id);
 const s=await readSessionState(dir).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
 if(s&&!liveSession(s))return;
 if(!s&&Date.now()-m.createdAt>HEARTBEAT_STALE_MS)throw Error('Task launch unconfirmed');
 await stopSession(dir);
}
