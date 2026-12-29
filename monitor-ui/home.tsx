import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {Bot,ChevronRight,Laptop,MessagesSquare,Monitor,TriangleAlert} from 'lucide-react';
import {attention,items,taskName,terminal,useWorkspace,when,workHref,type WorkItem} from './agent-workspace';
import {peerStatus,usePeerInfo,usePoll,type Peer,type Summary} from './mail';
import {many,toolName,words,type Run,type Runtime} from './data';
import {Panel} from './upstream/viz';
import {State} from './widgets';
import {cn} from './utils';

const minute=60000,known:Record<string,string>={'claude-code':'Claude Code','codex-mcp-client':'Codex','claude-ai':'Claude Desktop','shared-harness-cli':'Command line'};
const clientName=(client='')=>known[client]??words(client.replaceAll('-',' ').trim()||'Unknown client');
/** The computer at the other end of a call, for calls that came from or went to one. */
const computerOf=(r:Run)=>r.source==='peer'?r.peer:/^nexus-remote:(.+)/.exec(r.client??'')?.[1];
const failed=(r:Run)=>r.status==='error'||r.status==='blocked';
const moment=(at:number,now:number)=>now-at<minute?'Just now':now-at<60*minute?Math.floor((now-at)/minute)+' min ago':new Date(at).toLocaleString(undefined,{...(new Date(at).toDateString()===new Date(now).toDateString()?{}:{day:'numeric',month:'short'}),hour:'2-digit',minute:'2-digit'});
const callsOf=(who:string)=>'#/activity/calls/'+encodeURIComponent(who);

/** The time, renewed often while lines move, and otherwise often enough for "2 min ago". */
function useNow(runs:Run[]){
 const [now,Now]=useState(Date.now),moving=runs.some(r=>recent(r,now));
 useEffect(()=>{Now(Date.now());const timer=setInterval(()=>Now(Date.now()),moving?5000:30000);return()=>clearInterval(timer);},[moving]);
 return now;
}

