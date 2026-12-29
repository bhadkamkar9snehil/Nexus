import {State} from './widgets';
import {More,ScrollRegion} from './layout';
import {useEffect,useMemo,useRef,useState} from 'react';
import {ChevronLeft,ChevronRight,X} from 'lucide-react';
import {Button} from './upstream/button';
import {Run,toolName,group,many,quantile,seconds,number,money,words} from './data';
import {cn} from './utils';
import {recordedDuration as duration,runTimeAxis,RunTimingBar} from './execution-flow';

const control='nx-input';
const fill=(s:string)=>s==='passed'?'fill-success':s==='error'?'fill-destructive':s==='blocked'?'fill-warning':s==='running'?'fill-info':'fill-subtle-foreground';
const clock=(n:number)=>new Date(n).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const stamp=(n:number)=>new Date(n).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const missing='Not recorded';
const categories=['All','Browser','Desktop','Terminal','Search','Network','Agents','Decisions','Visual','Nexus','Errors'];
const bucket=(r:Run)=>['error','blocked'].includes(r.status);
type Sort='started'|'tool'|'client'|'status'|'ms';
function TraceDetail({runs,run,now,select}:{runs:Run[];run:Run;now:number;select:(id:string)=>void}){
 const trace=run.traceId?runs.filter(r=>r.traceId===run.traceId).sort((a,b)=>a.started-b.started):[];
 if(!trace.length)return <p className="p-3 text-xs text-muted-foreground">No trace recorded.</p>;
 const axis=runTimeAxis(trace,now),{start,end}=axis;
 return <section aria-label="Trace calls" className="px-3 text-xs">
 <p className="mb-2 text-muted-foreground tabular-nums">{seconds(end-start)} from first to last{trace.some(bucket)&&' · '+trace.filter(bucket).length+' failed or blocked'}</p>
 {trace.map(r=><button key={r.id} aria-label={'Inspect trace call '+r.id+': '+r.tool} aria-current={r.id===run.id?'true':undefined} className="block w-full min-w-0 border-b py-2 text-left hover:bg-surface-2 aria-current:bg-surface-2" onClick={()=>select(r.id)}><div className="flex min-w-0 justify-between gap-2"><span className="min-w-0 truncate font-mono" title={r.tool}>{r.tool}</span><span className="shrink-0">{r.status}</span></div><div className="mt-1 flex justify-between gap-2 text-muted-foreground tabular-nums"><span>+{seconds(r.started-start)}</span><span>{duration(r,now)==null?missing:seconds(duration(r,now)!)}</span></div><RunTimingBar run={r} axis={axis} now={now}/></button>)}
 </section>;
}
const recorded=([,v]:unknown[])=>v!=null&&v!=='';
function Facts({rows}:{rows:Row[]}){
 return <dl>{rows.filter(recorded).map(([k,v])=><div key={k} className="ops-fact"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
type Row=(string|number|null|undefined)[];
const bytes=(n?:number)=>n==null?null:number(n)+' B',span=(n?:number)=>n==null?null:seconds(n),yes=(v?:boolean)=>v===undefined?null:v?'Yes':'No';
const contextRows=(r:Run):Row[]=>[['Agent',r.agentId],['Client',[r.client,r.clientVersion].filter(Boolean).join(' ')||null],['Computer',r.device],['Other computer',r.peer],['Backend',r.backend],['Outcome',r.outcome],['Error',r.errorType],['Jev decisions',r.decisions||null],['Actions',r.steps||null]];
const timeRows=(r:Run,ms:number|null):Row[]=>[['Started',stamp(r.started)],['Finished',r.ms==null?null:stamp(r.started+r.ms)],['Total',ms==null?null:seconds(ms)],['Waiting',span(r.queueMs)],['Preparing',span(r.preparationMs)],['Working',span(r.executionMs)]];
const useRows=(r:Run):Row[]=>[['Tokens in',r.inputTokens?.toLocaleString()],['Tokens out',r.outputTokens?.toLocaleString()],['Estimated Jev cost',r.estimatedJevUsd==null?null:money(r.estimatedJevUsd)],['Complete',r.usagePartial?'Partly reported':null],...(r.usageSamples??[]).map((u):Row=>['After '+seconds(u.atMs),number(u.inputTokens)+' in, '+number(u.outputTokens)+' out'])];
const visualRows=(r:Run):Row[]=>[['Model',r.visual?.model],['Verdict',r.visual?.verdict],['Saved answer used',yes(r.visual?.cacheHit)],['Repeated request',yes(r.visual?.deduplicated)],['Observations',r.visual?.observations],['Image hashes',r.visual?.assetHashes?.join(', ')],['Contract hash',r.visual?.contractHash]];
const idRows=(r:Run):Row[]=>[['Call',r.id],['Trace',r.traceId],['Span',r.spanId],['Parent span',r.parentSpanId],['Session',r.session],['Task',r.taskId],['Agent task',r.fleetJobId],['Workflow',r.workflowId],['Step',r.workflowStepId],['Message',r.messageId],['Message kind',r.messageKind],['Responder',r.responder],['Source',r.source],['Hop',r.hop],['HTTP status',r.httpStatus],['Transfer',[r.transferDirection,bytes(r.transferBytes)].filter(Boolean).join(', ')||null]];
const some=(rows:Row[])=>rows.some(recorded);
function Fields({title,list,size}:{title:string;list:Run['requestFields'];size?:number}){
 return <><h4>{title}{size!=null&&<span> {number(size)} B</span>}</h4>{list?.length?list.map(f=><div key={f.name} className="ops-fact"><dt className="break-all font-mono">{f.name}</dt><dd>{f.type}{f.bytes!=null?' · '+number(f.bytes)+' B':f.count!=null?' · '+many(f.count,'item'):''}</dd></div>):<p className="nx-empty">Not recorded</p>}</>;
}
function Detail({run,now,close,runs,select}:{run:Run;now:number;close:()=>void;runs:Run[];select:(id:string)=>void}){
 const ms=duration(run,now),trace=run.traceId?runs.filter(r=>r.traceId===run.traceId).length:0,use=useRows(run),visual=visualRows(run);
 return <aside aria-label="Call details" className="nexus-scroll ops-inspector" tabIndex={0}>
  <div className="nx-aside-head"><div><h3>{toolName(run.tool)}</h3><p><State value={run.status}/>{ms!=null&&' · '+seconds(ms)} · {clock(run.started)}</p></div><Button size="icon-sm" variant="ghost" aria-label="Close details" onClick={close}><X/></Button></div>
  <Facts rows={contextRows(run)}/>
  {some(use)&&<More title="Tokens and cost"><Facts rows={use}/></More>}
  <More title="Timing"><Facts rows={timeRows(run,ms)}/></More>
  {trace>1&&<More title="Related calls" note={trace}><TraceDetail runs={runs} run={run} now={now} select={select}/></More>}
  {some(visual)&&<More title="Image check"><Facts rows={visual}/></More>}
  <More title="Request and response" note="Names and sizes"><Fields title="Request" list={run.requestFields} size={run.requestBytes}/><Fields title="Response" list={run.responseFields} size={run.responseBytes}/><p className="nx-empty">Contents are never recorded.</p></More>
  <More title="Identifiers"><Facts rows={idRows(run)}/></More>
 </aside>;
}
/** The three figures that matter for the calls in view. */
function Summary({runs,loading}:{runs:Run[];loading:boolean}){
 const finished=runs.filter(r=>['passed','error','blocked'].includes(r.status)),middle=quantile(runs.flatMap(r=>r.ms==null?[]:[r.ms]),.5);
 return <span className="text-muted-foreground tabular-nums">{loading?'Loading…':[many(runs.length,'call'),finished.length&&Math.round(finished.filter(r=>r.status==='passed').length/finished.length*100)+'% succeeded',middle!=null&&'usually '+seconds(middle)].filter(Boolean).join(' · ')}</span>;
}
export function ObservabilityView({runs,now,loading,initialQuery=''}:{runs:Run[];now:number;loading:boolean;initialQuery?:string}){
 const [query,Q]=useState(initialQuery),[category,C]=useState('All'),[status,S]=useState(''),[backend,B]=useState(''),[session,Session]=useState(''),[client,Client]=useState(''),[range,Range]=useState<[number,number]>([0,100]),[selected,Select]=useState(''),[sort,SortBy]=useState<Sort>('started'),[asc,Asc]=useState(false),[more,More]=useState(false),[page,P]=useState(0),[min,Min]=useState(''),[max,Max]=useState(''),[steps,Steps]=useState(''),[decisions,Decisions]=useState(''),[tool,Tool]=useState('');
 const size=50,drag=useRef<number|null>(null);
 useEffect(()=>{if(initialQuery){Q(initialQuery);Select(initialQuery);C('All');S('');B('');Session('');Client('');Min('');Max('');Steps('');Decisions('');Tool('');Range([0,100]);}},[initialQuery]);
 const source=runs,at=now;
 const timed=useMemo(()=>source.filter(r=>Number.isFinite(r.started)),[source]);
 const start=timed.length?Math.min(...timed.map(r=>r.started)):at-60000;
 const end=Math.max(start+1,...timed.map(r=>r.started+(duration(r,at)??0)));
 const span=end-start,lo=start+span*range[0]/100,hi=start+span*range[1]/100,windowMs=Math.max(1,hi-lo);
 const inWindow=timed.filter(r=>r.started<=hi&&r.started+(duration(r,at)??0)>=lo);
 const selectedStatus=status==='attention'?['error','blocked','unconfirmed']:status?[status]:null;
 const exactFields=[['tool',tool],['backend',backend],['session',session],['client',client]] as const;
 const numericLimits=[['ms',min,1000,1],['ms',max,1000,-1],['steps',steps,1,1],['decisions',decisions,1,1]] as const;
 const search=query.toLowerCase();
 const match=(r:Run)=>{
  if(category!=='All'&&(category==='Errors'?!bucket(r):group(r.tool)!==category))return false;
  if(selectedStatus&&!selectedStatus.includes(r.status))return false;
  if(exactFields.some(([key,value])=>value&&r[key]!==value))return false;
  if(numericLimits.some(([key,value,scale,direction])=>value&&(r[key]==null||direction*(r[key]!-Number(value)*scale)<0)))return false;
  return !search||[r.tool,toolName(r.tool),r.id,r.session,r.backend,r.status,r.client,r.peer,r.agentId,r.fleetJobId,r.workflowId,r.workflowStepId,r.taskId,r.traceId,r.messageId,r.outcome].join(' ').toLowerCase().includes(search);
 };
 const filtered=inWindow.filter(match);
 const sorted=[...filtered].sort((a,b)=>{const x=sort==='ms'?duration(a,at):a[sort],y=sort==='ms'?duration(b,at):b[sort];if(x==null)return y==null?0:1;if(y==null)return -1;return (x<y?-1:x>y?1:0)*(asc?1:-1);});
 const pages=Math.max(1,Math.ceil(sorted.length/size)),current=Math.min(page,pages-1),rows=sorted.slice(current*size,(current+1)*size),chosen=source.find(r=>r.id===selected);
 useEffect(()=>P(0),[query,category,status,backend,session,client,range,sort,asc,min,max,steps,decisions,tool]);
 const reset=()=>{Select('');Q('');C('All');S('');B('');Session('');Client('');Range([0,100]);Min('');Max('');Steps('');Decisions('');Tool('');};
 const hidden=[backend,session,client,tool,min,max,steps,decisions].filter(Boolean).length,filtering=!!(hidden||query||status||category!=='All'||range[0]>0||range[1]<100);
 const order=(s:Sort)=>{if(s===sort)Asc(!asc);else{SortBy(s);Asc(s==='started'||s==='tool');}};
 const percent=(x:number,left:number,w:number)=>Math.max(0,Math.min(100,(x-left)/Math.max(w,1)*100));
 return <div className="ops-activity" data-testid="observability">
 <section aria-label="Call explorer" className="nexus-panel">
 <div className="ops-filterbar"><input type="search" className={cn(control,'w-48 flex-1')} value={query} onChange={e=>Q(e.target.value)} placeholder="Search calls" aria-label="Search calls"/><select className={control} aria-label="Kind" value={category} onChange={e=>C(e.target.value)}><option value="All">All kinds</option>{categories.slice(1,-1).map(c=><option key={c}>{c}</option>)}</select><select className={control} aria-label="Status" value={status} onChange={e=>S(e.target.value)}><option value="">Any status</option><option value="attention">Needs attention</option>{['passed','error','blocked','running','unconfirmed'].map(s=><option key={s} value={s}>{words(s)}</option>)}</select><Button variant="ghost" size="sm" aria-expanded={more} onClick={()=>More(!more)}>Filters{hidden>0&&' ('+hidden+')'}</Button>{filtering&&<Button variant="ghost" size="sm" onClick={reset}>Clear</Button>}</div>
 {more&&<div className="ops-filterbar ops-more" role="group" aria-label="Advanced call filters"><select className={control} aria-label="Backend" value={backend} onChange={e=>B(e.target.value)}><option value="">All backends</option>{[...new Set(source.flatMap(r=>r.backend?[r.backend]:[]))].sort().map(b=><option key={b}>{b}</option>)}</select><select className={control} aria-label="Session" value={session} onChange={e=>Session(e.target.value)}><option value="">All sessions</option>{[...new Set(source.flatMap(r=>r.session?[r.session]:[]))].sort().map(s=><option key={s}>{s}</option>)}</select><select className={control} aria-label="MCP client" value={client} onChange={e=>Client(e.target.value)}><option value="">All MCP clients</option>{[...new Set(source.flatMap(r=>r.client?[r.client]:[]))].sort().map(c=><option key={c}>{c}</option>)}</select><select className={control} aria-label="Tool filter" value={tool} onChange={e=>Tool(e.target.value)}><option value="">All tools</option>{[...new Set(source.map(r=>r.tool))].sort().map(t=><option key={t}>{t}</option>)}</select>{([["Least seconds",min,Min],["Most seconds",max,Max],["Least steps",steps,Steps],["Least Jev calls",decisions,Decisions]] as const).map(([label,value,set])=><input key={label} type="number" min="0" step="any" className={control} aria-label={label} placeholder={label} value={value} onChange={e=>set(e.target.value)}/>)}<section className="ops-timeline w-full" aria-label="Timeline overview">
 <div className="flex min-h-6 items-center justify-between gap-2 text-xs text-muted-foreground"><span className="tabular-nums">{stamp(lo)} – {new Date(lo).toDateString()===new Date(hi).toDateString()?clock(hi):stamp(hi)} · {seconds(windowMs)}</span>{(range[0]>0||range[1]<100)&&<Button size="sm" variant="ghost" onClick={()=>Range([0,100])}>Reset range</Button>}</div>
 <svg viewBox="0 0 1000 80" preserveAspectRatio="none" className="h-9 w-full touch-none cursor-crosshair rounded-md border bg-surface-2" role="img" aria-label="Call timeline; drag to select a time range" onPointerDown={e=>{const b=e.currentTarget.getBoundingClientRect();drag.current=percent(e.clientX,b.left,b.width);e.currentTarget.setPointerCapture(e.pointerId);}} onPointerMove={e=>{if(drag.current==null)return;const b=e.currentTarget.getBoundingClientRect(),p=percent(e.clientX,b.left,b.width);Range([Math.min(p,drag.current),Math.max(p,drag.current)]);}} onPointerUp={e=>{if(drag.current==null)return;const b=e.currentTarget.getBoundingClientRect(),p=percent(e.clientX,b.left,b.width);if(Math.abs(p-drag.current)<.3)Range([0,100]);drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>
 {[0,250,500,750,1000].map(x=><line key={x} x1={x} x2={x} y1="0" y2="80" className="stroke-border"/>)}
 {timed.map(r=>{const lane=Math.max(0,categories.indexOf(group(r.tool))-1);return <rect key={r.id} x={(r.started-start)/span*1000} y={2+lane*8.6} width={Math.max(2,(duration(r,at)??0)/span*1000)} height="6" rx="1" className={fill(r.status)} opacity={match(r)?1:.2}/>;})}
 <rect x="0" y="0" width={range[0]*10} height="80" fill="currentColor" opacity=".09"/><rect x={range[1]*10} y="0" width={(100-range[1])*10} height="80" fill="currentColor" opacity=".09"/><rect x={range[0]*10+1} y="1" width={Math.max(0,(range[1]-range[0])*10-2)} height="78" fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" opacity=".65"/>
 </svg>
 </section></div>}
 <div className={cn('min-w-0',chosen&&'ops-with-inspector')}>
 <div className="min-w-0"><ScrollRegion primary className="ops-trace-scroll" data-testid="waterfall-scroll" aria-label="Call waterfall table"><table className="w-full"><thead><tr>{([['Tool','tool'],['Client','client'],['Status','status'],['Started','started'],['Duration','ms']] as const).map(([label,key])=><th key={key} className={key==='ms'?'num':key==='client'?'nx-wide':undefined} aria-sort={sort===key?(asc?'ascending':'descending'):undefined}><button onClick={()=>order(key)}>{label}{sort===key?(asc?' ↑':' ↓'):''}</button></th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.id} aria-selected={r.id===selected} onClick={()=>Select(r.id)}><td><button className="nx-open" aria-label={toolName(r.tool)+', '+clock(r.started)}>{toolName(r.tool)}</button></td><td className="nx-wide">{r.peer??r.client??group(r.tool)}</td><td><State value={r.status}/></td><td className="nw-numeric" title={stamp(r.started)}>{clock(r.started)}</td><td className="num nw-numeric">{duration(r,at)==null?'—':seconds(duration(r,at)!)+(r.ms==null?' so far':'')}</td></tr>)}</tbody></table>{!rows.length&&<p className="nx-empty">{loading?'Loading recorded calls…':'No matching calls. Change the filters or time range.'}</p>}</ScrollRegion>
 <div className="ops-pagination"><Summary runs={sorted} loading={loading}/><div className="flex items-center gap-2"><Button size="icon-sm" variant="ghost" aria-label="Previous calls" disabled={!current} onClick={()=>P(current-1)}><ChevronLeft/></Button><span>{current+1} / {pages}</span><Button size="icon-sm" variant="ghost" aria-label="Next calls" disabled={current>=pages-1} onClick={()=>P(current+1)}><ChevronRight/></Button></div></div></div>
 {chosen&&<Detail run={chosen} now={at} close={()=>Select('')} runs={source} select={Select}/>}</div>
 </section>
 </div>;
}
