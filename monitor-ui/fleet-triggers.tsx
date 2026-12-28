import {ScrollRegion} from './layout';
import {useEffect,useState} from 'react';
import {CalendarClock,GitPullRequest,Timer} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
import {Labeled,Segmented,Toggle} from './pickers';
type FactorySource={project:string;ref:string;file:string};
type Rule={factorySource?:FactorySource;factory?:{instructionsFile:string;doingLabel:string;handbackLabel:string;closeOnSuccess:boolean;evaluations:string[]};id:string;type:'schedule'|'gitlab-issue';mode:'disabled'|'shadow'|'active';goal:string;acceptance:string;kind:string;target:string;project:string|null;full:boolean;maxPerDay:number;deadlineMinutes:number;cron?:string;timezone?:string;gitlabProject?:string;label?:string};
type Run={reportState?:string;reportError?:string;reason?:string;noteId?:number;disposition?:string;shadow?:{eligible:boolean;chosen?:string;reason?:string;evaluations?:string[]};key:string;rule:string;createdAt:number;state:string;jobId?:string;jobState?:string;event?:{project:string;iid:number}};
type View={revision:number;rules:Rule[];runs:Run[];eventGap?:{at:number;first:number}};
const tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
const kinds=['research','plan','implement','test','review','other'];
const modes=[{value:'disabled',label:'Off',hint:'Stops new runs'},{value:'shadow',label:'Test',hint:'Records the route without running an agent'},{value:'active',label:'Live',hint:'Starts agents within profile grants'}] as const;
const days=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const limits=[1,2,4,8,24],deadlines=[[15,'15 min'],[30,'30 min'],[60,'1 hour'],[120,'2 hours'],[240,'4 hours'],[1440,'1 day']] as const;
type Freq='hourly'|'daily'|'weekdays'|'weekly'|'custom';
type When={freq:Freq;h:number;m:number;d:number};
const pad=(n:number)=>String(n).padStart(2,'0');
export function parseCron(cron=''):When{
 const x=/^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-6])$/.exec(cron.trim());
 if(!x)return {freq:'custom',h:9,m:0,d:1};
 const m=Number(x[1]),h=x[2]==='*'?9:Number(x[2]);
 if(x[2]==='*'&&x[3]==='*')return {freq:'hourly',h,m,d:1};
 if(x[3]==='*')return {freq:'daily',h,m,d:1};
 if(x[3]==='1-5')return {freq:'weekdays',h,m,d:1};
 return {freq:'weekly',h,m,d:Number(x[3])};
}
export function toCron(w:When){return w.freq==='hourly'?`${w.m} * * * *`:`${w.m} ${w.h} * * ${w.freq==='daily'?'*':w.freq==='weekdays'?'1-5':w.d}`}
export function describeWhen(r:Rule){
 if(r.type!=='schedule')return 'When an issue with label '+(r.label||'…')+' appears in '+(r.gitlabProject||'the project');
 const w=parseCron(r.cron),t=`${pad(w.h)}:${pad(w.m)}`;
 return (w.freq==='hourly'?`Every hour at minute ${pad(w.m)}`:w.freq==='daily'?`Every day at ${t}`:w.freq==='weekdays'?`Weekdays at ${t}`:w.freq==='weekly'?`Every ${days[w.d]} at ${t}`:`Cron ${r.cron}`)+` (${r.timezone||tz})`;
}
const blank=(type:Rule['type'],target:string,over:Partial<Rule>={}):Rule=>({id:'trigger-'+crypto.randomUUID().slice(0,8),type,mode:type==='gitlab-issue'?'shadow':'disabled',goal:'',acceptance:'',kind:'research',target,project:null,full:false,maxPerDay:4,deadlineMinutes:60,...(type==='schedule'?{cron:'0 9 * * *',timezone:tz}:{gitlabProject:'',label:'nexus:auto',factorySource:{project:'',ref:'',file:'.nexus/factory.json'}}),...over});
const templates=[
 {icon:CalendarClock,name:'Daily check',note:'Every day at 09:00',make:(t:string)=>blank('schedule',t,{cron:'0 9 * * *',kind:'research'})},
 {icon:CalendarClock,name:'Weekly review',note:'Every Monday at 09:00',make:(t:string)=>blank('schedule',t,{cron:'0 9 * * 1',kind:'review'})},
 {icon:Timer,name:'Hourly watch',note:'Every hour',make:(t:string)=>blank('schedule',t,{cron:'0 * * * *',kind:'test',maxPerDay:24})},
 {icon:GitPullRequest,name:'Issue factory',note:'Works GitLab issues that carry a label',make:(t:string)=>blank('gitlab-issue',t)},
];
const sec='text-xs font-semibold uppercase tracking-wide text-muted-foreground';
type Patch=(v:Partial<Rule>)=>void;
type Src=(v:Partial<FactorySource>)=>void;
function ScheduleFields({r,edit}:{r:Rule;edit:Patch}){
 const w=parseCron(r.cron),[custom,Custom]=useState(false),freq=custom?'custom':w.freq;
 return <div className="nx-grid">
  <Labeled label="Repeat"><Segmented label="Repeat" value={freq} options={[{value:'hourly',label:'Hourly'},{value:'daily',label:'Daily'},{value:'weekdays',label:'Weekdays'},{value:'weekly',label:'Weekly'},{value:'custom',label:'Custom'}]} onChange={f=>{Custom(f==='custom');if(f!=='custom')edit({cron:toCron({...w,freq:f})})}}/></Labeled>
  {freq!=='custom'&&<Labeled label={w.freq==='hourly'?'At minute':'At time'}>{w.freq==='hourly'?<select className={field} aria-label="Minute" value={w.m} onChange={e=>edit({cron:toCron({...w,m:Number(e.target.value)})})}>{[0,15,30,45].map(m=><option key={m} value={m}>{pad(m)}</option>)}</select>:<input type="time" className={field} aria-label="Time" value={`${pad(w.h)}:${pad(w.m)}`} onChange={e=>{const[h,m]=e.target.value.split(':').map(Number);if(!Number.isNaN(h))edit({cron:toCron({...w,h,m})})}}/>}</Labeled>}
  {freq==='weekly'&&<Labeled label="Day"><Segmented label="Day of week" value={String(w.d)} options={days.map((d,n)=>({value:String(n),label:d}))} onChange={d=>edit({cron:toCron({...w,d:Number(d)})})}/></Labeled>}
  {freq==='custom'&&<Labeled label="Cron (minute hour day month weekday)"><input className={field} value={r.cron??''} onChange={e=>edit({cron:e.target.value})}/></Labeled>}
  <Labeled label="Timezone"><select className={field} aria-label="Timezone" value={r.timezone??tz} onChange={e=>edit({timezone:e.target.value})}>{[...new Set([r.timezone??tz,tz,'UTC','Asia/Kolkata'])].map(z=><option key={z}>{z}</option>)}</select></Labeled>
 </div>;
}
function IssueFields({r,edit,source}:{r:Rule;edit:Patch;source:Src}){
 const fs=r.factorySource;
 return <div className="nx-grid">
  <Labeled label="GitLab project (group/project)"><input className={field} value={r.gitlabProject??''} onChange={e=>fs?source({project:e.target.value}):edit({gitlabProject:e.target.value})} placeholder="ssm/XS_Builder"/></Labeled>
  <Labeled label="Issue label"><input className={field} readOnly={!!fs} value={r.label??''} onChange={e=>edit({label:e.target.value})}/></Labeled>
  {fs?<><Labeled label="Definition commit"><input className={field} value={fs.ref} onChange={e=>source({ref:e.target.value})} placeholder="40-character commit SHA"/></Labeled><Labeled label="Definition file"><input className={field} value={fs.file} onChange={e=>source({file:e.target.value})}/></Labeled></>:<Button size="sm" variant="outline" onClick={()=>edit({factorySource:{project:r.gitlabProject??'',ref:'',file:'.nexus/factory.json'},mode:'shadow'})}>Use repository definition</Button>}
 </div>;
}
function RuleBasics({r,agents,edit}:{r:Rule;agents:{address:string}[];edit:Patch}){
 const locked=!!r.factorySource;
 return <div className="nx-grid">
  <Labeled label="Agent"><select className={field} aria-label="Agent" disabled={locked} value={r.target} onChange={e=>edit({target:e.target.value})}>{!r.target&&<option value="">Choose an agent</option>}{[...new Set([r.target,...agents.map(a=>a.address)].filter(Boolean))].map(a=><option key={a}>{a}</option>)}</select></Labeled>
  <Labeled label="Task type"><Segmented label="Task type" value={r.kind} disabled={locked} options={[...new Set([...kinds,r.kind])].map(k=>({value:k,label:k}))} onChange={k=>edit({kind:k})}/></Labeled>
  <Labeled label="Time limit"><select className={field} aria-label="Time limit" disabled={locked} value={r.deadlineMinutes} onChange={e=>edit({deadlineMinutes:Number(e.target.value)})}>{[...new Map([...deadlines,[r.deadlineMinutes,r.deadlineMinutes+' min']] as [number,string][]).entries()].sort((a,b)=>a[0]-b[0]).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></Labeled>
  <Labeled label="Runs per day (max)"><Segmented label="Runs per day" value={String(r.maxPerDay)} disabled={locked} options={[...new Set([...limits,r.maxPerDay])].sort((a,b)=>a-b).map(n=>({value:String(n),label:String(n)}))} onChange={n=>edit({maxPerDay:Number(n)})}/></Labeled>
 </div>;
}
function FactoryNote({r}:{r:Rule}){
 const f=r.factory;
 return <div className="border-t pt-2 text-xs space-y-1">{f?<><p>Instructions: {f.instructionsFile}</p><p>Doing: {f.doingLabel} · Handback: {f.handbackLabel}</p><p>{f.closeOnSuccess?'Closes only on an agent-reported complete outcome':'Hands back for review'}</p><p className="font-medium">Evaluation criteria</p>{f.evaluations.map((v,n)=><p key={n}>{n+1}. {v}</p>)}</>:<p>Save in Test mode to load the definition. Coordinator GitLab URL and token must be configured.</p>}</div>;
}
function RuleCard({r,agents,edit,source,remove}:{r:Rule;agents:{address:string}[];edit:Patch;source:Src;remove:()=>void}){
 const locked=!!r.factorySource;
 return <div className="nx-card">
 <div className="nx-card-head"><h3 title={r.id}>{r.type==='schedule'?'Schedule':'Issue factory'} · {r.id}</h3><div className="nw-spacer"/><Segmented label="Mode" value={r.mode} options={[...modes]} onChange={v=>edit({mode:v})}/><Button size="sm" variant="outline" onClick={remove}>Remove</Button></div>
 <p className="nx-summary">{describeWhen(r)}<span className="nw-muted"> → {r.target||'no agent chosen'}</span></p>
 {r.type==='schedule'?<ScheduleFields key={r.id} r={r} edit={edit}/>:<IssueFields r={r} edit={edit} source={source}/>}
 <RuleBasics r={r} agents={agents} edit={edit}/>
 {!locked&&<div className="nx-grid"><Labeled label="What the agent should do"><textarea className={field} rows={3} value={r.goal} onChange={e=>edit({goal:e.target.value})}/></Labeled><Labeled label="How to know it is done"><textarea className={field} rows={3} value={r.acceptance} onChange={e=>edit({acceptance:e.target.value})}/></Labeled></div>}
 <Toggle checked={r.full} disabled={locked} onChange={v=>edit({full:v})} label="Allow Full execution" hint="Profile and peer grants still apply"/>
 <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Identifiers</summary><div className="nx-grid mt-2"><Labeled label="Trigger ID"><input className={field} value={r.id} onChange={e=>edit({id:e.target.value})}/></Labeled><Labeled label="Routing project label"><input className={field} readOnly={locked} value={r.project??''} onChange={e=>edit({project:e.target.value||null})}/></Labeled></div></details>
 {locked&&<FactoryNote r={r}/>}
 </div>;
}
export function TriggerControls({agents}:{agents:{address:string}[]}){
 const [view,ViewState]=useState<View|null>(null),[rules,Rules]=useState<Rule[]>([]),[draftRevision,DraftRevision]=useState(0),[dirty,Dirty]=useState(false),[error,ErrorState]=useState(''),[busy,Busy]=useState(false);
 async function refresh(reset=false){try{const v=await api('/api/fleet/triggers') as View;ViewState(v);if(reset){Rules(v.rules);DraftRevision(v.revision);Dirty(false)}ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Cannot load triggers')}}
 useEffect(()=>{void refresh(true);const t=setInterval(()=>void refresh(),5000);return()=>clearInterval(t)},[]);
 const change=(r:Rule[])=>{Rules(r);Dirty(true)};
 const edit=(i:number,v:Partial<Rule>)=>change(rules.map((r,n)=>n===i?{...r,...v}:r));
 const source=(i:number,v:Partial<FactorySource>)=>{const s=rules[i].factorySource??{project:rules[i].gitlabProject??'',ref:'',file:'.nexus/factory.json'};edit(i,{factorySource:{...s,...v},factory:undefined,...(v.project!==undefined?{gitlabProject:v.project}:{})})};
 async function save(){if(!view)return;Busy(true);try{if(rules.some(r=>r.mode==='active')&&!confirm('Save these live triggers? They can start agents without a new confirmation, within configured profile grants.'))return;await api('/api/fleet/triggers/config',{revision:draftRevision,rules});await refresh(true)}catch(e){ErrorState(e instanceof Error?e.message:'Cannot save triggers')}finally{Busy(false)}}
 const first=agents[0]?.address??'';
 return <Panel icon={CalendarClock} title="Schedules and triggers" meta={rules.length?`${rules.filter(r=>r.mode==='active').length} live · ${rules.length} total`:'Nothing automated yet'} actions={<Button size="sm" disabled={!view||!dirty||busy} onClick={save}>{dirty?'Save changes':'Saved'}</Button>}>
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 {view?.eventGap&&<p className="text-xs text-destructive">Event log retention gap detected; older issue events may be missing.</p>}
 <p className={sec}>Start from a template</p>
 <div className="nx-templates">{templates.map(t=><button key={t.name} type="button" className="nx-template" onClick={()=>change([...rules,t.make(first)])}><span className="flex items-center gap-2 font-medium"><t.icon className="size-4 text-muted-foreground" aria-hidden/>{t.name}</span><small>{t.note}</small></button>)}</div>
 {rules.length>0&&<><p className={sec+' mt-4'}>Your automations</p><div className="flex flex-col gap-3">{rules.map((r,i)=><RuleCard key={r.id+i} r={r} agents={agents} edit={v=>edit(i,v)} source={v=>source(i,v)} remove={()=>change(rules.filter((_,n)=>n!==i))}/>)}</div></>}
 <p className={sec+' mt-4'}>Recent runs</p>
 <ScrollRegion aria-label="Trigger history"><table className="w-full text-xs text-left"><thead><tr>{['Trigger','Time','State','Source','Task','Result'].map(h=><th key={h} className="border-b p-2">{h}</th>)}</tr></thead><tbody>{view?.runs.map(r=><tr key={r.key}><td className="border-b p-2">{r.rule}</td><td className="border-b p-2">{new Date(r.createdAt).toLocaleString()}</td><td className="border-b p-2">{r.state}{r.jobState?' / '+r.jobState:''}</td><td className="border-b p-2">{r.event?r.event.project+' #'+r.event.iid:'Schedule'}</td><td className="border-b p-2 break-all">{r.jobId??'Not dispatched'}</td><td className="border-b p-2 break-words">{r.shadow&&<p>{r.shadow.eligible?'Test route found':'No test route'}{r.shadow.chosen?' / '+r.shadow.chosen:''}{r.shadow.reason?' / '+r.shadow.reason:''}</p>}{r.reportState&&<p>Report: {r.reportState}{r.noteId?' / note '+r.noteId:''}{r.disposition?' / '+r.disposition:''}</p>}{(r.reportError||r.reason)&&<p className="text-destructive">{r.reportError||r.reason}</p>}</td></tr>)}</tbody></table></ScrollRegion>
 {!view?.runs.length&&<p className="mt-2 text-xs text-muted-foreground">No runs yet. Test mode records what would run.</p>}
 </Panel>
}
