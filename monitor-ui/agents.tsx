import {useState} from 'react';
import {Plus} from 'lucide-react';
import {More,PageActions,ScrollRegion} from './layout';
import {Button} from './upstream/button';
import {State} from './widgets';
import {many,words,type Run,type Runtime} from './data';
import {api,field,useLastAnswers,usePoll} from './mail';
import {Field,Toggle} from './pickers';
import {AgentEditor} from './agent-editor';
import {TriggerControls} from './fleet-triggers';
import {KnowledgeControls} from './fleet-knowledge';
import {ToolsView} from './views';
import {AccountControls,OutcomesPanel,PolicyControls} from './fleet-controls';
import {CapacityControls,ReplayPanel,hostDefault} from './limits';
import {WorkspaceRecords} from './workspaces';
import {kinds,suggestions,type Agent,type Config,type Inventory,type Job,type Profile} from './fleet-types';

const blank=():Profile=>({id:'',runtime:'claude',model:null,effort:null,workspace:null,executable:null,enabled:true,allowFull:false,capabilities:[...kinds],priority:50,maxPromptChars:12000});
const trimmed=(v?:string[]|null)=>v?.map(x=>x.trim()).filter(Boolean);
/** Lists are typed with commas, so empty parts go before saving. */
const clean=(c:Config):Config=>({...c,
 profiles:c.profiles.map(p=>({...p,aliases:trimmed(p.aliases),skills:trimmed(p.skills),projects:trimmed(p.projects),roles:p.roles??[],resources:p.resources&&{...p.resources,exclusive:trimmed(p.resources.exclusive)??[]}})),
 routingPolicy:{rules:(c.routingPolicy?.rules??[]).map(r=>({...r,allowedPeers:trimmed(r.allowedPeers)??null,allowedModels:trimmed(r.allowedModels)??null,preferredTarget:r.preferredTarget?.trim()||null}))}});
