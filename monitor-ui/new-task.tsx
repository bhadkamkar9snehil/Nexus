import {useState} from 'react';
import {More,PageActions} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {many,words} from './data';
import {api,field,useLastAnswers,usePoll} from './mail';
import {ChipSet,Field,Labeled,Segmented,Toggle} from './pickers';
import {kinds,roleOptions,suggestions,type Inventory,type Job} from './fleet-types';

type Decision={routeReason?:string;preferredTarget?:string|null;semantic?:{status:string;reason?:string;selected?:string};chosen:{address:string;timeLimitMs:number}|null;candidates:{address:string;eligible:boolean;reasons:string[];timeLimitMs:number}[];estimatedInputTokens:number;estimateBasis:string;policyDecision?:{revision:number;strategy:string;matchedScopes:unknown[]}};
type Preview={decision:Decision;key:string;version?:string;prompt:string;context?:Job['context']};
const empty={goal:'',acceptance:'',kind:'research',target:'',project:'',deadline:'',full:false,known:false,strategy:'priority',role:'',skills:[] as string[],hint:'',outbound:false,contextFrom:''};
type Draft=typeof empty;
const roleKind:Record<string,string>={planner:'plan',developer:'implement',tester:'test',reviewer:'review',docs:'other',operations:'other'};
const request=(d:Draft)=>({goal:d.goal.trim(),acceptance:d.acceptance.trim(),kind:d.kind,project:d.project.trim()||undefined,contextFrom:d.contextFrom.trim()||undefined,strategy:d.strategy,target:d.target||undefined,deadline:d.deadline?new Date(d.deadline).toISOString():null,full:d.full,requireKnownQuota:d.known,role:d.role||undefined,requiredSkills:d.skills,semanticHint:d.hint.trim()||undefined,confirmSemanticUpload:d.outbound});
export function NewTask(){
 const [inv,Inv]=useState<Inventory|null>(null),[jobs,Jobs]=useState<Job[]>([]),[draft,DraftState]=useState(empty),[route,Route]=useState<Preview|null>(null),[retryKey,RetryKey]=useState(''),[error,ErrorText]=useState(''),[busy,Busy]=useState(false);
 useLastAnswers({'/api/fleet/jobs':r=>Jobs(r.jobs??[])});
 usePoll('/api/fleet',30000,Inv,e=>ErrorText((e as Error).message));
 // Any change needs a new route, and a new key, so an edited task is never taken for the old one.
 const edit=(v:Partial<Draft>)=>{DraftState(d=>({...d,...v}));Route(null);RetryKey('');};
 const act=async(fn:()=>Promise<void>)=>{Busy(true);ErrorText('');try{await fn();}catch(e){ErrorText((e as Error).message);}finally{Busy(false);}};
 const check=()=>act(async()=>{const key=retryKey||crypto.randomUUID();RetryKey(key);const r=await api('/api/fleet/preview',{...request(draft),idempotencyKey:key});Route({decision:r.decision,key,version:r.context?.version,prompt:r.prompt??'',context:r.context});});
 const start=()=>{if(!route?.decision.chosen||draft.full&&!confirm('Start this task with Full execution? The agent can run commands and change files.'))return;void act(async()=>{const result=await api('/api/fleet/dispatch',{...request(draft),target:route.decision.chosen!.address,expectedPolicyRevision:route.decision.policyDecision?.revision,expectedContextVersion:route.version,idempotencyKey:route.key,confirm:true});location.hash='/work/tasks/'+encodeURIComponent(result.id);});};
 const options=suggestions(inv?.config.profiles??[],jobs),ready=!!draft.goal.trim()&&!!draft.acceptance.trim();
 return <div className="nx-form-page">
  <PageActions><Button size="sm" variant="ghost" onClick={()=>{location.hash='/work/tasks';}}>Cancel</Button></PageActions>
  <Panel title="New task">
   <div className="nx-form">
    <Field label="What should be done"><textarea rows={4} className={field} value={draft.goal} maxLength={16000} onChange={e=>edit({goal:e.target.value})}/></Field>
    <Field label="How to know it is done"><textarea rows={3} className={field} value={draft.acceptance} maxLength={4000} onChange={e=>edit({acceptance:e.target.value})}/></Field>
    <div className="nx-grid"><Field label="Agent"><select className={field} value={draft.target} onChange={e=>edit({target:e.target.value})}><option value="">Choose for me</option>{inv?.agents.filter(a=>a.runtime!=='antigravity').map(a=><option key={a.address}>{a.address}</option>)}</select></Field>
     <Field label="Kind of work"><select className={field} value={draft.kind} onChange={e=>edit({kind:e.target.value})}>{kinds.map(k=><option key={k} value={k}>{words(k)}</option>)}</select></Field></div>
    <Toggle checked={draft.full} label="Full execution" hint="Lets the agent run commands and change files" onChange={full=>edit({full})}/>
    <TaskOptions draft={draft} edit={edit} skills={options.skillOptions} projects={options.projectOptions}/>
    {error&&<p role="alert" className="text-destructive">{error}</p>}
    {route&&<ChosenRoute route={route}/>}
    <div>{route?.decision.chosen?<Button disabled={busy} onClick={start}>Start with {route.decision.chosen.address}</Button>:<Button disabled={busy||!ready} onClick={()=>void check()}>{busy?'Choosing an agent…':'Continue'}</Button>}</div>
   </div>
  </Panel>
 </div>;
}
function TaskOptions({draft:d,edit,skills,projects}:{draft:Draft;edit:(v:Partial<Draft>)=>void;skills:string[];projects:string[]}){
 return <More title="Options" note="Project, deadline, skills and how the agent is chosen"><div className="nx-form">
  <Labeled label="Project"><ChipSet label="Project" value={d.project?[d.project]:[]} options={projects} allowNew="Add project" onChange={v=>edit({project:v.at(-1)??'',contextFrom:''})}/></Labeled>
  <div className="nx-grid"><Field label="Deadline"><input type="datetime-local" className={field} value={d.deadline} onChange={e=>edit({deadline:e.target.value})}/></Field>
   <Field label="Continue from task"><input className={field} value={d.contextFrom} disabled={!d.project.trim()} onChange={e=>edit({contextFrom:e.target.value})} placeholder={d.project?'ID of a finished task':'Choose a project first'}/></Field></div>
  <Labeled label="Role"><Segmented label="Role" value={d.role} options={[{value:'',label:'Any'},...roleOptions.map(r=>({value:r,label:words(r)}))]} onChange={role=>edit({role,...(roleKind[role]?{kind:roleKind[role]}:{})})}/></Labeled>
  <Labeled label="Skills needed"><ChipSet label="Skills needed" value={d.skills} options={skills} allowNew="Add skill" onChange={v=>edit({skills:v})}/></Labeled>
  <Labeled label="Prefer"><Segmented label="Prefer" value={d.strategy} options={[{value:'priority',label:'Profile priority'},{value:'fastest',label:'Fastest so far'},{value:'lowest_tokens',label:'Fewest tokens so far'}]} onChange={strategy=>edit({strategy})}/></Labeled>
  <Toggle checked={d.known} label="Only agents that report their quota" onChange={known=>edit({known})}/>
  <Field label="Public hint for Jev"><textarea className={field} rows={2} value={d.hint} onChange={e=>edit({hint:e.target.value,outbound:false})} placeholder="Optional. Nothing private."/></Field>
  {!!d.hint.trim()&&<label><input type="checkbox" checked={d.outbound} onChange={e=>edit({outbound:e.target.checked})}/>Send this hint and the agents' skills to Jev</label>}
 </div></More>;
}
function ChosenRoute({route:{decision:d,prompt,context}}:{route:Preview}){
 const others=d.candidates.filter(c=>c.address!==d.chosen?.address);
 return <div className="nx-result" role="status">
  <p><strong>{d.chosen?d.chosen.address+' will do this':'No agent can take this task'}</strong></p>
  <p>{[d.routeReason,d.chosen&&'about '+d.estimatedInputTokens.toLocaleString()+' tokens to read',d.chosen&&'stops after '+Math.round(d.chosen.timeLimitMs/60000)+' min',d.semantic&&'Jev: '+(d.semantic.reason??d.semantic.selected??d.semantic.status)].filter(Boolean).join(' · ')}</p>
  {others.length>0&&<More title={d.chosen?'Other agents':'Why not'} open={!d.chosen} note={d.chosen?others.length:undefined}><ul>{others.map(c=><li key={c.address}><b>{c.address}</b> {c.eligible?'could also take it':c.reasons.join('; ')}</li>)}</ul></More>}
  {prompt&&<More title="What the agent will read" note={context&&many(context.chars??context.text.length,'character')}><pre>{prompt}</pre></More>}
 </div>;
}
