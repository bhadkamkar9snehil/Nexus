import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {realpath,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {relative,isAbsolute,sep} from 'node:path';
import {findFiles} from './find-files.js';
import {protectedPath,hiddenPath,noisyPath,fullAccess,guardPath} from './read-text-file.js';

type Match={path:string;line:number;text:string};
type Options={root:string;pattern:string;limit?:number;glob?:string;regex?:boolean};
type SearchControl={semantic?:boolean;signal?:AbortSignal;matches?:Match[];maxMatches?:number};
const exclusions=['.env*','secrets/**','.git/**','.claude/**','.codex/**','ChromeProfile/**','EdgeProfile/**','node_modules/**','.nexus-transfer-*/**','*.pem','*.p12','*.pfx','*.key','runs.jsonl'];
const noise=['.git/**','ChromeProfile/**','EdgeProfile/**','node_modules/**','.nexus-transfer-*/**'];
/** What ripgrep skips. Excerpts for Jev leave this computer, so those searches always leave out secrets. */
function skipped(root:string,semantic:boolean){
 if(semantic||!fullAccess())return exclusions;
 return noisyPath(root)?[]:noise;
}
function validate(o:Options,max:number){
 const limit=o.limit??50;
 if(typeof o.pattern!=='string'||!o.pattern||o.pattern.length>2000||!Number.isInteger(limit)||limit<1||limit>max)throw new Error('Invalid search arguments');
 if(o.regex!==undefined&&typeof o.regex!=='boolean')throw new Error('Invalid regex');
 if(o.glob!==undefined&&(typeof o.glob!=='string'||o.glob.length>2000))throw new Error('Invalid glob');
 return limit;
}
function rgArgs(o:Options,root:string,semantic:boolean){
 const args=['--no-config','--json','--ignore-case','--max-columns=2000','--max-columns-preview'];
 args.push(...(semantic?['--max-filesize=4M']:['--hidden']));
 if(!o.regex)args.push('--fixed-strings');
 if(o.glob)args.push('--glob',o.glob);
 for(const glob of skipped(root,semantic))args.push('--iglob','!'+glob);
 return [...args,'--',o.pattern,root];
}
function readMatch(line:string,semantic:boolean):Match|null{
 try{
  const {type,data}=JSON.parse(line);
  if(type!=='match'||!data.path.text||!data.lines.text||(semantic?protectedPath:hiddenPath)(data.path.text))return null;
  return {path:data.path.text,line:data.line_number,text:data.lines.text.trim().slice(0,600)};
 }catch{return null}
}
export async function runSearch(o:Options,c:SearchControl={}){
 const limit=validate(o,c.maxMatches??200);
 const root=await realpath(o.root);
 const hidden=c.semantic===true?protectedPath:hiddenPath;
 if(hidden(o.root)||hidden(root))throw new Error('Protected search root');
 if(!(await stat(root)).isDirectory())throw new Error('Search root must be a folder');
 const matches=c.matches??[],semantic=c.semantic===true;
 let truncated=false,timed_out=false,cancelled=false,warnings='',bytes=0;
 await new Promise<void>((resolve,reject)=>{
  const child=spawn('rg',rgArgs(o,root,semantic),{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
  const stop=()=>{cancelled=true;truncated=true;child.kill()};
  const timer=setTimeout(()=>{timed_out=true;truncated=true;child.kill()},semantic?10000:15000);
  const cleanup=()=>{clearTimeout(timer);c.signal?.removeEventListener('abort',stop)};
  c.signal?.addEventListener('abort',stop,{once:true});
  if(c.signal?.aborted)stop();
  child.on('error',error=>{cleanup();reject(error)});
  child.stderr.on('data',chunk=>{warnings=(warnings+String(chunk)).slice(0,2000)});
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>(semantic?1024*1024:8*1024*1024)){truncated=true;child.kill()}});
  createInterface({input:child.stdout}).on('line',line=>{
   if(cancelled)return;
   const match=readMatch(line,semantic);
   if(!match)return;
   if(matches.length>=limit){truncated=true;child.kill();return}
   matches.push(match);
  });
  child.on('close',code=>{
   cleanup();
   if(code===0||code===1||truncated)resolve();
   else reject(new Error('ripgrep failed: '+warnings));
  });
 });
 return {status:'done',root,matches,truncated,timed_out,cancelled,warnings,skipped:skipped(root,semantic),decisions:0,steps:0};
}
export async function searchLocal(o:Options){
 const {root,cancelled,...result}=await runSearch(o);
 return result;
}

