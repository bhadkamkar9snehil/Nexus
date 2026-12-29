import {memo,useMemo,useState} from 'react';
import {ScrollRegion} from './layout';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {State} from './widgets';
import {many,seconds,time,toolName,words,type Run} from './data';
import {recordedDuration} from './run-times';
import {agentSessions,isBad,type Work} from './agent-sessions';

const clock=(at:number)=>new Date(at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const APPS:Record<string,string>={'claude-code':'Claude Code',claude:'Claude',codex:'Codex',hermes:'Hermes','t3-code':'T3 Code'};
const appLabel=(app:string)=>APPS[app]??words(app.replaceAll('-',' '));
const title=(w:Work)=>appLabel(w.client)+(w.folder?' in '+w.folder:'');
const fill=(s:string)=>s==='error'?'fill-destructive':s==='blocked'?'fill-warning':s==='running'?'fill-info':'fill-success';
const SHOWN=200;
/** When each call ran, one lane per computer. */
const Strip=memo(function Strip({work}:{work:Work}){
 const lanes=['',...work.computers],span=Math.max(1000,work.ended-work.started);
 return <svg viewBox={`0 0 1000 ${lanes.length*14}`} preserveAspectRatio="none" style={{height:lanes.length*14}} className="block w-full border-y bg-surface-2" role="img" aria-label={many(work.runs.length,'call')+' over time'}>
  {work.runs.map(r=><rect key={r.id} className={fill(r.status)} x={(r.started-work.started)/span*996} y={lanes.indexOf(r.device??'')*14+3} height={8} width={Math.max(2,(r.ms??0)/span*996)}/>)}
 </svg>;
});
const Step=memo(function Step({run}:{run:Run}){
 const ms=recordedDuration(run);
 return <tr><td className="whitespace-nowrap tabular-nums text-muted-foreground">{clock(run.started)}</td>
  <td><a className="nx-open" href={'#/calls/calls/'+encodeURIComponent(run.id)}>{toolName(run.tool)}</a>{run.device&&<span className="text-muted-foreground"> on {run.device}</span>}</td>
  <td className="break-all">{run.target}</td>
  <td className="num whitespace-nowrap">{ms==null?'':seconds(ms)}</td>
  <td>{(isBad(run)||run.status!=='passed')&&<State value={run.status} label={run.errorType?words(run.errorType):undefined}/>}</td></tr>;
});
function Story({work}:{work:Work}){
 const [failed,Failed]=useState(false),[all,All]=useState(false);
 const steps=useMemo(()=>work.runs.filter(r=>!failed||isBad(r)).reverse(),[work,failed]);
 const rows=all?steps:steps.slice(0,SHOWN);
 return <Panel title={title(work)} pad="none" meta={[time(work.started)+' to '+(work.running?'now':time(work.ended)),many(work.runs.length,'call'),work.failed&&work.failed+' failed',work.computers.length&&'also on '+work.computers.join(', '),work.messages&&many(work.messages,'message call'),work.agent].filter(Boolean).join(' · ')}
  actions={work.failed>0&&<label><input type="checkbox" role="switch" checked={failed} onChange={e=>Failed(e.target.checked)}/>Failed only</label>}>
  <Strip work={work}/>
  <ScrollRegion primary aria-label="What the agent did">
   {work.changed.length>0&&!failed&&<table className="w-full"><thead><tr><th>Changed</th><th>How</th><th>When</th></tr></thead><tbody>{work.changed.slice(0,all?undefined:12).map(c=><tr key={(c.device??'')+c.path}><td className="break-all">{c.path}{c.device&&<span className="text-muted-foreground"> on {c.device}</span>}</td><td className="whitespace-nowrap">{toolName(c.tool)}</td><td className="whitespace-nowrap tabular-nums">{clock(c.at)}</td></tr>)}</tbody></table>}
   <table className="w-full"><thead><tr><th>Time</th><th>Step</th><th>About</th><th className="num">Took</th><th>Result</th></tr></thead><tbody>{rows.map(r=><Step key={r.id} run={r}/>)}</tbody></table>
   {!all&&(steps.length>SHOWN||work.changed.length>12)&&<div className="p-2"><Button size="sm" variant="outline" onClick={()=>All(true)}>Show all</Button></div>}
  </ScrollRegion>
 </Panel>;
}
/** What each agent did, start to finish, on every computer it used. */
export function AgentWorkView({runs,loading}:{runs:Run[];loading:boolean}){
 const sessions=useMemo(()=>agentSessions(runs),[runs]),[selected,Select]=useState(''),[client,Client]=useState('');
 const clients=useMemo(()=>[...new Set(sessions.map(s=>s.client))].sort(),[sessions]);
 const shown=client?sessions.filter(s=>s.client===client):sessions,chosen=shown.find(s=>s.id===selected)??shown[0];
 if(!sessions.length)return <p className="nx-empty">{loading?'Reading the run log…':'No agent has used Nexus in this period.'}</p>;
 return <div className="grid min-w-0 items-start gap-[var(--ui-gap)] lg:grid-cols-[400px_minmax(0,1fr)]">
  <Panel title={many(shown.length,'session')} pad="none" actions={clients.length>1&&<select className="nx-input" aria-label="Agent" value={client} onChange={e=>Client(e.target.value)}><option value="">All agents</option>{clients.map(c=><option key={c} value={c}>{appLabel(c)}</option>)}</select>}>
   <ScrollRegion primary aria-label="Agent sessions"><table className="w-full"><thead><tr><th>Agent</th><th>Last call</th><th className="num">Calls</th><th className="num">Failed</th></tr></thead><tbody>{shown.map(s=><tr key={s.id} aria-selected={chosen?.id===s.id}><td><button className="nx-open" onClick={()=>Select(s.id)}>{title(s)}</button></td><td className="whitespace-nowrap tabular-nums">{s.running?<State value="running"/>:time(s.ended)}</td><td className="num">{s.runs.length}</td><td className="num">{s.failed||''}</td></tr>)}</tbody></table></ScrollRegion>
  </Panel>
  {chosen&&<Story key={chosen.id} work={chosen}/>}
 </div>;
}
