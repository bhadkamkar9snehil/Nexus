import {State as StateLabel} from './widgets';
import {Close,More,PageActions} from './layout';
import {useEffect,useState} from 'react';
import {Plus} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {words} from './data';
import {api,field} from './mail';
import {Field,Labeled,Segmented,Toggle} from './pickers';
type Project={id:string;revision:number;contextChars:number;sharePeers:string[];folder?:string|null;folderExists?:boolean|null};
type RecordRow={id:string;kind:string;state:string;title:string;body:string;source:string;author:string;created:number;superseded?:number};
const noProject=():Project=>({id:'',revision:0,contextChars:4000,sharePeers:[]});
const noRecord={kind:'decision',state:'proposal',title:'',body:'',source:'',task:'',supersedes:''};
/** What agents may read about a project: search first, settings and new records on request. */
export function KnowledgeControls(){
 const [projects,Projects]=useState<Project[]|null>(null),[id,Id]=useState(''),[query,Query]=useState(''),[history,History]=useState(false),[rows,Rows]=useState<RecordRow[]|null>(null),[form,Form]=useState<''|'record'|'project'|'new'>(''),[error,ErrorText]=useState(''),[busy,Busy]=useState(false),[exported,Exported]=useState('');
 const act=async(fn:()=>Promise<void>)=>{Busy(true);ErrorText('');try{await fn();}catch(e){ErrorText((e as Error).message);}finally{Busy(false);}};
 const search=async(project=id)=>Rows((await api('/api/fleet/knowledge/search',{project,query,history,limit:100})).records??[]);
 const open=(project:string)=>{Id(project);Rows(null);Exported('');Form('');void act(()=>search(project));};
 const load=async()=>{const list:Project[]=(await api('/api/fleet/knowledge')).projects??[];Projects(list);return list;};
 useEffect(()=>{void act(async()=>{const list=await load();if(list[0])open(list[0].id);});},[]);
 useEffect(()=>{if(!id)return;const timer=setTimeout(()=>void act(search),250);return()=>clearTimeout(timer);},[query,history]);
 const project=projects?.find(p=>p.id===id);
 const copyOut=(recordId?:string)=>act(async()=>{const v=await api('/api/fleet/knowledge/export',{project:id,recordId});Exported(v.agent_gbrain_payload?JSON.stringify(v.agent_gbrain_payload,null,2):v.markdown??'');});
 return <>
  <PageActions><Button size="sm" variant={id?'ghost':'default'} onClick={()=>Form('new')}>New project</Button>{id&&<Button size="sm" onClick={()=>Form('record')}><Plus/>Add record</Button>}</PageActions>
  {error&&<p role="alert" className="nx-notice nx-notice-bad">{error}</p>}
  {(form==='new'||form==='project'&&project)&&<ProjectForm key={form+id} start={form==='new'?noProject():project!} close={()=>Form('')} saved={async p=>{await load();open(p.id);}}/>}
  {form==='record'&&<RecordForm project={id} close={()=>Form('')} saved={async()=>{Form('');await search();}}/>}
  {projects&&!projects.length&&!form&&<p className="nx-empty">No projects yet. A project holds the decisions and facts its agents may read.</p>}
  {id&&<section className="nexus-panel" aria-label="Records">
   <div className="nx-toolbar"><select className="nx-input" aria-label="Project" value={id} onChange={e=>open(e.target.value)}>{projects?.map(p=><option key={p.id}>{p.id}</option>)}</select><input type="search" className="nx-input flex-1" aria-label="Search records" placeholder="Search records" value={query} onChange={e=>Query(e.target.value)}/><label><input type="checkbox" checked={history} onChange={e=>History(e.target.checked)}/>Replaced ones too</label><Button size="sm" variant="ghost" onClick={()=>Form('project')}>Project settings</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void copyOut()}>Export</Button></div>
   {exported&&<div className="nx-entry"><div className="nw-between"><strong>Export</strong><Close onClick={()=>Exported('')}/></div><textarea className={field} rows={8} aria-label="Export" readOnly value={exported}/></div>}
   {rows?.map(r=><article key={r.id} className="nx-entry"><div className="nw-between"><strong>{r.title}</strong><StateLabel value={r.superseded?'superseded':r.state} label={r.superseded?'Replaced':undefined}/></div><p className="nw-wrap">{r.body}</p><More title={words(r.kind)} note={new Date(r.created).toLocaleDateString()}><p>Source: {r.source}. Written by {r.author}.</p><p className="break-all">{r.id}</p><div><Button size="sm" variant="outline" onClick={()=>void copyOut(r.id)}>Export record</Button></div></More></article>)}
   {!rows?.length&&<p className="nx-empty">{!rows?'Loading records…':query?'No matching records.':'No records yet.'}</p>}
  </section>}
 </>;
}
function useSend(){
 const [error,ErrorText]=useState(''),[busy,Busy]=useState(false);
 return {error,busy,send:async(fn:()=>Promise<void>)=>{Busy(true);ErrorText('');try{await fn();}catch(e){ErrorText((e as Error).message);Busy(false);return;}Busy(false);}};
}
function ProjectForm({start,close,saved}:{start:Project;close:()=>void;saved:(p:Project)=>Promise<void>}){
 const [p,P]=useState(start),{error,busy,send}=useSend(),known=p.revision>0;
 return <Panel title={known?p.id+' settings':'New project'} actions={<Button size="sm" variant="ghost" onClick={close}>Cancel</Button>}><div className="nx-form">
  <div className="nx-grid">{!known&&<Field label="Name"><input className={field} value={p.id} onChange={e=>P({...p,id:e.target.value})}/></Field>}
   <Field label="Folder on this computer"><input className={field} value={p.folder??''} onChange={e=>P({...p,folder:e.target.value})} placeholder="Full path"/></Field>
   <Field label="Computers that may read it"><input className={field} value={p.sharePeers.join(',')} placeholder="Only this one" onChange={e=>P({...p,sharePeers:e.target.value.split(',')})}/></Field>
   <Field label="Most text to give an agent"><input className={field} type="number" min={500} max={10000} value={p.contextChars} onChange={e=>P({...p,contextChars:Number(e.target.value)})}/></Field></div>
  {start.folder&&start.folderExists===false&&<p className="text-destructive">This folder was not found on this computer.</p>}
  {error&&<p role="alert" className="text-destructive">{error}</p>}
  <div><Button size="sm" disabled={busy||!p.id.trim()} onClick={()=>void send(async()=>saved(await api('/api/fleet/knowledge/config',{...p,sharePeers:p.sharePeers.map(x=>x.trim()).filter(Boolean)})))}>Save project</Button></div>
 </div></Panel>;
}
function RecordForm({project,close,saved}:{project:string;close:()=>void;saved:()=>Promise<void>}){
 const [r,R]=useState(noRecord),{error,busy,send}=useSend(),edit=(v:Partial<typeof noRecord>)=>R(old=>({...old,...v}));
 const save=()=>{if(r.state==='verified'&&!confirm('Record this as checked by you?'))return;void send(async()=>{await api('/api/fleet/knowledge/'+(r.state==='verified'?'verify':'append'),{project,kind:r.kind,state:r.state,title:r.title,body:r.body,source:r.source,author:'operator',task:r.task.trim()||undefined,supersedes:r.supersedes||undefined});await saved();});};
 return <Panel title={'New record in '+project} actions={<Button size="sm" variant="ghost" onClick={close}>Cancel</Button>}><div className="nx-form">
  <Field label="Title"><input className={field} value={r.title} onChange={e=>edit({title:e.target.value})}/></Field>
  <Field label="What agents should know"><textarea className={field} rows={4} value={r.body} onChange={e=>edit({body:e.target.value})}/></Field>
  <div className="nx-grid"><Field label="Where it comes from"><input className={field} value={r.source} onChange={e=>edit({source:e.target.value})} placeholder="Issue, commit or document"/></Field>
   <Field label="Kind"><select className={field} value={r.kind} onChange={e=>edit({kind:e.target.value})}>{['fact','constraint','decision','blocker','assumption','lesson','evidence'].map(k=><option key={k} value={k}>{words(k)}</option>)}</select></Field>
   <Field label="How sure"><select className={field} value={r.state} onChange={e=>edit({state:e.target.value})}><option value="proposal">Proposal</option><option value="uncertain">Uncertain</option><option value="verified">Checked by me</option></select></Field></div>
  <More title="Options"><div className="nx-grid"><Field label="Only for task"><input className={field} value={r.task} onChange={e=>edit({task:e.target.value})} placeholder="Task ID, or the whole project"/></Field><Field label="Replaces record"><input className={field} value={r.supersedes} onChange={e=>edit({supersedes:e.target.value})} placeholder="Record ID"/></Field></div></More>
  {error&&<p role="alert" className="text-destructive">{error}</p>}
  <div><Button size="sm" disabled={busy||!r.title.trim()||!r.body.trim()||!r.source.trim()} onClick={save}>Add record</Button></div>
 </div></Panel>;
}
type TeamSlot={id:string;role:string;dependsOn:string[]};
type TeamTask={goal:string;acceptance:string;full:boolean;resources:string[];review:boolean};
const empty=():TeamTask=>({goal:'',acceptance:'',full:false,resources:[],review:false});
/** The agent team form, inside New workflow. */
export function TeamControls({done}:{done:(id:string)=>void}){
 const [catalog,Catalog]=useState<{templates:Record<string,TeamSlot[]>;roles:Record<string,{skills:string[];description:string}>}|null>(null),[name,Name]=useState('delivery'),[title,Title]=useState(''),[project,ProjectState]=useState(''),[tasks,Tasks]=useState<Record<string,TeamTask>>({}),[minutes,Minutes]=useState(60),[key,Key]=useState(''),[deadline,Deadline]=useState(''),[preview,Preview]=useState<string[]>([]),[error,ErrorState]=useState(''),[busy,Busy]=useState(false);
 async function act(fn:()=>Promise<void>){Busy(true);ErrorState('');try{await fn()}catch(e){ErrorState(e instanceof Error?e.message:'Request failed')}finally{Busy(false)}}
 useEffect(()=>{void act(async()=>Catalog(await api('/api/fleet/teams')))},[]);
 function invalidate(){Key('');Preview([])}
 const slots=catalog?.templates[name]??[];
 function edit(id:string,change:Partial<TeamTask>){Tasks({...tasks,[id]:{...(tasks[id]??empty()),...change}});invalidate()}
 function request(d:string,k:string){return {template:name,title,project:project.trim()||undefined,deadline:d,idempotencyKey:k,tasks:Object.fromEntries(slots.map(s=>[s.id,{...(tasks[s.id]??empty()),resources:(tasks[s.id]?.resources??[]).map(v=>v.trim()).filter(Boolean)}])),confirm:true}}
 const ready=!!title&&!!slots.length&&slots.every(s=>tasks[s.id]?.goal&&tasks[s.id]?.acceptance);
 const check=()=>act(async()=>{const k=crypto.randomUUID(),d=new Date(Date.now()+minutes*60000).toISOString();const v=await api('/api/fleet/team/preview',request(d,k));Deadline(d);Key(k);Preview(v.spec.order)});
 const start=()=>act(async()=>done((await api('/api/fleet/team/submit',request(deadline,key))).id));
 return <>
  <Labeled label="Team"><Segmented label="Team" value={name} options={Object.keys(catalog?.templates??{}).map(v=>({value:v,label:words(v)}))} onChange={v=>{Name(v);Tasks({});invalidate()}}/></Labeled>
  <div className="nx-grid"><Field label="Name"><input className={field} value={title} onChange={e=>{Title(e.target.value);invalidate()}}/></Field><Field label="Project"><input className={field} value={project} placeholder="Optional" onChange={e=>{ProjectState(e.target.value);invalidate()}}/></Field><Field label="Time limit in minutes"><input className={field} type="number" min={1} max={10080} value={minutes} onChange={e=>{Minutes(Number(e.target.value));invalidate()}}/></Field></div>
  {slots.map(s=>{const t=tasks[s.id]??empty();return <div key={s.id} className="nx-entry nx-form"><div><strong>{words(s.role)}</strong><p className="nw-muted">{catalog?.roles[s.role]?.description}{s.dependsOn.length>0&&'. Starts after '+s.dependsOn.join(', ')}</p></div><Field label="What should be done"><textarea className={field} rows={2} value={t.goal} onChange={e=>edit(s.id,{goal:e.target.value})}/></Field><Field label="How to know it is done"><textarea className={field} rows={2} value={t.acceptance} onChange={e=>edit(s.id,{acceptance:e.target.value})}/></Field><Toggle checked={t.full} label="Full execution" hint="Lets the agent run commands and change files" onChange={full=>edit(s.id,{full})}/>{t.full&&<Field label="Reserves"><input className={field} value={t.resources.join(',')} onChange={e=>edit(s.id,{resources:e.target.value.split(',')})} placeholder="repo:project"/></Field>}</div>})}
  {error&&<p role="alert" className="text-destructive">{error}</p>}
  {preview.length>0&&<div className="nx-result" role="status"><p><strong>{preview.map(words).join(', then ')}</strong></p></div>}
  <div>{key?<Button disabled={busy} onClick={()=>void start()}>Start team</Button>:<Button disabled={busy||!ready} onClick={()=>void check()}>Continue</Button>}</div>
 </>;
}
