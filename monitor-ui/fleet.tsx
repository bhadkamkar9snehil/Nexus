import {MetricStrip,ScrollRegion} from './layout';
import {useEffect,useState} from 'react';
import {Bot,Network,Activity} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {RichMessage} from './rich-message';
import {api,field,useLastAnswers,usePoll} from './mail';
import {ChipSet,Labeled,Segmented,Toggle} from './pickers';
import {WorkspaceRecords} from './workspaces';
import {TriggerControls} from './fleet-triggers';
import {KnowledgeControls,TeamControls} from './fleet-knowledge';
import {AccountControls,PolicyControls,OutcomesPanel,type AccountConfig,type RoutingRule,type AccountSummary} from './fleet-controls';

const runtimes=['claude','codex','hermes'];
const kinds=['chat','research','plan','implement','test','review','other'];
const sections=['Overview','Profiles','Tasks','Capacity & usage','Routing policy','Automation','Workspaces'] as const;
type FleetPage=(typeof sections)[number];
function FleetSection({active,name,children}:{active:FleetPage;name:FleetPage;children:React.ReactNode}){
 return active===name?children:null;
}
type HostPolicy={maxConcurrent:number;maxCpuPercent:number;minFreeRamMiB:number;maxTurnsPerHour:number|null;maxTokensPerHour:number|null};
const hostDefault:HostPolicy={maxConcurrent:4,maxCpuPercent:100,minFreeRamMiB:0,maxTurnsPerHour:null,maxTokensPerHour:null};
type ProfileResources={ramMiB:number;gpuMiB:number;gpuIndex:number;exclusive:string[]};
const defaultResources:ProfileResources={ramMiB:0,gpuMiB:0,gpuIndex:0,exclusive:[]};
type Profile={id:string;resources?:ProfileResources;chatMode?:'off'|'batch'|'resume';roles?:string[];skills?:string[];projects?:string[];aliases?:string[];provider?:string|null;adapterOptIn?:boolean;runtime:string;model:string|null;effort:string|null;workspace:string|null;workspaceMode?:'exclusive'|'worktree';accountBucket?:string|null;executable:string|null;enabled:boolean;allowFull:boolean;capabilities:string[];priority:number;maxPromptChars:number;maxReportedTokensPerHour?:number|null};
type Config={schema:1;revision:number;defaultAgent:string|null;autoRoute:boolean;profiles:Profile[];resources?:HostPolicy;accounts?:AccountConfig[];routingPolicy?:{rules:RoutingRule[]}};
type Agent={address:string;id:string;peer:string;runtime:string;model:string|null;enabled:boolean;available:boolean;busy:boolean;adapter:string;recentTurns:number;maxTurnsPerHour:number|null;allowFull?:boolean};
type Inventory={self:string;checking?:boolean;agents:Agent[];peers:{peer:string;status:string}[];runtimes:{runtime:string;available:boolean;adapter:string;modelCatalog?:{models:{id:string;contextTokens:number|null}[]}|string}[];config:Config;accounts?:AccountSummary[]};
type Decision={disposition?:string;routeReason?:string;preferredTarget?:string|null;semantic?:{status:string;reason?:string;selected?:string};chosen:{address:string;timeLimitMs:number}|null;candidates:{address:string;eligible:boolean;reasons:string[];timeLimitMs:number}[];estimatedInputTokens:number;estimateBasis:string;policyDecision?:{revision:number;strategy:string;matchedScopes:{project:string|null;kind:string|null}[]}};
type Job={id:string;state:string;target:string;direction:string;createdAt:number;request?:{goal:string;kind:string;project?:string};context?:{version:string;text:string;chars?:number;budget?:number;compaction?:{superseded:number;duplicates:number;excluded:number;pointers:number;taskLinked:number}};result?:{answer:string;runtime?:string;model?:string;executionMs?:number;usage?:{status:string;inputTokens:number|null;outputTokens:number|null}}};
const blank=():Profile=>({id:'',runtime:'claude',model:null,effort:null,workspace:null,executable:null,enabled:false,allowFull:false,capabilities:[...kinds],priority:50,maxPromptChars:12000});
const roleOptions=['planner','developer','tester','reviewer','docs','operations'];
const ProjectPicker=({value,options,onChange}:{value:string;options:string[];onChange:(v:string)=>void})=><Labeled label="Project"><ChipSet label="Project" value={value?[value]:[]} options={options} allowNew="Add project" onChange={v=>onChange(v.at(-1)??'')}/></Labeled>;
/** Workspace = a registered project folder, or a typed path for anything else. */
function WorkspacePicker({value,onChange}:{value:string|null;onChange:(v:string|null)=>void}){
 const [folders,Folders]=useState<{id:string;folder:string}[]>([]);
 useEffect(()=>{api('/api/fleet/knowledge').then(v=>Folders((v.projects??[]).filter((p:{folder?:string})=>p.folder))).catch(()=>{})},[]);
 const known=folders.find(f=>f.folder===value);
 return <Field label="Workspace"><select className={field} aria-label="Workspace" value={known?.folder??(value?'__custom':'')} onChange={e=>onChange(e.target.value==='__custom'?value??'':e.target.value||null)}><option value="">None</option>{folders.map(f=><option key={f.id} value={f.folder}>{f.id} · {f.folder}</option>)}<option value="__custom">Custom path…</option></select>{!known&&value!==null&&<input className={field+' mt-1'} aria-label="Workspace path" value={value} onChange={e=>onChange(e.target.value||null)} placeholder="Absolute local path"/>}</Field>;
}
function RuntimePicker({runtime,edit}:{runtime:string;edit:(v:Partial<Profile>)=>void}){
 const off=runtime==='antigravity';
 return <Labeled label="Runtime"><Segmented label="Runtime" value={runtime} options={[...(off?['antigravity']:[]),...runtimes].map(r=>({value:r,label:off&&r===runtime?'antigravity (suspended)':r}))} disabled={off} onChange={r=>edit({runtime:r,executable:null,accountBucket:null,provider:null,adapterOptIn:false,effort:null,chatMode:'off',model:null})}/></Labeled>;
}
function ProfileTags({p,edit,skillOptions,projectOptions}:{p:Profile;edit:(v:Partial<Profile>)=>void;skillOptions:string[];projectOptions:string[]}){
 const off=p.runtime==='antigravity';
 return <>
  <div className="grid gap-3 sm:grid-cols-2">
   <Labeled label="Skills"><ChipSet label="Skills" value={p.skills??[]} options={skillOptions} allowNew="Add skill" onChange={skills=>edit({skills})}/></Labeled>
   <Labeled label="Projects"><ChipSet label="Projects" value={p.projects??[]} options={projectOptions} allowNew="Add project" onChange={projects=>edit({projects})}/></Labeled>
   <Labeled label="Reply to @mentions"><ChipSet label="Mention aliases" value={p.aliases??[]} options={[]} allowNew="Add alias" onChange={aliases=>edit({aliases})}/></Labeled>
   <Labeled label="Team roles"><ChipSet label="Team roles" value={p.roles??[]} options={roleOptions} onChange={roles=>edit({roles})}/></Labeled>
   <Labeled label="Allowed task types"><ChipSet label="Allowed task kinds" value={p.capabilities} options={kinds} onChange={capabilities=>edit({capabilities})}/></Labeled>
  </div>
  <div className="flex flex-wrap gap-x-6 gap-y-3"><Toggle checked={p.enabled&&!off} disabled={off} label="Enabled" onChange={enabled=>edit({enabled})}/><Toggle checked={p.allowFull} label="Allow Full execution" hint="Owner only" onChange={allowFull=>edit({allowFull})}/>{p.runtime==='hermes'&&<Toggle checked={p.adapterOptIn===true} label="Native headless adapter" hint="Full tasks only; live acceptance pending" onChange={adapterOptIn=>edit({adapterOptIn})}/>}</div>
 </>;
}
const fleetOptions=(profiles:Profile[],jobs:Job[])=>({
 skillOptions:[...new Set([...['planning','coding','testing','review','docs','research'],...profiles.flatMap(p=>p.skills??[])])],
 projectOptions:[...new Set([...profiles.flatMap(p=>p.projects??[]),...jobs.flatMap(j=>j.request?.project?[j.request.project]:[])])].sort(),
});
function ModelField({runtime,value,onChange}:{runtime:Inventory['runtimes'][number]|undefined;value:string|null;onChange:(v:string|null)=>void}){
 const cat=runtime?.modelCatalog,models=typeof cat==='object'?cat.models.map(m=>m.id):[];
 return models.length?<select className={field} aria-label="Model" value={value??''} onChange={e=>onChange(e.target.value||null)}><option value="">Runtime default</option>{[...new Set([...(value?[value]:[]),...models])].map(m=><option key={m}>{m}</option>)}</select>:<input className={field} aria-label="Model" value={value??''} placeholder="Runtime default" onChange={e=>onChange(e.target.value||null)}/>;
}
const status=(a:Agent)=>!a.enabled?'Disabled':!a.available?'Runtime unavailable':a.adapter!=='supported'?'Not verified':a.busy?'Busy':a.maxTurnsPerHour!=null&&a.recentTurns>=a.maxTurnsPerHour?'Turn limit':'Available';
const cell='border-b px-3 py-2 align-top';
const Field=({label,children}:{label:string;children:React.ReactNode})=><label className="space-y-1 text-xs font-medium"><span className="block">{label}</span>{children}</label>;

