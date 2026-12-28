// Shared bounded reader for the Desktop inspector and read-only MCP history.
import {runsFile} from './data-folder.mjs';
import {appendFileSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const WINDOW=2*1024*1024;
// One request reads at most this many windows; its cursor continues from there, so no history is out of reach.
const WINDOWS_PER_QUERY=8;
const HELD_ROWS=1000;
const held=new Map();
/** Append one run record. Rows a failed write could not store are kept and written, in order, by the next append. */
export function appendRun(root,row){
 const path=runsFile(root),rows=held.get(path)??[];
 rows.push(JSON.stringify(row)+'\n');
 try{appendFileSync(path,rows.join(''));held.delete(path);return true}
 catch(error){
  held.set(path,rows.slice(-HELD_ROWS));
  console.error(`Could not write the Nexus run log (${error.code??error.name}); ${Math.min(rows.length,HELD_ROWS)} record(s) held for retry`+(rows.length>HELD_ROWS?', oldest dropped':''));
  return false;
 }
}
const hash=v=>createHash('sha256').update(v).digest('hex');
const cache=new Map(),pending=new Map();
const finite=v=>Number.isFinite(v)&&v>=0;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v)&&!/^[0]+$/.test(v);
const order=(a,b)=>b.started-a.started||String(a.id).localeCompare(String(b.id));
function parseRuns(bytes,offset){
 const rows=new Map();let invalid=0;
 const text=bytes.toString('utf8'),lines=text.split('\n');
 const partial=Boolean(lines.pop());
 // The preceding byte is retained for an exact line-boundary check.
 if(offset)lines.shift();
 for(const line of lines){
  if(!line.trim())continue;
  try{
   const row=JSON.parse(line);
   if(typeof row?.id!=='string'||!finite(row.at)){invalid++;continue}
   const first=rows.get(row.id);
   rows.set(row.id,{...first,...row,started:first?.started??(finite(row.started)?row.started:row.at-(finite(row.ms)?row.ms:0)),startEstimated:first?.startEstimated??(!finite(row.started)&&row.status!=='running')});
  }catch{invalid++}
 }
 return {rows:[...rows.values()].sort(order),invalid,partial};
}
async function readRange(file,from,to){
 const bytes=Buffer.alloc(to-from);
 let total=0;
 while(total<bytes.length){
  const {bytesRead}=await file.read(bytes,total,bytes.length-total,from+total);
  if(!bytesRead)return null;
  total+=bytesRead;
 }
 return bytes;
}
async function readSnapshot(path,cursor){
 let file;
 try{file=await open(path,'r')}catch(e){if(e.code==='ENOENT')return {missing:true,gap:Boolean(cursor),rows:[]};throw e}
 try{
  const stat=await file.stat(),identity=hash(JSON.stringify([stat.dev,stat.ino,stat.birthtimeMs]));
  const end=cursor?.end??stat.size;
  if(end>stat.size||cursor&&cursor.identity!==identity)return {gap:true,rows:[]};
  const key=identity+':'+stat.size+':'+stat.mtimeMs;
  const previous=cache.get(path);
  if(!cursor&&previous?.key===key)return previous;
  const start=Math.max(0,end-WINDOW),offset=Math.max(0,start-1),bytes=await readRange(file,offset,end);
  if(!bytes)return {gap:true,rows:[]};
  const fingerprint=hash(bytes);
  if(cursor?.fingerprint&&cursor.fingerprint!==fingerprint)return {gap:true,rows:[]};
  const parsed=parseRuns(bytes,start>0);
  if(cursor?.top){
   // A call whose completion was logged in the newer window was already reported there.
   const newer=await readRange(file,end,cursor.top);
   if(!newer)return {gap:true,rows:[]};
   const reported=new Set(parseRuns(newer,0).rows.map(row=>row.id));
   parsed.rows=parsed.rows.filter(row=>!reported.has(row.id));
  }
  // The first complete line of this window, where the next older window ends.
  const boundary=start>0?offset+bytes.indexOf(10)+1:0;
  const result={...parsed,key,identity,fingerprint,end,start,top:cursor?.top??null,boundary,missing:false,gap:false};
  if(!cursor){cache.clear();cache.set(path,result)}
  return result;
 }finally{await file.close()}
}
export async function readRunSnapshot(root,cursor){
 const path=runsFile(root);
 if(cursor)return readSnapshot(path,cursor);
 let work=pending.get(path);
 if(!work){work=readSnapshot(path).finally(()=>pending.delete(path));pending.set(path,work)}
 return work;
}
/** Raw rows since a time, oldest first, across as many windows as one query may read. For analysis inside this computer; never returned as is. */
export async function recentRuns(root,since,maxWindows=WINDOWS_PER_QUERY){
 const path=runsFile(root),rows=[];
 let snapshot=await readRunSnapshot(root),complete=true;
 for(let windows=1;;windows++){
  if(snapshot.gap){complete=false;break}
  rows.push(...snapshot.rows);
  if(!snapshot.boundary||snapshot.boundary>=snapshot.end||beforeRange(snapshot,{since}))break;
  if(windows>=maxWindows){complete=false;break}
  snapshot=await readSnapshot(path,olderWindow(snapshot));
 }
 return {rows:rows.filter(row=>row.started>=since).sort((a,b)=>a.started-b.started),complete};
}
const peerTools=new Set(['peer_send','peer_receive','peer_responder']);
const statuses=new Set(['running','passed','blocked','error','unconfirmed']);
const clientNames=new Set(['claude','claude-code','claude-desktop','codex','codex-cli','codex desktop','chatgpt','nexus-cli','nexus-chatgpt-local','shared-jev-cli','nexus-desktop','hermes','unknown']);
const clientKey=v=>typeof v==='string'?hash(v):null;
const word=v=>typeof v==='string'&&/^[A-Za-z_]{1,40}$/.test(v)?v:null;
function safeRun(row,toolNames){
 const source=row.source??(toolNames.has(row.tool)?'mcp':'unknown');
 if(!uuid(row.id)||!finite(row.started)||!['mcp','peer'].includes(source))return null;
 const tools=source==='peer'?peerTools:toolNames;
 if(!tools.has(row.tool))return null;
 const client=typeof row.client==='string'&&clientNames.has(row.client.toLowerCase())?row.client.toLowerCase():null;
 const out={id:row.id,source,sourceInferred:row.source===undefined,startEstimated:row.startEstimated===true,tool:row.tool,status:statuses.has(row.status)?row.status:'unknown',started:row.started,client,clientId:clientKey(row.client),outcome:word(row.outcome),errorType:word(row.errorType)};
 for(const key of ['ms','queueMs','executionMs','preparationMs','requestBytes','responseBytes','inputTokens','outputTokens','estimatedJevUsd','usageResponses','httpStatus']){
  out[key]=finite(row[key])?row[key]:null;
 }
 for(const key of ['taskId','fleetJobId','workflowId'])out[key]=uuid(row[key])?row[key]:null;
 for(const [key,n] of [['traceId',32],['spanId',16],['parentSpanId',16]])out[key]=hex(row[key],n)?row[key]:null;
 out.toolCallId=typeof row.toolCallId==='string'?row.toolCallId:null;
 out.usagePartial=typeof row.usagePartial==='boolean'?row.usagePartial:null;
 return out;
}
function queryFilters(args){
 const {since,until,tool,status,client,task_id,trace_id,source='all',limit=50}=args;
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Limit must be 1-100');
 if([since,until].some(v=>v!==undefined&&!finite(v))||since>until)throw Error('Invalid time range');
 if(!['all','mcp','peer'].includes(source)||status!==undefined&&!statuses.has(status))throw Error('Invalid source or status');
 if(task_id!==undefined&&!uuid(task_id)||trace_id!==undefined&&!hex(trace_id,32))throw Error('Invalid task or trace ID');
 for(const v of [tool,client])if(v!==undefined&&(typeof v!=='string'||!v.length||v.length>100))throw Error('Invalid filter');
 return {since,until,tool,status,client,task_id,trace_id,source,limit};
}
function matches(row,q){
 return (q.since===undefined||row.started>=q.since)&&(q.until===undefined||row.started<=q.until)
  &&(!q.tool||row.tool===q.tool)&&(!q.status||row.status===q.status)&&(!q.client||row.client===q.client||row.clientId===q.client||row.clientId===clientKey(q.client))
  &&(!q.task_id||row.taskId===q.task_id||row.fleetJobId===q.task_id)&&(!q.trace_id||row.traceId===q.trace_id)&&(q.source==='all'||row.source===q.source);
}
// `top` marks a cursor into an older window: the end of the newer window that follows it.
const validTop=c=>c.top===null||c.top===undefined||Number.isSafeInteger(c.top)&&c.top>=c.end&&c.top-c.end<=WINDOW+1;
function decodeCursor(value,filter){
 if(value==null)return null;
 if(typeof value!=='string'||value.length>1024)throw Error('Invalid history cursor');
 let c;try{c=JSON.parse(Buffer.from(value,'base64url').toString('utf8'))}catch{throw Error('Invalid history cursor')}
 if(c?.v!==1||c.filter!==filter||!Number.isSafeInteger(c.end)||c.end<0||!Number.isSafeInteger(c.index)||c.index<0||c.index>WINDOW||!hex(c.identity,64)||c.fingerprint!==null&&!hex(c.fingerprint,64)||!validTop(c))throw Error('Invalid history cursor or changed filters');
 return c;
}
const encodeCursor=(filter,at)=>Buffer.from(JSON.stringify({v:1,filter,...at})).toString('base64url');
const olderWindow=s=>({end:s.boundary,top:s.end,identity:s.identity,fingerprint:null,index:0});
// Rows are appended in time order, so a window that ends before `since` has nothing newer below it.
const beforeRange=(snapshot,q)=>q.since!==undefined&&snapshot.rows.length>0&&snapshot.rows.every(row=>row.at<q.since);
/** Collect matching rows from the newest window backwards until the page is full, the log ends or the read limit is met. */
async function collectRows(path,first,index,q,select){
 const rows=[],scan={invalid:0,unrecognized:0,partial:first.partial??false,windows:0};
 for(let snapshot=first;;snapshot=await readSnapshot(path,olderWindow(snapshot))){
  if(snapshot.gap)return {rows,scan:{...scan,gap:true},next:null};
  scan.windows++;
  const {all,unrecognized}=select(snapshot);
  scan.invalid+=snapshot.invalid??0;scan.unrecognized+=unrecognized;
  const page=all.slice(index,index+q.limit-rows.length);
  rows.push(...page);index+=page.length;
  if(index<all.length)return {rows,scan,next:{end:snapshot.end,top:snapshot.top,identity:snapshot.identity,fingerprint:snapshot.fingerprint,index}};
  if(!snapshot.boundary||snapshot.boundary>=snapshot.end||beforeRange(snapshot,q))return {rows,scan,next:null};
  if(rows.length>=q.limit||scan.windows>=WINDOWS_PER_QUERY)return {rows,scan,next:olderWindow(snapshot),older:true};
  index=0;
 }
}
export async function queryRunHistory(root,args,{tools,scope=null}){
 const q=queryFilters(args),filter=hash(JSON.stringify([q,scope])),cursor=decodeCursor(args.cursor,filter);
 const first=await readRunSnapshot(root,cursor),known=new Set(tools);
 const authorized=row=>!scope||Boolean(scope.jobId&&row.fleetJobId===scope.jobId&&row.agentId===scope.agentId);
 const select=snapshot=>{
  const permitted=snapshot.rows.filter(authorized),safe=permitted.map(row=>safeRun(row,known)).filter(Boolean);
  return {all:safe.filter(row=>matches(row,q)),unrecognized:permitted.length-safe.length};
 };
 const {rows,scan,next,older}=await collectRows(runsFile(root),first,cursor?.index??0,q,select);
 const coverage={missing:first.missing===true,cursorGap:scan.gap===true,olderHistoryOmitted:older===true,partialLastLine:scan.partial,invalidLines:scan.invalid,unrecognizedRecords:scan.unrecognized,windowBytes:WINDOW,windowsRead:scan.windows};
 const nextCursor=next?encodeCursor(filter,next):null;
 return {status:'done',scope:scope?'managed assignment':'local installation',rows,nextCursor,hasMore:nextCursor!==null,truncated:Boolean(nextCursor||coverage.partialLastLine||coverage.invalidLines||coverage.unrecognizedRecords||coverage.cursorGap),coverage,inspector:{view:'observability',route:'#/observability/'+(q.trace_id??q.task_id??''),note:'Open the native Desktop Observability view; its latest-500 window may not contain every result. Trace parents outside local retained evidence are unknown.'}};
}
