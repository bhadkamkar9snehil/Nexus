import {useEffect,useState} from 'react';
import {Activity} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
type Rule={id:string;type:'schedule'|'gitlab-issue';mode:'disabled'|'shadow'|'active';goal:string;acceptance:string;kind:string;target:string;project:string|null;full:boolean;maxPerDay:number;deadlineMinutes:number;cron?:string;timezone?:string;gitlabProject?:string;label?:string};
type Run={key:string;rule:string;createdAt:number;state:string;jobId?:string;jobState?:string;event?:{project:string;iid:number}};
type View={revision:number;rules:Rule[];runs:Run[];eventGap?:{at:number;first:number}};
const blank=(type:Rule['type'],target:string):Rule=>({id:'trigger-'+crypto.randomUUID().slice(0,8),type,mode:'disabled',goal:'',acceptance:'',kind:'research',target,project:null,full:false,maxPerDay:4,deadlineMinutes:60,...(type==='schedule'?{cron:'0 9 * * *',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone}:{gitlabProject:'',label:'nexus:auto'})});
const F=({label,children}:{label:string;children:React.ReactNode})=><label className="block space-y-1 text-xs font-medium"><span>{label}</span>{children}</label>;
export function TriggerControls({agents}:{agents:{address:string}[]}){
 const [view,ViewState]=useState<View|null>(null),[rules,Rules]=useState<Rule[]>([]),[draftRevision,DraftRevision]=useState(0),[dirty,Dirty]=useState(false),[error,ErrorState]=useState(''),[busy,Busy]=useState(false);
 async function refresh(reset=false){try{const v=await api('/api/fleet/triggers') as View;ViewState(v);if(reset){Rules(v.rules);DraftRevision(v.revision);Dirty(false)}ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Cannot load triggers')}}
 useEffect(()=>{void refresh(true);const t=setInterval(()=>void refresh(),5000);return()=>clearInterval(t)},[]);
 const change=(r:Rule[])=>{Rules(r);Dirty(true)};
 const edit=(i:number,v:Partial<Rule>)=>change(rules.map((r,n)=>n===i?{...r,...v}:r));
 async function save(){if(!view)return;Busy(true);try{if(rules.some(r=>r.mode==='active')&&!confirm('Save these active triggers? They can start agents without a new confirmation, within configured profile grants.'))return;await api('/api/fleet/triggers/config',{revision:draftRevision,rules});await refresh(true)}catch(e){ErrorState(e instanceof Error?e.message:'Cannot save triggers')}finally{Busy(false)}}
 return <Panel icon={Activity} title="Agent triggers" meta="GitLab issue factories and scheduled execution" actions={<><Button size="sm" variant="outline" onClick={()=>change([...rules,blank('gitlab-issue',agents[0]?.address??'')])}>Add issue factory</Button><Button size="sm" variant="outline" onClick={()=>change([...rules,blank('schedule',agents[0]?.address??'')])}>Add schedule</Button><Button size="sm" disabled={!view||!dirty||busy} onClick={save}>Save triggers</Button></>}>
 <p className="text-sm">Active rules dispatch automatically to a configured agent. Shadow rules record what would run. Disabled rules do not dispatch. Cron uses the stated timezone and UTC daily run caps.</p>
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 {view?.eventGap&&<p className="text-xs text-destructive">Event log retention gap detected; older issue events may be missing.</p>}
 {rules.map((r,i)=><div key={i} className="border p-3 mt-3 space-y-3">
 <div className="flex justify-between items-center"><p className="font-medium text-sm">{r.type==='schedule'?'Schedule':'Issue factory'}: {r.id}</p><Button size="sm" variant="outline" onClick={()=>change(rules.filter((_,n)=>n!==i))}>Remove</Button></div>
 <div className="grid gap-3 md:grid-cols-3">
 <F label="Trigger ID"><input className={field} value={r.id} onChange={e=>edit(i,{id:e.target.value})}/></F>
 <F label="Mode"><select className={field} value={r.mode} onChange={e=>edit(i,{mode:e.target.value as Rule['mode']})}>{['disabled','shadow','active'].map(v=><option key={v}>{v}</option>)}</select></F>
 <F label="Named agent"><input className={field} list="nexus-trigger-agents" value={r.target} onChange={e=>edit(i,{target:e.target.value})} placeholder="peer/agent"/></F>
 {r.type==='schedule'?<><F label="Cron (minute hour day month weekday)"><input className={field} value={r.cron??''} onChange={e=>edit(i,{cron:e.target.value})}/></F><F label="IANA timezone"><input className={field} value={r.timezone??''} onChange={e=>edit(i,{timezone:e.target.value})}/></F></>:<><F label="Exact GitLab project path"><input className={field} value={r.gitlabProject??''} onChange={e=>edit(i,{gitlabProject:e.target.value})} placeholder="group/project"/></F><F label="Issue label"><input className={field} value={r.label??''} onChange={e=>edit(i,{label:e.target.value})}/></F></>}
 <F label="Routing project label"><input className={field} value={r.project??''} onChange={e=>edit(i,{project:e.target.value||null})}/></F>
 <F label="Task kind"><select className={field} value={r.kind} onChange={e=>edit(i,{kind:e.target.value})}>{['chat','research','plan','implement','test','review','other'].map(k=><option key={k}>{k}</option>)}</select></F>
 <F label="Maximum runs per UTC day"><input type="number" min={1} max={24} className={field} value={r.maxPerDay} onChange={e=>edit(i,{maxPerDay:Number(e.target.value)})}/></F>
 <F label="Deadline (minutes)"><input type="number" min={1} max={1440} className={field} value={r.deadlineMinutes} onChange={e=>edit(i,{deadlineMinutes:Number(e.target.value)})}/></F>
 </div>
 <F label="Standing task instructions"><textarea className={field} rows={3} value={r.goal} onChange={e=>edit(i,{goal:e.target.value})}/></F>
 <F label="Acceptance criteria"><textarea className={field} rows={2} value={r.acceptance} onChange={e=>edit(i,{acceptance:e.target.value})}/></F>
 <label className="text-sm"><input type="checkbox" checked={r.full} onChange={e=>edit(i,{full:e.target.checked})}/> Standing Full execution request (existing profile and peer grants still apply)</label>
 </div>)}
 <datalist id="nexus-trigger-agents">{agents.map(a=><option key={a.address} value={a.address}/>)}</datalist>
 <div className="overflow-auto mt-3"><table className="w-full text-xs text-left"><thead><tr>{['Trigger','Time','State','Issue','Fleet job'].map(h=><th key={h} className="border-b p-2">{h}</th>)}</tr></thead><tbody>{view?.runs.map(r=><tr key={r.key}><td className="border-b p-2">{r.rule}</td><td className="border-b p-2">{new Date(r.createdAt).toLocaleString()}</td><td className="border-b p-2">{r.state}{r.jobState?' / '+r.jobState:''}</td><td className="border-b p-2">{r.event?r.event.project+' #'+r.event.iid:'Schedule'}</td><td className="border-b p-2 break-all">{r.jobId??'Not dispatched'}</td></tr>)}</tbody></table></div>
 {!view?.runs.length&&<p className="mt-2 text-xs text-muted-foreground">No trigger runs recorded.</p>}
 </Panel>
}
