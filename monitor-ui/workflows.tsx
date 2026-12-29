import {useState} from 'react';
import {Plus} from 'lucide-react';
import {State as StateLabel} from './widgets';
import {Close,More,PageActions,ScrollRegion} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {RichMessage} from './rich-message';
import {time,api,usePoll} from './mail';
import {stepDone,words} from './data';
import {NewWorkflow} from './new-workflow';
import type {Step,Workflow} from './workflow-types';

const stateText=(s:string)=>({pending:'Pending',waiting:'Waiting',approval:'Needs approval',dispatching:'Dispatching',running:'Running',review:'Needs review',ci_wait:'Waiting for CI',replaced:'Repair queued',accepted:'Accepted',failed:'Failed',cancelled:'Cancelled',skipped:'Skipped',rejected:'Rejected',uncertain:'Uncertain',active:'Active',attention:'Needs attention',completed:'Completed',cancelling:'Cancelling',paused:'Paused'}[s]||words(s));
function CIView({s}:{s:Step}){return <>{s.ciEvidence&&<div className="nx-result"><p>{s.ciEvidence.project} pipeline {s.ciEvidence.pipelineId}: {s.ciEvidence.status}</p><p className="break-all">Commit {s.ciEvidence.sha}</p><p>Source: {s.ciEvidence.source??'webhook'}{s.ciEvidence.worktreeId?' / worktree '+s.ciEvidence.worktreeId:''}</p>{s.ciEvidence.mergeRequest&&<p>MR !{s.ciEvidence.mergeRequest.iid}: {s.ciEvidence.mergeRequest.status}</p>}{s.ciEvidence.jobs.map((j,i)=><div key={i}><p>{j.name}: {j.status} {j.id?' / job '+j.id:''}</p>{j.artifacts?.map((a,n)=><p key={n} className="break-all">Artifact: {a.filename} ({a.type})</p>)}{j.failureExcerpt&&<pre className="whitespace-pre-wrap break-words">{j.failureExcerpt}</pre>}</div>)}</div>}
</>}
const finished=(w:Workflow)=>w.steps.filter(s=>stepDone(s.state)).length;
const due=(w:Workflow)=>time(w.deadline);
const open=(id:string)=>{location.hash='/work/workflows'+(id?'/'+encodeURIComponent(id):'');};
export function WorkflowsView({initialId}:{initialId:string}){
 const [rows,Rows]=useState<Workflow[]|null>(null),[error,ErrorText]=useState('');
 const refresh=async()=>Rows((await api('/api/workflows')).workflows??[]);
 usePoll('/api/workflows',4000,x=>{Rows(x.workflows??[]);ErrorText('');},e=>ErrorText((e as Error).message));
 if(initialId==='new')return <NewWorkflow done={open}/>;
 const w=rows?.find(x=>x.id===initialId);
 return <>
  <PageActions><Button size="sm" onClick={()=>open('new')}><Plus/>New workflow</Button></PageActions>
  <div className={w?'nx-split nx-split-detail':'min-w-0'}>
   <section className="nexus-panel" aria-label="Workflows">
    {!rows||error?<p className="nx-empty" role="status">{error||'Loading workflows…'}</p>:null}
    {rows&&!rows.length&&<p className="nx-empty">No workflows yet. A workflow runs several steps on your agents, in order.</p>}
    {!!rows?.length&&<ScrollRegion primary aria-label="Workflow list"><table className="w-full"><thead><tr><th>Workflow</th><th>State</th><th className="num">Steps done</th>{!w&&<th>Due</th>}</tr></thead><tbody>{rows.map(r=><tr key={r.id} aria-selected={r.id===w?.id}><td><button className="nx-open" onClick={()=>open(r.id)}>{r.title}</button></td><td><StateLabel value={r.state} label={stateText(r.state)}/></td><td className="num">{finished(r)} of {r.steps.length}</td>{!w&&<td>{due(r)}</td>}</tr>)}</tbody></table></ScrollRegion>}
   </section>
   {w&&<WorkflowDetail key={w.id} w={w} refresh={refresh}/>}
  </div>
 </>;
}
function WorkflowDetail({w,refresh}:{w:Workflow;refresh:()=>Promise<void>}){
 const [error,ErrorText]=useState(''),[busy,Busy]=useState(false);
 const control=async(action:string,step?:string,evidence='')=>{Busy(true);ErrorText('');try{await api('/api/workflows/control/'+w.id,{action,step,evidence,revision:w.revision,confirm:true});await refresh();return true;}catch(e){ErrorText((e as Error).message);return false;}finally{Busy(false);}};
 const over=w.cancelRequested||finished(w)===w.steps.length;
 return <Panel title={w.title} meta={stateText(w.state)+' · due '+due(w)} pad="none" actions={<>{!over&&<Button variant="outline" size="sm" disabled={busy} onClick={()=>void control(w.paused?'resume':'pause')}>{w.paused?'Resume':'Pause'}</Button>}<Close onClick={()=>open('')}/></>}>
  {error&&<p role="alert" className="nx-empty text-destructive">{error}</p>}
  <div role="list" aria-label="Steps">{w.steps.map(s=><StepRow key={s.id} s={s} w={w} busy={busy} control={control}/>)}</div>
  <More title="More about this workflow"><p>Up to {w.maxParallel} steps at once. {w.usage.reported.toLocaleString()} tokens reported{w.usage.unknown?`; ${w.usage.unknown} steps did not report any`:''}.{w.maxAddedSteps?` Agents added ${w.addedCount??0} of ${w.maxAddedSteps} allowed steps.`:''}</p>
   {!over&&<div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy||w.paused} onClick={()=>void control('stop_after_step')}>Stop after the current steps</Button><Button variant="outline" size="sm" disabled={busy} onClick={()=>{if(confirm('Cancel the steps that have not started? Running steps go on.'))void control('cancel');}}>Cancel the remaining steps</Button></div>}</More>
 </Panel>;
}
const choices:Record<string,[string,string][]>={approval:[['approve','Approve'],['reject','Reject']],review:[['accept','Accept'],['reject','Reject']],uncertain:[['resolve','Record as failed']]};
type Control=(action:string,step?:string,evidence?:string)=>Promise<boolean>;
function StepRow({s,w,busy,control}:{s:Step;w:Workflow;busy:boolean;control:Control}){
 const [guide,Guide]=useState(false),[text,Text]=useState('');
 const canAdd=!!w.maxAddedSteps&&(w.addedCount??0)<w.maxAddedSteps,canGuide=!w.cancelRequested&&(['pending','waiting','approval'].includes(s.state)||canAdd);
 const send=async(action:string)=>{if(await control(action,s.id,text)){Text('');Guide(false);}};
 const needs=choices[s.state],actions:[string,string][]=guide?[['steer','Send guidance']]:needs??[];
 return <div role="listitem" className="nx-entry">
  <div className="nw-between"><strong>{words(s.id)}</strong><StateLabel value={s.state} label={stateText(s.state)}/></div>
  <p>{s.goal}</p>
  {s.note&&<p className="nw-muted">{s.note}</p>}
  {actions.length>0&&<div className="nx-decision"><p>{guide?'The agent reads this before it goes on.':s.state==='uncertain'?'Check that nothing from this step is still running. It is not repeated.':s.state==='approval'?'This step waits for your approval to start.':'This result waits for your review.'}</p><textarea aria-label={guide?'Guidance':'Reason for your decision'} placeholder={guide?'Guidance':'Reason'} rows={2} value={text} onChange={e=>Text(e.target.value)}/><div className="flex gap-2">{actions.map(([a,l],i)=><Button key={a} size="sm" variant={i?'outline':'default'} disabled={busy||!text.trim()} onClick={()=>void send(a)}>{l}</Button>)}{guide&&<Button size="sm" variant="ghost" onClick={()=>Guide(false)}>Back</Button>}</div></div>}
  <More title="Details">
   {s.result&&<><h4>Result</h4><RichMessage text={s.result.answer}/></>}
   <h4>Done when</h4><p>{s.acceptance}</p>
   <StepFacts s={s}/><CIView s={s}/>
   {s.handoff&&<><h4>Handed on</h4><p>{s.handoff.summary}</p>{s.handoff.evidence.map((v,i)=><p key={i}>{v}</p>)}</>}
   <div className="flex flex-wrap items-center gap-3">{!stepDone(s.state)&&<>{canGuide&&!guide&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>Guide(true)}>Guide</Button>}<Button size="sm" variant="outline" disabled={busy||!!s.cancelAfterTurn} onClick={()=>{if(confirm('Cancel this step when its current turn ends?'))void control('cancel_step',s.id);}}>{s.cancelAfterTurn?'Being cancelled':'Cancel step'}</Button></>}<a href={'#/work/tasks/'+encodeURIComponent(w.id+'/'+s.id)}>Open as task</a></div>
  </More>
 </div>;
}
function StepFacts({s}:{s:Step}){
 const facts=[['Kind',words(s.kind)],['Agent',s.targetUsed||s.target||'Chosen automatically'],['After',s.dependsOn.join(', ')],['Reserves',s.resources.join(', ')],['Added by',s.parentStep],['Continues',s.resumeFrom],['Guidance waiting',s.boundaryGuidance?.length||null],['Review',s.reviewEvidence],['Pipeline lookup',s.ciReadError]].filter(([,v])=>v);
 return <dl>{facts.map(([k,v])=><div key={k} className="ops-fact"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
