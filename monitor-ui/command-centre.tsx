import {useEffect,useMemo,useState} from 'react';
import {Pause,Play} from 'lucide-react';
import {Close,More,PageActions,ScrollRegion} from './layout';
import {Button} from './upstream/button';
import {Panel} from './upstream/viz';
import {State,VisualUse,Workload} from './widgets';
import {ObservabilityView} from './observability';
import {AgentWorkView} from './agent-work';
import {ReviewView} from './review';
import {TasksView} from './tasks';
import {time,Run,Runtime,number,money,toolName,many} from './data';

const periods=[['all','All time'],['1','Last hour'],['24','Last 24 hours'],['168','Last 7 days']];
type Props={view:string;query:string;runs:Run[];loading:boolean};
export function CommandCentre({view,query,runs,loading}:Props){
 const [age,Age]=useState('all'),[snapshot,Snapshot]=useState<{runs:Run[];at:number}|null>(null),[now,Now]=useState(Date.now);
 const running=useMemo(()=>runs.some(r=>r.status==='running'),[runs]);
 useEffect(()=>{if(snapshot||(!running&&age==='all'))return;Now(Date.now());const timer=setInterval(()=>Now(Date.now()),1000);return()=>clearInterval(timer);},[snapshot,running,age]);
 const at=snapshot?.at??now,source=snapshot?.runs??runs,cutoff=age==='all'?0:at-Number(age)*3600000;
 const scoped=useMemo(()=>cutoff?source.filter(r=>r.started>=cutoff):source,[source,cutoff]);
 const mcp=useMemo(()=>scoped.filter(r=>r.source!=='peer'),[scoped]);
 const pause=()=>{if(snapshot){Now(Date.now());Snapshot(null);}else Snapshot({runs,at:Date.now()});};
 return <>
  {view!=='commands'&&<PageActions>
   {view==='calls'&&<Button size="icon-sm" variant={snapshot?'soft':'ghost'} aria-pressed={!!snapshot} aria-label={snapshot?'Resume live calls':'Pause live calls'} title={snapshot?'Resume live calls':'Pause live calls'} onClick={pause}>{snapshot?<Play/>:<Pause/>}</Button>}
   <select className="nx-input" aria-label="Period" value={age} onChange={e=>Age(e.target.value)}>{periods.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
  </PageActions>}
  <div hidden={view!=='calls'} className="min-w-0"><ObservabilityView runs={scoped} now={at} loading={loading} initialQuery={query}/></div>
  {view==='sessions'&&<AgentWorkView runs={mcp} loading={loading}/>}
  {view==='commands'&&<TasksView/>}
  {view==='review'&&<ReviewView age={age}/>}
  {view==='usage'&&<UsageView runs={mcp} loading={loading}/>}
 </>;
}
type Use={tool:string;rows:Run[];input:number;output:number;cost:number;reports:number};
const sum=(rows:Run[],key:'inputTokens'|'outputTokens'|'estimatedJevUsd')=>rows.reduce((n,r)=>n+(r[key]??0),0);
const reportsUse=(r:Run)=>!!(r.inputTokens||r.outputTokens||r.estimatedJevUsd);
function useByTool(runs:Run[]):Use[]{
 return useMemo(()=>{
  const map=new Map<string,Run[]>();
  for(const r of runs){const rows=map.get(r.tool);if(rows)rows.push(r);else map.set(r.tool,[r]);}
  return [...map].map(([tool,rows])=>({tool,rows,input:sum(rows,'inputTokens'),output:sum(rows,'outputTokens'),cost:sum(rows,'estimatedJevUsd'),reports:rows.filter(reportsUse).length})).sort((a,b)=>b.cost-a.cost||b.rows.length-a.rows.length);
 },[runs]);
}
function UsageView({runs,loading}:{runs:Run[];loading:boolean}){
 const [selected,Select]=useState(''),[all,All]=useState(false),tools=useByTool(runs);
 const measured=tools.filter(t=>t.reports),rows=all?tools:measured,chosen=tools.find(t=>t.tool===selected),silent=tools.length-measured.length;
 const total=measured.reduce((n,t)=>({cost:n.cost+t.cost,tokens:n.tokens+t.input+t.output}),{cost:0,tokens:0});
 return <>
  <div className={chosen?'nx-split':'min-w-0'}>
  <Panel title={money(total.cost)+' estimated'} meta={`${number(total.tokens)} tokens · ${number(runs.length)} calls. Not a bill.`} pad="none" actions={silent>0&&<label><input type="checkbox" role="switch" checked={all} onChange={e=>All(e.target.checked)}/>Tools without usage</label>}>
   <ScrollRegion primary aria-label="Usage by tool"><table className="w-full min-w-[460px]"><thead><tr><th>Tool</th>{['Calls','Tokens in','Tokens out','Est. cost'].map(v=><th key={v} className="num">{v}</th>)}</tr></thead>
    <tbody>{rows.map(t=><tr key={t.tool} aria-selected={selected===t.tool}><td><button className="nx-open" onClick={()=>Select(t.tool)}>{toolName(t.tool)}</button></td><td className="num">{number(t.rows.length)}</td><td className="num">{t.input?number(t.input):'—'}</td><td className="num">{t.output?number(t.output):'—'}</td><td className="num">{t.cost?money(t.cost):'—'}</td></tr>)}</tbody></table>
    {!rows.length&&<p className="nx-empty">{loading?'Loading calls…':'No call in this period reported tokens or cost.'}</p>}</ScrollRegion>
  </Panel>
  {chosen&&<Panel title={toolName(chosen.tool)} meta={`${chosen.reports} of ${many(chosen.rows.length,'call')} reported usage`} pad="none" actions={<Close onClick={()=>Select('')}/>}>
   <ScrollRegion primary aria-label="Calls of this tool"><table className="w-full"><thead><tr><th>Call</th><th className="num">Tokens</th><th className="num">Est. cost</th></tr></thead><tbody>{chosen.rows.map(r=><tr key={r.id}><td><a href={'#/calls/calls/'+encodeURIComponent(r.id)}>{time(r.started)}</a>{r.usagePartial&&' (partial)'}</td><td className="num">{reportsUse(r)?number((r.inputTokens??0)+(r.outputTokens??0)):'—'}</td><td className="num">{r.estimatedJevUsd==null?'—':money(r.estimatedJevUsd)}</td></tr>)}</tbody></table></ScrollRegion>
  </Panel>}
  </div>
  <More title="How calls are spread" note="By tool and by duration"><Workload runs={runs}/></More>
  <VisualUse runs={runs}/>
 </>;
}
export function HealthView({runtime,error,checking,check}:{runtime:Runtime|null;error:string;checking:boolean;check:()=>void}){
 const [selected,Select]=useState<string|null>(null);
 const checks=runtime?.checks??[],bad=checks.filter(c=>c.state==='attention'||c.state==='error'),chosen=checks.find(c=>c.id===(selected??bad[0]?.id));
 const title=!runtime?'Checking…':bad.length?many(bad.length,'part')+' '+(bad.length===1?'needs':'need')+' attention':'Everything is working';
 return <div className="nx-stack">
  <Panel title={title} actions={<Button size="sm" variant="outline" disabled={checking} onClick={check}>{checking?'Checking…':'Check now'}</Button>} meta={runtime?'Checked at '+new Date(runtime.checkedAt).toLocaleTimeString():undefined} pad="none">
   {error&&<p role="alert" className="nx-empty text-warning">{error}</p>}
   <ScrollRegion primary aria-label="Checks"><table className="w-full"><thead><tr><th>Part</th><th>State</th><th>Seen</th></tr></thead><tbody>{checks.map(c=><tr key={c.id} aria-selected={chosen?.id===c.id}><td><button className="nx-open" onClick={()=>Select(c.id)}>{c.name}</button></td><td><State value={c.state}/></td><td>{c.summary}</td></tr>)}</tbody></table></ScrollRegion>
  </Panel>
  {chosen&&<Panel title={chosen.name} pad="none" actions={<Close onClick={()=>Select('')}/>}>
   <p className="nx-text">{chosen.detail||chosen.summary}</p>
   <dl>{chosen.metrics.filter(m=>m.value!=null).map(m=><div key={m.label} className="ops-fact"><dt>{m.label}</dt><dd>{typeof m.value==='number'?number(m.value)+(m.unit?' '+m.unit:''):m.value}</dd></div>)}</dl>
  </Panel>}
 </div>;
}
