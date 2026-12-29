import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {Bot,ChevronRight,KeyRound,Laptop,MessagesSquare,Monitor,TriangleAlert,UserPlus,type LucideIcon} from 'lucide-react';
import {usePoll,type Summary} from './mail';
import {many,toolName,words,type Run,type Runtime} from './data';
import {computerOf,daysLeft,deviceIcon,failed,isNode,sendFile,stateOf,traceOf,useNetwork,type Network,type Node} from './network';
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

// ---- The map: agents on this computer, this computer, and the other devices. The wires carry the recorded calls. -------------
const AGENTS=5,DEVICES=8,HEIGHT=440,left=105,self=370;
/** Two columns of four; with few devices one column is enough. */
const place=(i:number,count:number):[number,number]=>count<=4?[800,HEIGHT/2+(i-(count-1)/2)*104]:i<4?[668,64+i*104]:[888,HEIGHT/2+(i-4-(count-5)/2)*104];
const row=(i:number,count:number)=>HEIGHT/2+(i-(count-1)/2)*80;
type Agent={name:string;query:string;rows:Run[];busy:boolean;connected:boolean};
function agentsOf(runs:Run[],runtime:Runtime|null,now:number):Agent[]{
 const found=new Map<string,Run[]>();
 for(const r of runs)if(!computerOf(r)&&r.client!=='shared-harness-cli'){const name=clientName(r.client),rows=found.get(name);if(rows)rows.push(r);else found.set(name,[r]);}
 const used=[...found].map(([name,rows])=>({name,query:rows[0].client??'',rows,busy:rows.some(r=>recent(r,now)),connected:true})).sort((a,b)=>Math.max(...b.rows.map(r=>r.started))-Math.max(...a.rows.map(r=>r.started)));
 const idle=(runtime?.agents??[]).filter(a=>a.registered&&!found.has(a.name)).map(a=>({name:a.name,query:'',rows:[],busy:false,connected:true}));
 return [...used,...idle].slice(0,AGENTS);
}
/** A wire with square, rounded bends, in the map's own units. It stretches with the map, so nothing is measured. */
function wire(x1:number,y1:number,bend:number,x2:number,y2:number){
 if(Math.abs(y2-y1)<2)return `M${x1} ${y1}H${x2}`;
 const r=Math.min(12,Math.abs(y2-y1)/2),q=y2>y1?1:-1;
 return `M${x1} ${y1}H${bend-r}Q${bend} ${y1} ${bend} ${y1+q*r}V${y2-q*r}Q${bend} ${y2} ${bend+r} ${y2}H${x2}`;
}
const at=(x:number,y:number)=>({left:x/10+'%',top:y});
const warned=(n:Node,bad:number)=>{const days=n.device?daysLeft(n.device):null;return bad>0||days!=null&&days<14;};
function Map_({nodes,agents,runs,now,selected,select,name,trouble}:{nodes:Node[];agents:Agent[];runs:Run[];now:number;selected:string;select:(id:string)=>void;name:string;trouble:number}){
 const [over,Over]=useState(''),[sent,Sent]=useState(''),shown=nodes.slice(0,nodes.length>DEVICES?DEVICES-1:DEVICES),count=Math.min(nodes.length,DEVICES);
 const traces=useMemo(()=>new Map(shown.map(n=>{const mine=runs.filter(r=>isNode(n,computerOf(r)));return [n.id,{trace:traceOf(mine,now),busy:mine.some(r=>recent(r,now))}];})),[nodes,runs,now]);
 const all=useMemo(()=>traceOf(runs.filter(r=>r.source!=='peer'),now),[runs,now]);
 const drop=(n:Node,files:FileList)=>{const list=[...files];Over('');if(!list.length)return;Sent('Sending to '+n.id);void (async()=>{for(const f of list)await sendFile(n.id,f);})().then(()=>Sent(many(list.length,'file')+' sent to '+n.id)).catch(e=>Sent((e as Error).message));};
 return <div className="bench-scroll"><section className="bench" aria-label="Agents and computers">
  <svg viewBox={`0 0 1000 ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
   {agents.map((a,i)=>{const d=wire(left,row(i,agents.length),232,self,HEIGHT/2);return <g key={a.name}><path d={d}/>{a.busy&&<path d={d} className="live"/>}</g>;})}
   {shown.map((n,i)=>{const [x,y]=place(i,count),d=i>=4&&count>4?wire(self,HEIGHT/2,518,560,HEIGHT-12).replace(/H560$/,'')+wire(518,HEIGHT-12,778,x,y).replace(/^M[\d.]+ [\d.]+/,''):wire(self,HEIGHT/2,518,x,y);return <g key={n.id}><path d={d} data-off={!n.online||undefined}/>{n.online&&traces.get(n.id)!.busy&&<path d={d} className="live"/>}</g>;})}
  </svg>
  {agents.map((a,i)=><a key={a.name} className="bench-node bench-agent" style={at(left,row(i,agents.length))} href={a.query?callsOf(a.query):'#/calls'} title={many(a.rows.length,'call')}><Bot/><b>{a.name}</b><i className="bench-lamp" data-off={!a.rows.length||undefined}/><i className="bench-port r"/></a>)}
  {!agents.length&&<a className="bench-node bench-agent" style={at(left,HEIGHT/2)} href="#/settings/apps"><Bot/><b>Connect an app</b><i className="bench-port r"/></a>}
  <a className="bench-node bench-self" style={at(self,HEIGHT/2)} href="#/settings/health"><span><Laptop/><b>{name}</b><i className="bench-lamp" data-warn={trouble>0||undefined}/></span><span className="bench-screen"><small>{all.count?many(all.count,'call'):'Quiet'}</small><Trace trace={all} step={6} height={64}/></span><i className="bench-port l"/><i className="bench-port r"/></a>
  {shown.map((n,i)=>{const [x,y]=place(i,count),{trace}=traces.get(n.id)!,Icon=deviceIcon(n.os,n.id),takes=!!n.device?.takes_files;return <button key={n.id} type="button" className="bench-node" style={at(x,y)} data-off={!n.online||undefined} data-over={over===n.id||undefined} aria-pressed={selected===n.id} onClick={()=>select(selected===n.id?'':n.id)}
    onDragOver={e=>{if(takes){e.preventDefault();if(over!==n.id)Over(n.id);}}} onDragLeave={()=>Over('')} onDrop={e=>{if(takes){e.preventDefault();drop(n,e.dataTransfer.files);}}}>
    <span><Icon/><b>{n.id}</b><i className="bench-lamp" data-off={!n.online||undefined} data-warn={n.online&&warned(n,trace.failed)||undefined}/></span><span className="bench-screen"><small>{!n.online?stateOf(n):trace.count?many(trace.count,'call'):'Quiet'}</small>{n.online&&<Trace trace={trace} step={2.6} height={22}/>}</span><i className="bench-port l"/></button>;})}
  {nodes.length>DEVICES&&(()=>{const [x,y]=place(DEVICES-1,DEVICES);return <a className="bench-node bench-agent" style={at(x,y)} href="#/devices"><Monitor/><b>{nodes.length-shown.length} more</b></a>;})()}
  {!nodes.length&&<a className="bench-node bench-agent" style={at(800,HEIGHT/2)} href="#/devices"><Monitor/><b>Pair a computer</b><i className="bench-port l"/></a>}
  {sent&&<p role="status" className="bench-note">{sent}</p>}
 </section></div>;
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
  <Map_ nodes={network.nodes} agents={agents} runs={runs} now={now} selected={selected} select={Select} name={network.net?.this_device.name??network.info?.self.name??'This computer'} trouble={trouble}/>
  <div className="home-columns" data-one={!needed.length||undefined}>
   {needed.length>0&&<Panel title="Needs you" pad="none"><Rows rows={needed} now={now}/></Panel>}
   <Panel title="Lately" pad="none" actions={<a className="home-all" href="#/calls">All calls</a>}>{lately.length?<Rows rows={lately} now={now}/>:<p className="nx-empty">{loading?'Loading…':'No calls yet'}</p>}</Panel>
  </div></div>
  {node&&<Inspector key={node.id} node={node} network={network} runs={runs} now={now} close={()=>Select('')}/>}
 </div>;
}
