import {More,ScrollRegion} from './layout';
import {useEffect,useMemo,useState} from 'react';
import {api,time,useLastAnswers,usePoll} from './mail';
import {RichMessage} from './rich-message';
import {cn} from './utils';
import type {Run} from './data';
import {many,seconds,number,words} from './data';
import {State} from './widgets';
import {Segmented} from './pickers';
import {Button} from './upstream/button';
import {X} from 'lucide-react';
import {FlowCanvas,ExecutionView,relatedRuns,type FlowNode} from './execution-flow';

type Agent={id:string;address:string;peer:string;runtime:string;model:string|null;available:boolean;enabled:boolean;busy:boolean;adapter:string;recentTurns:number;maxTurnsPerHour:number|null};
type Step={updatedAt?:number;startedAt?:number;id:string;goal:string;acceptance:string;state:string;kind:string;priority:number;target?:string;targetUsed?:string;dependsOn:string[];jobId?:string;note?:string;result?:{answer:string;executionMs?:number;usage?:{inputTokens?:number;outputTokens?:number}};reviewEvidence?:string;handoff?:{summary:string;evidence:string[]};ciEvidence?:{project:string;pipelineId:number;status:string}};
type Workflow={id:string;title:string;project?:string;state:string;revision:number;deadline:string;steps:Step[];usage:{reported:number;unknown:number}};
type Job={id:string;context?:{text:string;chars?:number};remoteId?:string;peer?:string;receipt?:{messageId?:string};state:string;target:string;createdAt:number;updatedAt?:number;direction:string;request?:{goal:string;acceptance:string;project?:string;kind:string;priority?:number;deadline?:string;lineage?:{workflowId:string;stepId:string}};result?:{answer:string;executionMs?:number;usage?:{inputTokens?:number;outputTokens?:number}}};
export type WorkItem={key:string;title:string;agent:string;state:string;kind:string;project:string;deadline?:string;step?:Step;workflow?:Workflow;job?:Job;goal:string;acceptance:string};
export type WorkspaceData={agents:Agent[];workflows:Workflow[];jobs:Job[];self:string;error:string;agentError:string;updated:number;refresh:()=>void};
export const terminal=(s:string)=>['accepted','completed','failed','blocked','cancelled','skipped','rejected','replaced'].includes(s);
export const attention=(s:string)=>['approval','review','uncertain','unconfirmed','blocked','failed','delivery_unknown','ci_wait'].includes(s);
const matchesFilter=(x:WorkItem,f:string)=>f==='All'||f==='Active'&&!terminal(x.state)||f==='Needs you'&&attention(x.state)||f==='Done'&&terminal(x.state);
export const workHref=(key:string)=>'#/work/tasks/'+encodeURIComponent(key);
export const taskName=(x:WorkItem)=>x.goal.split(/\r?\n/)[0]||x.title;
const agentState=(a:Agent)=>!a.enabled?'Disabled':!a.available?'Unavailable':a.adapter!=='supported'?'Unverified':a.busy?'Busy':a.maxTurnsPerHour!=null&&a.recentTurns>=a.maxTurnsPerHour?'Turn limit':'Available';
export function useWorkspace():WorkspaceData{
 const [agents,A]=useState<Agent[]>([]),[workflows,W]=useState<Workflow[]>([]),[jobs,J]=useState<Job[]>([]),[self,S]=useState(''),[error,E]=useState(''),[agentError,AE]=useState(''),[updated,U]=useState(0),[revision,R]=useState(0);
 useLastAnswers({'/api/workflows':r=>W(r.workflows??[]),'/api/fleet/jobs':r=>J(r.jobs??[])});
 useEffect(()=>{let stop=false,timer:ReturnType<typeof setTimeout>;async function poll(){const r=await Promise.allSettled([api('/api/workflows'),api('/api/fleet/jobs')]);if(stop)return;if(r[0].status==='fulfilled')W(r[0].value.workflows??[]);if(r[1].status==='fulfilled')J(r[1].value.jobs??[]);E(r.some(x=>x.status==='rejected')?'Some work data is unavailable; showing last received records.':'');if(r.every(x=>x.status==='fulfilled'))U(Date.now());timer=setTimeout(poll,3000);}void poll();return()=>{stop=true;clearTimeout(timer)}},[revision]);
 usePoll('/api/fleet?public=1',15000,x=>{A(x.agents??[]);S(x.self??'');AE('');},()=>{A([]);AE('Agent inventory unavailable');},revision);
 return {agents,workflows,jobs,self,error,agentError,updated,refresh:()=>R(n=>n+1)};
}
export function items(data:WorkspaceData):WorkItem[]{
 const stepJobs=new Set(data.workflows.flatMap(w=>w.steps.map(s=>s.jobId).filter(Boolean)));
 const byJob=new Map(data.jobs.map(j=>[j.id,j]));
 return [...data.workflows.flatMap(w=>w.steps.map(s=>({key:w.id+'/'+s.id,title:s.id,agent:s.targetUsed||s.target||'Automatic',state:s.state,kind:s.kind,project:w.project??w.title,deadline:w.deadline,step:s,workflow:w,job:s.jobId?byJob.get(s.jobId):undefined,goal:s.goal,acceptance:s.acceptance}))),...data.jobs.filter(j=>!stepJobs.has(j.id)).map(j=>({key:j.id,title:j.request?.goal||j.id,agent:j.target||'Unknown',state:j.state,kind:j.request?.kind||'Task',project:j.request?.project||'Unscoped',deadline:j.request?.deadline,job:j,goal:j.request?.goal||j.id,acceptance:j.request?.acceptance||'Not recorded'}))];
}
export const when=(x:WorkItem)=>x.step?.updatedAt??x.job?.updatedAt??x.job?.createdAt;
const shortAgent=(id:string)=>id.split('/').at(-1);
type Scope={label:string;project?:string;agents:string[];count:number};
/** What is going on around the open conversation: work first, then the agents on that computer. */
export function WorkspaceInspector({data,peer,scope,agent,selectAgent,close}:{data:WorkspaceData;peer?:string;scope?:Scope;agent:string;selectAgent:(id:string)=>void;close:()=>void}){
 const rows=items(data).filter(x=>!peer||x.agent===peer||x.agent.startsWith(peer+'/')||!!scope?.project&&x.project===scope.project);
 const open=rows.filter(x=>attention(x.state)||!terminal(x.state)).sort((a,b)=>Number(attention(b.state))-Number(attention(a.state)));
 const agents=data.agents.filter(a=>!peer||a.peer===peer),seen=agents.length?[]:scope?.agents??[];
 return <aside className="nw-inspector" aria-label="Related work"><div className="nx-aside-head"><div><h3>{scope?.project??'Work'}</h3></div><Button size="icon-sm" variant="ghost" onClick={close} aria-label="Close related work"><X/></Button></div>
 <div className="nw-scroll">
  {open.map(x=><a className="nw-agent" key={x.key} href={workHref(x.key)}><strong className="nw-clip" title={x.goal}>{taskName(x)}</strong><span className="nw-between nw-muted"><span className="nw-clip">{shortAgent(x.agent)}</span><State value={x.state}/></span></a>)}
  {!open.length&&<p className="nx-empty">{data.error||(data.updated?'No open tasks here.':'Loading…')}</p>}
  <h4 className="nw-section-head">Agents</h4>
  {agents.map(a=><button className="nw-agent" aria-pressed={agent===a.id} title="Show only messages of this agent" key={a.address} onClick={()=>selectAgent(agent===a.id?'':a.id)}><strong className="nw-clip">{a.id}</strong><span className="nw-between nw-muted"><span className="nw-clip">{a.model||a.runtime}</span><span>{agentState(a)}</span></span></button>)}
  {seen.map(a=><p className="nw-agent" key={a}>{a}</p>)}
  {!agents.length&&!seen.length&&<p className="nx-empty">{data.agentError||'This computer has not reported its agents.'}</p>}
 </div></aside>;
}
const lanes:[string,string,(s:string)=>boolean][]=[['queued','Queued',s=>!terminal(s)&&!attention(s)&&s!=='running'],['running','Running',s=>s==='running'],['attention','Needs you',attention],['done','Done',s=>terminal(s)&&!attention(s)]];
type Pick={items:WorkItem[];selected?:string;select:(key:string)=>void};
function BoardView({items,selected,select}:Pick){
 return <div className="nx-lanes" aria-label="Task board">{lanes.map(([lane,title,test])=>{const col=items.filter(x=>test(x.state));return <section key={lane} className="nx-lane" data-lane={lane} aria-label={title}><h3>{title}<span className="nw-numeric nw-muted">{col.length}</span></h3>{col.map(x=><button key={x.key} className="nx-task" aria-current={selected===x.key} onClick={()=>select(x.key)}><strong title={x.goal}>{taskName(x)}</strong><span className="nw-muted nw-clip">{shortAgent(x.agent)} · {x.project}</span><State value={x.state}/></button>)}</section>})}</div>;
}
function ListView({items,selected,select,empty}:Pick&{empty:string}){
 const due=items.some(x=>x.deadline);
 return <ScrollRegion fill aria-label="Tasks"><table className="w-full"><thead><tr><th>Task</th><th className="nx-wide">Agent</th><th>State</th>{due&&<th>Due</th>}</tr></thead><tbody>{items.map(x=><tr key={x.key} aria-selected={selected===x.key} onClick={()=>select(x.key)}><td className="nx-main-cell"><button className="nx-open nw-clip" title={x.goal}>{taskName(x)}</button><span className="nw-muted nw-clip">{x.project}</span></td><td className="nx-wide" title={x.agent}>{shortAgent(x.agent)}</td><td><State value={x.state}/></td>{due&&<td className="nw-numeric">{x.deadline?new Date(x.deadline).toLocaleDateString(undefined,{month:'short',day:'numeric'}):''}</td>}</tr>)}</tbody></table>{!items.length&&<p className="nx-empty">{empty}</p>}</ScrollRegion>;
}
function DependenciesView({items,workflows,selected,select}:Pick&{workflows:Workflow[]}){
 const [picked,Picked]=useState(''),own=items.find(x=>x.key===selected)?.workflow?.id;
 const graph=picked==='single'?undefined:workflows.find(w=>w.id===(picked||own))??workflows[0];
 const shown=items.filter(x=>graph?x.workflow?.id===graph.id:!x.workflow);
 const nodes:FlowNode[]=shown.map(x=>({id:x.key,title:taskName(x),owner:x.agent,state:x.state,parents:x.step?.dependsOn.map(p=>x.workflow!.id+'/'+p)??[],detail:words(x.kind)}));
 return <><div className="nx-toolbar"><select className="nx-input" aria-label="Workflow" value={graph?.id??'single'} onChange={e=>Picked(e.target.value)}>{workflows.map(w=><option key={w.id} value={w.id}>{w.title}</option>)}<option value="single">Tasks outside a workflow</option></select></div><FlowCanvas nodes={nodes} selected={selected} onSelect={select} caption="Arrows point to what comes next"/></>;
}
function LatestView({items,select}:Pick){
 return <div className="nw-scroll">{[...items].sort((a,b)=>(when(b)??0)-(when(a)??0)).map(x=><button className="nw-agent" key={x.key} onClick={()=>select(x.key)}><span className="nw-between"><strong className="nw-clip">{taskName(x)}</strong><time className="nw-numeric nw-muted">{when(x)?time(when(x)!):'Time unknown'}</time></span><span className="nw-between nw-muted"><span>{shortAgent(x.agent)}</span><State value={x.state}/></span></button>)}</div>;
}
const evidenceOf=(x:WorkItem)=>[x.step?.ciEvidence?'Pipeline':null,x.step?.handoff?.evidence.length?many(x.step.handoff.evidence.length,'reference'):null,x.step?.reviewEvidence?'Review':null,x.step?.result||x.job?.result?'Agent result':null].filter(Boolean).join(' · ');
function EvidenceView({items,select}:Pick){
 return <div className="nw-scroll">{items.map(x=><button key={x.key} className="nw-agent" onClick={()=>select(x.key)}><span className="nw-between"><strong className="nw-clip">{taskName(x)}</strong><State value={x.state}/></span><span className="nw-muted">{evidenceOf(x)||'No evidence yet'}</span></button>)}</div>;
}
/** Approve, reject or settle a step that waits for a person. */
function Decision({item,refresh}:{item:WorkItem;refresh:()=>void}){
 const [evidence,E]=useState(''),[busy,B]=useState(false),[error,Err]=useState('');
 const choices=item.workflow&&item.step&&({approval:['approve','reject'],review:['accept','reject'],uncertain:['resolve']} as Record<string,string[]>)[item.state];
 if(!choices)return null;
 const send=async(action:string)=>{B(true);Err('');try{await api('/api/workflows/control/'+item.workflow!.id,{action,step:item.step!.id,evidence,revision:item.workflow!.revision,confirm:true});E('');refresh();}catch(e){Err((e as Error).message)}finally{B(false)}};
 return <div className="nx-decision"><p>{item.state==='uncertain'?'Check that nothing from this task is still running. It is then recorded as failed and is not repeated.':item.state==='approval'?'This task waits for your approval to start.':'This result waits for your review.'}</p><textarea aria-label="Reason for your decision" placeholder="Reason" value={evidence} onChange={e=>E(e.target.value)} rows={2}/><div className="flex gap-2">{choices.map((a,i)=><Button key={a} size="sm" variant={i?'outline':'default'} disabled={busy||!evidence.trim()} onClick={()=>void send(a)}>{a==='resolve'?'Record as failed':words(a)}</Button>)}</div>{error&&<p role="alert" className="text-destructive">{error}</p>}</div>;
}
function TaskFacts({item}:{item:WorkItem}){
 const result=item.step?.result??item.job?.result,usage=result?.usage,tokens=usage?.inputTokens==null||usage.outputTokens==null?null:number(usage.inputTokens+usage.outputTokens);
 const facts=[['Agent',item.agent],['Project',item.project],['Kind',words(item.kind)],['Due',item.deadline&&time(item.deadline)],['After',item.step?.dependsOn.join(', ')],['Priority',item.step?.priority??item.job?.request?.priority],['Time taken',result?.executionMs==null?null:seconds(result.executionMs)],['Tokens',tokens],['Pipeline',item.step?.ciEvidence&&item.step.ciEvidence.pipelineId+', '+item.step.ciEvidence.status]].filter(([,v])=>v!=null&&v!=='');
 return <dl>{facts.map(([k,v])=><div key={k} className="ops-fact"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
function TaskDetails({item,runs,refresh,close}:{item:WorkItem;runs:Run[];refresh:()=>void;close:()=>void}){
 const [mode,M]=useState<'Timeline'|'Flow'|'Evidence'>('Timeline'),answer=(item.step?.result??item.job?.result)?.answer,context=item.job?.context,evidence=[item.step?.note,...item.step?.handoff?.evidence??[],item.step?.reviewEvidence].filter((v):v is string=>!!v);
 return <aside className="nw-inspector nw-scroll" aria-label="Task details">
  <div className="nx-aside-head"><div><h3>{taskName(item)}</h3><State value={item.state}/></div><Button size="icon-sm" variant="ghost" aria-label="Close details" onClick={close}><X/></Button></div>
  <Decision key={item.key+item.state} item={item} refresh={refresh}/>
  {answer&&<div className="nx-text"><RichMessage text={answer}/></div>}
  <TaskFacts item={item}/>
  <More title="Request" open={!answer}><RichMessage text={item.goal}/><h4>Done when</h4><RichMessage text={item.acceptance}/></More>
  {evidence.length>0&&<More title="Evidence" note={evidence.length}>{evidence.map((v,i)=><p key={i} className="nw-wrap">{v}</p>)}</More>}
  {runs.length>0&&<More title="Calls" note={runs.length}><Segmented label="Show calls as" value={mode} options={[{value:'Timeline',label:'List'},{value:'Flow',label:'Graph'},{value:'Evidence',label:'Evidence'}]} onChange={M}/><div className="nx-calls"><ExecutionView runs={runs} mode={mode}/></div></More>}
  {context&&<More title="What the agent read" note={many(context.chars??context.text.length,'character')}><pre>{context.text}</pre></More>}
  {item.workflow&&<p className="nx-aside-actions"><a href={'#/work/workflows/'+encodeURIComponent(item.workflow.id)}>Open workflow {item.workflow.title}</a></p>}
 </aside>;
}
const views={list:'List',board:'Board',flow:'Dependencies',latest:'Timeline',evidence:'Evidence'} as const;
type View=keyof typeof views;
const filters=['All','Active','Needs you','Done'];
const runsOf=(item:WorkItem,runs:Run[])=>relatedRuns(runs,{tasks:[item.step?.jobId,item.job?.id,item.job?.remoteId].filter((s):s is string=>!!s),messages:item.job?.receipt?.messageId?[item.job.receipt.messageId]:[]});
export function Workboard({task='',runs=[]}:{task?:string;runs?:Run[]}){
 const data=useWorkspace(),[query,Q]=useState(''),[filter,F]=useState('All'),[project,P]=useState(''),[view,V]=useState<View>('list');
 const all=useMemo(()=>items(data),[data.workflows,data.jobs]),projects=[...new Set(all.map(x=>x.project))].sort();
 const search=query.trim().toLowerCase(),scoped=all.filter(x=>(!project||x.project===project)&&(!search||[x.title,x.goal,x.agent,x.project,x.state].join(' ').toLowerCase().includes(search)));
 const item=all.find(x=>x.key===task),known=!!data.updated||all.length>0;
 const select=(key:string)=>{location.hash='/work/tasks'+(key?'/'+encodeURIComponent(key):'');};
 const pick={items:view==='list'?scoped.filter(x=>matchesFilter(x,filter)):scoped,selected:task,select};
 return <div className="nw-board">
  <div className="nx-toolbar">
   {view==='list'&&<Segmented label="Show" value={filter} options={filters.map(f=>({value:f,label:known?`${f} ${scoped.filter(x=>matchesFilter(x,f)).length}`:f}))} onChange={F}/>}
   <input className="nx-input flex-1" type="search" aria-label="Search tasks" placeholder="Search tasks" value={query} onChange={e=>Q(e.target.value)}/>
   {projects.length>1&&<select className="nx-input" aria-label="Project" value={project} onChange={e=>P(e.target.value)}><option value="">All projects</option>{projects.map(p=><option key={p}>{p}</option>)}</select>}
   <select className="nx-input" aria-label="View" value={view} onChange={e=>V(e.target.value as View)}>{Object.entries(views).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
  </div>
  {data.error&&<p className="nx-empty" role="status">{data.error}</p>}
  <div className={cn('nw-board-grid',item&&'nw-board-open')}><section className="nw-main">
   {view==='list'&&<ListView {...pick} empty={!known?data.error?'Tasks are not available right now.':'Loading tasks…':all.length?'No matching tasks.':'No tasks yet. Start one with New task, or let an agent start it.'}/>}
   {view==='board'&&<BoardView {...pick}/>}
   {view==='flow'&&<DependenciesView {...pick} workflows={data.workflows.filter(w=>!project||(w.project??w.title)===project)}/>}
   {view==='latest'&&<LatestView {...pick}/>}
   {view==='evidence'&&<EvidenceView {...pick}/>}
  </section>{item?<TaskDetails key={item.key} item={item} runs={runsOf(item,runs)} refresh={data.refresh} close={()=>select('')}/>:task&&data.updated?<aside className="nw-inspector"><p className="nx-empty">This task is no longer in the records.</p></aside>:null}</div>
 </div>;
}
