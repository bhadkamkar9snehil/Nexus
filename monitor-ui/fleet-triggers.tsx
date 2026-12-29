import {follow} from './changes';
import {State as StateLabel} from './widgets';
import {More,PageActions,ScrollRegion} from './layout';
import {useEffect,useState} from 'react';
import {CalendarClock,GitPullRequest,Plus,Timer} from 'lucide-react';
import {Button} from './upstream/button';
import {time,api,field} from './mail';
import {words} from './data';
import {Field,Labeled,Segmented,Toggle} from './pickers';
type FactorySource={project:string;ref:string;file:string};
type Rule={factorySource?:FactorySource;factory?:{instructionsFile:string;doingLabel:string;handbackLabel:string;closeOnSuccess:boolean;evaluations:string[]};id:string;type:'schedule'|'gitlab-issue';mode:'disabled'|'shadow'|'active';goal:string;acceptance:string;kind:string;target:string;project:string|null;full:boolean;maxPerDay:number;deadlineMinutes:number;cron?:string;timezone?:string;gitlabProject?:string;label?:string};
type Run={reportState?:string;reportError?:string;reason?:string;noteId?:number;disposition?:string;shadow?:{eligible:boolean;chosen?:string;reason?:string;evaluations?:string[]};key:string;rule:string;createdAt:number;state:string;jobId?:string;jobState?:string;event?:{project:string;iid:number}};
type View={revision:number;rules:Rule[];runs:Run[];eventGap?:{at:number;first:number}};
const tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
const kinds=['research','plan','implement','test','review','other'];
const modes=[{value:'disabled',label:'Off',hint:'Starts nothing'},{value:'shadow',label:'Test',hint:'Shows what would run, without running it'},{value:'active',label:'Live',hint:'Starts agents'}] as const;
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
 return (w.freq==='hourly'?`Every hour at minute ${pad(w.m)}`:w.freq==='daily'?`Every day at ${t}`:w.freq==='weekdays'?`Weekdays at ${t}`:w.freq==='weekly'?`Every ${days[w.d]} at ${t}`:`Cron ${r.cron}`)+(r.timezone&&r.timezone!==tz?' ('+r.timezone+')':'');
}
const blank=(type:Rule['type'],target:string,over:Partial<Rule>={}):Rule=>({id:'trigger-'+crypto.randomUUID().slice(0,8),type,mode:type==='gitlab-issue'?'shadow':'disabled',goal:'',acceptance:'',kind:'research',target,project:null,full:false,maxPerDay:4,deadlineMinutes:60,...(type==='schedule'?{cron:'0 9 * * *',timezone:tz}:{gitlabProject:'',label:'nexus:auto',factorySource:{project:'',ref:'',file:'.nexus/factory.json'}}),...over});
const templates=[
 {icon:CalendarClock,name:'Daily check',note:'Every day at 09:00',make:(t:string)=>blank('schedule',t,{cron:'0 9 * * *',kind:'research'})},
 {icon:CalendarClock,name:'Weekly review',note:'Every Monday at 09:00',make:(t:string)=>blank('schedule',t,{cron:'0 9 * * 1',kind:'review'})},
 {icon:Timer,name:'Hourly watch',note:'Every hour',make:(t:string)=>blank('schedule',t,{cron:'0 * * * *',kind:'test',maxPerDay:24})},
 {icon:GitPullRequest,name:'GitLab issues',note:'When an issue gets a label',make:(t:string)=>blank('gitlab-issue',t)},
];
type Patch=(v:Partial<Rule>)=>void;
type Src=(v:Partial<FactorySource>)=>void;
function ScheduleFields({r,edit}:{r:Rule;edit:Patch}){
 const w=parseCron(r.cron),[custom,Custom]=useState(false),freq=custom?'custom':w.freq;
 return <div className="nx-grid">
  <Labeled label="Repeat"><Segmented label="Repeat" value={freq} options={[{value:'hourly',label:'Hourly'},{value:'daily',label:'Daily'},{value:'weekdays',label:'Weekdays'},{value:'weekly',label:'Weekly'},{value:'custom',label:'Custom'}]} onChange={f=>{Custom(f==='custom');if(f!=='custom')edit({cron:toCron({...w,freq:f})})}}/></Labeled>
  {freq!=='custom'&&<Labeled label={w.freq==='hourly'?'At minute':'At time'}>{w.freq==='hourly'?<select className={field} aria-label="Minute" value={w.m} onChange={e=>edit({cron:toCron({...w,m:Number(e.target.value)})})}>{[0,15,30,45].map(m=><option key={m} value={m}>{pad(m)}</option>)}</select>:<input type="time" className={field} aria-label="Time" value={`${pad(w.h)}:${pad(w.m)}`} onChange={e=>{const[h,m]=e.target.value.split(':').map(Number);if(!Number.isNaN(h))edit({cron:toCron({...w,h,m})})}}/>}</Labeled>}
  {freq==='weekly'&&<Labeled label="Day"><Segmented label="Day of week" value={String(w.d)} options={days.map((d,n)=>({value:String(n),label:d}))} onChange={d=>edit({cron:toCron({...w,d:Number(d)})})}/></Labeled>}
  {freq==='custom'&&<Field label="Cron: minute, hour, day, month, weekday"><input className={field} value={r.cron??''} onChange={e=>edit({cron:e.target.value})}/></Field>}
  <Field label="Timezone"><select className={field} aria-label="Timezone" value={r.timezone??tz} onChange={e=>edit({timezone:e.target.value})}>{[...new Set([r.timezone??tz,tz,'UTC','Asia/Kolkata'])].map(z=><option key={z}>{z}</option>)}</select></Field>
 </div>;
}
function IssueFields({r,edit,source}:{r:Rule;edit:Patch;source:Src}){
 const fs=r.factorySource;
 return <div className="nx-grid">
  <Field label="GitLab project"><input className={field} value={r.gitlabProject??''} onChange={e=>fs?source({project:e.target.value}):edit({gitlabProject:e.target.value})} placeholder="group/project"/></Field>
  <Field label="Issue label"><input className={field} readOnly={!!fs} value={r.label??''} onChange={e=>edit({label:e.target.value})}/></Field>
  {fs?<><Field label="Commit of the rules"><input className={field} value={fs.ref} onChange={e=>source({ref:e.target.value})} placeholder="40-character commit SHA"/></Field><Field label="Rules file"><input className={field} value={fs.file} onChange={e=>source({file:e.target.value})}/></Field></>:<Button size="sm" variant="outline" onClick={()=>edit({factorySource:{project:r.gitlabProject??'',ref:'',file:'.nexus/factory.json'},mode:'shadow'})}>Read the rules from the project</Button>}
 </div>;
}
function RuleBasics({r,agents,edit}:{r:Rule;agents:{address:string}[];edit:Patch}){
 const locked=!!r.factorySource;
 return <div className="nx-grid">
  <Field label="Agent"><select className={field} aria-label="Agent" disabled={locked} value={r.target} onChange={e=>edit({target:e.target.value})}>{!r.target&&<option value="">Choose an agent</option>}{[...new Set([r.target,...agents.map(a=>a.address)].filter(Boolean))].map(a=><option key={a}>{a}</option>)}</select></Field>
  <Field label="Kind of work"><select className={field} disabled={locked} value={r.kind} onChange={e=>edit({kind:e.target.value})}>{[...new Set([...kinds,r.kind])].map(k=><option key={k} value={k}>{words(k)}</option>)}</select></Field>
  <Field label="Time limit"><select className={field} aria-label="Time limit" disabled={locked} value={r.deadlineMinutes} onChange={e=>edit({deadlineMinutes:Number(e.target.value)})}>{[...new Map([...deadlines,[r.deadlineMinutes,r.deadlineMinutes+' min']] as [number,string][]).entries()].sort((a,b)=>a[0]-b[0]).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></Field>
  <Field label="Most runs per day"><select className={field} disabled={locked} value={r.maxPerDay} onChange={e=>edit({maxPerDay:Number(e.target.value)})}>{[...new Set([...limits,r.maxPerDay])].sort((a,b)=>a-b).map(n=><option key={n}>{n}</option>)}</select></Field>
 </div>;
}
function FactoryNote({f}:{f:Rule['factory']}){
 if(!f)return <p className="nw-muted">Save in Test mode to load the rules. This computer needs GitLab access.</p>;
 return <div className="nx-result"><p>Instructions: {f.instructionsFile}</p><p>Labels: {f.doingLabel} while working, {f.handbackLabel} when handed back</p><p>{f.closeOnSuccess?'Closes the issue when the agent reports it complete':'Hands the issue back for review'}</p><ol>{f.evaluations.map((v,n)=><li key={n}>{v}</li>)}</ol></div>;
}
const ruleName=(r:Rule)=>r.goal.split('\n')[0]||(r.type==='schedule'?'New schedule':'GitLab issues with '+(r.label||'a label'));
const modeName=(m:Rule['mode'])=>modes.find(x=>x.value===m)!.label;
function RuleForm({r,agents,edit,source,remove}:{r:Rule;agents:{address:string}[];edit:Patch;source:Src;remove:()=>void}){
 const locked=!!r.factorySource;
 return <div className="nx-form">
  <Labeled label="Mode"><Segmented label="Mode" value={r.mode} options={[...modes]} onChange={v=>edit({mode:v})}/></Labeled>
  {!locked&&<><Field label="What should be done"><textarea className={field} rows={3} value={r.goal} onChange={e=>edit({goal:e.target.value})}/></Field><Field label="How to know it is done"><textarea className={field} rows={2} value={r.acceptance} onChange={e=>edit({acceptance:e.target.value})}/></Field></>}
  {r.type==='schedule'?<ScheduleFields r={r} edit={edit}/>:<IssueFields r={r} edit={edit} source={source}/>}
  {locked&&<FactoryNote f={r.factory}/>}
  <RuleBasics r={r} agents={agents} edit={edit}/>
  <Toggle checked={r.full} disabled={locked} onChange={v=>edit({full:v})} label="Full execution" hint="Lets the agent run commands and change files"/>
  <More title="Name and project"><div className="nx-grid"><Field label="Name in the records"><input className={field} value={r.id} onChange={e=>edit({id:e.target.value})}/></Field><Field label="Project"><input className={field} readOnly={locked} value={r.project??''} onChange={e=>edit({project:e.target.value||null})}/></Field></div></More>
  <div><Button size="sm" variant="ghost" onClick={remove}>Remove this automation</Button></div>
 </div>;
}
function runResult(r:Run){
 const test=r.shadow&&(r.shadow.eligible?'Would run on '+(r.shadow.chosen??'an agent'):'No agent could take it')+(r.shadow.reason?': '+r.shadow.reason:'');
 return [test,r.reportState&&'Report '+words(r.reportState).toLowerCase(),r.disposition&&words(r.disposition),r.reportError||r.reason].filter(Boolean).join(' · ');
}
function RecentRuns({view,rules}:{view:View|null;rules:Rule[]}){
 const name=(id:string)=>{const r=rules.find(x=>x.id===id);return r?ruleName(r):'Removed automation';};
 return <section className="nexus-panel" aria-label="Recent runs"><header className="nexus-panel-head"><h2 className="text-sm font-semibold">Recent runs</h2></header>
  {view?.runs.length?<ScrollRegion aria-label="Recent runs"><table className="w-full"><thead><tr><th>Automation</th><th>Time</th><th>State</th><th>Result</th></tr></thead><tbody>{view.runs.map(r=><tr key={r.key}><td>{r.jobId?<a className="nx-open" href={'#/work/tasks/'+encodeURIComponent(r.jobId)}>{name(r.rule)}</a>:name(r.rule)}{r.event&&<span className="nw-muted"> {r.event.project} #{r.event.iid}</span>}</td><td>{time(r.createdAt)}</td><td><StateLabel value={r.jobState||r.state} label={r.state==='shadow'?'Tested':words(r.jobState||r.state)}/></td><td>{runResult(r)}</td></tr>)}</tbody></table></ScrollRegion>:<p className="nx-empty">Nothing has run yet.</p>}
 </section>;
}
export function TriggerControls({agents}:{agents:{address:string}[]}){
 const [view,ViewState]=useState<View|null>(null),[rules,Rules]=useState<Rule[]>([]),[draftRevision,DraftRevision]=useState(0),[dirty,Dirty]=useState(false),[error,ErrorState]=useState(''),[busy,Busy]=useState(false),[picking,Picking]=useState(false),[opened,Opened]=useState(-1);
 async function refresh(reset=false){try{const v=await api('/api/fleet/triggers') as View;ViewState(v);if(reset){Rules(v.rules);DraftRevision(v.revision);Dirty(false)}ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Automations are not available right now')}}
 useEffect(()=>{let first=true;return follow('/api/fleet/triggers',5000,()=>{const reset=first;first=false;return refresh(reset);})},[]);
 const change=(r:Rule[])=>{Rules(r);Dirty(true)};
 const edit=(i:number,v:Partial<Rule>)=>change(rules.map((r,n)=>n===i?{...r,...v}:r));
 const source=(i:number,v:Partial<FactorySource>)=>{const s=rules[i].factorySource??{project:rules[i].gitlabProject??'',ref:'',file:'.nexus/factory.json'};edit(i,{factorySource:{...s,...v},factory:undefined,...(v.project!==undefined?{gitlabProject:v.project}:{})})};
 async function save(){if(!view)return;Busy(true);try{if(rules.some(r=>r.mode==='active')&&!confirm('Save? Live automations start agents without asking you again.'))return;await api('/api/fleet/triggers/config',{revision:draftRevision,rules});await refresh(true)}catch(e){ErrorState(e instanceof Error?e.message:'The automations could not be saved')}finally{Busy(false)}}
 const first=agents[0]?.address??'';
 const add=(make:(t:string)=>Rule)=>{Opened(rules.length);change([...rules,make(first)]);Picking(false);};
 return <>
  <PageActions>{dirty&&<><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void refresh(true)}>Discard</Button><Button size="sm" disabled={!view||busy} onClick={()=>void save()}>{busy?'Saving…':'Save changes'}</Button></>}<Button size="sm" variant={dirty?'outline':'default'} aria-expanded={picking} onClick={()=>Picking(!picking)}><Plus/>New automation</Button></PageActions>
  {error&&<p role="alert" className="nx-notice nx-notice-bad">{error}</p>}
  {view?.eventGap&&<p className="nx-notice">Some older GitLab events are gone, so issues from before then may have been missed.</p>}
  {picking&&<div className="nx-templates">{templates.map(t=><button key={t.name} type="button" className="nx-template" onClick={()=>add(t.make)}><t.icon aria-hidden/><span><b>{t.name}</b><small>{t.note}</small></span></button>)}</div>}
  {rules.length>0&&<div className="nx-group">{rules.map((r,i)=><More key={i} open={i===opened} title={ruleName(r)} note={modeName(r.mode)+' · '+describeWhen(r)}><RuleForm r={r} agents={agents} edit={v=>edit(i,v)} source={v=>source(i,v)} remove={()=>change(rules.filter((_,n)=>n!==i))}/></More>)}</div>}
  {view&&!rules.length&&!picking&&<p className="nx-empty">No automations yet. One can start an agent on a schedule or when a GitLab issue gets a label.</p>}
  {(rules.length>0||!!view?.runs.length)&&<RecentRuns view={view} rules={rules}/>}
 </>;
}
