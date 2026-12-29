import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {Bot,ChevronRight,KeyRound,Laptop,MessagesSquare,Monitor,TriangleAlert,UserPlus,type LucideIcon} from 'lucide-react';
import {usePoll,type Summary} from './mail';
import {many,toolName,words,type Run,type Runtime} from './data';
import {computerOf,daysLeft,deviceIcon,failed,isNode,sendFile,stateOf,traceOf,useNetwork,type Network,type Node,type Trace as Bars} from './network';
import {Inspector} from './inspector';
import {Panel} from './upstream/viz';
import {Trace} from './trace';

const minute=60000,known:Record<string,string>={'claude-code':'Claude Code','codex-mcp-client':'Codex','claude-ai':'Claude Desktop','shared-harness-cli':'Command line',hermes:'Hermes','hermes-agent':'Hermes','t3-code':'T3 Code'};
export const clientName=(client='')=>known[client]??words(client.replaceAll('-',' ').trim()||'Unknown client');
const moment=(at:number,now:number)=>now-at<minute?'Just now':now-at<60*minute?Math.floor((now-at)/minute)+' min ago':new Date(at).toLocaleString(undefined,{...(new Date(at).toDateString()===new Date(now).toDateString()?{}:{day:'numeric',month:'short'}),hour:'2-digit',minute:'2-digit'});
const callsOf=(who:string)=>'#/calls/calls/'+encodeURIComponent(who);
const recent=(r:Run,now:number)=>r.status==='running'||now-r.started-(r.ms??0)<20000;

/** The time, renewed often while calls pass, and otherwise often enough for "2 min ago". */
export function useNow(runs:Run[]){
 const [now,Now]=useState(Date.now),moving=runs.some(r=>recent(r,now));
 useEffect(()=>{Now(Date.now());const timer=setInterval(()=>Now(Date.now()),moving?5000:30000);return()=>clearInterval(timer);},[moving]);
 return now;
}

// ---- The agents on this computer, and the computers. The bars are the recorded calls of the last hour. ----------------------
const AGENTS=5,DEVICES=8;
type Agent={name:string;query:string;rows:Run[];busy:boolean};
function agentsOf(runs:Run[],runtime:Runtime|null,now:number):Agent[]{
 const found=new Map<string,Run[]>();
 for(const r of runs)if(!computerOf(r)&&r.client!=='shared-harness-cli'){const name=clientName(r.client),rows=found.get(name);if(rows)rows.push(r);else found.set(name,[r]);}
 const used=[...found].map(([name,rows])=>({name,query:rows[0].client??'',rows,busy:rows.some(r=>recent(r,now))})).sort((a,b)=>Math.max(...b.rows.map(r=>r.started))-Math.max(...a.rows.map(r=>r.started)));
 const idle=(runtime?.agents??[]).filter(a=>a.registered&&!found.has(a.name)).map(a=>({name:a.name,query:'',rows:[],busy:false}));
 return [...used,...idle].slice(0,AGENTS);
}
const Line=({icon:Icon,title,text,trace,state}:{icon:LucideIcon;title:string;text:string;trace?:Bars;state:'on'|'warn'|'off'})=><>
 <Icon/><span className="home-row-text"><strong>{title}</strong><small>{text}</small></span>{!!trace?.count&&<Trace trace={trace} step={3} height={22}/>}<i className="home-lamp" data-state={state}/></>;
