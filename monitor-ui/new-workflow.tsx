import {useState} from 'react';
import {More,PageActions} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
import {words} from './data';
import {ChipSet,Field,Labeled,Segmented,Toggle} from './pickers';
import {TeamControls} from './fleet-knowledge';
import type {Draft} from './workflow-types';

const kinds=['research','plan','implement','test','review','chat','other'];
const fresh=(id:string,kind='research',dependsOn:string[]=[]):Draft=>({id,kind,goal:'',acceptance:'',dependsOn,resources:[],full:false,review:false,strategy:'priority',priority:50});
const localDate=(d:Date)=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
const list=(v:string)=>v.split(','),clean=(v?:string[])=>v?.map(x=>x.trim()).filter(Boolean);
const startSteps:Record<string,()=>Draft[]>={
 one:()=>[fresh('research')],
 plan:()=>[fresh('research'),fresh('plan','plan',['research'])],
 build:()=>[fresh('plan','plan'),{...fresh('implement','implement',['plan']),full:true},fresh('test','test',['implement'])],
};
const start=()=>({title:'',project:'',deadline:localDate(new Date(Date.now()+3600000)),parallel:2,tokens:'',added:0,fullChildren:false,preapprove:false,steps:startSteps.one()});
type Plan=ReturnType<typeof start>;
const request=(p:Plan)=>({title:p.title,project:p.project.trim()||undefined,deadline:new Date(p.deadline).toISOString(),maxParallel:p.parallel,maxTokens:p.tokens?Number(p.tokens):null,maxAddedSteps:p.added,allowFullChildren:p.fullChildren,preapproveFull:p.preapprove,steps:p.steps.map(s=>({...s,requiredSkills:clean(s.requiredSkills),resources:clean(s.resources),ci:s.ci?{...s.ci,requiredJobs:clean(s.ci.requiredJobs)}:undefined}))});
type Checked={spec:{order:string[]};approvalSteps:string[];reviewSteps:string[];key:string};
export function NewWorkflow({done}:{done:(id:string)=>void}){
 const [from,From]=useState('one'),[plan,PlanState]=useState(start),[checked,Checked]=useState<Checked|null>(null),[key,Key]=useState(''),[error,ErrorText]=useState(''),[busy,Busy]=useState(false);
 const edit=(v:Partial<Plan>)=>{PlanState(p=>({...p,...v}));Checked(null);Key('');};
 const begin=(f:string)=>{From(f);if(startSteps[f])edit({steps:startSteps[f]()});};
 const act=async(fn:()=>Promise<void>)=>{Busy(true);ErrorText('');try{await fn();}catch(e){ErrorText((e as Error).message);}finally{Busy(false);}};
 const check=()=>act(async()=>{const k=key||crypto.randomUUID();Key(k);Checked({...await api('/api/workflows/preview',request(plan)),key:k});});
 const submit=()=>act(async()=>{const r=await api('/api/workflows/submit',{...request(plan),idempotencyKey:checked!.key,confirm:true});done(r.id);});
 const step=(i:number,v:Partial<Draft>)=>edit({steps:plan.steps.map((s,n)=>n===i?{...s,...v}:v.id!==undefined?{...s,dependsOn:s.dependsOn.map(d=>d===plan.steps[i].id?v.id!:d)}:s)});
 const remove=(i:number)=>edit({steps:plan.steps.filter((_,n)=>n!==i).map(s=>({...s,dependsOn:s.dependsOn.filter(d=>d!==plan.steps[i].id)}))});
 const ready=!!plan.title.trim()&&plan.steps.every(s=>s.goal.trim()&&s.acceptance.trim());
 return <div className="nx-form-page">
  <PageActions><Button size="sm" variant="ghost" onClick={()=>done('')}>Cancel</Button></PageActions>
  <Panel title="New workflow"><div className="nx-form">
   <Segmented label="Start from" value={from} options={[{value:'one',label:'One step'},{value:'plan',label:'Research and plan'},{value:'build',label:'Plan, build and test'},{value:'team',label:'Agent team'}]} onChange={begin}/>
   {from==='team'?<TeamControls done={done}/>:<>
    <div className="nx-grid"><Field label="Name"><input className={field} value={plan.title} onChange={e=>edit({title:e.target.value})}/></Field><Field label="Deadline"><input className={field} type="datetime-local" value={plan.deadline} onChange={e=>edit({deadline:e.target.value})}/></Field></div>
    {plan.steps.map((s,i)=><StepForm key={i} s={s} n={i+1} others={plan.steps.filter((_,n)=>n!==i)} canRepair={plan.added>0} edit={v=>step(i,v)} remove={plan.steps.length>1?()=>remove(i):undefined}/>)}
    <div><Button size="sm" variant="outline" disabled={plan.steps.length>=16} onClick={()=>edit({steps:[...plan.steps,fresh('step-'+(plan.steps.length+1),'research',[plan.steps.at(-1)!.id])]})}>Add a step</Button></div>
    <More title="Options" note="Project, limits and approval"><div className="nx-form"><div className="nx-grid">
     <Field label="Project"><input className={field} value={plan.project} onChange={e=>edit({project:e.target.value})}/></Field>
     <Field label="Steps at once"><input className={field} type="number" min={1} max={4} value={plan.parallel} onChange={e=>edit({parallel:Number(e.target.value)})}/></Field>
     <Field label="Token limit"><input className={field} type="number" min={1} value={plan.tokens} placeholder="No limit" onChange={e=>edit({tokens:e.target.value})}/></Field>
     <Field label="Steps agents may add"><input className={field} type="number" min={0} max={8} value={plan.added} onChange={e=>edit({added:Number(e.target.value)})}/></Field></div>
     {plan.added>0&&<Toggle checked={plan.fullChildren} label="Added steps may use Full execution" onChange={fullChildren=>edit({fullChildren})}/>}
     {plan.steps.some(s=>s.full)&&<Toggle checked={plan.preapprove} label="Approve the Full steps now" hint="Otherwise each one waits for your approval" onChange={preapprove=>edit({preapprove})}/>}
    </div></More>
    {error&&<p role="alert" className="text-destructive">{error}</p>}
    {checked&&<div className="nx-result" role="status"><p><strong>{checked.spec.order.map(words).join(', then ')}</strong></p>{(checked.approvalSteps.length>0||checked.reviewSteps.length>0)&&<p>{[checked.approvalSteps.length&&'Waits for your approval: '+checked.approvalSteps.join(', '),checked.reviewSteps.length&&'Waits for your review: '+checked.reviewSteps.join(', ')].filter(Boolean).join(' · ')}</p>}</div>}
    <div>{checked?<Button disabled={busy} onClick={()=>void submit()}>Start workflow</Button>:<Button disabled={busy||!ready} onClick={()=>void check()}>Continue</Button>}</div>
   </>}
  </div></Panel>
 </div>;
}
type StepProps={s:Draft;n:number;others:Draft[];canRepair:boolean;edit:(v:Partial<Draft>)=>void;remove?:()=>void};
function StepForm({s,n,others,canRepair,edit,remove}:StepProps){
 const resumable=others.filter(o=>s.dependsOn.includes(o.id)&&!o.full);
 return <fieldset className="nx-entry nx-form"><legend className="nx-sr">Step {n}</legend>
  <div className="nw-between"><strong>Step {n}</strong>{remove&&<Button size="sm" variant="ghost" onClick={remove}>Remove</Button>}</div>
  <Field label="What should be done"><textarea className={field} rows={2} value={s.goal} onChange={e=>edit({goal:e.target.value})}/></Field>
  <Field label="How to know it is done"><textarea className={field} rows={2} value={s.acceptance} onChange={e=>edit({acceptance:e.target.value})}/></Field>
  <div className="nx-grid"><Field label="Name"><input className={field} value={s.id} onChange={e=>edit({id:e.target.value})}/></Field><Field label="Kind of work"><select className={field} value={s.kind} onChange={e=>edit({kind:e.target.value})}>{kinds.map(k=><option key={k} value={k}>{words(k)}</option>)}</select></Field></div>
  {others.length>0&&<Labeled label="Starts after"><ChipSet label="Starts after" value={s.dependsOn} options={others.map(o=>o.id)} onChange={dependsOn=>edit({dependsOn})}/></Labeled>}
  <More title="Step options"><div className="nx-form">
   <Toggle checked={s.full} label="Full execution" hint="Lets the agent run commands and change files" onChange={full=>edit({full,resumeFrom:full?undefined:s.resumeFrom})}/>
   <Toggle checked={s.review||!!s.ci?.requireMergeRequest} disabled={s.ci?.requireMergeRequest} label="Wait for my review before the next step" onChange={review=>edit({review})}/>
   <div className="nx-grid">
    <Field label="Agent"><input className={field} value={s.target??''} placeholder="Choose for me, or computer/agent" onChange={e=>edit({target:e.target.value||undefined})}/></Field>
    <Field label="Prefer"><select className={field} value={s.strategy} onChange={e=>edit({strategy:e.target.value})}><option value="priority">Profile priority</option><option value="fastest">Fastest so far</option><option value="lowest_tokens">Fewest tokens so far</option></select></Field>
    <Field label="Skills needed"><input className={field} value={s.requiredSkills?.join(',')??''} placeholder="Separated by commas" onChange={e=>edit({requiredSkills:list(e.target.value)})}/></Field>
    <Field label="Reserves"><input className={field} value={s.resources.join(',')} placeholder="repo:project, db:test" onChange={e=>edit({resources:list(e.target.value)})}/></Field>
    {resumable.length>0&&!s.full&&<Field label="Continue the session of"><select className={field} value={s.resumeFrom??''} onChange={e=>edit({resumeFrom:e.target.value||undefined})}><option value="">Nobody, start new</option>{resumable.map(o=><option key={o.id}>{o.id}</option>)}</select></Field>}
   </div>
   <Toggle checked={!!s.ci} label="Needs a passed GitLab pipeline" onChange={on=>edit({ci:on?{project:'',requiredJobs:[],repair:false}:undefined})}/>
   {s.ci&&<PipelineForm ci={s.ci} canRepair={canRepair} edit={v=>edit({ci:{...s.ci!,...v}})}/>}
  </div></More>
 </fieldset>;
}
function PipelineForm({ci,canRepair,edit}:{ci:NonNullable<Draft['ci']>;canRepair:boolean;edit:(v:Partial<NonNullable<Draft['ci']>>)=>void}){
 return <div className="nx-form"><div className="nx-grid"><Field label="GitLab project"><input className={field} value={ci.project} placeholder="group/project" onChange={e=>edit({project:e.target.value})}/></Field><Field label="Jobs that must pass"><input className={field} value={ci.requiredJobs.join(',')} placeholder="Separated by commas" onChange={e=>edit({requiredJobs:list(e.target.value)})}/></Field></div>
  <Toggle checked={ci.requireMergeRequest??false} label="Needs an open merge request" onChange={requireMergeRequest=>edit({requireMergeRequest})}/>
  {canRepair&&<Toggle checked={ci.repair??false} label="Let an agent repair one failure" onChange={repair=>edit({repair})}/>}
  <Toggle checked={ci.apiRead??false} label="Ask GitLab when a result is missing" onChange={apiRead=>edit({apiRead,failureLogs:false})}/>
  {ci.apiRead&&<Toggle checked={ci.failureLogs??false} label="Give the next step short failure logs" onChange={failureLogs=>edit({failureLogs})}/>}
 </div>;
}