// One bounded local search registry per MCP process. No new daemon or index.
type Search={id:string;created:number;controller:AbortController;matches:unknown[];state:string;truncated:boolean;timed_out:boolean;kind:string;coverage?:unknown;error?:string};
const searches=new Map<string,Search>();
function prune(){
 const now=Date.now();
 for(const [id,s] of searches)if(s.state!=='running'&&now-s.created>300000)searches.delete(id);
}
const summary=(s:Search)=>({search_id:s.id,state:s.state,created_at:s.created,kind:s.kind,coverage:s.coverage,matches_available:s.matches.length,truncated:s.truncated,timed_out:s.timed_out,error:s.error?'Search failed':undefined});
async function runNameSearch(o:Options,s:Search){
 const drive=process.platform==='win32'?/^([A-Za-z]):[\\/]/.exec(o.root)?.[1]:'';
 if(drive===undefined)throw new Error('Indexed name search requires a local Windows drive');
 const result=JSON.parse(await findFiles({pattern:o.pattern,drive,kind:'any',limit:o.limit!,pathFilter:o.root,signal:s.controller.signal,waitMs:120_000},()=>{}));
 s.coverage=result.coverage;
 s.matches=result.matches.filter((r:{path:string})=>{
  const part=relative(o.root,r.path);
  return part!==''&&part!=='..'&&!part.startsWith('..'+sep)&&!isAbsolute(part)&&!hiddenPath(r.path);
 });
 s.truncated=result.limited||result.coverage?.state!=='indexed';
}
async function executeSearch(o:Options,s:Search){
 try{
  if(s.kind==='name')await runNameSearch(o,s);
  else {
   const result=await runSearch(o,{signal:s.controller.signal,matches:s.matches as Match[],maxMatches:2000});
   s.truncated=result.truncated;s.timed_out=result.timed_out;
  }
  s.state=s.controller.signal.aborted?'cancelled':'completed';if(s.state==='cancelled')s.truncated=true;
 }catch(error){s.state=s.controller.signal.aborted?'cancelled':'error';s.truncated=true;s.error=s.state==='error'?(error instanceof Error?error.message:'Search failed'):undefined;}
}
export async function startSearch(o:Options&{kind?:string}){
 prune();

 const root=await guardPath(o.root,undefined,'NEXUS_READ_ROOTS');
 const kind=o.kind??'content';
 if(!['content','name'].includes(kind))throw new Error('Invalid search kind');
 if(kind==='name'&&(o.glob!==undefined||o.regex!==undefined))throw new Error('Name search uses * and ? wildcards, not content glob or regex');
 const limit=validate({...o,limit:o.limit??2000},2000);
 if(searches.size>=8)throw new Error('Search registry full; release a terminal search');
 const s:Search={id:randomUUID(),created:Date.now(),controller:new AbortController(),matches:[],state:'running',truncated:false,timed_out:false,kind};
 searches.set(s.id,s);
 void executeSearch({...o,root,limit},s);
 return {status:'done',...summary(s),decisions:0};
}
function lookup(id:string){
 prune();
 const s=searches.get(id);
 if(!s)throw new Error('Search not found in this MCP session or expired');
 return s;
}
export function searchResults(id:string,offset=0,limit=50){
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('Invalid page');
 const s=lookup(id),matches=s.matches.slice(offset,offset+limit),next=offset+matches.length;
 return {status:'done',...summary(s),error:s.error,matches,next_offset:next,has_more:next<s.matches.length||s.state==='running',decisions:0};
}
export function stopSearch(id:string,release=false){
 const s=lookup(id);
 if(s.state==='running')s.controller.abort();
 const released=release&&s.state!=='running';
 if(released)searches.delete(id);
 return {status:'done',...summary(s),cancel_requested:s.controller.signal.aborted,released,decisions:0};
}
export function listSearches(){prune();return {status:'done',searches:[...searches.values()].map(summary),decisions:0};}