const callText=(n:number)=>n?many(n,'call')+' in the last hour':'Quiet';
function Agents({agents,now}:{agents:Agent[];now:number}){
 return <Panel title="Agents" pad="none"><ul className="home-rows">{agents.map(a=>{const trace=traceOf(a.rows,now);return <li key={a.name}><a className="home-row" href={a.query?callsOf(a.query):'#/calls'}><Line icon={Bot} title={a.name} text={a.busy?'Working':callText(trace.count)} trace={trace} state={a.rows.length?'on':'off'}/></a></li>;})}
  {!agents.length&&<li><a className="home-row" href="#/settings/apps"><Bot/><span className="home-row-text"><strong>Connect an app</strong></span><ChevronRight/></a></li>}</ul></Panel>;
}
const warned=(n:Node,bad:number)=>{const days=n.device?daysLeft(n.device):null;return bad>0||days!=null&&days<14;};
function Computers({nodes,runs,now,selected,select,name,trouble}:{nodes:Node[];runs:Run[];now:number;selected:string;select:(id:string)=>void;name:string;trouble:number}){
 const [over,Over]=useState(''),[sent,Sent]=useState(''),shown=nodes.slice(0,nodes.length>DEVICES?DEVICES-1:DEVICES);
 const all=traceOf(runs.filter(r=>r.source!=='peer'),now);
 const drop=(n:Node,files:FileList)=>{const list=[...files];Over('');if(!list.length)return;Sent('Sending to '+n.id);void (async()=>{for(const f of list)await sendFile(n.id,f);})().then(()=>Sent(many(list.length,'file')+' sent to '+n.id)).catch(e=>Sent((e as Error).message));};
 return <Panel title="Computers" pad="none" actions={sent?<span role="status" className="home-note">{sent}</span>:undefined}><ul className="home-rows">
  <li><a className="home-row" href="#/settings/health"><Line icon={Laptop} title={name} text={trouble?'Needs attention':callText(all.count)} trace={all} state={trouble?'warn':'on'}/></a></li>
  {shown.map(n=>{const trace=traceOf(runs.filter(r=>isNode(n,computerOf(r))),now),takes=!!n.device?.takes_files;return <li key={n.id}><button type="button" className="home-row" data-over={over===n.id||undefined} aria-pressed={selected===n.id} onClick={()=>select(selected===n.id?'':n.id)}
    onDragOver={e=>{if(takes){e.preventDefault();if(over!==n.id)Over(n.id);}}} onDragLeave={()=>Over('')} onDrop={e=>{if(takes){e.preventDefault();drop(n,e.dataTransfer.files);}}}>
    <Line icon={deviceIcon(n.os,n.id)} title={n.id} text={n.online?callText(trace.count):stateOf(n)} trace={n.online?trace:undefined} state={!n.online?'off':warned(n,trace.failed)?'warn':'on'}/></button></li>;})}
  {nodes.length>DEVICES&&<li><a className="home-row" href="#/devices"><Monitor/><span className="home-row-text"><strong>{nodes.length-shown.length} more</strong></span><ChevronRight/></a></li>}
  {!nodes.length&&<li><a className="home-row" href="#/devices"><Monitor/><span className="home-row-text"><strong>Pair a computer</strong></span><ChevronRight/></a></li>}
 </ul></Panel>;
}

