import {useEffect,useState} from 'react';
import {Bot,Network,Activity} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
import {WorkspaceRecords} from './workspaces';
import {AccountControls,PolicyControls,OutcomesPanel,type AccountConfig,type RoutingRule,type AccountSummary} from './fleet-controls';

const runtimes=['claude','codex','antigravity','hermes'];
const kinds=['chat','research','plan','implement','test','review','other'];
type Profile={id:string;runtime:string;model:string|null;effort:string|null;workspace:string|null;workspaceMode?:'exclusive'|'worktree';accountBucket?:string|null;executable:string|null;enabled:boolean;allowFull:boolean;capabilities:string[];priority:number;maxPromptChars:number;maxDurationMs:number;maxTurnsPerHour:number;maxReportedTokensPerHour?:number|null};
type Config={schema:1;revision:number;defaultAgent:string|null;autoRoute:boolean;profiles:Profile[];accounts?:AccountConfig[];routingPolicy?:{rules:RoutingRule[]}};
type Agent={address:string;id:string;peer:string;runtime:string;model:string|null;enabled:boolean;available:boolean;busy:boolean;adapter:string;recentTurns:number;maxTurnsPerHour:number;allowFull?:boolean};
type Inventory={self:string;agents:Agent[];peers:{peer:string;status:string}[];runtimes:{runtime:string;available:boolean;adapter:string}[];config:Config;accounts?:AccountSummary[]};
type Decision={chosen:{address:string;timeLimitMs:number}|null;candidates:{address:string;eligible:boolean;reasons:string[];timeLimitMs:number}[];estimatedInputTokens:number;estimateBasis:string;policyDecision?:{revision:number;strategy:string;matchedScopes:{project:string|null;kind:string|null}[]}};
type Job={id:string;state:string;target:string;direction:string;createdAt:number;request?:{goal:string;kind:string};result?:{answer:string;runtime?:string;model?:string;executionMs?:number;usage?:{status:string;inputTokens:number|null;outputTokens:number|null}}};
const blank=():Profile=>({id:'',runtime:'claude',model:null,effort:null,workspace:null,executable:null,enabled:false,allowFull:false,capabilities:[...kinds],priority:50,maxPromptChars:12000,maxDurationMs:300000,maxTurnsPerHour:12});
const status=(a:Agent)=>!a.enabled?'Disabled':!a.available?'CLI not found':a.adapter!=='supported'?'Not verified':a.busy?'Busy':a.recentTurns>=a.maxTurnsPerHour?'Turn limit':'Available';
const cell='border-b px-3 py-2 align-top';
const Field=({label,children}:{label:string;children:React.ReactNode})=><label className="space-y-1 text-xs font-medium"><span className="block">{label}</span>{children}</label>;

