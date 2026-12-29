import {State as StateLabel} from './widgets';
import {ScrollRegion} from './layout';
import {useState} from 'react';
import {Button} from './upstream/button';
import {time,words} from './data';
import {api,field,usePoll} from './mail';
type RecordRow={id:string;agent:string;jobId:string|null;mode:string;base:string;workspace:string;branch:string|null;baseCommit:string|null;state:string;createdAt:number;updatedAt:number;note?:string;reconciliation?:string};
export function WorkspaceRecords(){
 const [rows,Rows]=useState<RecordRow[]>([]),[error,ErrorState]=useState(''),[loading,Loading]=useState(true),[busy,Busy]=useState(false),[selected,Selected]=useState(''),[evidence,Evidence]=useState('');
 async function refresh(){const r=await api('/api/fleet/workspaces');Rows(r.workspaces||[]);Loading(false);}
 usePoll('/api/fleet/workspaces',5000,r=>{Rows(r.workspaces||[]);Loading(false);},e=>{ErrorState(e instanceof Error?e.message:'Workspace records unavailable');Loading(false);});
 async function act(fn:()=>Promise<void>){Busy(true);ErrorState('');try{await fn();}catch(e){ErrorState(e instanceof Error?e.message:'Request failed')}finally{Busy(false)}}
 const row=rows.find(x=>x.id===selected);
 return <div className="nx-form">
  {error&&<p role="alert" className="text-destructive">{error}</p>}
  {loading?<p>Loading…</p>:rows.length===0?<p>No agent has used a folder with Full execution yet.</p>:<ScrollRegion aria-label="Managed workspaces"><table className="w-full text-left text-xs"><thead><tr>{['Agent','Kind','State','Folder','Last change'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.id}><td><button className="nx-open" onClick={()=>{Selected(r.id);Evidence('')}}>{r.agent}</button></td><td>{words(r.mode)}</td><td><StateLabel value={r.state}/></td><td className="break-all">{r.workspace}</td><td className="whitespace-nowrap">{time(r.updatedAt)}</td></tr>)}</tbody></table></ScrollRegion>}
  {row&&<div className="nx-entry"><p className="font-medium">{row.agent} · {words(row.state)}</p><p className="break-all">Record: {row.id}</p><p className="break-all">Original: {row.base}</p><p className="break-all">Folder: {row.workspace}</p>{row.branch&&<p className="break-all">Branch: {row.branch}</p>}{row.baseCommit&&<p className="break-all">From commit: {row.baseCommit}</p>}{row.jobId&&<p className="break-all">Task: {row.jobId}</p>}{row.note&&<p>{row.note}</p>}{row.reconciliation&&<p>Settled: {row.reconciliation}</p>}
  {row.state==='attention'&&<><p className="text-xs text-muted-foreground">Check that the agent and everything it started have stopped, and look at the Git changes. This only frees the folder; nothing is deleted or merged.</p><textarea className={field} rows={3} aria-label="What you checked" value={evidence} onChange={e=>Evidence(e.target.value)}/><Button size="sm" disabled={busy||!evidence.trim()} onClick={()=>act(async()=>{await api('/api/fleet/workspaces/reconcile/'+row.id,{confirm:true,evidence});Evidence('');await refresh()})}>Free this folder</Button></>}
  </div>}
 </div>;
}