// ---- What needs the owner, and what happened ---------------------------------------------------------------------------------
type Row={id:string;href:string;icon:LucideIcon;title:string;text:string;at?:number;side?:ReactNode;alert?:boolean};
function Rows({rows,now}:{rows:Row[];now:number}){
 return <ul className="home-rows">{rows.map(r=><li key={r.id}><a className="home-row" href={r.href}><r.icon className={r.alert?'text-warning':undefined}/><span className="home-row-text"><strong>{r.title}</strong><small>{r.text}</small></span><span className="home-row-side">{r.side}{r.at&&<time>{moment(r.at,now)}</time>}</span><ChevronRight/></a></li>)}</ul>;
}
function waiting(threads:Summary[],runtime:Runtime|null,newer:string|null,network:Network,joining:string[]):Row[]{
 return [
  ...threads.filter(t=>t.unread).map((t):Row=>({id:'mail '+t.peer,href:'#/messages/'+encodeURIComponent(t.peer),icon:MessagesSquare,title:many(t.unread,'new message')+' from '+t.peer,text:t.latest.preview,at:t.latest.at})),
  ...joining.map((name):Row=>({id:'join '+name,href:'#/devices/access',icon:UserPlus,title:name+' wants to join',text:'Approve it in Access',alert:true})),
  ...network.nodes.flatMap(({device:d}):Row[]=>{const days=d?.mine?daysLeft(d):null;return days!=null&&days>-30&&days<14?[{id:'key '+d!.name,href:'#/devices/access',icon:KeyRound,title:days>0?d!.name+' signs out of Tailscale in '+many(days,'day'):d!.name+' is signed out of Tailscale',text:'Sign in there again',alert:true}]:[];}),
  ...(runtime?.checks??[]).filter(c=>c.state==='attention'||c.state==='error').map((c):Row=>({id:c.id,href:'#/settings/health',icon:TriangleAlert,title:c.name+' needs attention',text:c.summary,alert:true})),
  ...(newer?[{id:'update',href:'#/settings/updates',icon:Laptop,title:'Nexus '+newer+' is available',text:'Install it in Settings'}]:[]),
 ];
}
/** Calls by the same agent, without a pause of ten minutes, are one piece of work. */
type Stretch={who:string;href:string;remote:boolean;runs:Run[];from:number;to:number};
export function stretches(runs:Run[]):Stretch[]{
 const open=new Map<string,Stretch>(),all:Stretch[]=[];
 for(const r of [...runs].sort((a,b)=>b.started-a.started)){
  if(r.source==='peer')continue; // deliveries between computers; the messages themselves are listed
  const computer=computerOf(r),who=computer??clientName(r.client),last=open.get(who);
  if(last&&last.from-r.started<10*minute){last.runs.push(r);last.from=r.started;continue;}
  const next={who,href:callsOf(r.client??''),remote:!!computer,runs:[r],from:r.started,to:r.started};
  open.set(who,next);all.push(next);
 }
 return all;
}
function stretchRow(s:Stretch):Row{
 const counts=new Map<string,number>();for(const r of s.runs)counts.set(r.tool,(counts.get(r.tool)??0)+1);
 const tools=[...counts].sort((a,b)=>b[1]-a[1]).map(([t])=>toolName(t)),bad=s.runs.filter(failed).length;
 return {id:s.who+s.to,href:s.href,icon:s.remote?Monitor:Bot,title:s.who,text:tools.slice(0,3).join(', ')+(tools.length>3?' and '+(tools.length-3)+' more':''),at:s.to,
  side:<span>{many(s.runs.length,'call')}{bad>0&&<b className="text-destructive"> · {bad} failed</b>}</span>};
}
export function HomeView({runs,runtime,newer,loading,chosen}:{runs:Run[];runtime:Runtime|null;newer:string|null;loading:boolean;chosen:string}){
 const network=useNetwork(),now=useNow(runs),[threads,Threads]=useState<Summary[]>([]),[joining,Joining]=useState<string[]>([]),[selected,Select]=useState(chosen);
 usePoll('/api/mail?summary',5000,x=>Threads(x.threads??[]));
 // Tailscale's own service is asked rarely: a device that waits to join is no hurry.
 usePoll('/api/tailscale/admin',600000,x=>Joining((x.devices??[]).filter((d:{waiting:boolean})=>d.waiting).map((d:{name:string})=>d.name)));
 useEffect(()=>{if(chosen)Select(chosen);},[chosen]);
 const agents=agentsOf(runs,runtime,now),needed=waiting(threads,runtime,newer,network,joining),node=network.nodes.find(n=>n.id===selected);
 const trouble=runtime?.checks.filter(c=>c.state==='attention'||c.state==='error').length??0;
 const lately=useMemo(()=>[...stretches(runs).map(stretchRow),
  ...threads.filter(t=>!t.unread&&t.latest).map((t):Row=>({id:'read '+t.peer,href:'#/messages/'+encodeURIComponent(t.peer),icon:MessagesSquare,title:t.latest.box==='out'?'You wrote to '+t.peer:'Message from '+t.peer,text:t.latest.preview,at:t.latest.at}))]
  .sort((a,b)=>(b.at??0)-(a.at??0)).slice(0,8),[runs,threads]);
 return <div className="dv-page" data-open={!!node||undefined}><div className="dv-main">
  <div className="home-columns">
   <div>
    {needed.length>0&&<Panel title="Needs you" pad="none"><Rows rows={needed} now={now}/></Panel>}
    <Agents agents={agents} now={now}/>
   </div>
   <div>
    <Computers nodes={network.nodes} runs={runs} now={now} selected={selected} select={Select} name={network.net?.this_device.name??network.info?.self.name??'This computer'} trouble={trouble}/>
    <Panel title="Lately" pad="none" actions={<a className="home-all" href="#/calls">All calls</a>}>{lately.length?<Rows rows={lately} now={now}/>:<p className="nx-empty">{loading?'Loading…':'No calls yet'}</p>}</Panel>
   </div>
  </div></div>
  {node&&<Inspector key={node.id} node={node} network={network} runs={runs} now={now} close={()=>Select('')}/>}
 </div>;
}
