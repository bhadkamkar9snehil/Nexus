import {useEffect,useId,useMemo,useRef,useState} from 'react';
import type {Run} from './data';
import {seconds,number,money} from './data';
import {time} from './mail';

export type FlowNode={id:string;title:string;owner?:string;state:string;parents:string[];detail?:string};
const tone=(s:string)=>['failed','error','rejected'].includes(s)?'danger':['blocked','uncertain','approval','review','unconfirmed','ci_wait','delivery_unknown'].includes(s)?'warning':['completed','accepted','passed'].includes(s)?'success':s==='running'?'active':'neutral';
const stateLabel=(s:string)=>s.replaceAll('_',' ');
const operationType=(r:Run)=>r.tool==='peer_responder'?'Agent':r.tool==='peer_send'||r.tool==='peer_receive'?'Transport':r.tool.startsWith('visual_')?'Visual':/^jev_(select|rank|classify|verify|semantic)/.test(r.tool)?'Decision':'Tool';
const operationTime=(r:Run)=>r.ms==null?'Duration unknown':seconds(r.ms);
const owner=(r:Run)=>[r.agentId||r.responder||r.client||r.source||'MCP',r.device||r.peer].filter(Boolean).join(' / ');
export function relatedRuns(runs:Run[],{tasks=[],messages=[],traceIds=[]}:{tasks?:string[];messages?:string[];traceIds?:string[]}){
 const seeds=runs.filter(r=>(!!r.taskId&&tasks.includes(r.taskId))||(!!r.fleetJobId&&tasks.includes(r.fleetJobId))||(!!r.messageId&&messages.includes(r.messageId)));
 const traces=new Set([...traceIds,...seeds.flatMap(r=>r.traceId?[r.traceId]:[])]);
 const ids=new Set(seeds.map(r=>r.id));
 return runs.filter(r=>ids.has(r.id)||!!r.traceId&&traces.has(r.traceId));
}
export function runNodes(runs:Run[]):FlowNode[]{
 const spans=new Map(runs.filter(r=>r.traceId&&r.spanId).map(r=>[r.traceId+'/'+r.spanId,r.id]));
 return [...runs].sort((a,b)=>a.started-b.started).map(r=>({id:r.id,title:r.tool,owner:operationType(r)+' · '+owner(r),state:r.status,parents:r.parentSpanId?[spans.get(r.traceId+'/'+r.parentSpanId)??'Missing parent '+r.parentSpanId]:[],detail:[operationTime(r),r.outcome].filter(Boolean).join(' · ')}));
}
const W=208,H=78,DX=252,DY=98;
function layout(nodes:FlowNode[]){
 const known=new Map(nodes.map(n=>[n.id,n])),depth=new Map<string,number>();
 const remaining=new Set(known.keys());let changed=true;
 while(changed&&remaining.size){changed=false;for(const id of remaining){const n=known.get(id)!;const parents=n.parents.filter(p=>known.has(p));if(parents.some(p=>!depth.has(p)))continue;depth.set(id,Math.max(0,...parents.map(p=>depth.get(p)!+1)));remaining.delete(id);changed=true;}}
 const lanes=new Map<number,number>();
 const positions=nodes.map(n=>{const col=depth.get(n.id)??0,row=lanes.get(col)??0;lanes.set(col,row+1);return {...n,x:16+col*DX,y:16+row*DY}});
 return {positions,byId:new Map(positions.map(n=>[n.id,n])),width:Math.max(240,...positions.map(n=>n.x+W+16)),height:Math.max(110,...positions.map(n=>n.y+H+16)),cycle:remaining.size>0,missing:nodes.reduce((s,n)=>s+n.parents.filter(p=>!known.has(p)).length,0)};
}
export function FlowCanvas({nodes,selected,onSelect,caption='Recorded dependency graph'}:{nodes:FlowNode[];selected?:string;onSelect:(id:string)=>void;caption?:string}){
 const g=useMemo(()=>layout(nodes),[nodes]),[zoom,Z]=useState(1),[path,P]=useState(false),[pan,Pan]=useState({x:0,y:0,w:1,h:1});
 const viewport=useRef<HTMLDivElement>(null),arrow=useId();
 function sync(){const v=viewport.current;if(v)Pan({x:v.scrollLeft/zoom,y:v.scrollTop/zoom,w:v.clientWidth/zoom,h:v.clientHeight/zoom});}
 useEffect(()=>{sync();const v=viewport.current;if(!v)return;const ro=new ResizeObserver(sync);ro.observe(v);return()=>ro.disconnect()},[zoom,g.width,g.height]);
 const related=new Set(selected?[selected]:[]);
 if(path&&selected){let changed=true;while(changed){changed=false;for(const n of nodes)if(related.has(n.id))for(const p of n.parents)if(!related.has(p)){related.add(p);changed=true;}}}
 const edges=g.positions.flatMap(n=>n.parents.flatMap(id=>{const p=g.byId.get(id);return p?[{id:p.id+'>'+n.id,p,n}]:[]}));
 const fit=()=>{const v=viewport.current;if(v)Z(Math.max(.2,Math.min(1,(v.clientWidth-4)/g.width,(v.clientHeight-4)/g.height)))};
 if(!nodes.length)return <p className="nw-empty">No recorded nodes for this selection.</p>;
 return <div className="nf-flow"><div className="nf-tools"><span>{caption} · {nodes.length} nodes · {edges.length} links</span><div className="nw-spacer"/><button aria-pressed={path} onClick={()=>P(!path)}>Upstream path</button><button onClick={()=>Z(z=>Math.max(.2,z-.15))} aria-label="Zoom out">−</button><button onClick={()=>Z(1)}>{Math.round(zoom*100)}%</button><button onClick={()=>Z(z=>Math.min(2,z+.15))} aria-label="Zoom in">+</button><button onClick={fit}>Fit</button></div>
 {(g.missing>0||g.cycle)&&<div className="nf-warning">{g.missing?g.missing+' parent links outside the available records. ':''}{g.cycle?'Cycle in recorded links; unresolved nodes are shown in the first column.':''}</div>}
 <div className="nf-viewport" ref={viewport} onScroll={sync} tabIndex={0} aria-label="Flow canvas">
 <div style={{width:g.width*zoom,height:g.height*zoom,position:'relative'}}><div className="nf-plane" style={{width:g.width,height:g.height,transform:'scale('+zoom+')'}}>
 <svg className="nf-edges" width={g.width} height={g.height} aria-hidden="true"><defs><marker id={arrow} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6"/></marker></defs>{edges.map(({id,p,n})=>{const x=p.x+W,y=p.y+H/2,end=n.x-4,ey=n.y+H/2,mid=(x+end)/2;return <path key={id} d={'M'+x+' '+y+' C'+mid+' '+y+' '+mid+' '+ey+' '+end+' '+ey} markerEnd={'url(#'+arrow+')'} className={path&&related.has(p.id)&&related.has(n.id)?'nf-highlight':''}/>})}</svg>
 {g.positions.map(n=><button key={n.id} className={'nf-node'+(selected===n.id?' nf-selected':'')+(path&&selected&&!related.has(n.id)?' nf-dim':'')} data-tone={tone(n.state)} style={{left:n.x,top:n.y,width:W,height:H}} onClick={()=>onSelect(n.id)} aria-current={selected===n.id} title={[n.title,n.owner,n.state,n.detail].filter(Boolean).join(' | ')}><strong>{n.title}</strong><span>{n.owner||'Unassigned'}</span><span className="nf-node-bottom"><b>{stateLabel(n.state)}</b><small>{n.detail}</small></span></button>)}</div></div>
 </div><div className="nf-map"><svg viewBox={'0 0 '+g.width+' '+g.height} role="img" aria-label="Flow overview" onClick={e=>{const v=viewport.current,b=e.currentTarget.getBoundingClientRect();if(v){const k=Math.min(b.width/g.width,b.height/g.height);v.scrollTo(((e.clientX-b.left-(b.width-g.width*k)/2)/k)*zoom-v.clientWidth/2,((e.clientY-b.top-(b.height-g.height*k)/2)/k)*zoom-v.clientHeight/2)}}}><rect width={g.width} height={g.height} fill="var(--canvas)"/>{g.positions.map(n=><rect key={n.id} x={n.x} y={n.y} width={W} height={H} fill={selected===n.id?'var(--signal)':'var(--border-strong)'}/>)}<rect x={pan.x} y={pan.y} width={Math.min(pan.w,g.width)} height={Math.min(pan.h,g.height)} fill="none" stroke="var(--foreground)" strokeWidth={Math.max(2,g.width/120)}/></svg></div>
 </div>
}
export const recordedDuration=(r:Run,now?:number)=>r.ms!=null?Math.max(0,r.ms):r.status==='running'&&now!=null?Math.max(0,now-r.started):null;
export function runTimeAxis(runs:Run[],now?:number){
 const start=runs.length?Math.min(...runs.map(r=>r.started)):0;
 const end=Math.max(start,...runs.map(r=>r.started+(recordedDuration(r,now)??0)));
 return {start,end,span:Math.max(1,end-start)};
}
export function RunTimingBar({run,axis,now}:{run:Run;axis:ReturnType<typeof runTimeAxis>;now?:number}){
 const ms=recordedDuration(run,now);
 return <span aria-hidden className="relative mt-1 block h-1.5 overflow-hidden bg-surface-3">{ms!=null&&<span className="nf-timing absolute h-full min-w-px" data-tone={tone(run.status)} style={{background:'currentColor',left:(run.started-axis.start)/axis.span*100+'%',width:ms/axis.span*100+'%'}}/>}</span>;
}
export function ExecutionView({runs,mode='Timeline'}:{runs:Run[];mode?:'Timeline'|'Flow'|'Evidence'}){
 const [id,I]=useState(''),[query,Q]=useState('');
 const sorted=useMemo(()=>[...runs].sort((a,b)=>a.started-b.started||a.id.localeCompare(b.id)),[runs]);
 const visible=sorted.filter(r=>[r.tool,r.agentId,r.responder,r.client,r.device,r.peer,r.status,r.traceId,r.taskId,r.fleetJobId,r.messageId].join(' ').toLowerCase().includes(query.toLowerCase()));
 const chosen=visible.find(r=>r.id===id)??visible[0];
 const reported=visible.filter(r=>r.inputTokens!=null||r.outputTokens!=null);
 const nodes=useMemo(()=>runNodes(visible),[visible]),axis=runTimeAxis(sorted);
 return <div className="nf-execution">{runs.length>0&&<div className="nf-tools"><strong>{visible.length} recorded {visible.length===1?'operation':'operations'}</strong><span>{reported.length}/{visible.length} with token data</span>{mode==='Timeline'&&<span>{seconds(axis.end-axis.start)} recorded span</span>}<div className="nw-spacer"/><input aria-label="Search execution" placeholder="Search operations" value={query} onChange={e=>Q(e.target.value)}/></div>}
 {!runs.length?<p className="nw-empty">No tool calls are linked to this yet. Calls made on another computer, or before linking was added, are not shown.</p>:<><div className="nf-execution-main">{mode==='Flow'?<FlowCanvas nodes={nodes} selected={chosen?.id} onSelect={I} caption="Observed parent spans"/>:<div className="nf-run-list" aria-label="Recorded operations">{!visible.length&&<p className="nw-empty">No operations match this search.</p>}{visible.map(r=><button className={'nf-run'+(chosen?.id===r.id?' nf-selected':'')} key={r.id} aria-current={chosen?.id===r.id?'true':undefined} onClick={()=>I(r.id)}><time title={time(r.started)}>{new Date(r.started).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}</time><span><strong>{r.tool}</strong><small>{[operationType(r),owner(r),r.outcome].filter(Boolean).join(' · ')}</small>{mode==='Timeline'&&<RunTimingBar run={r} axis={axis}/>}</span><span data-tone={tone(r.status)}>{stateLabel(r.status)}</span><span>{r.ms==null?'Unknown':seconds(r.ms)}</span></button>)}</div>}</div>
 {chosen&&<div className="nf-run-detail"><div className="nw-between"><strong>{chosen.tool}</strong><a className="nw-link" href={'#/activity/calls/'+encodeURIComponent(chosen.id)}>Full trace</a></div><dl>{[['Type',operationType(chosen)],['Trace',chosen.traceId],['Span',chosen.spanId],['Parent',chosen.parentSpanId],['Message',chosen.messageId],['Task',chosen.taskId],['Fleet job',chosen.fleetJobId],['Agent',chosen.agentId],['Workflow / step',[chosen.workflowId,chosen.workflowStepId].filter(Boolean).join(' / ')||null],['Queue',chosen.queueMs==null?null:seconds(chosen.queueMs)],['Executor',chosen.executionMs==null?null:seconds(chosen.executionMs)],['Input / output',chosen.inputTokens==null&&chosen.outputTokens==null?null:(chosen.inputTokens==null?'?':number(chosen.inputTokens))+' / '+(chosen.outputTokens==null?'?':number(chosen.outputTokens))],['Estimated Jev cost',chosen.estimatedJevUsd==null?null:money(chosen.estimatedJevUsd)],['Transfer',chosen.transferBytes==null?null:number(chosen.transferBytes)+' B'],['Visual assets',chosen.visual?.assetHashes?.join(', ')],['Visual verdict',chosen.visual?.verdict],['Error',chosen.errorType]].filter(([k,v])=>v!=null||['Trace','Task','Agent','Input / output','Executor'].includes(String(k))).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'Not recorded'}</dd></div>)}</dl>{mode==='Evidence'&&<p className="nw-muted">Payload values are not retained in this log. Asset hashes identify recorded visual inputs, not downloadable files.</p>}</div>}</>}
 {runs.length>0&&<div className="nw-foot">Calls recorded on this computer. Order in time does not show cause.</div>}</div>
}