/** The agents of all computers, and this computer's own settings with unsaved changes. */
function useFleet(){
 const [inv,Inv]=useState<Inventory|null>(null),[draft,Draft]=useState<Config|null>(null),[error,ErrorText]=useState(''),[unread,Unread]=useState(''),[busy,Busy]=useState(false),[asked,Asked]=useState(0);
 // The monitor answers at once with what it knows and asks the other computers behind it.
 usePoll('/api/fleet',30000,(r:Inventory)=>{Inv(r);Unread('');},e=>Unread((e as Error).message),asked);
 const act=async(fn:()=>Promise<unknown>)=>{Busy(true);ErrorText('');try{await fn();}catch(e){ErrorText((e as Error).message);}finally{Busy(false);}};
 const refresh=async()=>{Inv(await api('/api/fleet?refresh'));Asked(n=>n+1);};
 const config=draft??inv?.config??null;
 return {inv,config,dirty:!!draft,busy,error:error||(inv?'':unread),change:Draft,refresh:()=>act(refresh),reload:refresh,discard:()=>Draft(null),
  save:()=>act(async()=>{await api('/api/fleet/config',clean(config!));await refresh();Draft(null);})};
}
type Fleet=ReturnType<typeof useFleet>;
export function AgentsView({tab,runs,runtime}:{tab:string;runs:Run[];runtime:Runtime|null}){
 const fleet=useFleet(),{inv,config,dirty}=fleet;
 if(tab==='tools')return <ToolsView runs={runs} runtime={runtime}/>;
 if(tab==='knowledge')return <KnowledgeControls/>;
 if(!inv||!config)return <p role="status" className="nx-empty">{fleet.error||'Loading agents…'}</p>;
 if(tab==='automation')return <TriggerControls agents={inv.agents.filter(a=>a.runtime!=='antigravity')}/>;
 return <>
  {dirty&&<PageActions><Button size="sm" variant="ghost" disabled={fleet.busy} onClick={fleet.discard}>Discard</Button><Button size="sm" disabled={fleet.busy} onClick={()=>void fleet.save()}>{fleet.busy?'Saving…':'Save changes'}</Button></PageActions>}
  {fleet.error&&<p role="alert" className="nx-notice nx-notice-bad">{fleet.error}</p>}
  {tab==='rules'?<Rules fleet={fleet} inv={inv} config={config}/>:<AgentList fleet={fleet} inv={inv} config={config}/>}
 </>;
}
const state=(a:Agent)=>!a.enabled?'disabled':!a.available?'not installed':a.adapter!=='supported'?'not verified':a.busy?'busy':a.maxTurnsPerHour!=null&&a.recentTurns>=a.maxTurnsPerHour?'turn limit reached':'ready';
type ListProps={fleet:Fleet;inv:Inventory;config:Config};
function AgentRow({a,p,selected,open}:{a?:Agent;p?:Profile;selected:boolean;open?:()=>void}){
 const id=p?.id||a?.id||'New agent',value=a?state(a):'not saved';
 return <tr aria-selected={selected}><td>{open?<button className="nx-open" onClick={open}>{id}</button>:id}</td><td>{words(p?.runtime??a?.runtime??'')}{(p?.model??a?.model)&&<span className="nw-muted"> {p?.model??a?.model}</span>}</td><td><State value={value}/></td><td className="num">{a?a.recentTurns+(a.maxTurnsPerHour!=null?' of '+a.maxTurnsPerHour:''):'—'}</td></tr>;
}
function AgentList({fleet,inv,config}:ListProps){
 const [index,Index]=useState(-1),[jobs,Jobs]=useState<Job[]>([]);
 useLastAnswers({'/api/fleet/jobs':r=>Jobs(r.jobs??[])});
 const {change}=fleet,profile=config.profiles[index],groups=[...new Set(inv.agents.map(a=>a.peer))].filter(p=>p!==inv.self);
 const mine=(id:string)=>inv.agents.find(a=>a.peer===inv.self&&a.id===id);
 // The agent that answers by default must stay one that exists and is on.
 const put=(profiles:Profile[])=>change({...config,profiles,defaultAgent:profiles.some(p=>p.enabled&&p.id===config.defaultAgent)?config.defaultAgent:null});
 const add=()=>{put([...config.profiles,blank()]);Index(config.profiles.length);};
 const absent=inv.peers.filter(p=>!groups.includes(p.peer)&&p.peer!==inv.self),missing=inv.runtimes.filter(r=>!r.available).map(r=>words(r.runtime));
 return <>
  {!fleet.dirty&&<PageActions><Button size="sm" variant="outline" disabled={inv.checking||fleet.busy} onClick={()=>void fleet.refresh()}>{inv.checking?'Checking…':'Check now'}</Button><Button size="sm" disabled={config.profiles.length>=24} onClick={add}><Plus/>Add agent</Button></PageActions>}
  <div className={profile?'nx-split nx-split-detail':'min-w-0'}>
   <section className="nexus-panel" aria-label="Agents"><ScrollRegion primary aria-label="Agent list"><table className="w-full"><thead><tr><th>Agent</th><th>Runtime</th><th>State</th><th className="num">Turns this hour</th></tr></thead>
    <tbody><tr className="nx-group-row"><th colSpan={4} scope="colgroup">{inv.self}, this computer</th></tr>{config.profiles.map((p,i)=><AgentRow key={i} p={p} a={mine(p.id)} selected={i===index} open={()=>Index(i)}/>)}{!config.profiles.length&&<tr><td colSpan={4} className="nw-muted">No agents here yet. Add one to let Nexus start Claude or Codex for you.</td></tr>}</tbody>
    {groups.map(peer=><tbody key={peer}><tr className="nx-group-row"><th colSpan={4} scope="colgroup">{peer}</th></tr>{inv.agents.filter(a=>a.peer===peer).map(a=><AgentRow key={a.address} a={a} selected={false}/>)}</tbody>)}
   </table></ScrollRegion>
   {(absent.length>0||missing.length>0)&&<p className="nx-foot">{[...absent.map(p=>p.peer+': '+words(p.status).toLowerCase()),missing.length&&missing.join(' and ')+' not installed here'].filter(Boolean).join(' · ')}</p>}
   </section>
   {profile&&<AgentEditor p={profile} runtime={inv.runtimes.find(r=>r.runtime===profile.runtime)} accounts={config.accounts??[]} options={suggestions(config.profiles,jobs)} close={()=>Index(-1)}
    edit={v=>put(config.profiles.map((p,i)=>i===index?{...p,...v}:p))} remove={()=>{put(config.profiles.filter((_,i)=>i!==index));Index(-1);}}/>}
  </div>
  <More title="Who answers messages" note={config.defaultAgent??(config.autoRoute?'Best match':'Automatic')}><div className="nx-grid">
   <Field label="Default agent"><select className={field} value={config.defaultAgent??''} onChange={e=>change({...config,defaultAgent:e.target.value||null})}><option value="">Automatic</option>{config.profiles.filter(p=>p.enabled&&p.id&&p.runtime!=='antigravity').map(p=><option key={p.id}>{p.id}</option>)}</select></Field>
   <Toggle checked={config.autoRoute} label="Pick the best agent for each message" hint="When no default agent is set" onChange={autoRoute=>change({...config,autoRoute})}/>
  </div></More>
 </>;
}
function Rules({fleet,inv,config}:ListProps){
 const set=(v:Partial<Config>)=>fleet.change({...config,...v}),rules=config.routingPolicy?.rules??[],accounts=config.accounts??[];
 return <div className="nx-group">
  <More title="Limits for this computer" note="CPU, memory, turns and tokens" lazy><CapacityControls policy={config.resources??hostDefault} change={resources=>set({resources})}/></More>
  <More title="Which agent gets a task" note={rules.length?many(rules.length,'rule'):'No rules'}><PolicyControls rules={rules} change={r=>set({routingPolicy:{rules:r}})}/></More>
  <More title="Shared subscriptions" note={accounts.length?many(accounts.length,'account'):'None'}><AccountControls accounts={accounts} summary={inv.accounts??[]} change={a=>set({accounts:a})} inUse={config.profiles.flatMap(p=>p.accountBucket?[p.accountBucket]:[])}/></More>
  <More title="How agents have done" note="Time, tokens and accepted results" lazy><OutcomesPanel/></More>
  <More title="Compare routing choices" note="Replays finished tasks" lazy><ReplayPanel dirty={fleet.dirty} onChange={fleet.reload}/></More>
  <More title="Folders in use" note="Full execution on this computer" lazy><WorkspaceRecords/></More>
 </div>;
}
