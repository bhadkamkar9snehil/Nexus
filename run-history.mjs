// Shared bounded reader for the Desktop inspector and read-only MCP history.
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const WINDOW=2*1024*1024;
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
  const start=Math.max(0,end-WINDOW),offset=Math.max(0,start-1),bytes=Buffer.alloc(end-offset);
  let total=0;
  while(total<bytes.length){
   const {bytesRead}=await file.read(bytes,total,bytes.length-total,offset+total);
   if(!bytesRead)return {gap:true,rows:[]};
   total+=bytesRead;
  }
  const fingerprint=hash(bytes);
  if(cursor&&cursor.fingerprint!==fingerprint)return {gap:true,rows:[]};
  const parsed=parseRuns(bytes,start>0);
  const result={...parsed,key,identity,fingerprint,end,start,missing:false,gap:false};
  if(!cursor){cache.clear();cache.set(path,result)}
  return result;
 }finally{await file.close()}
}
export async function readRunSnapshot(root,cursor){
 const path=join(root,'runs.jsonl');
 if(cursor)return readSnapshot(path,cursor);
 let work=pending.get(path);
 if(!work){work=readSnapshot(path).finally(()=>pending.delete(path));pending.set(path,work)}
 return work;
}
const peerTools=new Set(['peer_send','peer_receive','peer_responder']);
const statuses=new Set(['running','passed','blocked','error','unconfirmed']);
const clientNames=new Set(['claude','claude-code','claude-desktop','codex','codex-cli','codex desktop','chatgpt','nexus-cli','nexus-chatgpt-local','shared-jev-cli','nexus-desktop','hermes','unknown']);
const clientKey=v=>typeof v==='string'?hash(v):null;
function safeRun(row,toolNames){
 const source=row.source??(toolNames.has(row.tool)?'mcp':'unknown');
 if(!uuid(row.id)||!finite(row.started)||!['mcp','peer'].includes(source))return null;
 const tools=source==='peer'?peerTools:toolNames;
 if(!tools.has(row.tool))return null;
 const client=typeof row.client==='string'&&clientNames.has(row.client.toLowerCase())?row.client.toLowerCase():null;
 const out={id:row.id,source,sourceInferred:row.source===undefined,startEstimated:row.startEstimated===true,tool:row.tool,status:statuses.has(row.status)?row.status:'unknown',started:row.started,client,clientId:clientKey(row.client)};
 for(const key of ['ms','queueMs','executionMs','preparationMs','requestBytes','responseBytes','inputTokens','outputTokens','estimatedJevUsd','usageResponses','httpStatus']){
  out[key]=finite(row[key])?row[key]:null;
 }
 for(const key of ['taskId','fleetJobId','workflowId'])out[key]=uuid(row[key])?row[key]:null;
 for(const [key,n] of [['traceId',32],['spanId',16],['parentSpanId',16]])out[key]=hex(row[key],n)?row[key]:null;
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
function decodeCursor(value,filter){
 if(value==null)return null;
 if(typeof value!=='string'||value.length>1024)throw Error('Invalid history cursor');
 let c;try{c=JSON.parse(Buffer.from(value,'base64url').toString('utf8'))}catch{throw Error('Invalid history cursor')}
 if(c?.v!==1||c.filter!==filter||!Number.isSafeInteger(c.end)||c.end<0||!Number.isSafeInteger(c.index)||c.index<0||c.index>WINDOW||!hex(c.identity,64)||!hex(c.fingerprint,64))throw Error('Invalid history cursor or changed filters');
 return c;
}
export async function queryRunHistory(root,args,{tools,scope=null}){
 const q=queryFilters(args),filter=hash(JSON.stringify([q,scope])),cursor=decodeCursor(args.cursor,filter);
 const snapshot=await readRunSnapshot(root,cursor);
 const coverage={missing:snapshot.missing===true,cursorGap:snapshot.gap===true,olderHistoryOmitted:(snapshot.start??0)>0,partialLastLine:snapshot.partial??false,invalidLines:snapshot.invalid??0,windowBytes:WINDOW};
 const known=new Set(tools);
 const authorized=row=>!scope||Boolean(scope.jobId&&row.fleetJobId===scope.jobId&&row.agentId===scope.agentId);
 const permitted=snapshot.rows.filter(authorized),safe=permitted.map(row=>safeRun(row,known)).filter(Boolean);
 const all=safe.filter(row=>matches(row,q));
 coverage.unrecognizedRecords=permitted.length-safe.length;
 const index=cursor?.index??0,rows=all.slice(index,index+q.limit),next=index+rows.length;
 const nextCursor=next<all.length?Buffer.from(JSON.stringify({v:1,filter,end:snapshot.end,identity:snapshot.identity,fingerprint:snapshot.fingerprint,index:next})).toString('base64url'):null;
 return {status:'done',scope:scope?'managed assignment':'local installation',rows,nextCursor,hasMore:nextCursor!==null,truncated:Boolean(nextCursor||coverage.olderHistoryOmitted||coverage.partialLastLine||coverage.invalidLines||coverage.unrecognizedRecords||coverage.cursorGap),coverage,inspector:{view:'observability',route:'#/observability/'+(q.trace_id??q.task_id??''),note:'Open the native Desktop Observability view; its latest-500 window may not contain every result. Trace parents outside local retained evidence are unknown.'}};
}
