import {State as StateLabel} from './widgets';
import {Close,More,ScrollRegion} from './layout';
import {useMemo,useState,type ReactNode} from 'react';
import {time,apiUrl,words} from './data';
import {usePoll} from './mail';
import {Button} from './upstream/button';
import {Sessions} from './sessions';
type Task={taskId:string;owner:string;client:string;device:string;type:string;traceId?:string;createdAt:number;updatedAt:number;state:string;exitCode:number|null;pid:number|null;cancelPending:boolean;outputLimited:boolean};
const date=(n:number)=>time(n);
const key=(t:Task)=>status(t).toLowerCase().replaceAll(' ','_');
const status=(t:Task)=>t.cancelPending?'Cancellation requested':t.state==='working'?'Running':t.state==='cancelled'?'Cancelled':t.state==='completed'?(t.exitCode===0?'Completed':'Command failed'):t.state==='unconfirmed'?'Unconfirmed':'Worker error';
export function TasksView(){
 const [tasks,Tasks]=useState<Task[]>([]),[loaded,Loaded]=useState(false),[error,ErrorText]=useState(''),[query,Q]=useState(''),[filter,F]=useState('all'),[selected,S]=useState(''),[confirm,C]=useState(''),[busy,B]=useState(false),[actionError,A]=useState('');
 usePoll('/tasks',2000,data=>{Tasks(data.tasks);Loaded(true);ErrorText('');},()=>ErrorText('The task list is not answering. Anything shown is the last list received.'));
 const filtered=useMemo(()=>tasks.filter(t=>(filter==='all'||t.state===filter)&&[t.taskId,t.client,t.device,t.type,status(t),t.traceId].join(' ').toLowerCase().includes(query.toLowerCase())),[tasks,filter,query]);
 const task=tasks.find(t=>t.taskId===selected);
 const cancel=async()=>{if(!task||confirm!==task.taskId||busy)return;B(true);A('');try{const r=await fetch(apiUrl('/api/tasks/cancel'),{method:'POST',headers:{'Content-Type':'application/json','X-Nexus':'1'},body:JSON.stringify({taskId:task.taskId})});if(!r.ok)throw Error('Cancellation request not accepted');Tasks(old=>old.map(t=>t.taskId===task.taskId?{...t,cancelPending:true}:t));C('');}catch(e){A(String(e));}finally{B(false);}};
 return <section data-testid="tasks" className="nx-stack">
 {error&&<p role="alert" className="nx-notice nx-notice-bad">{error}</p>}
 <div className={task?'nx-split nx-split-side':'min-w-0'}>
 <section className="nexus-panel" aria-label="Commands">
 <div className="ops-filterbar"><input type="search" aria-label="Search commands" placeholder="Search commands" value={query} onChange={e=>Q(e.target.value)} className="nx-input flex-1"/><select aria-label="Task status" value={filter} onChange={e=>F(e.target.value)} className="nx-input"><option value="all">Any state</option><option value="working">Running</option><option value="completed">Exited</option><option value="cancelled">Cancelled</option><option value="error">Worker error</option><option value="unconfirmed">Unconfirmed</option></select></div>
 <ScrollRegion primary aria-label="Task registry"><table className="w-full"><thead><tr>{['Command','Started by','State','Started'].map(x=><th key={x} className={x==='Started by'?'nx-wide':undefined}>{x}</th>)}</tr></thead><tbody>{filtered.map(t=><tr key={t.taskId} aria-selected={t.taskId===selected}><td><button aria-label={'Inspect task '+t.taskId} className="nx-open" onClick={()=>{S(t.taskId);C('');A('');}}>{words(t.type)} <span className="nw-muted">{t.taskId.slice(0,8)}</span></button></td><td className="nx-wide">{t.client}</td><td><StateLabel value={key(t)} label={status(t)}/></td><td>{date(t.createdAt)}</td></tr>)}</tbody></table>{!filtered.length&&<p className="nx-empty">{!loaded?error?'Commands appear here once Nexus answers.':'Loading…':tasks.length?'No matching commands.':'No commands yet. Long commands that agents start appear here.'}</p>}</ScrollRegion></section>
 {task&&<TaskDetails task={task} close={()=>S('')}>{task.state==='working'&&!task.cancelPending&&(confirm===task.taskId?<><p>Stop this command and everything it started?</p><Button size="sm" disabled={busy||!!error} onClick={cancel}>Stop it</Button><Button size="sm" variant="ghost" onClick={()=>C('')}>Keep running</Button></>:<Button size="sm" variant="outline" disabled={!!error} onClick={()=>C(task.taskId)}>Stop command</Button>)}{actionError&&<p role="alert" className="text-destructive">{actionError}</p>}</TaskDetails>}
 </div><More title="Terminal sessions" lazy><Sessions/></More></section>;
}
function TaskDetails({task,close,children}:{task:Task;close:()=>void;children:ReactNode}){
 const facts=[['State',status(task)],['Exit code',task.exitCode],['Started',date(task.createdAt)],['Last change',date(task.updatedAt)],['Started by',task.client],['Computer',task.device],['Owner',task.owner],['Process',task.pid],['ID',task.taskId],['Output',task.outputLimited?'Older output was dropped':null]].filter(([,v])=>v!=null);
 return <aside className="nexus-panel" aria-label="Command details"><div className="nx-aside-head"><div><h3>{words(task.type)}</h3></div><Close onClick={close}/></div>
  <dl>{facts.map(([k,v])=><div key={k} className="ops-fact"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  <div className="nx-aside-actions">{children}{task.traceId&&<a href={'#/activity/calls/'+encodeURIComponent(task.traceId)}>Open its calls</a>}</div></aside>;
}
