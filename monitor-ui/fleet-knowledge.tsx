import {ScrollRegion} from './layout';
import {useEffect,useState} from 'react';
import {Activity,Network} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
import {Labeled,Segmented,Toggle} from './pickers';
export type Project={id:string;revision:number;contextChars:number;sharePeers:string[];folder?:string|null;folderExists?:boolean|null};
type RecordRow={id:string;kind:string;state:string;title:string;body:string;source:string;author:string;created:number;superseded?:number};
const F=({label,children}:{label:string;children:React.ReactNode})=><label className="block space-y-1 text-xs font-medium"><span>{label}</span>{children}</label>;
export function KnowledgeControls(){
 const [projects,Projects]=useState<Project[]>([]),[id,Id]=useState(''),[draft,Draft]=useState<Project>({id:'',revision:0,contextChars:4000,sharePeers:[]}),[query,Query]=useState(''),[history,History]=useState(false),[rows,Rows]=useState<RecordRow[]>([]),[kind,Kind]=useState('decision'),[state,State]=useState('proposal'),[title,Title]=useState(''),[body,Body]=useState(''),[source,Source]=useState(''),[supersedes,Supersedes]=useState(''),[taskId,TaskId]=useState(''),[error,ErrorState]=useState(''),[busy,Busy]=useState(false),[exported,Exported]=useState('');
 async function act(fn:()=>Promise<void>){Busy(true);ErrorState('');try{await fn()}catch(e){ErrorState(e instanceof Error?e.message:'Request failed')}finally{Busy(false)}}
 async function refresh(){const v=await api('/api/fleet/knowledge');Projects(v.projects??[])}
 useEffect(()=>{void act(refresh)},[]);
 function select(p:Project){Id(p.id);Draft({...p});Rows([]);Exported('');Supersedes('');TaskId('')}
 async function search(){if(!id)return;const v=await api('/api/fleet/knowledge/search',{project:id,query,history,limit:100});Rows(v.records??[])}
 async function save(){const v=await api('/api/fleet/knowledge/config',{...draft,sharePeers:draft.sharePeers.map(x=>x.trim()).filter(Boolean)});select(v);await refresh()}
 async function append(){if(state==='verified'&&!confirm('Record this as operator-verified evidence?'))return;await api('/api/fleet/knowledge/'+(state==='verified'?'verify':'append'),{project:id,kind,state,title,body,source,author:'operator',task:taskId.trim()||undefined,supersedes:supersedes||undefined});Title('');Body('');Source('');Supersedes('');TaskId('');await search()}
 return <Panel icon={Activity} title="Project knowledge" meta="SQLite decision journal and bounded context packs" actions={<Button size="sm" variant="outline" onClick={()=>{Id('');Draft({id:'',revision:0,contextChars:4000,sharePeers:[]});Rows([]);Exported('')}}>New project</Button>}>
 <p className="text-sm">Only assigned project members can receive this context. List remote peer names explicitly to permit cross-device context transfer. Keep credentials and unrelated personal data out of records.</p>
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 <div className="grid gap-3 md:grid-cols-2 mt-3">
 <F label="Existing project"><select className={field} value={id} onChange={e=>{const p=projects.find(x=>x.id===e.target.value);if(p)select(p)}}><option value="">Select project</option>{projects.map(p=><option key={p.id}>{p.id}</option>)}</select></F>
 <F label="Project ID"><input className={field} disabled={draft.revision>0} value={draft.id} onChange={e=>Draft({...draft,id:e.target.value})}/></F>
 <div className="md:col-span-2"><F label="Project folder on this device"><input className={field} value={draft.folder??''} onChange={e=>Draft({...draft,folder:e.target.value})} placeholder="C:\Users\you\Documents\project"/></F>{draft.folder&&draft.revision>0&&<p className="mt-1 text-xs text-muted-foreground">{draft.folderExists?'Folder found. Agent profiles can use it as their workspace.':'Folder not found on this device.'}</p>}</div>
 <F label="Context character budget"><input className={field} type="number" min={500} max={10000} value={draft.contextChars} onChange={e=>Draft({...draft,contextChars:Number(e.target.value)})}/></F>
 <F label="Authorized remote peers (comma separated)"><input className={field} value={draft.sharePeers.join(',')} onChange={e=>Draft({...draft,sharePeers:e.target.value.split(',')})}/></F>
 </div>
 <Button size="sm" disabled={busy||!draft.id} onClick={()=>act(save)}>Save project policy</Button>
 {id&&<>
 <div className="border-t mt-3 pt-3 grid gap-3 md:grid-cols-2">
 <F label="Record kind"><select className={field} value={kind} onChange={e=>Kind(e.target.value)}>{['fact','constraint','decision','blocker','assumption','lesson','evidence'].map(k=><option key={k}>{k}</option>)}</select></F>
 <F label="Evidence state"><select className={field} value={state} onChange={e=>State(e.target.value)}>{['proposal','uncertain','verified'].map(k=><option key={k}>{k}</option>)}</select></F>
 <F label="Title"><input className={field} value={title} onChange={e=>Title(e.target.value)}/></F>
 <F label="Source reference"><input className={field} value={source} onChange={e=>Source(e.target.value)} placeholder="Issue, commit, or evidence reference"/></F>
 <F label="Record"><textarea className={field} rows={4} value={body} onChange={e=>Body(e.target.value)}/></F>
 <F label="Task ID (optional; blank is project-wide)"><input className={field} value={taskId} onChange={e=>TaskId(e.target.value)} placeholder="Exact fleet job ID"/></F><F label="Supersedes record ID (optional)"><input className={field} value={supersedes} onChange={e=>Supersedes(e.target.value)}/></F>
 </div><Button size="sm" disabled={busy||!title.trim()||!body.trim()||!source.trim()} onClick={()=>act(append)}>Append record</Button>
 <div className="border-t mt-3 pt-3 flex gap-2 flex-wrap items-center"><input className={field+' flex-1'} value={query} onChange={e=>Query(e.target.value)} placeholder="Search this project"/><label className="text-sm"><input type="checkbox" checked={history} onChange={e=>History(e.target.checked)}/> Include superseded</label><Button size="sm" variant="outline" onClick={()=>act(search)}>Search</Button><Button size="sm" variant="outline" onClick={()=>act(async()=>{const v=await api('/api/fleet/knowledge/export',{project:id});Exported(v.markdown??'')})}>Markdown export</Button></div>
 <ScrollRegion aria-label="Knowledge records">{rows.map(r=><div className="border p-2 mt-2 text-xs" key={r.id}><p className="font-medium">{r.title}</p><p>{r.kind} / {r.state}{r.superseded?' / superseded':''}</p><p className="whitespace-pre-wrap mt-1">{r.body}</p><p className="mt-1 break-all">Source: {r.source} / {r.author} / {new Date(r.created).toLocaleString()}</p><p className="break-all">ID: {r.id}</p><Button size="sm" variant="outline" onClick={()=>act(async()=>{const v=await api('/api/fleet/knowledge/export',{project:id,recordId:r.id});Exported(v.agent_gbrain_payload?JSON.stringify(v.agent_gbrain_payload,null,2):v.markdown)})}>Export record</Button></div>)}</ScrollRegion>
 {!rows.length&&<p className="text-xs text-muted-foreground mt-2">No records in the current search.</p>}
 {exported&&<textarea className={field+' mt-2'} rows={8} readOnly value={exported}/>}
 </>}
 </Panel>
}
type TeamSlot={id:string;role:string;dependsOn:string[]};
type TeamTask={goal:string;acceptance:string;full:boolean;resources:string[];review:boolean};
const empty=():TeamTask=>({goal:'',acceptance:'',full:false,resources:[],review:false});
export function TeamControls(){
 const [catalog,Catalog]=useState<{templates:Record<string,TeamSlot[]>;roles:Record<string,{skills:string[];description:string}>}|null>(null),[name,Name]=useState('delivery'),[title,Title]=useState(''),[project,ProjectState]=useState(''),[tasks,Tasks]=useState<Record<string,TeamTask>>({}),[minutes,Minutes]=useState(60),[key,Key]=useState(''),[deadline,Deadline]=useState(''),[preview,Preview]=useState<string[]>([]),[result,Result]=useState(''),[error,ErrorState]=useState(''),[busy,Busy]=useState(false);
 async function act(fn:()=>Promise<void>){Busy(true);ErrorState('');try{await fn()}catch(e){ErrorState(e instanceof Error?e.message:'Request failed')}finally{Busy(false)}}
 useEffect(()=>{void act(async()=>Catalog(await api('/api/fleet/teams')))},[]);
 function invalidate(){Key('');Preview([]);Result('')}
 const slots=catalog?.templates[name]??[];
 function edit(id:string,change:Partial<TeamTask>){Tasks({...tasks,[id]:{...(tasks[id]??empty()),...change}});invalidate()}
 function request(d:string,k:string){return {template:name,title,project:project.trim()||undefined,deadline:d,idempotencyKey:k,tasks:Object.fromEntries(slots.map(s=>[s.id,{...(tasks[s.id]??empty()),resources:(tasks[s.id]?.resources??[]).map(v=>v.trim()).filter(Boolean)}])),confirm:true}}
 return <Panel icon={Network} title="Agent team templates" meta="Capability-based assignment; any configured runtime">
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 <div className="grid gap-3 md:grid-cols-3"><Labeled label="Template"><Segmented label="Template" value={name} options={Object.keys(catalog?.templates??{}).map(v=>({value:v,label:v}))} onChange={v=>{Name(v);Tasks({});invalidate()}}/></Labeled><F label="Team task title"><input className={field} value={title} onChange={e=>{Title(e.target.value);invalidate()}}/></F><F label="Project"><input className={field} value={project} onChange={e=>{ProjectState(e.target.value);invalidate()}}/></F><F label="Deadline (minutes)"><input className={field} type="number" min={1} max={10080} value={minutes} onChange={e=>{Minutes(Number(e.target.value));invalidate()}}/></F></div>
 {slots.map(s=>{const t=tasks[s.id]??empty();return <div key={s.id} className="border mt-2 p-3 space-y-2"><p className="font-medium text-sm">{s.id} / {s.role}</p><p className="text-xs">{catalog?.roles[s.role]?.description} / Required skills: {catalog?.roles[s.role]?.skills.join(', ')} / Depends on: {s.dependsOn.join(', ')||'None'}</p><F label="Goal"><textarea className={field} rows={2} value={t.goal} onChange={e=>edit(s.id,{goal:e.target.value})}/></F><F label="Acceptance criteria"><textarea className={field} rows={2} value={t.acceptance} onChange={e=>edit(s.id,{acceptance:e.target.value})}/></F><Toggle checked={t.full} label="Full execution" onChange={full=>edit(s.id,{full})}/>{t.full&&<F label="Resource reservations"><input className={field} value={t.resources.join(',')} onChange={e=>edit(s.id,{resources:e.target.value.split(',')})} placeholder="repo:project"/></F>}</div>})}
 <div className="flex gap-2 mt-3"><Button variant="outline" size="sm" disabled={busy||!title||!slots.length||slots.some(s=>!tasks[s.id]?.goal||!tasks[s.id]?.acceptance)} onClick={()=>act(async()=>{const k=crypto.randomUUID(),d=new Date(Date.now()+minutes*60000).toISOString();const v=await api('/api/fleet/team/preview',request(d,k));Deadline(d);Key(k);Preview(v.spec.order)})}>Preview team</Button><Button size="sm" disabled={busy||!key} onClick={()=>act(async()=>{const v=await api('/api/fleet/team/submit',request(deadline,key));Result(v.id);Key('')})}>Start team workflow</Button></div>
 {preview.length>0&&<p className="text-xs mt-2">Execution order: {preview.join(' → ')}</p>}{result&&<p className="text-sm mt-2 break-all">Workflow: {result}. Open Workflows to monitor execution.</p>}
 </Panel>
}