// The map: who uses Nexus here, this computer, and the owner's other computers.
type Node={id:string;name:string;note:string;href:string;linked:boolean;busy:boolean;icon:typeof Bot};
const shown=5,rowHeight=60;
const recent=(r:Run,now:number)=>r.status==='running'||now-r.started-(r.ms??0)<20000;
function clientNodes(runs:Run[],runtime:Runtime|null,now:number):Node[]{
 const found=new Map<string,Run[]>();
 for(const r of runs)if(!computerOf(r)){const name=clientName(r.client),rows=found.get(name);if(rows)rows.push(r);else found.set(name,[r]);}
 const nodes=[...found].map(([name,rows])=>({name,rows,last:Math.max(...rows.map(r=>r.started))})).sort((a,b)=>b.last-a.last).map(({name,rows,last}):Node=>{
  const running=rows.find(r=>r.status==='running');
  return {id:name,name,note:running?toolName(running.tool):many(rows.length,'call')+' · '+moment(last,now),href:callsOf(rows[0].client??''),linked:true,busy:rows.some(r=>recent(r,now)),icon:Bot};
 });
 const idle=(runtime?.agents??[]).filter(a=>a.registered&&!found.has(a.name)).map((a):Node=>({id:a.name,name:a.name,note:'Connected, no recent calls',href:'#/agents/agents',linked:true,busy:false,icon:Bot}));
 return [...nodes,...idle].slice(0,shown);
}
const routes={lan:'local network',tailscale:'Tailscale',relay:'internet relay'};
function computerNodes(peers:Peer[],runs:Run[],now:number):Node[]{
 return [...peers].sort((a,b)=>Number(b.own)-Number(a.own)||Number(b.online)-Number(a.online)).slice(0,shown).map(p=>({
  id:p.name,name:p.name,note:peerStatus(p)+(p.online&&p.route?' over '+routes[p.route]:''),href:'#/messages/'+encodeURIComponent(p.name),linked:p.online===true,busy:p.online===true&&runs.some(r=>computerOf(r)===p.name&&recent(r,now)),icon:Monitor}));
}
function NodeList({nodes,label,children}:{nodes:Node[];label:string;children?:ReactNode}){
 return <ul aria-label={label} className="home-nodes">{nodes.map(n=><li key={n.id}><a href={n.href} className={cn('home-node',!n.linked&&'home-node-off')}><n.icon/><span><strong>{n.name}</strong><small>{n.note}</small></span></a></li>)}{!nodes.length&&<li>{children}</li>}</ul>;
}
/** Lines from every node of one side to this computer. They move while calls pass. */
function Lines({nodes,rows,flip}:{nodes:Node[];rows:number;flip?:boolean}){
 const height=rows*rowHeight,middle=height/2,top=(height-nodes.length*rowHeight)/2;
 return <svg className="home-lines" viewBox={`0 0 100 ${height}`} height={height} preserveAspectRatio="none" aria-hidden="true">{nodes.map((n,i)=>{
  const y=top+(i+.5)*rowHeight,path=flip?`M0 ${middle}C55 ${middle} 45 ${y} 100 ${y}`:`M0 ${y}C55 ${y} 45 ${middle} 100 ${middle}`;
  return <g key={n.id}><path d={path} data-off={!n.linked||undefined}/>{n.busy&&<path d={path} className="home-flow"/>}</g>;})}</svg>;
}
function NetworkMap({runs,runtime,now}:{runs:Run[];runtime:Runtime|null;now:number}){
 const {info}=usePeerInfo(),clients=clientNodes(runs,runtime,now),computers=computerNodes(info?.peers??[],runs,now),rows=Math.max(clients.length,computers.length,2);
 const bad=runtime?.checks.filter(c=>c.state==='attention'||c.state==='error').length??0;
 return <section className="home-map" aria-label="Agents and computers">
  <NodeList nodes={clients} label="Agents using Nexus here"><a className="home-node home-node-off" href="#/settings/guide"><Bot/><span><strong>No agent yet</strong><small>See how to connect one</small></span></a></NodeList>
  <Lines nodes={clients} rows={rows}/>
  <a className="home-self" href="#/activity/health"><Laptop/><strong>{info?.self.name??'This computer'}</strong><span>{!runtime?'Checking…':bad?many(bad,'part')+(bad===1?' needs':' need')+' attention':'Everything is working'}</span></a>
  <Lines nodes={computers} rows={rows} flip/>
  <NodeList nodes={computers} label="Your other computers">{info&&<a className="home-node home-node-off" href="#/settings/devices"><Monitor/><span><strong>No other computer</strong><small>Pair one in Settings</small></span></a>}</NodeList>
 </section>;
}