export function FleetView(){
 const [inv,Inv]=useState<Inventory|null>(null),[config,ConfigState]=useState<Config|null>(null),[jobs,Jobs]=useState<Job[]>([]);
 const [error,ErrorState]=useState(''),[busy,Busy]=useState(false),[dirty,Dirty]=useState(false);
 const [goal,Goal]=useState(''),[project,Project]=useState(''),[acceptance,Acceptance]=useState(''),[kind,Kind]=useState('research'),[target,Target]=useState(''),[deadline,Deadline]=useState(''),[full,Full]=useState(false),[known,Known]=useState(false),[strategy,Strategy]=useState('priority'),[decision,DecisionState]=useState<Decision|null>(null),[key,Key]=useState(''),[selected,Selected]=useState('');
 const fail=(e:unknown)=>ErrorState(e instanceof Error?e.message:'Request failed');
 async function refresh(remote=true,reset=false){const result:Inventory=await api('/api/fleet'+(remote?'':'?local=1'));Inv(result);if(reset||!dirty)ConfigState(result.config);}
 async function loadJobs(){const r=await api('/api/fleet/jobs');Jobs(r.jobs??[]);}
 useEffect(()=>{let stop=false;api('/api/fleet?local=1').then((r:Inventory)=>{if(!stop){Inv(r);ConfigState(r.config);}}).catch(fail);loadJobs().catch(fail);const t=setInterval(()=>loadJobs().catch(()=>{}),5000);return()=>{stop=true;clearInterval(t)};},[]);
 async function act(fn:()=>Promise<unknown>){Busy(true);ErrorState('');try{await fn();}catch(e){fail(e)}finally{Busy(false)}}
 function change(next:Config){ConfigState(next);Dirty(true)}
 function edit(index:number,changeValue:Partial<Profile>){if(!config)return;const profiles=config.profiles.map((p,i)=>i===index?{...p,...changeValue}:p);const defaultAgent=profiles.some(p=>p.enabled&&p.id===config.defaultAgent)?config.defaultAgent:null;change({...config,profiles,defaultAgent});}
 function task(){return {goal:goal.trim(),acceptance:acceptance.trim(),kind,project:project.trim()||undefined,strategy,target:target||undefined,deadline:deadline?new Date(deadline).toISOString():null,full,requireKnownQuota:known};}
 function invalidate(){DecisionState(null);Key('');}
 if(!inv||!config)return <p role="status" className="text-sm">{error||'Loading fleet...'}</p>;
 const chosenJob=jobs.find(j=>j.id===selected);
 return <div className="space-y-4">
  {error&&<p role="alert" className="border p-3 text-sm text-destructive">{error}</p>}
  <Panel icon={Network} title="Agent fleet" meta="Owner-paired computers and configured agent profiles" actions={<Button size="sm" variant="outline" disabled={busy} onClick={()=>act(()=>refresh())}>Refresh fleet</Button>} pad="none">
   <div className="grid gap-2 border-b p-3 sm:grid-cols-2 lg:grid-cols-4">{inv.runtimes.map(r=><div key={r.runtime} className="border p-3"><p className="font-medium text-sm capitalize">{r.runtime}</p><p className="text-xs text-muted-foreground">{r.available?'CLI detected':'CLI not found'} / {r.adapter==='supported'?'Adapter available':'Not verified'}</p></div>)}</div>
   <div className="overflow-auto"><table className="w-full min-w-[640px] text-left text-xs"><thead className="text-muted-foreground"><tr>{['Agent','Runtime','Model','State','Turns / hour','Provider quota'].map(h=><th className={cell} key={h}>{h}</th>)}</tr></thead><tbody>{inv.agents.map(a=><tr key={a.address}><td className={cell}>{a.address}</td><td className={cell}>{a.runtime}</td><td className={cell}>{a.model||'Runtime default'}</td><td className={cell}>{status(a)}</td><td className={cell}>{a.recentTurns} / {a.maxTurnsPerHour}</td><td className={cell}>Unknown</td></tr>)}</tbody></table></div>
   {!inv.agents.length&&<p className="p-3 text-sm text-muted-foreground">No agent profiles configured. Add a local profile below.</p>}
   {inv.peers.length>0&&<p className="p-3 text-xs text-muted-foreground">{inv.peers.map(p=>p.peer+': '+p.status).join(' · ')}</p>}
  </Panel>
  <Panel icon={Bot} title="Configure this computer" meta={inv.self+' · policy revision '+config.revision} actions={<><Button size="sm" variant="outline" disabled={busy||config.profiles.length>=24} onClick={()=>change({...config,profiles:[...config.profiles,blank()]})}>Add agent</Button><Button size="sm" disabled={!dirty||busy} onClick={()=>act(async()=>{const saved=await api('/api/fleet/config',{...config,routingPolicy:{rules:(config.routingPolicy?.rules??[]).map(r=>({...r,allowedPeers:r.allowedPeers===null?null:r.allowedPeers.map(v=>v.trim()).filter(Boolean)}))}});ConfigState(saved);Dirty(false);invalidate();await refresh(false,true);})}>Save profiles</Button></>}>
   <div className="grid gap-3 sm:grid-cols-2"><Field label="Default reply agent"><select className={field} value={config.defaultAgent??''} onChange={e=>change({...config,defaultAgent:e.target.value||null})}><option value="">Legacy / automatic</option>{config.profiles.filter(p=>p.enabled&&p.id).map(p=><option key={p.id}>{p.id}</option>)}</select></Field><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={config.autoRoute} onChange={e=>change({...config,autoRoute:e.target.checked})}/>Auto-route owner chat when no default is selected</label></div>
   {config.profiles.map((p,i)=><div key={i} className="mt-3 space-y-3 border p-3">
    <div className="flex items-center justify-between gap-3"><p className="text-sm font-semibold">{p.id||'New agent'}</p><Button size="sm" variant="outline" onClick={()=>{const profiles=config.profiles.filter((_,n)=>n!==i);change({...config,profiles,defaultAgent:profiles.some(a=>a.id===config.defaultAgent)?config.defaultAgent:null});}}>Remove</Button></div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
     <Field label="Agent ID"><input className={field} value={p.id} maxLength={40} onChange={e=>edit(i,{id:e.target.value})}/></Field>
     <Field label="Runtime"><select className={field} value={p.runtime} onChange={e=>edit(i,{runtime:e.target.value,executable:null,accountBucket:null})}>{runtimes.map(r=><option key={r}>{r}</option>)}</select></Field>
     <Field label="Model"><input className={field} value={p.model??''} placeholder="Runtime default" onChange={e=>edit(i,{model:e.target.value||null})}/></Field>
     <Field label="Effort"><select className={field} value={p.effort??''} onChange={e=>edit(i,{effort:e.target.value||null})}>{['','low','medium','high','xhigh','max'].map(v=><option key={v} value={v}>{v||'Runtime default'}</option>)}</select></Field>
     <Field label="Workspace"><input className={field} value={p.workspace??''} onChange={e=>edit(i,{workspace:e.target.value||null})} placeholder="Absolute local path"/></Field>
     <Field label="Full execution workspace mode"><select className={field} value={p.workspaceMode??'exclusive'} onChange={e=>edit(i,{workspaceMode:e.target.value as 'exclusive'|'worktree'})}><option value="exclusive">Exclusive configured directory</option><option value="worktree">Isolated Git worktree (clean repository)</option></select></Field>
     <Field label="Shared account bucket"><select className={field} value={p.accountBucket??''} onChange={e=>edit(i,{accountBucket:e.target.value||null})}><option value="">Unassigned</option>{(config.accounts??[]).filter(a=>a.runtime===p.runtime).map(a=><option key={a.id}>{a.id}</option>)}</select></Field>
     <Field label="CLI path override"><input className={field} value={p.executable??''} onChange={e=>edit(i,{executable:e.target.value||null})} placeholder="Automatic discovery"/></Field>
     <Field label="Routing priority"><input type="number" min={0} max={100} className={field} value={p.priority} onChange={e=>edit(i,{priority:Number(e.target.value)})}/></Field>
     <Field label="Prompt limit (characters)"><input type="number" min={200} max={60000} className={field} value={p.maxPromptChars} onChange={e=>edit(i,{maxPromptChars:Number(e.target.value)})}/></Field>
     <Field label="Maximum turn (seconds)"><input type="number" min={1} max={900} className={field} value={p.maxDurationMs/1000} onChange={e=>edit(i,{maxDurationMs:Number(e.target.value)*1000})}/></Field>
     <Field label="Reported token limit per hour"><input type="number" min={1} max={100000000} className={field} value={p.maxReportedTokensPerHour??''} placeholder="No local token cap" onChange={e=>edit(i,{maxReportedTokensPerHour:e.target.value?Number(e.target.value):null})}/></Field>
     <Field label="Turns per hour"><input type="number" min={1} max={100} className={field} value={p.maxTurnsPerHour} onChange={e=>edit(i,{maxTurnsPerHour:Number(e.target.value)})}/></Field>
    </div>
    <div className="flex flex-wrap gap-3 text-xs">{kinds.map(k=><label className="flex items-center gap-1" key={k}><input type="checkbox" checked={p.capabilities.includes(k)} onChange={e=>edit(i,{capabilities:e.target.checked?[...p.capabilities,k]:p.capabilities.filter(v=>v!==k)})}/>{k}</label>)}</div>
    <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={p.enabled} onChange={e=>edit(i,{enabled:e.target.checked})}/>Enabled</label><label className="flex items-center gap-2"><input type="checkbox" checked={p.allowFull} onChange={e=>edit(i,{allowFull:e.target.checked})}/>Allow Full execution (owner only)</label></div>
   </div>)}
  </Panel>
  <Panel icon={Activity} title="Route a task" meta="Preview excludes unavailable, busy, out-of-budget and unauthorized agents">
   <div className="grid gap-3 sm:grid-cols-2">
    <Field label="Goal"><textarea rows={3} className={field} value={goal} maxLength={16000} onChange={e=>{Goal(e.target.value);invalidate()}}/></Field>
    <Field label="Acceptance criteria"><textarea rows={3} className={field} value={acceptance} maxLength={4000} onChange={e=>{Acceptance(e.target.value);invalidate()}}/></Field>
    <Field label="Task kind"><select className={field} value={kind} onChange={e=>{Kind(e.target.value);invalidate()}}>{kinds.map(k=><option key={k}>{k}</option>)}</select></Field>
    <Field label="Routing strategy"><select className={field} value={strategy} onChange={e=>{Strategy(e.target.value);invalidate()}}><option value="priority">Profile priority</option><option value="fastest">Observed fastest</option><option value="lowest_tokens">Observed lowest tokens</option></select></Field>
    <Field label="Project scope (optional)"><input className={field} value={project} onChange={e=>{Project(e.target.value);invalidate()}} placeholder="Project policy label"/></Field>
    <Field label="Target"><select className={field} value={target} onChange={e=>{Target(e.target.value);invalidate()}}><option value="">Automatic</option>{inv.agents.map(a=><option key={a.address}>{a.address}</option>)}</select></Field>
    <Field label="Deadline (local time)"><input type="datetime-local" className={field} value={deadline} onChange={e=>{Deadline(e.target.value);invalidate()}}/></Field>
    <div className="flex flex-col justify-end gap-2 text-sm"><label><input type="checkbox" checked={full} onChange={e=>{Full(e.target.checked);invalidate()}}/> Request Full execution</label><label><input type="checkbox" checked={known} onChange={e=>{Known(e.target.checked);invalidate()}}/> Require reported provider quota</label></div>
   </div>
   <div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!goal.trim()||!acceptance.trim()} onClick={()=>act(async()=>{const r=await api('/api/fleet/preview',task());DecisionState(r.decision);if(!key)Key(crypto.randomUUID());})}>Preview route</Button>
    <Button disabled={busy||!decision?.chosen||!key} onClick={()=>{if(!confirm('Dispatch this task using the selected agent and configured permissions?'))return;void act(async()=>{const result=await api('/api/fleet/dispatch',{...task(),target:decision?.chosen?.address,expectedPolicyRevision:decision?.policyDecision?.revision,idempotencyKey:key,confirm:true});Selected(result.id);await loadJobs();})}}>Dispatch task</Button></div>
   {decision&&<div className="mt-3 border p-3 text-sm">{decision.policyDecision&&<p className="text-xs">Policy revision {decision.policyDecision.revision} · {decision.policyDecision.strategy} · {decision.policyDecision.matchedScopes.length} matching rules</p>}<p className="font-medium">{decision.chosen?'Selected: '+decision.chosen.address:'No eligible agent'}</p><p className="text-xs text-muted-foreground">Estimated input: {decision.estimatedInputTokens} tokens. {decision.estimateBasis}.</p><ul className="mt-2 space-y-1 text-xs">{decision.candidates.map(c=><li key={c.address}>{c.address}: {c.eligible?'Eligible · '+Math.round(c.timeLimitMs/1000)+'s limit':c.reasons.join('; ')}</li>)}</ul></div>}
  </Panel>
  <Panel icon={Activity} title="Fleet tasks" meta="Durable task state; reported completion still requires acceptance evidence" actions={<Button size="sm" variant="outline" onClick={()=>act(loadJobs)}>Refresh tasks</Button>} pad="none">
   <div className="overflow-auto"><table className="w-full min-w-[550px] text-left text-xs"><thead><tr>{['Task','Target','State','Elapsed','Reported tokens'].map(h=><th key={h} className={cell}>{h}</th>)}</tr></thead><tbody>{jobs.map(j=><tr key={j.id}><td className={cell}><button className="text-left underline" onClick={()=>Selected(j.id)}>{j.request?.goal?.slice(0,70)||j.id}</button></td><td className={cell}>{j.target}</td><td className={cell}>{j.state}</td><td className={cell}>{j.result?.executionMs==null?'—':Math.round(j.result.executionMs/1000)+'s'}</td><td className={cell}>{j.result?.usage?.status==='reported'?(j.result.usage.inputTokens??'—')+' in / '+(j.result.usage.outputTokens??'—')+' out':'Unknown'}</td></tr>)}</tbody></table></div>
   {!jobs.length&&<p className="p-3 text-sm text-muted-foreground">No fleet tasks recorded.</p>}
   {chosenJob&&<div className="border-t p-3"><p className="text-xs font-medium">{chosenJob.id} · {chosenJob.state}</p><p className="mt-2 whitespace-pre-wrap break-words text-sm">{chosenJob.result?.answer||'No result recorded yet.'}</p></div>}
  </Panel>
  <AccountControls accounts={config.accounts??[]} summary={inv.accounts??[]} change={accounts=>change({...config,accounts})} inUse={config.profiles.flatMap(p=>p.accountBucket?[p.accountBucket]:[])} peerCount={inv.peers.length}/>
  <PolicyControls rules={config.routingPolicy?.rules??[]} change={rules=>change({...config,routingPolicy:{rules}})} revision={config.revision}/>
  <OutcomesPanel/>
  <WorkspaceRecords/>
 </div>;
}