function PackStats({pack}:{pack:Job['context']}){return <>{pack&&<p className="text-xs">{pack.chars??pack.text.length} / {pack.budget??'Unknown'} characters; {pack.compaction?.pointers??0} references, {pack.compaction?.duplicates??0} duplicates, {pack.compaction?.superseded??0} superseded, {pack.compaction?.excluded??0} restricted records omitted</p>}</>}
function ContextSnapshot({pack}:{pack:Job['context']}){return <>{pack&&<details className='mt-2'><summary>Persisted context snapshot</summary><p className='text-xs break-all'>{pack.version}</p><pre className='whitespace-pre-wrap break-words text-xs max-h-64 overflow-auto'>{pack.text}</pre></details>}</>}
const RefreshFleet=({checking,onClick}:{checking?:boolean;onClick:()=>void})=><Button size="sm" variant="outline" disabled={checking} onClick={onClick}>{checking?'Checking computers…':'Refresh fleet'}</Button>;
export function FleetView(){
 const [section,Section]=useState<(typeof sections)[number]>('Overview'),[profile,ProfileIndex]=useState(0);
 const [inv,Inv]=useState<Inventory|null>(null),[config,ConfigState]=useState<Config|null>(null),[jobs,Jobs]=useState<Job[]>([]);
 const [error,ErrorState]=useState(''),[busy,Busy]=useState(false),[dirty,Dirty]=useState(false);
 const [goal,Goal]=useState(''),[project,Project]=useState(''),[acceptance,Acceptance]=useState(''),[kind,Kind]=useState('research'),[target,Target]=useState(''),[deadline,Deadline]=useState(''),[full,Full]=useState(false),[known,Known]=useState(false),[strategy,Strategy]=useState('priority'),[decision,DecisionState]=useState<Decision|null>(null),[key,Key]=useState(''),[selected,Selected]=useState('');
 const [role,Role]=useState(''),[skill,Skill]=useState(''),[hint,Hint]=useState(''),[outbound,Outbound]=useState(false),[contextVersion,ContextVersion]=useState<string|undefined>(),[prompt,Prompt]=useState(''),[contextFrom,ContextFrom]=useState(''),[pack,Pack]=useState<Job['context']>();
 const fail=(e:unknown)=>ErrorState(e instanceof Error?e.message:'Request failed');
 const [asked,Asked]=useState(0),[unread,Unread]=useState('');
 function show(result:Inventory,reset=false){Inv(result);if(reset||!dirty)ConfigState(result.config);}
 // The monitor answers at once with what it knows and asks the other computers behind it.
 usePoll('/api/fleet',30000,(r:Inventory)=>show(r),e=>Unread((e as Error).message),asked);
 async function refresh(reset=false){show(await api('/api/fleet?refresh'),reset);Asked(n=>n+1);}
 async function loadJobs(){const r=await api('/api/fleet/jobs');Jobs(r.jobs??[]);}
 useLastAnswers({'/api/fleet/jobs':r=>Jobs(r.jobs??[])});
 useEffect(()=>{loadJobs().catch(fail);const t=setInterval(()=>loadJobs().catch(()=>{}),5000);return()=>clearInterval(t);},[]);
 async function act(fn:()=>Promise<unknown>){Busy(true);ErrorState('');try{await fn();}catch(e){fail(e)}finally{Busy(false)}}
 function change(next:Config){ConfigState(next);Dirty(true)}
 function edit(index:number,changeValue:Partial<Profile>){if(!config)return;const profiles=config.profiles.map((p,i)=>i===index?{...p,...changeValue}:p);const defaultAgent=profiles.some(p=>p.enabled&&p.id===config.defaultAgent)?config.defaultAgent:null;change({...config,profiles,defaultAgent});}
 function task(){return {goal:goal.trim(),acceptance:acceptance.trim(),kind,project:project.trim()||undefined,contextFrom:contextFrom.trim()||undefined,strategy,target:target||undefined,deadline:deadline?new Date(deadline).toISOString():null,full,requireKnownQuota:known,role:role||undefined,requiredSkills:skill.split(',').map(v=>v.trim()).filter(Boolean),semanticHint:hint.trim()||undefined,confirmSemanticUpload:outbound};}
 function invalidate(){DecisionState(null);Key('');ContextVersion(undefined);Prompt('');Pack(undefined);}
 if(!inv||!config)return <p role="status" className="text-sm">{[error,unread,'Loading fleet...'].find(Boolean)}</p>;
 const chosenJob=jobs.find(j=>j.id===selected);
 const profileIndex=Math.min(profile,config.profiles.length-1);
 const {skillOptions,projectOptions}=fleetOptions(config.profiles,jobs);
 return <div className="grid items-start gap-3 lg:grid-cols-[168px_minmax(0,1fr)]">
  <nav aria-label="Fleet sections" className="flex gap-1 overflow-x-auto border-b pb-2 lg:sticky lg:top-0 lg:flex-col lg:border-b-0 lg:border-r lg:pr-3">
   {sections.map(item=><button type="button" key={item} aria-current={section===item?'page':undefined} onClick={()=>Section(item)} className="shrink-0 rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline focus-visible:outline-2 aria-[current=page]:bg-muted aria-[current=page]:font-semibold">{item}</button>)}
  </nav>
  <section aria-label={section} className="min-w-0 space-y-3">
  {error&&<p role="alert" className="border p-3 text-sm text-destructive">{error}</p>}
  <FleetSection active={section} name="Overview">
  <Panel icon={Network} title="Agent fleet" meta="Owner-paired computers and configured agent profiles" actions={<RefreshFleet checking={inv.checking} onClick={()=>void refresh().catch(fail)}/>} pad="none">
   <MetricStrip aria-label="Agent runtime availability">{inv.runtimes.map(r=><div key={r.runtime} className="nexus-kpi"><p className="font-medium text-sm capitalize">{r.runtime}</p><p className="text-xs text-muted-foreground">{r.available?'Runtime available':'Runtime unavailable'} / {r.adapter==='supported'?'Adapter available':'Not verified'}</p></div>)}</MetricStrip>
   <ScrollRegion aria-label="Agent inventory"><table className="w-full min-w-[550px] text-left text-xs"><thead className="text-muted-foreground"><tr>{['Agent','Runtime','Model','State','Nexus turns / hour'].map(h=><th scope="col" className={cell} key={h}>{h}</th>)}</tr></thead><tbody>{inv.agents.map(a=><tr key={a.address}><th scope="row" className={cell+' font-medium'}>{a.address}</th><td className={cell}>{a.runtime}</td><td className={cell}>{a.model||'Runtime default'}</td><td className={cell}>{status(a)}</td><td className={cell}>{a.recentTurns}{a.maxTurnsPerHour!=null&&` / ${a.maxTurnsPerHour}`}</td></tr>)}</tbody></table></ScrollRegion>
   {!inv.agents.length&&<p className="p-3 text-sm text-muted-foreground">No agent profiles configured.</p>}
   {inv.peers.length>0&&<p className="p-3 text-xs text-muted-foreground">{inv.peers.map(p=>p.peer+': '+p.status).join(' · ')}</p>}
  </Panel>
  <div className="flex flex-wrap gap-2"><Button size="sm" onClick={()=>Section('Tasks')}>Route a task</Button><Button size="sm" variant="outline" onClick={()=>Section('Profiles')}>Manage profiles</Button><Button size="sm" variant="outline" onClick={()=>Section('Capacity & usage')}>View usage and quota</Button></div>
  </FleetSection>
  <div hidden={!dirty}><div className="flex items-center justify-between gap-3 rounded-md border bg-card px-3 py-2">
   <p role="status" className="text-sm">Unsaved fleet settings</p>
   <Button size="sm" disabled={busy} onClick={()=>act(async()=>{const saved=await api('/api/fleet/config',{...config,profiles:config.profiles.map(p=>({...p,aliases:p.aliases?.map(a=>a.trim()).filter(Boolean),roles:p.roles??[],resources:p.resources?{...p.resources,exclusive:p.resources.exclusive.map(x=>x.trim()).filter(Boolean)}:undefined,skills:p.skills?.map(a=>a.trim()).filter(Boolean),projects:p.projects?.map(a=>a.trim()).filter(Boolean)})),routingPolicy:{rules:(config.routingPolicy?.rules??[]).map(r=>({...r,allowedPeers:r.allowedPeers===null?null:r.allowedPeers.map(v=>v.trim()).filter(Boolean),allowedModels:r.allowedModels==null?null:r.allowedModels.map(v=>v.trim()).filter(Boolean),preferredTarget:r.preferredTarget?.trim()||null}))}});ConfigState(saved);Dirty(false);invalidate();await refresh(true);})}>Save fleet settings</Button>
  </div></div>
  <FleetSection active={section} name="Profiles"><Panel icon={Bot} title="Local profiles" meta={inv.self+' · policy revision '+config.revision} actions={<><Button size="sm" variant="outline" disabled={busy||config.profiles.length>=24} onClick={()=>{ProfileIndex(config.profiles.length);change({...config,profiles:[...config.profiles,blank()]});}}>Add agent</Button></>}>
   <div className="grid gap-3 sm:grid-cols-2"><Field label="Default reply agent"><select className={field} value={config.defaultAgent??''} onChange={e=>change({...config,defaultAgent:e.target.value||null})}><option value="">Legacy / automatic</option>{config.profiles.some(p=>p.id===config.defaultAgent&&p.runtime==='antigravity')&&<option value={config.defaultAgent??''} disabled>Antigravity default (suspended)</option>}{config.profiles.filter(p=>p.enabled&&p.id&&p.runtime!=='antigravity').map(p=><option key={p.id}>{p.id}</option>)}</select></Field><Toggle checked={config.autoRoute} label="Auto-route owner chat" hint="Used when no default agent is selected" onChange={autoRoute=>change({...config,autoRoute})}/></div>
   <div className="mt-4 grid gap-3 border-t pt-3 md:grid-cols-[160px_minmax(0,1fr)]">
   <nav aria-label="Local profiles" className="flex gap-1 overflow-x-auto md:flex-col">
    {config.profiles.map((p,i)=><button type="button" key={i} aria-current={profileIndex===i?'true':undefined} onClick={()=>ProfileIndex(i)} className="shrink-0 break-all rounded-md px-2 py-2 text-left text-sm hover:bg-muted focus-visible:outline focus-visible:outline-2 aria-[current=true]:bg-muted aria-[current=true]:font-semibold">{p.id||'New agent'}<span className="block text-xs text-muted-foreground">{p.runtime}</span></button>)}
   </nav>
   {!config.profiles.length&&<p className="text-sm text-muted-foreground">Add an agent to configure a local profile.</p>}
   {config.profiles.map((p,i)=>i===profileIndex&&<div key={i} className="min-w-0 space-y-3">
    <div className="flex items-center justify-between gap-3"><p className="text-sm font-semibold">{p.id||'New agent'}</p><Button size="sm" variant="outline" onClick={()=>{const profiles=config.profiles.filter((_,n)=>n!==i);change({...config,profiles,defaultAgent:profiles.some(a=>a.id===config.defaultAgent)?config.defaultAgent:null});}}>Remove</Button></div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
     <Field label="Agent ID"><input className={field} value={p.id} maxLength={40} onChange={e=>edit(i,{id:e.target.value})}/></Field>
     <RuntimePicker runtime={p.runtime} edit={v=>edit(i,v)}/>
     <Field label="Model"><ModelField runtime={inv.runtimes.find(r=>r.runtime===p.runtime)} value={p.model} onChange={model=>edit(i,{model})}/></Field>
     <WorkspacePicker value={p.workspace} onChange={workspace=>edit(i,{workspace})}/>
    </div>
    <ProfileTags p={p} edit={v=>edit(i,v)} skillOptions={skillOptions} projectOptions={projectOptions}/>
    <details className="border-t pt-3">
     <summary className="cursor-pointer text-sm font-medium">Execution, resources and routing</summary>
     <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
     {p.runtime==='hermes'&&<Field label="Explicit Hermes provider"><input className={field} value={p.provider??''} onChange={e=>edit(i,{provider:e.target.value||null})} placeholder="Existing configured provider"/></Field>}
     <Labeled label="Effort"><Segmented label="Effort" disabled={p.runtime==='hermes'} value={p.effort??''} options={['','low','medium','high','xhigh','max'].map(v=>({value:v,label:v||'Default'}))} onChange={v=>edit(i,{effort:v||null})}/></Labeled>
     {['claude','codex'].includes(p.runtime)&&<Labeled label="Owner chat"><Segmented label="Targeted owner chat" value={p.chatMode??'off'} options={[{value:'off',label:'Immediate',hint:'Reply to each message at once'},{value:'batch',label:'Grouped',hint:'Read-only grouped new turns'},{value:'resume',label:'Grouped, resume',hint:'Read-only grouped session continuation'}]} onChange={chatMode=>edit(i,{chatMode})}/></Labeled>}
     <Field label="RAM request (MiB)"><input type="number" min={0} className={field} value={p.resources?.ramMiB??0} onChange={e=>edit(i,{resources:{...(p.resources??defaultResources),ramMiB:Number(e.target.value)}})}/></Field><Field label="GPU memory request (MiB)"><input type="number" min={0} className={field} value={p.resources?.gpuMiB??0} onChange={e=>edit(i,{resources:{...(p.resources??defaultResources),gpuMiB:Number(e.target.value)}})}/></Field><Field label="GPU index"><input type="number" min={0} max={31} className={field} value={p.resources?.gpuIndex??0} onChange={e=>edit(i,{resources:{...(p.resources??defaultResources),gpuIndex:Number(e.target.value)}})}/></Field><Field label="Exclusive resources"><input className={field} value={p.resources?.exclusive.join(',')??''} onChange={e=>edit(i,{resources:{...(p.resources??defaultResources),exclusive:e.target.value.split(',')}})}/></Field>
     <Labeled label="Full execution workspace"><Segmented label="Workspace mode" value={p.workspaceMode??'exclusive'} options={[{value:'exclusive',label:'Exclusive folder',hint:'Only one run at a time in the configured directory'},{value:'worktree',label:'Git worktree',hint:'Isolated copy of a clean repository'}]} onChange={workspaceMode=>edit(i,{workspaceMode})}/></Labeled>
     <Field label="Shared account bucket"><select className={field} value={p.accountBucket??''} onChange={e=>edit(i,{accountBucket:e.target.value||null})}><option value="">Unassigned</option>{(config.accounts??[]).filter(a=>a.runtime===p.runtime).map(a=><option key={a.id}>{a.id}</option>)}</select></Field>
     <Field label="CLI path override"><input className={field} value={p.executable??''} onChange={e=>edit(i,{executable:e.target.value||null})} placeholder="Automatic discovery"/></Field>
     <Field label="Routing priority"><input type="number" min={0} max={100} className={field} value={p.priority} onChange={e=>edit(i,{priority:Number(e.target.value)})}/></Field>
     <Field label="Prompt limit (characters)"><input type="number" min={200} max={60000} className={field} value={p.maxPromptChars} onChange={e=>edit(i,{maxPromptChars:Number(e.target.value)})}/></Field>
     <Field label="Reported token limit per hour"><input type="number" min={1} max={100000000} className={field} value={p.maxReportedTokensPerHour??''} placeholder="No local token cap" onChange={e=>edit(i,{maxReportedTokensPerHour:e.target.value?Number(e.target.value):null})}/></Field>
    </div>
    </details>
   </div>)}</div>
  </Panel></FleetSection>
  <FleetSection active={section} name="Tasks">
  <Panel icon={Activity} title="Route a task" className="fleet-route-panel">
   <div className="grid gap-3 sm:grid-cols-2">
    <Field label="Goal"><textarea rows={3} className={field} value={goal} maxLength={16000} onChange={e=>{Goal(e.target.value);invalidate()}}/></Field>
    <Field label="Acceptance criteria"><textarea rows={3} className={field} value={acceptance} maxLength={4000} onChange={e=>{Acceptance(e.target.value);invalidate()}}/></Field>
    <Labeled label="Task type"><Segmented label="Task type" value={kind} options={kinds.map(k=>({value:k,label:k}))} onChange={k=>{Kind(k);invalidate()}}/></Labeled>
    <Field label="Target agent"><select className={field} value={target} onChange={e=>{Target(e.target.value);invalidate()}}><option value="">Choose automatically</option>{inv.agents.filter(a=>a.runtime!=='antigravity').map(a=><option key={a.address}>{a.address}</option>)}</select></Field>
   </div>
   <details className="fleet-routing-options">
   <summary>Routing options</summary>
   <div className="grid gap-3 sm:grid-cols-2">
    <Labeled label="Required role"><Segmented label="Required agent role" value={role} options={[{value:'',label:'Any'},...roleOptions.map(r=>({value:r,label:r}))]} onChange={r=>{Role(r);const k=({planner:'plan',developer:'implement',tester:'test',reviewer:'review',docs:'other',operations:'other'} as Record<string,string>)[r];if(k)Kind(k);invalidate()}}/></Labeled>
    <Labeled label="Required skills"><ChipSet label="Required skills" value={skill.split(',').map(v=>v.trim()).filter(Boolean)} options={skillOptions} allowNew="Add skill" onChange={v=>{Skill(v.join(','));invalidate()}}/></Labeled>
    <Field label="Public semantic hint (optional Jev input)"><textarea className={field} rows={2} value={hint} onChange={e=>{Hint(e.target.value);Outbound(false);invalidate()}} placeholder="Non-sensitive task description only"/></Field><label className="text-sm"><input type="checkbox" checked={outbound} disabled={!hint.trim()} onChange={e=>{Outbound(e.target.checked);invalidate()}}/> Authorize Jev hint and capability metadata upload</label>
    <Labeled label="Routing strategy"><Segmented label="Routing strategy" value={strategy} options={[{value:'priority',label:'Profile priority'},{value:'fastest',label:'Fastest seen'},{value:'lowest_tokens',label:'Fewest tokens'}]} onChange={s=>{Strategy(s);invalidate()}}/></Labeled>
    <ProjectPicker value={project} options={projectOptions} onChange={v=>{Project(v);ContextFrom('');invalidate()}}/>
    <Field label="Prior task ID"><input className={field} value={contextFrom} disabled={!project.trim()} onChange={e=>{ContextFrom(e.target.value);invalidate()}} placeholder="Optional terminal job in this project"/></Field>
    <Field label="Deadline (local time)"><input type="datetime-local" className={field} value={deadline} onChange={e=>{Deadline(e.target.value);invalidate()}}/></Field>
    <div className="flex flex-col justify-end gap-3"><Toggle checked={full} label="Request Full execution" onChange={v=>{Full(v);invalidate()}}/><Toggle checked={known} label="Require reported provider quota" onChange={v=>{Known(v);invalidate()}}/></div>
   </div>
   </details>
   <div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!goal.trim()||!acceptance.trim()} onClick={()=>act(async()=>{const k=key||crypto.randomUUID();const r=await api('/api/fleet/preview',{...task(),idempotencyKey:k});DecisionState(r.decision);ContextVersion(r.context?.version);Prompt(r.prompt??'');Pack(r.context);Key(k);})}>Preview route</Button>
    <Button disabled={busy||!decision?.chosen||!key} onClick={()=>{if(!confirm('Dispatch this task using the selected agent and configured permissions?'))return;void act(async()=>{const result=await api('/api/fleet/dispatch',{...task(),target:decision?.chosen?.address,expectedPolicyRevision:decision?.policyDecision?.revision,expectedContextVersion:contextVersion,idempotencyKey:key,confirm:true});Selected(result.id);await loadJobs();})}}>Dispatch task</Button></div>
   {decision&&<div className="mt-3 border p-3 text-sm">{decision.policyDecision&&<p className="text-xs">Policy revision {decision.policyDecision.revision} · {decision.policyDecision.strategy} · {decision.policyDecision.matchedScopes.length} matching rules</p>}{decision.semantic&&<p className="text-xs">Jev: {decision.semantic.status} {decision.semantic.reason??decision.semantic.selected}</p>}{prompt&&<details className="my-2"><summary>Exact task prompt and project context</summary><PackStats pack={pack}/><pre className="whitespace-pre-wrap break-words text-xs max-h-64 overflow-auto">{prompt}</pre></details>}<p className="font-medium">{decision.chosen?'Selected: '+decision.chosen.address:'No eligible agent'}</p>{decision.routeReason&&<p className="text-xs">{decision.routeReason}{decision.preferredTarget?' · preferred '+decision.preferredTarget:''}</p>}<p className="text-xs text-muted-foreground">Estimated input: {decision.estimatedInputTokens} tokens. {decision.estimateBasis}.</p><ul className="mt-2 space-y-1 text-xs">{decision.candidates.map(c=><li key={c.address}>{c.address}: {c.eligible?'Eligible · '+Math.round(c.timeLimitMs/1000)+'s limit':c.reasons.join('; ')}</li>)}</ul></div>}
  </Panel>
  <Panel icon={Activity} title="Fleet tasks" meta="Durable task state; reported completion still requires acceptance evidence" actions={<Button size="sm" variant="outline" onClick={()=>act(loadJobs)}>Refresh tasks</Button>} pad="none">
   <ScrollRegion aria-label="Fleet jobs"><table className="w-full min-w-[550px] text-left text-xs"><thead><tr>{['Task','Target','State','Elapsed','Reported tokens'].map(h=><th key={h} className={cell}>{h}</th>)}</tr></thead><tbody>{jobs.map(j=><tr key={j.id}><td className={cell}><button className="text-left underline" onClick={()=>Selected(j.id)}>{j.request?.goal?.slice(0,70)||j.id}</button></td><td className={cell}>{j.target}</td><td className={cell}>{j.state}</td><td className={cell}>{j.result?.executionMs==null?'—':Math.round(j.result.executionMs/1000)+'s'}</td><td className={cell}>{j.result?.usage?.status==='reported'?(j.result.usage.inputTokens??'—')+' in / '+(j.result.usage.outputTokens??'—')+' out':'Unknown'}</td></tr>)}</tbody></table></ScrollRegion>
   {!jobs.length&&<p className="p-3 text-sm text-muted-foreground">No fleet tasks recorded.</p>}
   {chosenJob&&<div className="border-t p-3"><p className="mb-2 text-xs font-medium">{chosenJob.id} · {chosenJob.state}</p><RichMessage text={chosenJob.result?.answer||'No result recorded yet.'}/><ContextSnapshot pack={chosenJob.context}/></div>}
  </Panel>
  </FleetSection>
  <FleetSection active={section} name="Capacity & usage">
  <Panel title="Provider quota" icon={Activity}><p className="max-w-prose text-sm text-muted-foreground">Provider allowance and reset time are unavailable. Nexus records turns and any token counts returned by managed runs. Host and account bucket limits apply to the usage Nexus observes.</p></Panel>
  <CapacityControls policy={config.resources??hostDefault} change={resources=>change({...config,resources})}/>
  <AccountControls accounts={config.accounts??[]} summary={inv.accounts??[]} change={accounts=>change({...config,accounts})} inUse={config.profiles.flatMap(p=>p.accountBucket?[p.accountBucket]:[])} peerCount={inv.peers.length}/>
  </FleetSection>
  <FleetSection active={section} name="Routing policy">
  <PolicyControls rules={config.routingPolicy?.rules??[]} change={rules=>change({...config,routingPolicy:{rules}})} revision={config.revision}/>
  <OutcomesPanel/>
  <ReplayPanel dirty={dirty} onChange={()=>refresh(true)}/>
  </FleetSection>
  <FleetSection active={section} name="Automation"><Automation agents={inv.agents.filter(a=>a.runtime!=='antigravity')}/></FleetSection>
  <FleetSection active={section} name="Workspaces"><WorkspaceRecords/></FleetSection>
  </section>
 </div>;
}