type Row={id:string;href:string;icon:typeof Bot;title:string;text:string;at?:number;side?:ReactNode;alert?:boolean};
function Rows({rows,now}:{rows:Row[];now:number}){
 return <ul className="home-rows">{rows.map(r=><li key={r.id}><a className="home-row" href={r.href}><r.icon className={r.alert?'text-warning':undefined}/><span className="home-row-text"><strong>{r.title}</strong><small>{r.text}</small></span><span className="home-row-side">{r.side}{r.at&&<time>{moment(r.at,now)}</time>}</span><ChevronRight/></a></li>)}</ul>;
}
const agentOf=(x:WorkItem)=>x.agent.split('/').reverse().join(' on ');
const taskRow=(x:WorkItem):Row=>({id:x.key,href:workHref(x.key),icon:Bot,title:taskName(x),text:agentOf(x),at:when(x),side:<State value={x.state}/>});
function waiting(tasks:WorkItem[],threads:Summary[],runtime:Runtime|null,newer:string|null,now:number):Row[]{
 return [
  ...threads.filter(t=>t.unread).map((t):Row=>({id:'mail '+t.peer,href:'#/messages/'+encodeURIComponent(t.peer),icon:MessagesSquare,title:many(t.unread,'new message')+' from '+t.peer,text:t.latest.preview,at:t.latest.at})),
  ...tasks.filter(x=>attention(x.state)&&(x.state!=='failed'||now-(when(x)??0)<24*60*minute)).map(x=>({...taskRow(x),alert:true})),
  ...(runtime?.checks??[]).filter(c=>c.state==='attention'||c.state==='error').map((c):Row=>({id:c.id,href:'#/activity/health',icon:TriangleAlert,title:c.name+' needs attention',text:c.summary,alert:true})),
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
const bars=60;
/** How busy the recorded time was, with failed calls on top. */
function Rhythm({runs,now}:{runs:Run[];now:number}){
 const from=Math.max(now-24*60*minute,Math.min(...runs.map(r=>r.started))),step=Math.max(minute,(now-from)/bars);
 const count=Array.from({length:bars},()=>({ok:0,bad:0}));
 for(const r of runs)if(r.started>=from)count[Math.min(bars-1,Math.floor((r.started-from)/step))][failed(r)?'bad':'ok']++;
 const most=Math.max(1,...count.map(c=>c.ok+c.bad)),clock=(at:number)=>new Date(at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
 return <figure className="home-rhythm"><svg viewBox={`0 0 ${bars*10} 56`} preserveAspectRatio="none" role="img" aria-label={`${many(runs.length,'call')} since ${clock(from)}, ${runs.filter(failed).length} failed or blocked`}>{count.map((c,i)=>{
   const all=(c.ok+c.bad)/most*54,bad=c.bad/most*54;
   return c.ok+c.bad>0&&<g key={i}><title>{clock(from+i*step)+': '+many(c.ok+c.bad,'call')+(c.bad?', '+c.bad+' failed or blocked':'')}</title><rect x={i*10+1.5} width="7" y={56-Math.max(2,all)} height={Math.max(2,all)} className="fill-signal-muted"/>{bad>0&&<rect x={i*10+1.5} width="7" y={56-Math.max(2,all)} height={Math.max(2,bad)} className="fill-destructive"/>}</g>;})}</svg>
  <figcaption><span>{clock(from)}</span><span>Now</span></figcaption></figure>;
}

export function HomeView({runs,runtime,newer,loading}:{runs:Run[];runtime:Runtime|null;newer:string|null;loading:boolean}){
 const now=useNow(runs),work=useWorkspace(),[threads,Threads]=useState<Summary[]>([]);
 usePoll('/api/mail?summary',5000,x=>Threads(x.threads??[]));
 const tasks=useMemo(()=>items(work),[work.workflows,work.jobs]),calls=useMemo(()=>runs.filter(r=>r.source!=='peer'),[runs]);
 const needed=waiting(tasks,threads,runtime,newer,now),running=tasks.filter(x=>x.state==='running'||x.state==='working');
 const lately=useMemo(()=>[...stretches(runs).map(stretchRow),...tasks.filter(x=>terminal(x.state)&&!attention(x.state)).map(taskRow),
  ...threads.filter(t=>!t.unread&&t.latest).map((t):Row=>({id:'read '+t.peer,href:'#/messages/'+encodeURIComponent(t.peer),icon:MessagesSquare,title:t.latest.box==='out'?'You wrote to '+t.peer:'Message from '+t.peer,text:t.latest.preview,at:t.latest.at}))]
  .sort((a,b)=>(b.at??0)-(a.at??0)).slice(0,8),[runs,tasks,threads]);
 return <div className="home">
  <NetworkMap runs={runs} runtime={runtime} now={now}/>
  {!needed.length&&!loading&&<p className="home-calm">Nothing needs you right now.</p>}
  <div className={cn('home-columns',!needed.length&&!running.length&&'home-one')}>
   <div className="nx-stack empty:hidden">
    {needed.length>0&&<Panel title="Needs you" pad="none"><Rows rows={needed} now={now}/></Panel>}
    {running.length>0&&<Panel title="Working now" pad="none"><Rows rows={running.map(taskRow)} now={now}/></Panel>}
   </div>
   <Panel title="Lately" meta={calls.length?many(calls.length,'call'):undefined} pad="none" actions={<a className="home-all" href="#/activity/calls">All calls</a>}>
    {calls.length>0&&<Rhythm runs={calls} now={now}/>}
    {lately.length?<Rows rows={lately} now={now}/>:<p className="nx-empty">{loading?'Loading…':'What your agents do with Nexus appears here.'}</p>}
   </Panel>
  </div>
 </div>;
}
