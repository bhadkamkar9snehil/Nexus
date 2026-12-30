// What change_files keeps of every change: the earlier files, a diff and how far it got. This is what undo, show and the repair after a crash read.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {constants,access,mkdir,readFile,readdir,rm,rmdir,stat,unlink,writeFile} from 'node:fs/promises';
import {userInfo} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as pause} from 'node:timers/promises';
import {saveJSON,serialize} from '../coordination-lock.mjs';
import {accountFolder} from '../data-folder.mjs';
import {difference} from './change-text.js';
import {decodeText,missing,publishBytes,readBounded,rewrite,sha256} from './file-io.js';

export const changesFolder=()=>process.env.NEXUS_CHANGES_DIR||join(accountFolder(),'changes');

/** before and after are the digests of the file; null means that it does not exist then. */
export type Saved={path:string;backup:string|null;before:string|null;after:string|null;added?:number;removed?:number};
export type State='writing'|'checking'|'done'|'put_back'|'undone'|'check_unknown';
export type Manifest={id:string;at:string;state:State;pid:number;client:string;files:Saved[];folders:string[];bytes:number;ended?:string;reason?:string};
export type Item={path:string;before:Buffer|null;after:Buffer|null};
export const MAX_FILE=16*1024*1024;
const DAY=86_400_000,KEEP_DAYS=30,KEEP_BYTES=1024**3,CHANGE=/^[0-9a-f-]{36}$/,UNFINISHED='unfinished-';

export const read=(path:string)=>readBounded(path,MAX_FILE,'File exceeds 16 MiB').catch(error=>{if(missing(error))return null;throw error;});
const digest=(bytes:Buffer|null)=>bytes?sha256(bytes):null;

/** One change at a time on this computer, also between agents. SQLite frees the lock by itself when a process dies. */
const queue=new Map<string,Promise<unknown>>();
export const exclusively=<T>(store:string,work:()=>Promise<T>):Promise<T>=>serialize(queue,store,async()=>{
  await mkdir(store,{recursive:true});
  const db=new DatabaseSync(join(store,'lock.sqlite'));
  try{
    for(const until=Date.now()+20_000;;){
      try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');break;}
      catch(error){if(!/locked|busy/i.test(String(error))||Date.now()>until)throw new Error('Another change is still being written (file store in use); nothing was changed',{cause:error});await pause(30);}
    }
    return await work();
  }finally{db.close();}
}) as Promise<T>;

/** Replaces, creates or removes a file only while it still holds what was read. */
async function put(path:string,bytes:Buffer|null,now:Buffer|null) {
  if(!now)return bytes?publishBytes(path,bytes):undefined;
  if(bytes)return rewrite(path,bytes,now);
  if(!(await read(path))?.equals(now))throw new Error('File changed since it was read');
  return unlink(path);
}
/** Whether a write stopped halfway: every byte is the earlier or the new one. */
function halfWritten(now:Buffer,before:Buffer,after:Buffer) {
  if(now.length<Math.min(before.length,after.length)||now.length>Math.max(before.length,after.length))return false;
  for(let i=0;i<now.length;i++)if(now[i]!==before[i]&&now[i]!==after[i])return false;
  return true;
}
/** Files that hold keys or passwords. Their text never goes into a diff. */
export const secret=(path:string)=>/(^|[\\/])(?:secrets|credentials|\.ssh|\.aws)[\\/]|(^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.npmrc|\.netrc|\.git-credentials|[^\\/]*credentials?[^\\/]*\.(?:json|xml|txt|ini|ya?ml)|id_(?:rsa|ed25519|ecdsa))$|\.(?:pem|p12|pfx|key|ppk|kdbx)$/i.test(path);
const closed=new Set<string>();
/** Earlier files can hold secrets that only their own folder protected, so on Windows only the owner, the system and administrators may read them. */
async function keepPrivate(store:string) {
  if(closed.has(store)||process.platform!=='win32')return;
  if(!await stat(join(store,'private')).then(()=>true,()=>false)){
    const args=[store,'/inheritance:r','/grant:r',`${userInfo().username}:(OI)(CI)F`,'*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F'];
    await new Promise<void>((resolve,reject)=>execFile('icacls.exe',args,{windowsHide:true,timeout:20_000},error=>error?reject(new Error('The folder for earlier files could not be made private; nothing was changed',{cause:error})):resolve()));
    await writeFile(join(store,'private'),'');
  }
  closed.add(store);
}
export const writable=(path:string)=>access(path,constants.W_OK).then(()=>true,()=>false);

