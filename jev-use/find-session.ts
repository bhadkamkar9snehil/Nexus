// find_session: finds earlier Claude and Codex sessions in the logs those apps keep, and tells where one stopped. Reads only.
import {spawn} from 'node:child_process';
import {open,readdir,readFile,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,join} from 'node:path';

export type SessionOptions={query?:string;session_id?:string;app?:string;folder?:string;since?:string;until?:string;limit?:number;homes?:Homes};
export type Homes={claude:string;codex:string};
type Entry={app:'claude'|'codex';id:string;path:string;modified:number;size:number;group:string};
type Said={role:'user'|'assistant';text:string;at?:string};
type Line=Record<string,any>;

const EDGE=512*1024,TAIL=32*1024*1024,CANDIDATES=40,SEARCH_MS=40_000;
const homesOf=():Homes=>({claude:process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude'),codex:process.env.CODEX_HOME||join(homedir(),'.codex')});
const UUID=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const short=(text:string,max:number)=>{const plain=text.replace(/\s+/g,' ').trim();return plain.length>max?plain.slice(0,max)+'...':plain;};

/** Only a session's own log: the logs of its helper agents lie deeper and are left out. */
async function logs(homes:Homes,app?:string):Promise<Entry[]> {
  const roots=[{app:'claude' as const,root:join(homes.claude,'projects'),depth:2},{app:'codex' as const,root:join(homes.codex,'sessions'),depth:4},{app:'codex' as const,root:join(homes.codex,'archived_sessions'),depth:4}];
  const found:{app:Entry['app'];path:string;group:string}[]=[];
  const walk=async(kind:Entry['app'],folder:string,depth:number,group:string):Promise<void>=>{
    const entries=await readdir(folder,{withFileTypes:true}).catch(()=>[]);
    await Promise.all(entries.map(async entry=>{
      if(entry.isDirectory()&&depth>1)await walk(kind,join(folder,entry.name),depth-1,entry.name);
      else if(entry.isFile()&&entry.name.endsWith('.jsonl')&&UUID.test(entry.name))found.push({app:kind,path:join(folder,entry.name),group});
    }));
  };
  await Promise.all(roots.filter(item=>!app||item.app===app).map(item=>walk(item.app,item.root,item.depth,'')));
  const entries=await Promise.all(found.map(async item=>{
    const info=await stat(item.path).catch(()=>null);
    return info?{...item,id:UUID.exec(basename(item.path))![0],modified:info.mtimeMs,size:info.size}:null;
  }));
  return entries.filter(entry=>entry!==null).sort((a,b)=>b.modified-a.modified);
}
async function part(path:string,start:number,length:number) {
  const file=await open(path,'r');
  try{const bytes=Buffer.alloc(length),{bytesRead}=await file.read(bytes,0,length,start);return bytes.subarray(0,bytesRead).toString('utf8');}finally{await file.close();}
}
function* parsed(text:string):Generator<Line> {
  for(const line of text.split('\n')){
    if(!line.startsWith('{'))continue;
    let value;
    try{value=JSON.parse(line);}catch{continue;} // The first or last line of a part is often cut.
    yield value;
  }
}

const textOf=(content:unknown):string=>typeof content==='string'?content:Array.isArray(content)?content.filter(item=>typeof item?.text==='string').map(item=>item.text).join('\n'):'';
/** Apps add their own notes as if the user had written them. */
function request(text:string) {
  const own=text.replace(/<(system-reminder|environment_context|user_instructions|INSTRUCTIONS|command_sessions)[^>]*>[\s\S]*?<\/\1>/g,'').trim();
  return /^(?:<|# AGENTS\.md|This session is being continued|Stop hook|Caveat:|\[Request interrupted)/.test(own)?'':own;
}
function said(app:string,line:Line):Said|undefined {
  const message=app==='claude'?line.message:line.payload,role=app==='claude'?line.type:message?.role;
  if(app==='claude'?line.isMeta||line.isSidechain:line.type!=='response_item'||message?.type!=='message')return undefined;
  if(role!=='user'&&role!=='assistant')return undefined;
  const text=role==='user'?request(textOf(message?.content)):textOf(message?.content).trim();
  return text?{role,text,at:line.timestamp}:undefined;
}
const EDITS=/(?:^|__)(?:Edit|Write|MultiEdit|NotebookEdit|write_file|edit_file|append_file|nexus_write_file|nexus_edit_file|edit_block)$/;
function changed(app:string,line:Line):string[] {
  if(app==='claude'){
    const content=line.type==='assistant'&&Array.isArray(line.message?.content)?line.message.content:[];
    return content.filter((item:Line)=>item?.type==='tool_use'&&EDITS.test(item.name)).map((item:Line)=>item.input?.file_path??item.input?.notebook_path??item.input?.path).filter((path:unknown)=>typeof path==='string');
  }
  const input=line.payload?.input??line.payload?.arguments;
  if(line.type!=='response_item'||typeof input!=='string'||!input.includes('*** Begin Patch'))return [];
  return [...input.matchAll(/\*\*\* (?:Add|Update|Delete) File: (.+?)(?:\\n|\r?\n|$)/g)].map(match=>match[1]!.trim());
}

async function codexTitles(homes:Homes) {
  const titles=new Map<string,string>();
  const text=await readFile(join(homes.codex,'session_index.jsonl'),'utf8').catch(()=>'');
  for(const line of parsed(text))if(line.id&&line.thread_name)titles.set(line.id,String(line.thread_name));
  return titles;
}
const TITLES:[string,string][]=[['custom-title','customTitle'],['ai-title','aiTitle'],['summary','summary']];
async function claudeFacts(entry:Entry) {
  const end=[...parsed(await part(entry.path,Math.max(0,entry.size-EDGE),EDGE))].reverse(); // the newest first
  const title=TITLES.map(([type,key])=>end.find(line=>line.type===type)?.[key]).find(Boolean);
  return {title:title as string|undefined,folder:end.find(line=>typeof line.cwd==='string')?.cwd as string|undefined};
}
async function codexFacts(entry:Entry,titles:Map<string,string>) {
  // The first line holds the folder, followed by instructions that can be long.
  const head=await part(entry.path,0,16*1024),cwd=/"cwd":("(?:[^"\\]|\\.)*")/.exec(head)?.[1];
  return {title:titles.get(entry.id),folder:cwd?JSON.parse(cwd) as string:undefined};
}
async function firstRequest(entry:Entry) {
  for(const line of parsed(await part(entry.path,0,EDGE))){const found=said(entry.app,line);if(found?.role==='user')return short(found.text,200);}
  return undefined;
}
async function describe(entry:Entry,titles:Map<string,string>) {
  const facts=entry.app==='claude'?await claudeFacts(entry):await codexFacts(entry,titles);
  return {session_id:entry.id,app:entry.app,title:facts.title??await firstRequest(entry)??null,folder:facts.folder??null,updated_at:new Date(entry.modified).toISOString(),log:entry.path};
}

/** Lets ripgrep look through the logs; they add up to gigabytes. */
function grep(args:string[],onLine?:(line:string)=>void) {
  return new Promise<{output:string;complete:boolean}>((resolve,reject)=>{
    const child=spawn('rg',['--no-config','--no-ignore','--hidden','--no-messages','--ignore-case','--fixed-strings',...args],{windowsHide:true,stdio:['ignore','pipe','ignore']});
    let output='',late=false;
    const timer=setTimeout(()=>{late=true;child.kill();},SEARCH_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{if(output.length<16*1024*1024)output+=chunk;});
    child.on('error',error=>{clearTimeout(timer);reject(new Error('ripgrep could not start: '+error.message));});
    child.on('close',()=>{clearTimeout(timer);resolve({output,complete:!late});});
  });
}
/** Where the words stand decides the order: said by the user, then by the agent, then anywhere else such as a file it read. */
async function passage(entry:Entry,query:string,escaped:string) {
  const {output}=await grep(['--max-count=60','--',escaped,entry.path]),lower=query.toLowerCase();
  let best:{rank:number;role:string;text:string;at?:string}|undefined;
  for(const line of parsed(output)){
    const found=said(entry.app,line),at=found?.text.toLowerCase().indexOf(lower)??-1;
    if(!found||at<0)continue;
    const rank=found.role==='user'?1:2;
    if(!best||rank<=best.rank)best={rank,role:found.role,text:short(found.text.slice(Math.max(0,at-120),at+lower.length+180),320),at:found.at};
  }
  return best??{rank:3,role:'elsewhere',text:'In a tool call, an answer of a tool or a file it read'};
}
const day=(value:string|undefined,name:string)=>{
  if(value===undefined)return undefined;
  const at=Date.parse(value);
  if(Number.isNaN(at))throw new Error(`${name} must be a date such as 2026-12-29`);
  return name==='until'&&/^\d{4}-\d\d-\d\d$/.test(value)?at+86_399_999:at;
};
async function inFolder(entries:Entry[],folder:string,titles:Map<string,string>) {
  const wanted=folder.toLowerCase().replaceAll('/','\\').replace(/\\+$/,''),claudeName=folder.replace(/[^A-Za-z0-9]/g,'-').toLowerCase(),kept:Entry[]=[];
  for(let at=0;at<entries.length;at+=32){
    const part=entries.slice(at,at+32);
    const fits=await Promise.all(part.map(async entry=>entry.app==='claude'?entry.group.toLowerCase().includes(claudeName)
      :((await codexFacts(entry,titles)).folder??'').toLowerCase().replaceAll('/','\\').includes(wanted)));
    kept.push(...part.filter((_,index)=>fits[index]));
  }
  return kept;
}

async function search(entries:Entry[],query:string,titles:Map<string,string>,homes:Homes) {
  const escaped=JSON.stringify(query).slice(1,-1);
  const roots=[...new Set(entries.map(entry=>entry.app==='claude'?join(homes.claude,'projects'):join(homes.codex,entry.path.includes('archived_sessions')?'archived_sessions':'sessions')))];
  if(!roots.length)return {complete:true,total:0,found:[]};
  const {output,complete}=await grep(['--files-with-matches','--glob','*.jsonl','--',escaped,...roots]);
  const hits=new Set(output.split(/\r?\n/).filter(Boolean)),lower=query.toLowerCase();
  const named=(entry:Entry)=>titles.get(entry.id)?.toLowerCase().includes(lower)??false;
  const matching=entries.filter(entry=>hits.has(entry.path)||named(entry));
  const found:{rank:number;entry:Entry;match:object}[]=[];
  const newest=[...matching.filter(named),...matching.filter(entry=>!named(entry))].slice(0,CANDIDATES);
  for(let at=0;at<newest.length;at+=8)found.push(...await Promise.all(newest.slice(at,at+8).map(async entry=>{
    const {rank,...match}=await passage(entry,query,escaped);
    return {rank:named(entry)?0:rank,entry,match};
  })));
  return {complete,total:matching.length,found:found.sort((a,b)=>a.rank-b.rank||b.entry.modified-a.entry.modified)};
}

async function detail(entry:Entry,titles:Map<string,string>) {
  const length=Math.min(entry.size,TAIL),requests:Said[]=[],files=new Set<string>();
  let answer:Said|undefined;
  for(const line of parsed(await part(entry.path,entry.size-length,length))){
    const words=said(entry.app,line);
    if(words?.role==='user'){if(requests.at(-1)?.text!==words.text)requests.push(words);}
    else if(words)answer=words;
    for(const path of changed(entry.app,line)){files.delete(path);files.add(path);}
  }
  return {status:'done',...await describe(entry,titles),
    last_requests:requests.slice(-10).map(({text,at})=>({at,text:short(text,700)})),last_answer:answer?{at:answer.at,text:answer.text.slice(0,6000)}:null,
    files_changed:[...files].slice(-100).reverse(),files_omitted:Math.max(0,files.size-100),read_from:length<entry.size?'the last 32 MiB of the log':'the whole log',
    continue_with:entry.app==='claude'?`claude --resume ${entry.id}`:`codex resume ${entry.id}`,decisions:0};
}
export async function findSession(o:SessionOptions) {
  const homes=o.homes??homesOf(),limit=o.limit??10;
  if(o.app!==undefined&&!['claude','codex'].includes(o.app))throw new Error('app must be claude or codex');
  if(!Number.isInteger(limit)||limit<1||limit>40)throw new Error('limit must be 1-40');
  const [all,titles]=await Promise.all([logs(homes,o.app),codexTitles(homes)]);
  if(o.session_id!==undefined){
    if(!/^[0-9a-f-]{8,36}$/i.test(o.session_id))throw new Error('session_id must be the id, or its first 8 or more characters');
    const found=all.filter(entry=>entry.id.toLowerCase().startsWith(o.session_id!.toLowerCase()));
    if(new Set(found.map(entry=>entry.id)).size!==1)throw new Error(found.length?'Several sessions start like this; give the whole id':'No session with this id on this computer; try device for another one');
    return detail(found[0]!,titles);
  }
  const since=day(o.since,'since')??0,until=day(o.until,'until')??Infinity;
  let entries=all.filter(entry=>entry.modified>=since&&entry.modified<=until);
  if(o.folder)entries=await inFolder(entries,o.folder,titles);
  if(!o.query?.trim())return {status:'done',total:entries.length,sessions:await Promise.all(entries.slice(0,limit).map(entry=>describe(entry,titles))),decisions:0};
  const {complete,total,found}=await search(entries,o.query.trim(),titles,homes);
  const sessions=await Promise.all(found.slice(0,limit).map(async({entry,match})=>({...await describe(entry,titles),match})));
  return {status:'done',total,sessions,complete,...(complete?{}:{note:'The search was stopped after 40 s; narrow it with app'}),next:'Call again with session_id to see its last requests, last answer and changed files',decisions:0};
}
