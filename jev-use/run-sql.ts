import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import {secretsFolder} from '../data-folder.mjs';
import {decodeText,missing,publishBytes,readBounded} from './file-io.js';
import {guardPath} from './read-text-file.js';
import {changesData,endsTransaction,splitBatches,type Batch} from './sql-text.js';
import {SQL_HOST,SQL_SCRIPT} from './sql-host.js';

type Connection={server:string;database:string;credential_file?:string};
export type SqlOptions={connection?:string;save_connection?:Connection;database?:string;sql?:string;path?:string;definition?:string;values?:Record<string,unknown>;
  write?:boolean;dry_run?:boolean;transaction?:boolean;compare?:string;max_rows?:number;timeout_s?:number;save_to?:string};
type Failure={number?:number;severity?:number;state?:number;line?:number;procedure?:string;message:string;batch:number};
type ResultSet={batch:number;columns:string[];types:string[];rows:unknown[][];total_rows:number};
type Reply={sets:ResultSet[];affected:number|null;messages:string[];errors:Failure[];end:string};
type Step={index:number;text:string};
type Run={values:object;transaction:boolean;commit:boolean;timeout:number;rows:number;cell:number};

const MAX_SQL=1024*1024,ANSWER=48*1024,SAVED_ROWS=200_000,COMPARED=5000,PROBE=-1;
const file=(root:string)=>join(secretsFolder(root),'sql-connections.json');
async function connections(root:string):Promise<Record<string,Connection>> {
  try{return JSON.parse(await readFile(file(root),'utf8'));}
  catch(error){if(missing(error))return {};throw new Error('The saved SQL connections cannot be read: '+(error as Error).message);}
}
const word=(value:unknown,name:string)=>{
  if(typeof value!=='string'||!value.trim()||value.length>300||/[\r\n\0;]/.test(value))throw new Error('Invalid '+name);
  return value.trim();
};
async function saveConnection(root:string,name:unknown,given:Connection) {
  const all=await connections(root),login=given.credential_file;
  if(login!==undefined&&(!isAbsolute(login)||!existsSync(login)))throw new Error('credential_file must be an existing file made with: Get-Credential | Export-Clixml <path>');
  all[word(name,'connection: give the new connection a name')]={server:word(given.server,'server'),database:word(given.database,'database'),...(login?{credential_file:login}:{})};
  await publishBytes(file(root),JSON.stringify(all,null,2),existsSync(file(root))?async()=>{}:undefined);
}
const listed=(all:Record<string,Connection>)=>Object.entries(all).map(([name,c])=>({name,server:c.server,database:c.database,login:c.credential_file?'saved login':'Windows login'}));

/** One Windows PowerShell per call. If this process stops, the connection closes and SQL Server undoes an open transaction. */
function host(connection:Connection,job:object,limitS:number,onLine:(kind:string,value:any)=>void) {
  return new Promise<void>((resolve,reject)=>{
    const exe=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',SQL_SCRIPT],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let problem='',late=false;
    const note=(text:unknown)=>{problem=(problem+text).slice(0,2000);};
    const timer=setTimeout(()=>{late=true;child.kill();},limitS*1000);
    child.stderr.on('data',note);
    child.stdin.on('error',()=>{});
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    const lines=createInterface({input:child.stdout});
    lines.on('line',line=>{let part;try{part=JSON.parse(line);}catch{note(line);return;}onLine(part.kind,part.value);});
    child.on('close',()=>{
      clearTimeout(timer);
      if(late)reject(new Error(`Not finished after ${limitS} s; the connection was closed and SQL Server undoes an open transaction. Use a narrower query, or run_long_task for long work`));
      else if(problem.trim())reject(new Error(problem.trim()));
      else resolve();
    });
    child.stdin.end((connection.credential_file??'')+'\n'+JSON.stringify(job)+'\n'+SQL_HOST);
  });
}
async function execute(connection:Connection,steps:Step[],run:Run):Promise<Reply> {
  const reply:Reply={sets:[],affected:null,messages:[],errors:[],end:'lost'};
  let batch=0;
  const on:Record<string,(value:any)=>void>={
    batch:value=>{batch=value;},
    columns:value=>{reply.sets.push({batch,columns:value.map((c:string[])=>c[0]),types:value.map((c:string[])=>c[1]),rows:[],total_rows:0});},
    row:value=>{reply.sets.at(-1)!.rows.push(value);},
    rows:value=>{reply.sets.at(-1)!.total_rows=value;},
    affected:value=>{reply.affected=(reply.affected??0)+value;},
    message:value=>{if(reply.messages.length<100)reply.messages.push(String(value).slice(0,1000));},
    error:value=>{reply.errors.push(value);},
    end:value=>{reply.end=value;},
  };
  // One call may take 145 s on another computer; the time limit of each batch is SQL Server's own.
  await host(connection,{server:connection.server,database:connection.database,batches:steps,...run},Math.min(140,run.timeout*steps.length+25),(kind,value)=>on[kind]?.(value));
  if(reply.end==='lost')throw new Error('The SQL connection ended without an answer. Check what was changed before running it again');
  return reply;
}

