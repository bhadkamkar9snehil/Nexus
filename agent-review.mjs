// review_my_calls: what agents did through Nexus, what it cost and what to do differently. Reads the run log only: no arguments, paths or output are in it.
import {recentRuns} from './run-history.mjs';
import {createPatternWatch,ERROR_FIX,PATTERNS,tokens} from './agent-advice.mjs';
const HOUR=3600_000,STALE_MS=150_000,LARGE_BYTES=40_000,MIN_COMPARE=20;
const FILE_BYTES=new Set(['transfer_file','upload_file','read_image']); // their size is the file's, not text for the model
const FAILED_RUN=new Set(['failed','timed_out','lost']);
const UNNAMED='No known cause was recorded. get_call_trace shows the call; if it keeps failing, report the tool and the time.';
const percentile=(sorted,p)=>sorted.length?sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))]:null;
const rate=(n,all)=>all?Math.round(n/all*1000)/10:null;
const streamOf=row=>row.conn??'client:'+row.client;
const failed=row=>row.status==='error';

function collector(){
 const found=new Map();
 return {
  add(id,row,{calls=0,ms=0,bytes=0}={},text=PATTERNS[id]){
   const f=found.get(id)??{id,...text,count:0,wasted_calls:0,wasted_ms:0,wasted_tokens:0,tools:new Set(),clients:new Set(),last_at:0,examples:[]};
   f.count++;f.wasted_calls+=calls;f.wasted_ms+=ms;f.wasted_tokens+=tokens(bytes);
   f.tools.add(row.tool);f.clients.add(row.client);f.last_at=Math.max(f.last_at,row.started);
   f.examples.push({trace_id:row.traceId,tool:row.tool,at:row.started});
   found.set(id,f);
  },
  list:()=>[...found.values()].map(f=>({...f,tools:[...f.tools].slice(0,5),clients:[...f.clients].slice(0,5),examples:f.examples.slice(-3)})),
 };
}
/** How a logged call read a command: waited for its end, asked for a page, and whether the command was still running. */
function reading(row){
 const asked=name=>row.requestFields?.some(f=>f.name===name)===true;
 return {waited:asked('until_exit'),paged:asked('offset'),running:row.responseFields?.some(f=>f.name==='exit_code'&&f.type==='null')===true,bytes:row.responseBytes};
}
function patterns(rows,findings){
 const watches=new Map();
 for(const row of rows){
  if(row.status==='running')continue;
  const id=streamOf(row),watch=watches.get(id)??createPatternWatch();watches.set(id,watch);
  for(const {id:pattern,calls} of watch({tool:row.tool,at:row.started,key:row.argKey,failed:failed(row),session:row.session,...reading(row)}))
   findings.add(pattern,row,{calls,ms:row.ms??0,bytes:row.responseBytes??0});
 }
}
function outcomes(rows,findings,now){
 for(const row of rows){
  if(failed(row)){
   const code=row.errorType??'other',named=Object.hasOwn(ERROR_FIX,code);
   findings.add('error:'+row.tool+':'+code,row,{calls:1,ms:row.ms??0},{title:row.tool+' failed'+(named?': '+code.replaceAll('_',' '):', cause not recorded'),fix:ERROR_FIX[code]??UNNAMED,unnamed:!named});
  }
  if(row.tool==='run_script'&&FAILED_RUN.has(row.outcome))findings.add('failed_scripts',row,{calls:1,ms:row.ms??0});
  if(row.responseBytes>LARGE_BYTES&&!FILE_BYTES.has(row.tool))findings.add('large_answers',row,{bytes:row.responseBytes-LARGE_BYTES});
  if(row.status==='running'&&now-row.started>STALE_MS)findings.add('unfinished',row,{calls:1});
 }
}
/** One number for ordering: seconds lost, with a flat cost per extra call and per 1,000 tokens read. */
const cost=f=>f.wasted_ms/1000+f.wasted_calls*5+f.wasted_tokens/1000*2;
function analyse(rows,now){
 const findings=collector();
 patterns(rows,findings);outcomes(rows,findings,now);
 return findings.list().sort((a,b)=>cost(b)-cost(a));
}
function totals(rows,findings){
 const waste=new Set(Object.keys(PATTERNS)),times=rows.filter(r=>Number.isFinite(r.ms)).map(r=>r.ms).sort((a,b)=>a-b),errors=rows.filter(failed).length;
 const wasted=findings.filter(f=>waste.has(f.id)).reduce((n,f)=>n+f.wasted_calls,0);
 return {calls:rows.length,errors,error_percent:rate(errors,rows.length),blocked:rows.filter(r=>r.status==='blocked').length,avoidable_calls:wasted,avoidable_percent:rate(Math.min(wasted,rows.length),rows.length),
  p50_ms:percentile(times,.5),p95_ms:percentile(times,.95),answer_tokens:tokens(rows.reduce((n,r)=>n+(r.responseBytes??0),0))};
}
function grouped(rows,key){
 const groups=new Map();
 for(const row of rows){const k=row[key]??'unknown';groups.set(k,[...groups.get(k)??[],row]);}
 return [...groups].map(([name,all])=>({name,...totals(all,[])})).map(({avoidable_calls,avoidable_percent,...g})=>g).sort((a,b)=>b.calls-a.calls);
}
function trend(now,before){
 if(now.calls<MIN_COMPARE||before.calls<MIN_COMPARE)return {verdict:'not enough calls to compare',previous:before};
 const score=t=>t.error_percent+t.avoidable_percent,change=Math.round((score(now)-score(before))*10)/10;
 return {verdict:change<=-1?'better':change>=1?'worse':'unchanged',error_and_avoidable_points:change,previous:before};
}
/** Reviews rows (oldest first) of the period that ends at `now` and compares it with the equal period before. */
export function review(rows,{now=Date.now(),hours=24,limit=8}={}){
 const since=now-hours*HOUR,current=rows.filter(r=>r.started>=since),earlier=rows.filter(r=>r.started<since&&r.started>=since-hours*HOUR);
 const findings=analyse(current,now),summary=totals(current,findings);
 return {hours,summary,trend:trend(summary,totals(earlier,analyse(earlier,now))),findings:findings.slice(0,limit),findings_total:findings.length,
  clients:grouped(current,'client').slice(0,10),tools:grouped(current,'tool').slice(0,15)};
}
/** The review for a caller: scope session (this connection), client (every session of this client) or all. */
export async function reviewRuns(root,{hours=24,limit=8,scope='all',client,connection,now=Date.now(),windows}={}){
 const {rows,complete}=await recentRuns(root,now-2*hours*HOUR,windows);
 const mine=rows.filter(r=>r.source!=='peer'&&(scope==='all'?!client||r.client===client:scope==='session'?r.conn===connection:r.client===client));
 return {status:'done',scope,...(client&&scope!=='session'?{client}:{}),...review(mine,{now,hours,limit}),
  coverage:{complete,oldest_at:rows[0]?.started??null},
  next:'Apply the first fixes, then call review_my_calls again later: trend shows whether it helped. get_call_trace opens an example.',decisions:0};
}
const UNUSED='Nexus is installed here but this client hardly used it in the last 7 days. It is quicker than a shell for: finding any file on the PC (find_files), running a script and waiting for its result (run_script), Office and PDF text (read_document), other computers (pair_computers).';
/** What a session of an agent host should hear when it starts, as zero or one paragraphs. */
export async function startLessons(root,event,env=process.env){
 if(event!=='SessionStart')return [];
 const client=env.CLAUDECODE||env.CLAUDE_PROJECT_DIR?'claude-code':'codex-mcp-client';
 return reviewRuns(root,{hours:168,scope:'client',client,windows:2}).then(r=>[sessionLessons(r)].filter(Boolean),()=>[]);
}
/** One short paragraph for the start of a session, or nothing when there is nothing worth saying. */
export function sessionLessons(result){
 // A failure without a known cause teaches nothing at the start of a session.
 const top=result.findings.filter(f=>f.count>=3&&!f.unnamed).slice(0,2);
 if(result.summary.calls<5)return UNUSED;
 if(!top.length)return '';
 return `Nexus self-review of the last ${Math.round(result.hours/24)} days for this client (${result.summary.calls} calls, ${result.summary.error_percent}% failed):\n`+
  top.map(f=>`- ${f.title} (${f.count} times). ${f.fix}`).join('\n')+'\nreview_my_calls shows the details.';
}
