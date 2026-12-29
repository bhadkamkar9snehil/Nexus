// wait_for: one call that ends when something is ready, instead of a script that sleeps and looks again.
import {watch} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {basename,dirname} from 'node:path';
import {GITLAB_HOSTS} from '../version.mjs';
import {decodeText,missing} from './file-io.js';
import {guardPath} from './read-text-file.js';
import {runSql} from './run-sql.js';
import {listProcesses} from './terminal-sessions.js';

export type WaitOptions={kind:string;target:string;state?:string;text?:string;seen?:string;connection?:string;database?:string;timeout_ms?:number};
/** What was seen: whether the wait is over, and a short description of the last look. */
type Look={met:boolean;last:string;seen?:string;failed?:boolean};
type Kind={states:string[];every:number;prepare?:(o:WaitOptions)=>Promise<WaitOptions>;look:(o:WaitOptions,state:string,signal:AbortSignal)=>Promise<Look>};

const MAX_WAIT=140_000,MAX_TEXT=16*1024*1024;
const reason=(error:unknown)=>{const e=error as NodeJS.ErrnoException&{cause?:NodeJS.ErrnoException};return e.cause?.code??e.code??e.message;};

async function fileLook(o:WaitOptions,state:string):Promise<Look> {
  const info=await stat(o.target).catch(error=>{if(missing(error))return null;throw error;});
  if(!info)return {met:state==='gone',last:'does not exist',seen:'none'};
  const seen=`${info.size}-${info.mtimeMs}`,last=`${info.size} bytes, changed ${info.mtime.toISOString()}`;
  if(state==='changed')return {met:seen!==o.seen,last,seen};
  if(state==='settled')return {met:Date.now()-info.mtimeMs>2000&&o.seen===seen,last,seen};
  if(state!=='contains')return {met:state==='exists',last,seen};
  if(info.size>MAX_TEXT)throw new Error('File exceeds 16 MiB; wait for changed and use search_file_contents');
  const found=decodeText(await readFile(o.target)).text.includes(o.text!);
  return {met:found,last:last+(found?', holds the text':', without the text'),seen};
}
function portLook(o:WaitOptions,state:string,signal:AbortSignal) {
  const found=/^(?:(.+):)?(\d{1,5})$/.exec(o.target),port=Number(found?.[2]);
  if(!found||port<1||port>65535)throw new Error('For a port, target is host:port, for example 127.0.0.1:8080');
  return new Promise<Look>(resolve=>{
    const socket=createConnection({host:(found[1]??'127.0.0.1').replace(/^\[|\]$/g,''),port});
    const end=(last:string)=>{signal.removeEventListener('abort',stop);socket.destroy();resolve({met:(last==='open')===(state==='open'),last});};
    const stop=()=>end('no answer');
    signal.addEventListener('abort',stop,{once:true});
    socket.setTimeout(3000,stop);
    socket.once('connect',()=>end('open'));
    socket.once('error',error=>end(String(reason(error))));
  });
}
async function urlLook(o:WaitOptions,state:string,signal:AbortSignal):Promise<Look> {
  const url=new URL(o.target);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Use an HTTP(S) address without credentials');
  let reply:Response;
  try{reply=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(10_000)])});}
  catch(error){return {met:state==='down',last:'no answer: '+reason(error)};}
  const last='HTTP '+reply.status;
  if(state==='down'){await reply.body?.cancel();return {met:reply.status>=500,last};}
  if(o.text===undefined){await reply.body?.cancel();return {met:reply.ok,last};}
  const found=(await reply.text()).includes(o.text);
  return {met:reply.ok&&found,last:last+(found?', holds the text':', without the text')};
}
async function processLook(o:WaitOptions,state:string):Promise<Look> {
  const pid=/^\d+$/.test(o.target)?Number(o.target):undefined;
  const {processes}=await listProcesses(pid?{pid,limit:5}:{name:o.target,limit:5});
  return {met:processes.length>0===(state==='running'),last:processes.length?'running: '+processes.map(p=>`${p.name} (${p.pid})`).join(', '):'not running'};
}
const OVER=['success','failed','canceled','skipped'];
/** The token goes only to the owner's own GitLab, never to another address given as target. */
async function pipelineLook(o:WaitOptions,_state:string,signal:AbortSignal):Promise<Look> {
  const url=new URL(o.target),found=/^\/(.+?)\/-\/(pipelines|jobs)\/(\d+)\/?$/.exec(url.pathname);
  if(!found||!GITLAB_HOSTS.includes(url.origin))throw new Error('For a pipeline, target is its address on '+GITLAB_HOSTS.join(' or ')+', ending in /-/pipelines/<id> or /-/jobs/<id>');
  const token=process.env.GITLAB_MCP_TOKEN,path=`/api/v4/projects/${encodeURIComponent(decodeURIComponent(found[1]!))}/${found[2]}/${found[3]}`;
  const ask=async(host:string):Promise<{status?:string;refused?:number}>=>{
    const reply=await fetch(host+path,{headers:token?{'PRIVATE-TOKEN':token}:{},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
    if(reply.status<500&&!reply.ok)return {refused:reply.status};
    if(!reply.ok)throw new Error('HTTP '+reply.status);
    return await reply.json() as {status:string};
  };
  let answer:{status?:string;refused?:number};
  try{answer=await Promise.any(GITLAB_HOSTS.map(ask));}catch{return {met:false,last:'GitLab did not answer'};}
  if(answer.refused)throw new Error(`GitLab answered ${answer.refused}: `+(token?'check the address':'GITLAB_MCP_TOKEN is not set on this computer'));
  // "manual" waits for a person to start the next job, so no amount of waiting ends it.
  return {met:[...OVER,'manual'].includes(answer.status!),last:answer.status!,failed:['failed','canceled'].includes(answer.status!)};
}
async function sqlLook(o:WaitOptions,_state:string,_signal:AbortSignal,root:string):Promise<Look> {
  const reply=await runSql({connection:o.connection,database:o.database,sql:o.target,max_rows:1,timeout_s:20},root) as {errors?:{message:string}[];results?:{rows:unknown[]}[]};
  if(reply.errors)throw new Error('SQL Server: '+reply.errors[0]?.message);
  const row=reply.results?.[0]?.rows[0],value=row&&typeof row==='object'?Object.values(row)[0]:undefined;
  const met=o.text===undefined?![undefined,null,0,'',false,'0'].includes(value as null):String(value??'')===o.text;
  return {met,last:row===undefined?'no row':'first value '+String(value).slice(0,500)};
}
const KINDS=(root:string):Record<string,Kind>=>({
  file:{states:['exists','gone','changed','settled','contains'],every:1000,look:fileLook,prepare:async o=>({...o,target:await guardPath(o.target,undefined,'NEXUS_READ_ROOTS',true)})},
  port:{states:['open','closed'],every:1000,look:portLook},
  url:{states:['up','down'],every:2000,look:urlLook},
  process:{states:['running','gone'],every:3000,look:processLook},
  pipeline:{states:['finished'],every:5000,look:pipelineLook},
  sql:{states:['true'],every:5000,look:(o,state,signal)=>sqlLook(o,state,signal,root)},
});

/** Ends early when the folder of a watched file reports a change; the regular look still covers folders that report nothing. */
function pause(ms:number,file:string|undefined,signal:AbortSignal) {
  return new Promise<void>(resolve=>{
    let watcher:ReturnType<typeof watch>|undefined;
    const end=()=>{clearTimeout(timer);watcher?.close();signal.removeEventListener('abort',end);resolve();};
    const timer=setTimeout(end,ms);
    signal.addEventListener('abort',end,{once:true});
    if(!file)return;
    try{watcher=watch(dirname(file),(_,name)=>{if(!name||name===basename(file))end();});watcher.on('error',()=>{});}catch{/* the folder does not exist yet */}
  });
}
function check(o:WaitOptions,root:string) {
  const kinds=KINDS(root),kind=Object.hasOwn(kinds,o.kind)?kinds[o.kind]!:undefined;
  if(!kind)throw new Error('kind must be one of: '+Object.keys(kinds).join(', '));
  if(typeof o.target!=='string'||!o.target.trim())throw new Error('target required');
  const state=o.state??(o.kind==='file'&&o.text!==undefined?'contains':kind.states[0]!);
  if(!kind.states.includes(state))throw new Error(`state for ${o.kind} must be one of: ${kind.states.join(', ')}`);
  if(state==='contains'&&!o.text)throw new Error('contains needs text');
  const limit=o.timeout_ms??45_000;
  if(!Number.isInteger(limit)||limit<0||limit>MAX_WAIT)throw new Error(`timeout_ms must be 0-${MAX_WAIT}`);
  return {kind,state,limit};
}
export async function waitFor(given:WaitOptions,root:string) {
  const {kind,state,limit}=check(given,root),started=Date.now(),clock=AbortSignal.timeout(limit+1);
  let o=await (kind.prepare?.(given)??given),looks=0,result:Look;
  for(;;){
    result=await kind.look(o,state,looks||!limit?clock:AbortSignal.timeout(20_000));
    // The first look only learns what the file is like now, unless the caller says what it saw last.
    if(state==='changed'&&o.seen===undefined)result.met=false;
    if(result.seen&&(state==='settled'||o.seen===undefined))o={...o,seen:result.seen};
    looks++;
    const left=limit-(Date.now()-started);
    if(result.met||left<=0)break;
    await pause(Math.min(kind.every,left),given.kind==='file'?o.target:undefined,clock);
  }
  return {status:'done',outcome:result.met?'ready':'waiting',...(result.failed?{failed:true}:{}),kind:given.kind,state,last:result.last,...(result.seen?{seen:result.seen}:{}),waited_ms:Date.now()-started,looks,
    ...(result.met?{}:{next:'Not there yet. Repeat the call to go on waiting'+(state==='changed'?', with seen from this answer':'')}),decisions:0};
}
