import {useEffect,useState} from 'react';
import {FolderGit2} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
type RecordRow={id:string;agent:string;jobId:string|null;mode:string;base:string;workspace:string;branch:string|null;baseCommit:string|null;state:string;createdAt:number;updatedAt:number;note?:string;reconciliation?:string};
export function WorkspaceRecords(){
 const [rows,Rows]=useState<RecordRow[]>([]),[error,ErrorState]=useState(''),[loading,Loading]=useState(true),[busy,Busy]=useState(false),[selected,Selected]=useState(''),[evidence,Evidence]=useState('');
 async function refresh(){const r=await api('/api/fleet/workspaces');Rows(r.workspaces||[]);Loading(false);}
 useEffect(()=>{let stopped=false;const poll=async()=>{try{const r=await api('/api/fleet/workspaces');if(!stopped){Rows(r.workspaces||[]);Loading(false);}}catch(e){if(!stopped){ErrorState(e instanceof Error?e.message:'Workspace records unavailable');Loading(false);}}};void poll();const timer=setInterval(poll,5000);return()=>{stopped=true;clearInterval(timer)};},[]);
 async function act(fn:()=>Promise<void>){Busy(true);ErrorState('');try{await fn();}catch(e){ErrorState(e instanceof Error?e.message:'Request failed')}finally{Busy(false)}}
 const row=rows.find(x=>x.id===selected);
 return <Panel icon={FolderGit2} title="Execution workspaces" meta="Local Full execution leases and retained Git worktrees" actions={<Button size="sm" variant="outline" disabled={busy} onClick={()=>act(refresh)}>Refresh</Button>}>
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  {loading?<p className="text-sm">Loading workspace records...</p>:rows.length===0?<p className="text-sm text-muted-foreground">No managed Full execution workspaces yet.</p>:<div className="overflow-auto"><table className="w-full text-left text-xs"><thead><tr>{['Agent','Mode','State','Workspace','Updated'].map(h=><th key={h} className="border-b p-2">{h}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.id}><td className="border-b p-2"><button className="underline text-left" onClick={()=>{Selected(r.id);Evidence('')}}>{r.agent}</button></td><td className="border-b p-2">{r.mode}</td><td className="border-b p-2">{r.state}</td><td className="border-b p-2 break-all">{r.workspace}</td><td className="border-b p-2 whitespace-nowrap">{new Date(r.updatedAt).toLocaleString()}</td></tr>)}</tbody></table></div>}
  {row&&<div className="mt-3 border p-3 space-y-2 text-sm"><p className="font-medium">{row.agent} · {row.state}</p><p className="break-all">Record: {row.id}</p><p className="break-all">Base: {row.base}</p><p className="break-all">Workspace: {row.workspace}</p>{row.branch&&<p className="break-all">Branch: {row.branch}</p>}{row.baseCommit&&<p className="break-all">Base commit: {row.baseCommit}</p>}{row.jobId&&<p className="break-all">Task: {row.jobId}</p>}{row.note&&<p>{row.note}</p>}{row.reconciliation&&<p>Reconciliation: {row.reconciliation}</p>}
  {row.state==='attention'&&<><p className="text-xs text-muted-foreground">Verify independently that the previous agent and its child processes have stopped. Inspect Git changes. Reconciliation releases the lease but does not delete or merge anything.</p><textarea className={field} rows={3} aria-label="Workspace reconciliation evidence" value={evidence} onChange={e=>Evidence(e.target.value)}/><Button size="sm" disabled={busy||!evidence.trim()} onClick={()=>act(async()=>{await api('/api/fleet/workspaces/reconcile/'+row.id,{confirm:true,evidence});Evidence('');await refresh()})}>Reconcile workspace</Button></>}
  </div>}
  <p className="mt-3 text-xs text-muted-foreground">Exclusive leases apply to managed Full runs on this device. Git worktrees remain on disk for review. Full execution is not a filesystem sandbox.</p>
 </Panel>;
}