async function scriptOf(o:SqlOptions) {
  if((o.sql===undefined)===(o.path===undefined))throw new Error('Supply one of: sql (text), path (a .sql file) or definition (an object name)');
  const text=o.sql??decodeText(await readBounded(await guardPath(o.path!,undefined,'NEXUS_READ_ROOTS'),MAX_SQL,'The .sql file exceeds 1 MiB')).text;
  if(typeof text!=='string'||Buffer.byteLength(text)>MAX_SQL)throw new Error('sql must be text of at most 1 MiB');
  const batches=splitBatches(text);
  if(!batches.length)throw new Error('The script is empty');
  return batches;
}
function onlyReads(batches:Batch[],what='This script') {
  for(const batch of batches){
    const why=changesData(batch.masked);
    if(why)throw new Error(`${what} can change something (${why}, in the batch from line ${batch.line}). Nothing was run. Set write=true to run it, or dry_run=true to run it and undo it`);
  }
}
function checkValues(values:Record<string,unknown>={}) {
  const plain=(value:unknown)=>value===null||['string','number','boolean'].includes(typeof value);
  for(const [name,value] of Object.entries(values))if(!/^[A-Za-z_]\w{0,100}$/.test(name)||!plain(value))throw new Error('values must map names (without @) to text, numbers, true/false or null');
  return values;
}
function whole(value:unknown,fallback:number,max:number,name:string) {
  const n=value??fallback;
  if(typeof n!=='number'||!Number.isInteger(n)||n<1||n>max)throw new Error(`${name} must be 1-${max}`);
  return n;
}

/** Rows as objects, or as lists when a column has no name or two share one. */
function rowsOf(set:ResultSet) {
  const named=set.columns.every(Boolean)&&new Set(set.columns).size===set.columns.length;
  return named?set.rows.map(row=>Object.fromEntries(set.columns.map((name,at)=>[name,row[at]]))):set.rows;
}
function bounded(sets:ResultSet[]) {
  let room=ANSWER;
  return sets.map(set=>{
    const rows:unknown[]=[];
    for(const row of rowsOf(set)){room-=JSON.stringify(row).length+1;if(room<0)break;rows.push(row);}
    return {columns:set.columns.map((name,at)=>`${name} ${set.types[at]}`),total_rows:set.total_rows,rows,...(rows.length<set.total_rows?{rows_omitted:set.total_rows-rows.length}:{})};
  });
}
/** Rows that are only in the result before, or only in the one after. Equal rows are counted, so doubles are noticed. */
export function difference(before:ResultSet|undefined,after:ResultSet|undefined) {
  if(!before||!after)return {error:'compare returned no result'};
  const counts={rows_before:before.total_rows,rows_after:after.total_rows};
  if(Math.max(before.total_rows,after.total_rows)>COMPARED)return {...counts,error:`Over ${COMPARED} rows; compare totals or a narrower selection`};
  const left=new Map<string,number>(),added:unknown[][]=[];
  for(const row of before.rows){const key=JSON.stringify(row);left.set(key,(left.get(key)??0)+1);}
  for(const row of after.rows){
    const key=JSON.stringify(row),n=left.get(key)??0;
    if(n)left.set(key,n-1);else added.push(row);
  }
  const gone=[...left].flatMap(([key,n])=>Array.from({length:n},()=>JSON.parse(key) as unknown[]));
  const show=(rows:unknown[][],set:ResultSet)=>rowsOf({...set,rows:rows.slice(0,50)});
  return {...counts,changed:added.length+gone.length>0,only_before:show(gone,before),only_before_count:gone.length,only_after:show(added,after),only_after_count:added.length};
}
/** SQL Server counts lines from the start of a batch; an agent needs the line in its script. */
function placed(errors:Failure[],batches:Batch[]) {
  return errors.map(error=>{
    const start=batches[error.batch-1]?.line;
    return start&&error.line&&!error.procedure?{...error,script_line:start+error.line-1}:error;
  });
}
async function store(path:string,content:string) {
  const target=await guardPath(path,undefined,'NEXUS_WRITE_ROOTS',true);
  await publishBytes(target,content); // Never replaces a file.
  return target;
}
const free=(path?:string)=>{if(path&&existsSync(path))throw new Error('save_to exists already; choose a new file name');};

