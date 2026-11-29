// Execution-side protection for managed Full fleet runs. No automatic merge, push, removal, or stale-lock expiry.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, realpath, stat } from 'node:fs/promises';
import { join, sep, resolve } from 'node:path';

const exec=promisify(execFile);
const folder=root=>process.env.NEXUS_PEERS_DIR||join(root,'secrets');
const file=root=>join(folder(root),'fleet-workspaces.json');
const locks=new Map(), live=new Set();
const occupied=new Set(['preparing','active','attention']);
const canonical=p=>process.platform==='win32'?p.toLowerCase():p;
export function workspaceOverlap(a,b){
  a=canonical(resolve(a));b=canonical(resolve(b));
  return a===b||a.startsWith(b.endsWith(sep)?b:b+sep)||b.startsWith(a.endsWith(sep)?a:a+sep);
}
async function git(cwd,args,timeout=30000){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
  for(const key of Object.keys(env))if(/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_COUNT|CONFIG_KEY_|CONFIG_VALUE_)/i.test(key))delete env[key];
  const r=await exec('git',['-C',cwd,...args],{env,windowsHide:true,timeout,maxBuffer:2*1024*1024,encoding:'utf8'});
  return r.stdout.trim();
}
async function read(root){
  try{const x=JSON.parse(await readFile(file(root),'utf8'));if(x.schema!==1||!Array.isArray(x.entries))throw new Error('Invalid workspace ledger');return x;}
  catch(e){if(e.code==='ENOENT')return {schema:1,entries:[]};throw e;}
}
async function save(root,l){
  const f=file(root),tmp=f+'.'+randomUUID()+'.tmp';await mkdir(folder(root),{recursive:true});
  try{await writeFile(tmp,JSON.stringify(l,null,2),{mode:0o600});await rename(tmp,f);}finally{await rm(tmp,{force:true}).catch(()=>{});}
}
function locked(root,fn){const k=file(root),prev=locks.get(k)??Promise.resolve();const p=prev.catch(()=>{}).then(fn);locks.set(k,p);return p.finally(()=>{if(locks.get(k)===p)locks.delete(k);});}
const liveKey=(root,id)=>file(root)+'|'+id;
function view(root,x){return {...x,state:['active','preparing'].includes(x.state)&&!live.has(liveKey(root,x.id))?'attention':x.state};}
export async function listWorkspaces(root){return (await read(root)).entries.slice().reverse().map(x=>view(root,x));}
function conflicts(x,base,mode){
  if(!occupied.has(x.state))return false;
  if(workspaceOverlap(x.workspace,base))return true;
  // A shared checkout must not change while an isolated checkout is being created.
  if(x.state==='preparing'&&workspaceOverlap(x.base,base))return true;
  // An uncertain worktree creation must be reconciled before using its base checkout.
  if(x.state==='attention'&&x.mode==='worktree'&&!x.baseCommit&&workspaceOverlap(x.base,base))return true;
  return false;
}
export async function acquireWorkspace(root,{workspace,workspaceMode='exclusive',id:agent},jobId){
  if(!workspace)throw new Error('Full execution requires an explicit workspace');
  if(!['exclusive','worktree'].includes(workspaceMode))throw new Error('Invalid workspace mode');
  const base=await realpath(workspace);if(!(await stat(base)).isDirectory())throw new Error('Workspace is not a directory');
  const id=randomUUID(),key=liveKey(root,id),createdAt=Date.now();
  let row=await locked(root,async()=>{
    const l=await read(root);if(l.entries.length>=250)throw new Error('Workspace ledger capacity reached');
    if(l.entries.some(x=>conflicts(x,base,workspaceMode)))throw new Error('Workspace reserved or awaiting local reconciliation');
    let cwd=base,branch=null;
    if(workspaceMode==='worktree'){
      const parent=join(folder(root),'fleet-worktrees');await mkdir(parent,{recursive:true});
      const canonicalParent=await realpath(parent);
      if(workspaceOverlap(base,canonicalParent))throw new Error('Managed worktree directory overlaps the source checkout');
      cwd=join(canonicalParent,id);branch='nexus/fleet/'+id;
    }
    const r={id,agent,jobId:jobId??null,mode:workspaceMode,base,workspace:cwd,branch,baseCommit:null,state:workspaceMode==='worktree'?'preparing':'active',createdAt,updatedAt:createdAt};
    live.add(key);l.entries.push(r);
    try{await save(root,l);}catch(e){live.delete(key);throw e;}return r;
  });
  if(workspaceMode==='worktree'){
    try{
      const top=await realpath(await git(base,['rev-parse','--show-toplevel']));
      if(canonical(top)!==canonical(base))throw new Error('Worktree mode requires exact repository root');
      if(await git(base,['status','--porcelain','--untracked-files=normal']))throw new Error('Source checkout is dirty; commit or use a clean checkout first');
      const commit=await git(base,['rev-parse','--verify','HEAD']);
      if(!/^[a-f0-9]{40,64}$/.test(commit))throw new Error('Cannot verify source commit');
      await git(base,['worktree','add','-b',row.branch,'--',row.workspace,commit]);
      const actual=await realpath(await git(row.workspace,['rev-parse','--show-toplevel']));
      if(canonical(actual)!==canonical(await realpath(row.workspace))||await git(actual,['rev-parse','HEAD'])!==commit||await git(actual,['branch','--show-current'])!==row.branch)throw new Error('Created worktree identity mismatch');
      row=await locked(root,async()=>{const l=await read(root);const r=l.entries.find(x=>x.id===id);Object.assign(r,{workspace:actual,baseCommit:commit,state:'active',updatedAt:Date.now()});await save(root,l);return r;});
    }catch(e){
      await finishWorkspace(root,id,{uncertain:true,note:'Worktree preparation failed; inspect local Git state before reconciliation'}).catch(()=>{});
      throw new Error('Worktree preparation failed; inspect Workspace records');
    }
  }
  return row;
}
export async function workspaceEvidence(lease){
  if(!lease||typeof lease.id!=='string')return null;
  try{
    const head=await git(lease.workspace,['rev-parse','--verify','HEAD'],3000);
    if(!/^[a-f0-9]{40}$/.test(head))return {recordId:lease.id,head:null,dirty:true,branch:null};
    const branch=(await git(lease.workspace,['branch','--show-current'],3000)).slice(0,200)||null;
    const dirty=Boolean(await git(lease.workspace,['status','--porcelain','--untracked-files=normal'],3000));
    return {recordId:lease.id,head,dirty,branch};
  }catch{return {recordId:lease.id,head:null,dirty:true,branch:null};}
}
export async function finishWorkspace(root,id,{uncertain=false,note='Execution ended'}={}){
  const key=liveKey(root,id);
  try{return await locked(root,async()=>{
    const l=await read(root),r=l.entries.find(x=>x.id===id);if(!r)throw new Error('Workspace record not found');
    if(!['active','preparing'].includes(r.state))return view(root,r);
    r.state=uncertain?'attention':r.mode==='worktree'?'retained':'released';r.note=String(note).slice(0,400);r.updatedAt=Date.now();await save(root,l);return r;
  });}finally{live.delete(key);}
}
export async function reconcileWorkspace(root,id,{confirm,evidence}={}){
  if(confirm!==true||typeof evidence!=='string'||!evidence.trim()||evidence.length>2000)throw new Error('Explicit reconciliation evidence required');
  return locked(root,async()=>{
    const l=await read(root),r=l.entries.find(x=>x.id===id);if(!r)throw new Error('Workspace record not found');
    if(live.has(liveKey(root,id))||view(root,r).state!=='attention')throw new Error('Only inactive uncertain leases can be reconciled');
    r.state=r.mode==='worktree'?'retained':'released';r.reconciliation=evidence.trim();r.updatedAt=Date.now();await save(root,l);return r;
  });
}