export const load=async(store:string,id:string):Promise<Manifest>=>JSON.parse(await readFile(join(store,id,'change.json'),'utf8'));
export const save=(store:string,change:Manifest)=>saveJSON(join(store,change.id,'change.json'),change);
const working=new Set<string>(); // Changes this process has not ended yet.
/** Ends a change: from now on nobody has to repair it. */
export async function finish(store:string,change:Manifest,state:State,reason?:string) {
  Object.assign(change,{state,ended:new Date().toISOString(),...(reason?{reason}:{})});
  await save(store,change);
  await rm(join(store,UNFINISHED+change.id),{force:true});
  // Undo needs the written text when the file changed again later.
  if(state==='put_back'||state==='undone')await Promise.all(change.files.map((_,index)=>rm(join(store,change.id,`${index}.new`),{force:true})));
  working.delete(change.id);
}
async function newFolders(items:Item[]) {
  const found=new Set<string>();
  for(const {path,before} of items)if(!before)for(let folder=dirname(path);!found.has(folder)&&dirname(folder)!==folder&&await stat(folder).then(()=>false,missing);folder=dirname(folder))found.add(folder);
  return [...found].sort((a,b)=>b.length-a.length);
}
/** Keeps the earlier files before the first one is touched. The marker stays until the change has ended. */
export async function begin(store:string,id:string,client:string,items:Item[],shown:{added:number;removed:number;diff:string}[]) {
  const folder=join(store,id),files:Saved[]=[];
  await keepPrivate(store);
  await mkdir(folder,{recursive:true});
  for(const [index,item] of items.entries()){
    const backup=item.before?`${index}.bak`:null;
    if(backup)await writeFile(join(folder,backup),item.before!,{mode:0o600,flush:true});
    if(item.before&&item.after)await writeFile(join(folder,`${index}.new`),item.after,{mode:0o600,flush:true});
    files.push({path:item.path,backup,before:digest(item.before),after:digest(item.after),added:shown[index]!.added,removed:shown[index]!.removed});
  }
  await writeFile(join(folder,'change.diff'),shown.map(one=>one.diff).join(''),{mode:0o600});
  const bytes=items.reduce((sum,item)=>sum+(item.before?item.before.length+(item.after?.length??0):0),0);
  const change:Manifest={id,at:new Date().toISOString(),state:'writing',pid:process.pid,client,files,folders:await newFolders(items),bytes};
  working.add(id);
  await save(store,change);
  await writeFile(join(store,UNFINISHED+id),'');
  return change;
}
/** Puts back what was there before. A file somebody changed since is left alone and named. */
export async function restore(store:string,change:Manifest) {
  const restored:string[]=[],kept:{path:string;reason:string}[]=[];
  for(const [index,file] of [...change.files.entries()].reverse()){
    try{
      const now=await read(file.path),is=digest(now);
      if(is===file.before)continue;
      const before=file.backup?await readFile(join(store,change.id,file.backup)):null;
      if(is!==file.after){
        const after=change.state==='writing'&&now&&before?await readFile(join(store,change.id,`${index}.new`)).catch(()=>null):null;
        if(!after||!halfWritten(now!,before!,after))throw new Error(now?'changed since':'no longer there');
      }
      await put(file.path,before,now);
      restored.push(file.path);
    }catch(error){kept.push({path:file.path,reason:(error as Error).message});}
  }
  for(const folder of change.folders)await rmdir(folder).catch(()=>{}); // Only the empty ones go.
  return {restored,kept};
}
const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code==='EPERM';}};
/** Finishes what a process that died left behind. Half-written changes are put back; one that only lacked its check stays as written. */
export async function repair(store:string) {
  const repaired:object[]=[];
  for(const name of (await readdir(store)).filter(name=>name.startsWith(UNFINISHED))){
    const id=name.slice(UNFINISHED.length),change=await load(store,id).catch(()=>undefined);
    if(!change){await rm(join(store,name),{force:true});continue;}
    if(change.pid===process.pid?working.has(id):alive(change.pid)&&Date.now()-Date.parse(change.at)<10*60_000)continue;
    if(change.state==='checking'){
      await finish(store,change,'check_unknown','Nexus stopped during the check');
      repaired.push({change_id:id,at:change.at,result:'written, but its check did not end',files:change.files.map(file=>file.path)});
    }else if(change.state==='writing'){
      const {restored,kept}=await restore(store,change);
      await finish(store,change,'put_back','Nexus stopped while writing');
      repaired.push({change_id:id,at:change.at,result:'was half written and is put back',restored,...(kept.length?{not_restored:kept}:{})});
    }else await rm(join(store,name),{force:true});
  }
  return repaired;
}
/** Keeps the earlier files and writes the new ones. When one cannot be written, those before it are put back. */
export async function writeAll(store:string,client:string,items:Item[],shown:{added:number;removed:number;diff:string}[]) {
  const change=await begin(store,randomUUID(),client,items,shown);
  try{for(const item of items)await put(item.path,item.after,item.before);return {change};}
  catch(error){return {change,failed:await putBack('Writing failed: '+(error as Error).message,store,change)};}
}
export async function putBack(reason:string,store:string,change:Manifest) {
  const {kept}=await restore(store,change);
  await finish(store,change,'put_back',reason);
  return {status:'error',error:reason+(kept.length?`. Some files could not be put back; their earlier versions are in ${join(store,change.id)}`:'. All files are as they were before; nothing changed'),change_id:change.id,...(kept.length?{not_restored:kept}:{}),decisions:0};
}
/** For the tools that work out their own result: one change that can be undone, or an error with every file as it was. Returns the change_id. */
export const writeItems=(items:Item[],client='agent',store=changesFolder())=>exclusively(store,async()=>{
  await repair(store);
  const shown=items.map(item=>{
    const text=(bytes:Buffer|null)=>{try{return bytes&&decodeText(bytes).text;}catch{return '(binary)';}};
    return difference(item.path,text(item.before),text(item.after),secret(item.path));
  });
  const {change,failed}=await writeAll(store,client,items,shown);
  if(failed)throw new Error(failed.error);
  await finish(store,change,'done');
  await prune(store).catch(()=>{});
  return change.id;
});
/** Every kept change, newest first. */
export async function recent(store:string) {
  const names=await readdir(store).catch(error=>{if(missing(error))return [];throw error;});
  const all=await Promise.all(names.filter(name=>CHANGE.test(name)).map(id=>load(store,id).catch(()=>undefined)));
  return all.filter(change=>!!change?.id).sort((a,b)=>b!.at.localeCompare(a!.at)) as Manifest[];
}
let pruned=0;
/** Once a day: earlier files older than 30 days go, and the oldest ones once all together pass 1 GiB. */
export async function prune(store:string,now=Date.now(),force=false) {
  if(!force&&now-pruned<DAY)return;
  pruned=now;
  let held=0;
  for(const change of await recent(store)){
    held+=change.bytes;
    if(change.state!=='writing'&&change.state!=='checking'&&(now-Date.parse(change.at)>KEEP_DAYS*DAY||held>KEEP_BYTES))await rm(join(store,change.id),{recursive:true,force:true});
  }
}