const DEFINITION="SELECT o.type_desc,o.modify_date,OBJECT_SCHEMA_NAME(o.object_id)+'.'+o.name AS name,m.definition FROM sys.objects o LEFT JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.object_id=OBJECT_ID(@name)";
async function definition(connection:Connection,name:string,o:SqlOptions,timeout:number) {
  const reply=await execute(connection,[{index:1,text:DEFINITION}],{values:{name},transaction:false,commit:false,timeout,rows:1,cell:16*1024*1024});
  if(reply.errors.length)return {status:'error',errors:reply.errors};
  const row=reply.sets[0]?.rows[0] as string[]|undefined;
  if(!row)throw new Error(`${name} was not found in ${connection.database}`);
  const [kind,modified_at,object,body]=row,info={status:'done',object,kind,modified_at,database:connection.database};
  if(!body)return {...info,definition:null,note:'It has no readable text: a table, an encrypted object, or this login may not see it'};
  if(o.save_to)return {...info,saved_to:await store(o.save_to,body),characters:body.length};
  return {...info,definition:body.slice(0,ANSWER),...(body.length>ANSWER?{truncated:true,characters:body.length,next:'Repeat with save_to to get the whole text in a file'}:{})};
}

type Plan={batches:Batch[];probe:Step[];steps:Step[];write:boolean;undo:boolean;shown:number};
async function planOf(o:SqlOptions):Promise<Plan> {
  const batches=await scriptOf(o),compare=o.compare===undefined?[]:splitBatches(o.compare),undo=o.dry_run===true,write=o.write===true||undo;
  if(!write)onlyReads(batches);
  if(compare.length>1)throw new Error('compare must be one SELECT');
  onlyReads(compare,'compare');
  if(undo&&o.transaction===false)throw new Error('dry_run needs the transaction');
  if(undo&&batches.some(batch=>endsTransaction(batch.masked)))throw new Error('This script has its own COMMIT or ROLLBACK, so dry_run cannot undo it. Nothing was run');
  if(o.save_to&&(write||batches.length>1))throw new Error('save_to is for one reading query');
  const steps=batches.flatMap((batch,at)=>Array.from({length:batch.times},()=>({index:at+1,text:batch.text})));
  if(steps.length>2000)throw new Error('Over 2000 batches');
  return {batches,probe:compare.map(batch=>({index:PROBE,text:batch.text})),steps,write,undo,shown:whole(o.max_rows,200,1000,'max_rows')};
}
async function saveRows(path:string,set:ResultSet|undefined) {
  if(!set)throw new Error('The query returned no result to save');
  if(set.total_rows>SAVED_ROWS)throw new Error(`Over ${SAVED_ROWS} rows; save a narrower selection`);
  return {saved_to:await store(path,rowsOf(set).map(row=>JSON.stringify(row)+'\n').join('')),rows_saved:set.rows.length,format:'jsonl'};
}
const ENDED='The script, a procedure it called or SQL Server ended the transaction before the end. What came before or after that point may have been kept: check the data. For a script that handles its own transactions set transaction=false';
async function script(connection:Connection,o:SqlOptions,timeout:number) {
  const plan=await planOf(o),{batches,probe,write,shown}=plan,rows=o.save_to?SAVED_ROWS:probe.length?COMPARED:shown;
  const reply=await execute(connection,[...probe,...plan.steps,...probe],{values:checkValues(o.values),transaction:o.transaction!==false,commit:write&&!plan.undo,timeout,rows,cell:o.save_to?1024*1024:4000});
  const failed=reply.errors.length>0,probes=reply.sets.filter(set=>set.batch===PROBE),sets=reply.sets.filter(set=>set.batch!==PROBE);
  const result={status:failed?'error':'done',database:connection.database,...(failed?{errors:placed(reply.errors,batches)}:{}),
    ...(write?{outcome:reply.end,rows_affected:reply.affected,...(reply.end==='transaction_ended'?{note:ENDED}:{})}:{}),messages:reply.messages,...(probe.length&&!failed?{compare:difference(probes[0],probes[1])}:{})};
  if(o.save_to&&!failed)return {...result,...await saveRows(o.save_to,sets[0])};
  return {...result,results:bounded(sets.map(set=>({...set,rows:set.rows.slice(0,shown)})))};
}

function choose(all:Record<string,Connection>,o:SqlOptions) {
  const names=Object.keys(all),name=o.connection??(names.length===1?names[0]!:'');
  if(!Object.hasOwn(all,name))throw new Error(names.length?`Choose a connection: ${names.join(', ')}`:'No SQL connection is saved yet. Save one with connection (a name) and save_connection {server, database, credential_file}');
  return {name,connection:{...all[name]!,...(o.database===undefined?{}:{database:word(o.database,'database')})}};
}
/** Runs T-SQL over a saved connection. A script runs in one transaction, so an error in the middle leaves nothing half done. */
export async function runSql(o:SqlOptions,root:string) {
  if(process.platform!=='win32')throw new Error('run_sql uses the SQL Server client of Windows. Run it on a Windows computer with device');
  if(o.save_connection)await saveConnection(root,o.connection,o.save_connection);
  const all=await connections(root);
  if(o.sql===undefined&&o.path===undefined&&o.definition===undefined)return {status:'done',connections:listed(all),decisions:0};
  const {name,connection}=choose(all,o),timeout=whole(o.timeout_s,30,110,'timeout_s');
  free(o.save_to);
  const result=o.definition===undefined?await script(connection,o,timeout):await definition(connection,word(o.definition,'definition'),o,timeout);
  return {connection:name,...result,decisions:0};
}