const automationTabs=['Schedules and triggers','Team workflows','Project knowledge','Grouped chat'] as const;
function Automation({agents}:{agents:{address:string}[]}){
 const [tab,Tab]=useState<(typeof automationTabs)[number]>('Schedules and triggers');
 return <div className="space-y-3"><div className="nw-tabs" role="tablist" aria-label="Automation">{automationTabs.map(t=><button key={t} role="tab" aria-selected={tab===t} aria-current={tab===t} onClick={()=>Tab(t)}>{t}</button>)}</div>
  {tab==='Schedules and triggers'&&<TriggerControls agents={agents}/>}{tab==='Team workflows'&&<TeamControls/>}{tab==='Project knowledge'&&<KnowledgeControls/>}{tab==='Grouped chat'&&<ChatBatches/>}</div>;
}
type ChatBatchView={queued:number;blocked:number;batches:{id:string;peer:string;agent:string;from_agent?:string;created:number;count:number;state:string;prior?:string;resume_available:number;reason?:string}[];waiting:{peer:string;agent:string;count:number;oldest:number}[]};
function ChatBatches(){
 const [data,Data]=useState<ChatBatchView|null>(null),[error,ErrorState]=useState('');
 async function refresh(){try{Data(await api('/api/fleet/chat-batches'));ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Chat batches unavailable')}}
 useEffect(()=>{void refresh();const t=setInterval(()=>void refresh(),5000);return()=>clearInterval(t)},[]);
 return <Panel icon={Activity} title="Grouped agent conversations" meta="Targeted owner chat, read-only native sessions" actions={<Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>}>
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 <p className="text-sm">Enable grouped chat on a Claude or Codex profile. Up to six messages share a turn. Continuation mode waits if the preceding session is unavailable; switching mode begins a new activation window.</p>
 {data&&<><p className="text-sm mt-2">Queued: {data.queued} / Oversize blocked: {data.blocked}</p>{data.waiting.map(r=><p className="text-xs" key={r.peer+'/'+r.agent}>{r.peer} to {r.agent}: {r.count} queued since {new Date(r.oldest).toLocaleTimeString()}</p>)}
 <ScrollRegion className="mt-2" aria-label="Chat batches"><table className="w-full text-xs"><thead><tr>{['Peer','Agent','Messages','State','Continuation'].map(h=><th className="border-b p-2 text-left" key={h}>{h}</th>)}</tr></thead><tbody>{data.batches.map(b=><tr key={b.id}><td className="border-b p-2">{b.peer}</td><td className="border-b p-2">{b.agent}</td><td className="border-b p-2">{b.count}</td><td className="border-b p-2">{b.state}{b.reason?' / '+b.reason:''}</td><td className="border-b p-2">{b.prior?'Resumed':'New turn'} / {b.resume_available?'checkpoint available':'No checkpoint'}</td></tr>)}</tbody></table></ScrollRegion></>}
 </Panel>
}


type Capacity={observation:{cpuPercent:number|null;freeRamMiB:number;totalRamMiB:number;gpus:{index:number;freeMiB:number;totalMiB:number;utilization:number}[]};reservations:{id:string;agent:string;ramMiB:number;gpuMiB:number}[];budget:{turns:number;reportedTokens:number;unknownUsage:number;reasons:string[]};profiles:Record<string,string[]>};
function CapacityControls({policy,change}:{policy:HostPolicy;change:(p:HostPolicy)=>void}){
 const [v,V]=useState<Capacity|null>(null),[error,ErrorState]=useState('');
 async function refresh(){try{V(await api('/api/fleet/capacity'));ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Capacity unavailable')}}
 useEffect(()=>{void refresh();const t=setInterval(()=>void refresh(),5000);return()=>clearInterval(t)},[]);
 return <Panel icon={Activity} title="Host capacity and budgets" meta="Managed local agent turns; observations, not OS isolation">
 {error&&<p role="alert" className="text-xs">{error}</p>}
 {v&&<><MetricStrip aria-label="Host capacity metrics">{[['CPU',v.observation.cpuPercent===null?'Unknown':v.observation.cpuPercent+'%'],['Free RAM',v.observation.freeRamMiB+' MiB'],['Active reservations',v.reservations.length],['Hourly turns',v.budget.turns],['Reported tokens',v.budget.reportedTokens],['Unknown usage',v.budget.unknownUsage]].map(([l,n])=><div className="nexus-kpi" key={l}><p className="text-xs text-muted-foreground">{l}</p><p className="nexus-kpi-value">{n}</p></div>)}</MetricStrip>{v.observation.gpus.map(g=><p key={g.index} className="text-xs mt-2">GPU {g.index}: {g.freeMiB} / {g.totalMiB} MiB free; {g.utilization}% utilization</p>)}{Object.entries(v.profiles).filter(([,r])=>r.length).map(([id,r])=><p className="text-xs" key={id}>{id}: {r.join('; ')}</p>)}</>}
 <div className="grid gap-3 md:grid-cols-3 mt-3">{([{k:'maxConcurrent',label:'Concurrent local turns',max:16,min:1},{k:'maxCpuPercent',label:'CPU ceiling (%)',max:100,min:1},{k:'minFreeRamMiB',label:'Minimum free RAM (MiB)',max:1048576,min:0},{k:'maxTurnsPerHour',label:'Hourly turn cap',max:10000,min:1},{k:'maxTokensPerHour',label:'Hourly reported token cap',max:100000000,min:1}] as const).map(({k,label,max,min})=><Field key={k} label={label}><input type="number" className={field} min={min} max={max} value={policy[k]??''} onChange={e=>change({...policy,[k]:e.target.value===''?null:Number(e.target.value)})}/></Field>)}</div>
 <p className="text-xs mt-2">Save these values with profiles. GPU data is sampled when a profile requests GPU memory. Missing GPU data blocks a GPU reservation.</p>
 </Panel>
}
type ReplayScore={strategy:string;matched:number;changed:number;unroutable:number;acceptanceRate:number|null;medianDurationMs:number|null;durationSamples:number;medianTokens:number|null;tokenSamples:number;medianReportedCostUsd:number|null;costSamples:number;ci:Record<string,number>;ciSamples:number;reworkSamples:number;steeredSamples:number;overrides:Record<string,number>}; type Replay={revision:number;evidenceHash:string;minSamples:number;groups:{kind:string;samples:number;baseline:string|null;recommendation:string|null;reason:string;baselineReplay:ReplayScore;alternatives:ReplayScore[]}[];history:{id:string;action:string;state:string;appliedRevision:number}[];limitations:string};
function ReplayPanel({dirty,onChange}:{dirty:boolean;onChange:()=>Promise<void>}){
 const [v,V]=useState<Replay|null>(null),[error,ErrorState]=useState(''),[busy,Busy]=useState(false);
 async function refresh(){try{V(await api('/api/fleet/policy-replay'));ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Replay unavailable')}}
 useEffect(()=>{void refresh()},[]);
 async function control(action:string,kind?:string,strategy?:string){if(!v||dirty||!confirm('Apply this routing policy change?'))return;Busy(true);try{await api('/api/fleet/policy-change',{action,kind,strategy,revision:v.revision,evidenceHash:v.evidenceHash,confirm:true});await onChange();await refresh()}catch(e){ErrorState(e instanceof Error?e.message:'Change failed')}finally{Busy(false)}}
 return <Panel icon={Activity} title="Policy replay and revisions" meta="Historical overlap only; unknown counterfactual outcomes" actions={<Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>}>
 {error&&<p className="text-xs">{error}</p>}
 {v&&<>{!v.groups.length&&<p className="text-sm">No reviewed route snapshots yet.</p>}{v.groups.map(g=><div className="border p-2 mt-2" key={g.kind}><p className="font-medium text-sm">{g.kind}: {g.samples} records / baseline {g.baseline??'Mixed'}</p>{[g.baselineReplay,...g.alternatives].map((a,i)=><div key={i} className="text-xs border-b py-1"><p>{i===0?'Current policy':a.strategy}: {a.matched} matched, {a.changed} unknown alternatives, {a.unroutable} unroutable; acceptance {a.acceptanceRate===null?'Unknown':Math.round(a.acceptanceRate*100)+'%'}</p><p>Median runtime {a.medianDurationMs??'Unknown'} ms ({a.durationSamples}); tokens {a.medianTokens??'Unknown'} ({a.tokenSamples}); reported USD {a.medianReportedCostUsd?.toFixed(4)??'Unknown'} ({a.costSamples})</p><p>CI {a.ciSamples?Object.entries(a.ci).map(([k,n])=>k+': '+n).join(', '):'Unknown'}; rework {a.reworkSamples}; steering {a.steeredSamples}; {Object.entries(a.overrides).map(([k,n])=>k.replaceAll('_',' ')+': '+n).join(', ')}</p></div>)}<p className="text-xs">{g.reason}</p>{g.recommendation&&<Button size="sm" disabled={dirty||busy} onClick={()=>control('promote',g.kind,g.recommendation!)}>Promote {g.recommendation}</Button>}</div>)}<p className="text-xs mt-2">{v.limitations}</p>{v.history.map(h=><p key={h.id} className="text-xs">{h.action} / revision {h.appliedRevision} / {h.state}</p>)}{v.history[0]?.state==='applied'&&<Button size="sm" variant="outline" disabled={dirty||busy||v.revision!==v.history[0].appliedRevision} onClick={()=>control('rollback')}>Restore preceding policy</Button>}</>}
 </Panel>
}
