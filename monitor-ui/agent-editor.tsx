import {useEffect,useState} from 'react';
import {Close,More} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {words} from './data';
import {api,field} from './mail';
import {ChipSet,Field,Labeled,Segmented,Toggle} from './pickers';
import {kinds,roleOptions,type Inventory,type Profile,type ProfileResources,type suggestions} from './fleet-types';
import type {AccountConfig} from './fleet-controls';

type Runtime=Inventory['runtimes'][number];
type Edit=(v:Partial<Profile>)=>void;
type Props={p:Profile;runtime?:Runtime;accounts:AccountConfig[];options:ReturnType<typeof suggestions>;edit:Edit;remove:()=>void;close:()=>void};
const runtimes=['claude','codex','hermes'];
export function AgentEditor({p,runtime,accounts,options,edit,remove,close}:Props){
 const off=p.runtime==='antigravity';
 return <Panel title={p.id||'New agent'} actions={<><Button size="sm" variant="ghost" onClick={()=>{if(!p.id||confirm('Remove '+p.id+' from this computer?'))remove();}}>Remove</Button><Close onClick={close}/></>}><div className="nx-form">
  <div className="nx-grid">
   <Field label="Name"><input className={field} value={p.id} maxLength={40} onChange={e=>edit({id:e.target.value})}/></Field>
   <Field label="Runtime"><select className={field} value={p.runtime} disabled={off} onChange={e=>edit({runtime:e.target.value,executable:null,accountBucket:null,provider:null,adapterOptIn:false,effort:null,chatMode:'off',model:null})}>{[...(off?['antigravity']:[]),...runtimes].map(r=><option key={r} value={r}>{words(r)}{r==='antigravity'?' (suspended)':''}</option>)}</select></Field>
   <Field label="Model"><ModelField runtime={runtime} value={p.model} onChange={model=>edit({model})}/></Field>
   <WorkspacePicker value={p.workspace} onChange={workspace=>edit({workspace})}/>
  </div>
  <Toggle checked={p.enabled&&!off} disabled={off} label="Enabled" onChange={enabled=>edit({enabled})}/>
  <Toggle checked={p.allowFull} label="Full execution" hint="Lets the agent run commands and change files" onChange={allowFull=>edit({allowFull})}/>
  <More title="What it may work on"><div className="nx-form">
   <Labeled label="Kinds of work"><ChipSet label="Kinds of work" value={p.capabilities} options={kinds} onChange={capabilities=>edit({capabilities})}/></Labeled>
   <Labeled label="Skills"><ChipSet label="Skills" value={p.skills??[]} options={options.skillOptions} allowNew="Add skill" onChange={skills=>edit({skills})}/></Labeled>
   <Labeled label="Projects"><ChipSet label="Projects" value={p.projects??[]} options={options.projectOptions} allowNew="Add project" onChange={projects=>edit({projects})}/></Labeled>
   <Labeled label="Team roles"><ChipSet label="Team roles" value={p.roles??[]} options={roleOptions} onChange={roles=>edit({roles})}/></Labeled>
   <Labeled label="Answers to @names"><ChipSet label="Answers to @names" value={p.aliases??[]} options={[]} allowNew="Add name" onChange={aliases=>edit({aliases})}/></Labeled>
  </div></More>
  <More title="How it runs"><HowItRuns p={p} accounts={accounts} edit={edit}/></More>
  <More title="Memory it needs"><Resources r={p.resources} edit={resources=>edit({resources})}/></More>
 </div></Panel>;
}
const amount=(v:string)=>v?Number(v):null;
function HowItRuns({p,accounts,edit}:{p:Profile;accounts:AccountConfig[];edit:Edit}){
 const hermes=p.runtime==='hermes';
 return <div className="nx-form">
  {hermes?<><Field label="Hermes provider"><input className={field} value={p.provider??''} onChange={e=>edit({provider:e.target.value||null})} placeholder="The one already set up"/></Field><Toggle checked={p.adapterOptIn===true} label="Run without a window" hint="Full tasks only; not yet tested live" onChange={adapterOptIn=>edit({adapterOptIn})}/></>
  :<><Labeled label="Effort"><Segmented label="Effort" value={p.effort??''} options={['','low','medium','high','xhigh','max'].map(v=>({value:v,label:v?words(v):'Default'}))} onChange={v=>edit({effort:v||null})}/></Labeled>
   <Labeled label="Your messages"><Segmented label="Your messages" value={p.chatMode??'off'} options={[{value:'off',label:'One by one'},{value:'batch',label:'Grouped',hint:'Several messages in one new, read-only turn'},{value:'resume',label:'Grouped, same session',hint:'Several messages in one read-only turn of the last session'}]} onChange={chatMode=>edit({chatMode})}/></Labeled></>}
  <Labeled label="Folder for Full execution"><Segmented label="Folder for Full execution" value={p.workspaceMode??'exclusive'} options={[{value:'exclusive',label:'The folder itself',hint:'One run at a time'},{value:'worktree',label:'A Git worktree',hint:'A separate copy of a clean repository'}]} onChange={workspaceMode=>edit({workspaceMode})}/></Labeled>
  <div className="nx-grid">
   <Field label="Subscription"><select className={field} value={p.accountBucket??''} onChange={e=>edit({accountBucket:e.target.value||null})}><option value="">Not shared</option>{accounts.filter(a=>a.runtime===p.runtime).map(a=><option key={a.id}>{a.id}</option>)}</select></Field>
   <Field label="Priority, 0 to 100"><input type="number" min={0} max={100} className={field} value={p.priority} onChange={e=>edit({priority:Number(e.target.value)})}/></Field>
   <Field label="Longest prompt, in characters"><input type="number" min={200} max={60000} className={field} value={p.maxPromptChars} onChange={e=>edit({maxPromptChars:Number(e.target.value)})}/></Field>
   <Field label="Tokens per hour"><input type="number" min={1} max={100000000} className={field} value={p.maxReportedTokensPerHour??''} placeholder="No limit" onChange={e=>edit({maxReportedTokensPerHour:amount(e.target.value)})}/></Field>
   <Field label="Program path"><input className={field} value={p.executable??''} onChange={e=>edit({executable:e.target.value||null})} placeholder="Found automatically"/></Field>
  </div>
 </div>;
}
function Resources({r={ramMiB:0,gpuMiB:0,gpuIndex:0,exclusive:[]},edit}:{r?:ProfileResources;edit:(r:ProfileResources)=>void}){
 return <div className="nx-grid">
  <Field label="Memory (MB)"><input type="number" min={0} className={field} value={r.ramMiB} onChange={e=>edit({...r,ramMiB:Number(e.target.value)})}/></Field>
  <Field label="GPU memory (MB)"><input type="number" min={0} className={field} value={r.gpuMiB} onChange={e=>edit({...r,gpuMiB:Number(e.target.value)})}/></Field>
  {r.gpuMiB>0&&<Field label="GPU number"><input type="number" min={0} max={31} className={field} value={r.gpuIndex} onChange={e=>edit({...r,gpuIndex:Number(e.target.value)})}/></Field>}
  <Field label="Things only one agent may use"><input className={field} value={r.exclusive.join(',')} placeholder="Separated by commas" onChange={e=>edit({...r,exclusive:e.target.value.split(',')})}/></Field>
 </div>;
}
/** A registered project folder, or a typed path for anything else. */
function WorkspacePicker({value,onChange}:{value:string|null;onChange:(v:string|null)=>void}){
 const [folders,Folders]=useState<{id:string;folder:string}[]>([]),[typed,Typed]=useState(false);
 useEffect(()=>{api('/api/fleet/knowledge').then(v=>Folders((v.projects??[]).filter((p:{folder?:string})=>p.folder))).catch(()=>{});},[]);
 const known=folders.find(f=>f.folder===value),custom=typed||!!value&&!known;
 return <Labeled label="Folder"><select className={field} aria-label="Folder" value={custom?'__custom':known?.folder??''} onChange={e=>{const own=e.target.value==='__custom';Typed(own);if(!own)onChange(e.target.value||null);}}><option value="">None</option>{folders.map(f=><option key={f.id} value={f.folder}>{f.id}</option>)}<option value="__custom">Another folder…</option></select>{custom&&<input className={field} aria-label="Folder path" value={value??''} onChange={e=>onChange(e.target.value||null)} placeholder="Full path"/>}</Labeled>;
}
function ModelField({runtime,value,onChange}:{runtime?:Runtime;value:string|null;onChange:(v:string|null)=>void}){
 const list=runtime?.modelCatalog,models=typeof list==='object'?list.models.map(m=>m.id):[];
 return models.length?<select className={field} aria-label="Model" value={value??''} onChange={e=>onChange(e.target.value||null)}><option value="">Newest default</option>{[...new Set([...(value?[value]:[]),...models])].map(m=><option key={m}>{m}</option>)}</select>:<input className={field} aria-label="Model" value={value??''} placeholder="Newest default" onChange={e=>onChange(e.target.value||null)}/>;
}
