// nexus_run_script: one call that writes, runs and reports a script. nexus_runs: what ran, how it ended and why.
// Runs use the managed terminal worker, so they survive client restarts and appear on the desktop Tasks page.
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {open,readFile,stat,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {delimiter,dirname,extname,isAbsolute,join} from 'node:path';
import {fullAccess} from './read-text-file.js';
import {launchSession,listStates,outputTail,sessionFolder,stateById,waitForEnd,WAIT_CAP} from './terminal-sessions.js';
import {ledgerPath,liveSession} from './task-state.mjs';

type Args=Record<string,any>;
type Caller={client:string;traceId?:string};
type Plan={file:string;args:string[];env?:Record<string,string>;verbatim?:boolean};
type Script={path:string;folder:string;args:string[];cwd:string;inline:boolean};
type Language={name:string;files?:Record<string,string>;ext:string[];find:()=>string|undefined;inline:(text:string)=>string;plan:(exe:string,s:Script)=>Plan};

const MAX_SCRIPT=1024*1024,MAX_ARGS=30_000;
const system=(...parts:string[])=>join(process.env.SystemRoot??'C:\\Windows','System32',...parts);
const onPath=(...names:string[])=>(process.env.PATH??process.env.Path??'').split(delimiter).filter(isAbsolute)
  .flatMap(folder=>names.map(name=>join(folder,name)));
const first=(...paths:string[])=>paths.find(path=>existsSync(path));
const programs=(...parts:string[])=>[process.env.ProgramFiles,process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Programs')]
  .filter((x):x is string=>!!x).map(folder=>join(folder,...parts));
// A Store Python is a link in WindowsApps. A real installation is preferred because the same link also exists when Python is missing.
const mac=process.platform==='darwin';
// The command line tools' python3 is only a stub that opens an installer until they are present, so real installations go first.
const macPython=()=>process.env.NEXUS_PYTHON??first('/opt/homebrew/bin/python3','/usr/local/bin/python3','/Library/Developer/CommandLineTools/usr/bin/python3','/usr/bin/python3');
const python=()=>{
  if(mac)return macPython();
  const found=onPath('python.exe').filter(path=>existsSync(path));
  return process.env.NEXUS_PYTHON??found.find(path=>!/WindowsApps/i.test(path))??first(...onPath('py.exe'))??found[0];
};
const bash=()=>mac?'/bin/bash':first(...programs('Git','bin','bash.exe'))??onPath('bash.exe').find(path=>existsSync(path)&&!/System32|WindowsApps/i.test(path));

// Runs the script file unchanged, prints UTF-8, stops at the first error and reports the script's own exit code.
const POWERSHELL=`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=$OutputEncoding=New-Object Text.UTF8Encoding $false; try { [Console]::InputEncoding=$OutputEncoding } catch {}
$nexusScript=$env:NEXUS_SCRIPT; Remove-Item Env:NEXUS_SCRIPT; $global:LASTEXITCODE=0
try { & $nexusScript @args } catch {
  [Console]::Error.WriteLine(($_ | Out-String).Trim()); if ($_.ScriptStackTrace) { [Console]::Error.WriteLine($_.ScriptStackTrace) }
  exit 1
}
exit $global:LASTEXITCODE
`;
const BOM='\ufeff';
const shell=(name:string,find:()=>string|undefined):Language=>({name,ext:name==='powershell'?['.ps1']:[],find,files:{'nexus-run.ps1':BOM+POWERSHELL},inline:text=>BOM+text.replace(/^\ufeff/,''),
  plan:(file,s)=>({file,args:['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(s.folder,'nexus-run.ps1'),...s.args],env:{NEXUS_SCRIPT:s.path}})});
const unixLines=(text:string)=>text.replace(/\r\n/g,'\n');
const same=(text:string)=>text;
// An inline script lives in the run folder, so its imports are resolved as if it stood in cwd.
const nodeImports=(cwd:string)=>'data:text/javascript,'+encodeURIComponent(`import {registerHooks} from 'node:module';import {pathToFileURL} from 'node:url';import {realpathSync} from 'node:fs';
const base=pathToFileURL(${JSON.stringify(join(cwd,'nexus-script.mjs'))}).href,main=pathToFileURL(realpathSync(process.argv[1])).href;
registerHooks({resolve:(name,context,next)=>next(name,context.parentURL===main?{...context,parentURL:base}:context)});`);
function cmdArgument(value:string) {
  if(/["%\r\n]/.test(value))throw new Error('cmd cannot pass arguments that contain ", % or line breaks safely; use powershell or python');
  return '"'+value+'"';
}
const unixShell=(name:string,ext:string[],find:()=>string|undefined):Language=>({name,ext,find,inline:unixLines,plan:(file,s)=>({file,args:[s.path.replaceAll('\\','/'),...s.args],env:mac?undefined:{MSYS_NO_PATHCONV:'1'}})});
const ALL_LANGUAGES:Language[]=[
  shell('powershell',()=>system('WindowsPowerShell','v1.0','powershell.exe')),
  shell('pwsh',()=>first(...programs('PowerShell','7','pwsh.exe'),...onPath('pwsh.exe'))),
  {name:'python',ext:['.py'],find:python,inline:same,plan:(file,s)=>({file,args:['-u',s.path,...s.args],
    env:{PYTHONUTF8:'1',...(s.inline?{PYTHONPATH:[s.cwd,process.env.PYTHONPATH].filter(Boolean).join(delimiter)}:{})}})},
  {name:'node',ext:['.js','.mjs','.cjs'],find:()=>process.execPath,inline:same,plan:(file,s)=>({file,args:[...(s.inline?['--import',nodeImports(s.cwd)]:[]),s.path,...s.args]})},
  {name:'cmd',ext:['.cmd','.bat'],find:()=>system('cmd.exe'),inline:text=>text.replace(/\r?\n/g,'\r\n'),
    plan:(file,s)=>({file,verbatim:true,args:['/D','/S','/C','"chcp 65001>nul & '+[s.path,...s.args].map(cmdArgument).join(' ')+'"']})},
  unixShell('bash',['.sh'],bash),
  unixShell('zsh',['.zsh'],()=>'/bin/zsh'),
];
const HERE=mac?['zsh','bash','python','node']:['powershell','pwsh','python','node','cmd','bash'];
const LANGUAGES=ALL_LANGUAGES.filter(l=>HERE.includes(l.name));
const EXTENSION:Record<string,string>={powershell:'.ps1',pwsh:'.ps1',python:'.py',node:'.mjs',cmd:'.cmd',bash:'.sh',zsh:'.zsh'};
const MISSING:Record<string,string>={python:'Install Python or set NEXUS_PYTHON to its path',pwsh:'PowerShell 7 is not installed; use powershell',bash:'Install Git for Windows'};

function whole(value:unknown,fallback:number,min:number,max:number,name:string) {
  const n=value??fallback;
  if(typeof n!=='number'||!Number.isSafeInteger(n)||n<min||n>max)throw new Error(`${name} must be ${min}-${max}`);
  return n;
}
function textArgs(value:unknown) {
  const args=value??[];
  if(!Array.isArray(args)||args.length>200||args.some(x=>typeof x!=='string'||x.includes('\0'))||args.join('').length>MAX_ARGS)throw new Error('args must be up to 200 strings, 30000 characters in total; pass larger data in stdin');
  return args as string[];
}
function environment(value:unknown) {
  const env=value??{};
  if(typeof env!=='object'||Array.isArray(env)||Object.entries(env!).some(([k,v])=>!/^[A-Za-z_][\w()]{0,100}$/.test(k)||typeof v!=='string'))throw new Error('env must map variable names to strings');
  return env as Record<string,string>;
}
function language(args:Args) {
  const ext=args.path===undefined?undefined:extname(String(args.path)).toLowerCase();
  const found=LANGUAGES.find(l=>args.language===undefined?ext!==undefined&&l.ext.includes(ext):l.name===args.language);
  if(!found)throw new Error('Set language to one of: '+LANGUAGES.map(l=>l.name).join(', '));
  const exe=args.interpreter??found.find();
  if(typeof exe!=='string'||!isAbsolute(exe)||!existsSync(exe))throw new Error(`${found.name} was not found. ${args.interpreter?'interpreter must be an existing absolute path':MISSING[found.name]??''}`);
  return {found,exe};
}
async function source(args:Args) {
  if((args.script===undefined)===(args.path===undefined))throw new Error('Supply either script (text) or path (an existing script file)');
  if(args.path===undefined){
    if(typeof args.script!=='string'||!args.script.trim()||Buffer.byteLength(args.script)>MAX_SCRIPT)throw new Error('script must be text of at most 1 MiB');
    return {text:args.script as string,path:undefined};
  }
  if(typeof args.path!=='string'||!isAbsolute(args.path)||!(await stat(args.path).catch(()=>null))?.isFile())throw new Error('path must be an existing absolute script file');
  return {text:undefined,path:args.path};
}
async function folder(value:unknown,path?:string) {
  const cwd=value??(path?dirname(path):homedir());
  if(typeof cwd!=='string'||!isAbsolute(cwd)||!(await stat(cwd).catch(()=>null))?.isDirectory())throw new Error('cwd must be an existing absolute directory');
  return cwd;
}
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');

export async function runScript(args:Args,caller:Caller) {
  const {text,path}=await source(args),cwd=await folder(args.cwd,path),{found,exe}=language(args);
  const scriptArgs=textArgs(args.args),env=environment(args.env),stdin=args.stdin??'';
  if(typeof stdin!=='string'||Buffer.byteLength(stdin)>MAX_SCRIPT)throw new Error('stdin must be text of at most 1 MiB');
  const wait=whole(args.wait_ms,25_000,0,WAIT_CAP,'wait_ms'),limit=whole(args.timeout_s,0,0,7*86400,'timeout_s'),lines=whole(args.output_lines,100,1,1000,'output_lines');
  const label=args.label===undefined?undefined:String(args.label).slice(0,100),key=args.idempotency_key;
  if(key!==undefined&&(typeof key!=='string'||!/^[A-Za-z0-9_.:-]{16,128}$/.test(key)))throw new Error('Invalid idempotency_key');
  const name='script'+EXTENSION[found.name];
  const plan=(run:string)=>found.plan(exe,{path:path??join(run,name),folder:run,args:scriptArgs,cwd,inline:path===undefined});
  plan(cwd); // reports arguments this language cannot take before anything is started
  const hash=sha(text??await readFile(path!));
  const run={kind:'script',label,language:found.name,interpreter:exe,script_path:path??null,script_sha256:hash,cwd,arg_count:scriptArgs.length,env_names:Object.keys(env),timeout_s:limit||null};
  const {id,existing}=await launchSession({
    fingerprint:sha(JSON.stringify([hash,found.name,exe,cwd,scriptArgs,stdin,env])),
    task:{key,...caller,title:label?`${found.name} script: ${label}`:`${found.name} script`},run,
    files:{...found.files,...(text===undefined?{}:{[name]:found.inline(text)})},
    launch:dir=>{
      const {file,args,verbatim=false,env:needed}=plan(dir);
      return {shell:found.name,cwd,program:{file,args,verbatim},env:{...needed,...env},stdin,timeout_ms:limit*1000};
    },
  });
  await waitForEnd(id,wait);
  return {status:'done',...await report(id,lines),...(existing?{already_started:true}:{}),decisions:0};
}

type Outcome='running'|'succeeded'|'failed'|'timed_out'|'stopped'|'lost';
export function outcome(s:{status:string;exit_code:number|null;timed_out?:boolean}):Outcome {
  if(liveSession(s))return 'running';
  if(s.timed_out)return 'timed_out';
  if(s.status==='terminated')return 'stopped';
  if(s.status==='error')return 'lost';
  return s.exit_code===0?'succeeded':'failed';
}
const NEXT:Partial<Record<Outcome,string>>={
  running:'Still running. Wait with read_process_output (session_id, until_exit=true, timeout_ms up to 50000); stop with force_terminate.',
  timed_out:'Stopped at timeout_s together with the programs it started.',
};
async function report(id:string,lines:number) {
  const s=await stateById(id),result=outcome(s),tail=await outputTail(s,lines,24*1024);
  // stderr is already part of output, in order. Repeat its end only when the output was cut and the run did not succeed.
  const errors=result!=='succeeded'&&tail.omitted_lines?await outputTail(s,20,4096,'stderr.log'):undefined;
  return {session_id:id,outcome:result,ok:result==='succeeded',exit_code:s.exit_code,duration_ms:(s.ended_at??Date.now())-s.started_at,
    ...tail,...(errors?.output?{stderr_tail:errors.output}:{}),...(s.error?{error:s.error}:{}),...(s.background_children?{background_children:true}:{}),...(NEXT[result]?{next:NEXT[result]}:{})};
}

type Row={id:string;kind:string;label?:string;language:string;client?:string;trace_id?:string;outcome:Outcome;exit_code:number|null;started_at:number;ended_at:number|null;duration_ms:number;output_bytes?:number;cwd?:string;script_path?:string|null;script_sha256?:string};
/** Finished runs come from the ledger the workers append to; running ones from the live registry. */
async function ledger():Promise<Row[]> {
  const rows:Row[]=[];
  for(const path of [ledgerPath()+'.1',ledgerPath()])for(const line of (await readFile(path,'utf8').catch(()=>'')).split('\n')){
    try{const row=JSON.parse(line);if(typeof row.id==='string')rows.push(row);}catch{/* a line cut by a power loss */}
  }
  return rows;
}
async function liveRows():Promise<Row[]> {
  return Promise.all((await listStates()).filter(s=>liveSession(s)).map(async s=>{
    const run=await readFile(join(sessionFolder(s.session_id),'run.json'),'utf8').then(JSON.parse,()=>({}));
    return {kind:'command',language:s.shell,...run,id:s.session_id,outcome:'running' as const,exit_code:null,started_at:s.started_at,ended_at:null,duration_ms:Date.now()-s.started_at};
  }));
}
const percentile=(sorted:number[],p:number)=>sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))]??null;
function summarize(rows:Row[]) {
  const groups=new Map<string,Row[]>();
  for(const row of rows){const key=row.label??row.kind+':'+row.language;groups.set(key,[...groups.get(key)??[],row]);}
  return [...groups].map(([name,all])=>{
    const times=all.filter(r=>r.ended_at).map(r=>r.duration_ms).sort((a,b)=>a-b),count=(o:Outcome)=>all.filter(r=>r.outcome===o).length;
    return {name,runs:all.length,succeeded:count('succeeded'),failed:count('failed'),timed_out:count('timed_out'),stopped:count('stopped'),lost:count('lost'),running:count('running'),
      p50_ms:percentile(times,.5),p95_ms:percentile(times,.95),last_at:Math.max(...all.map(r=>r.started_at))};
  }).sort((a,b)=>b.runs-a.runs);
}
const FILTERS=['outcome','kind','label','language','client'] as const;
function managedRowsOnly(rows:Row[]) {
  // A managed assignment sees only the runs of its own trace.
  return fullAccess()||!process.env.NEXUS_FLEET_AGENT?rows:rows.filter(r=>r.trace_id!==undefined&&r.trace_id===process.env.NEXUS_TRACE_ID);
}
export async function runs(args:Args) {
  const action=args.action??'list';
  if(action==='get')return detail(args);
  if(!['list','stats'].includes(action))throw new Error('action must be list, stats or get');
  const limit=whole(args.limit,20,1,200,'limit'),since=whole(args.since,0,0,Number.MAX_SAFE_INTEGER,'since');
  const rows=managedRowsOnly([...await liveRows(),...await ledger()]).filter(r=>r.started_at>=since&&FILTERS.every(k=>args[k]===undefined||r[k]===args[k]))
    .sort((a,b)=>b.started_at-a.started_at);
  if(action==='stats')return {status:'done',total:rows.length,groups:summarize(rows).slice(0,limit),oldest_at:rows.at(-1)?.started_at??null,decisions:0};
  return {status:'done',total:rows.length,runs:rows.slice(0,limit),truncated:rows.length>limit,decisions:0};
}
async function detail(args:Args) {
  const id=String(args.session_id??''),row=managedRowsOnly([...await liveRows(),...await ledger()]).find(r=>r.id===id);
  if(!row)throw new Error('Run not found; use action=list');
  const kept=await stateById(id).then(()=>true,()=>false);
  const base={status:'done',...row,output_kept:kept,decisions:0};
  if(!kept)return base;
  const dir=sessionFolder(id),run=await readFile(join(dir,'run.json'),'utf8').then(JSON.parse,()=>({}));
  const script=args.include_script===true&&run.kind==='script'?await scriptText(run.script_path??join(dir,'script'+EXTENSION[run.language])):undefined;
  return {...base,...run,...await report(id,whole(args.output_lines,100,1,1000,'output_lines')),...(script===undefined?{}:{script})};
}
async function scriptText(path:string) {
  const file=await open(path,'r').catch(()=>null);
  if(!file)return null;
  try{const bytes=Buffer.alloc(64*1024),{bytesRead}=await file.read(bytes,0,bytes.length,0);return bytes.toString('utf8',0,bytesRead).replace(/^\ufeff/,'');}finally{await file.close();}
}
