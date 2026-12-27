import {useEffect,useMemo,useState} from 'react';
import {ScrollRegion} from './layout';
import {Button} from './upstream/button';
import {Panel} from './upstream/viz';
import {Metrics,State,Workload} from './widgets';
import {ObservabilityView} from './observability';
import {ReviewView} from './review';
import {Run,Runtime,number,money,names} from './data';

const control='h-8 min-w-0 border bg-surface px-2 text-xs';
export type ConsoleTab='activity'|'review'|'usage'|'health';
export const consoleTabs=[['activity','Activity & traces'],['review','Agent review'],['usage','Usage & cost'],['health','Runtime health']] as const;
const tabHref=(tab:ConsoleTab)=>'#/overview/'+tab;
type Props={tab:ConsoleTab;query:string;runs:Run[];runtime:Runtime|null;runtimeError:string;checking:boolean;refresh:()=>void;loading:boolean;disconnected:boolean};
export function CommandCentre({tab,query,runs,runtime,runtimeError,checking,refresh,loading,disconnected}:Props){
 const [age,Age]=useState('all'),[snapshot,Snapshot]=useState<{runs:Run[];at:number}|null>(null),[now,Now]=useState(Date.now);
 const running=useMemo(()=>runs.some(r=>r.status==='running'),[runs]);
 useEffect(()=>{if(snapshot||(!running&&age==='all'))return;Now(Date.now());const timer=setInterval(()=>Now(Date.now()),1000);return()=>clearInterval(timer);},[snapshot,running,age]);
 const at=snapshot?.at??now,source=snapshot?.runs??runs;
 const cutoff=age==='all'?0:at-Number(age)*3600000;
 const scoped=useMemo(()=>cutoff?source.filter(r=>r.started>=cutoff):source,[source,cutoff]);
 const mcp=useMemo(()=>scoped.filter(r=>r.source!=='peer'),[scoped]);
 const attention=runtime?.checks.filter(c=>c.state==='attention'||c.state==='error').length??0;
 return <div className="ops-console">
  <div className="ops-bar">
   <nav aria-label="Command centre sections" className="ops-tabs">{consoleTabs.map(([id,label])=><a key={id} href={tabHref(id)} aria-current={tab===id?'page':undefined}>{label}{id==='health'&&attention>0&&<span className="text-warning tabular-nums"> {attention}</span>}</a>)}</nav>
   <div className="ops-actions"><label className="flex items-center gap-2 text-xs text-muted-foreground">Time window<select className={control} aria-label="Time window" value={age} onChange={e=>Age(e.target.value)}>{[['all','All retained'],['1','Last hour'],['24','Last 24 hours'],['168','Last 7 days']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><Button size="sm" variant="outline" onClick={()=>{if(snapshot){Now(Date.now());Snapshot(null);}else Snapshot({runs,at:Date.now()});}}>{snapshot?'Resume live':'Pause live'}</Button><span className="text-xs text-muted-foreground">{snapshot?'Frozen calls':disconnected?'Disconnected':'Live calls'}</span></div>
  </div>
  <Metrics runs={mcp} loading={loading} peerCount={scoped.length-mcp.length}/>
  <div className="ops-healthline">
   <span className="font-medium">Runtime</span><span className={attention?'text-warning':'text-muted-foreground'}>{runtimeError?'Check unavailable':runtime?attention?attention+' checks need attention':runtime.checks.length+' checks reported':'Awaiting checks'}</span>
   {runtime&&<span className="text-muted-foreground">Checked {new Date(runtime.checkedAt).toLocaleTimeString()}</span>}
   <a href={tabHref('health')} className="ml-auto text-signal hover:underline">Health details</a><Button size="sm" variant="ghost" disabled={checking} onClick={refresh}>{checking?'Checking…':'Check now'}</Button>
  </div>
  <div hidden={tab!=='activity'} className="min-w-0"><ObservabilityView runs={scoped} now={at} loading={loading} disconnected={disconnected} initialQuery={query}/><details className="border mt-2"><summary className="ops-summary">Execution mix & duration distribution</summary><Workload runs={mcp}/></details></div>
  {tab==='review'&&<ReviewView age={age}/>}
  {tab==='usage'&&<UsageView runs={mcp}/>}
  {tab==='health'&&<HealthView runtime={runtime} error={runtimeError}/>}
 </div>;
}
function UsageView({runs}:{runs:Run[]}){
 const [search,Search]=useState(''),[selected,Select]=useState('');
 const groups=useMemo(()=>{const map=new Map<string,Run[]>();for(const r of runs){const group=map.get(r.tool);if(group)group.push(r);else map.set(r.tool,[r]);}return Array.from(map,([tool,rows])=>({tool,rows,cost:rows.filter(r=>r.estimatedJevUsd!=null),tokens:rows.filter(r=>r.inputTokens!=null||r.outputTokens!=null)})).sort((a,b)=>b.cost.reduce((n,r)=>n+r.estimatedJevUsd!,0)-a.cost.reduce((n,r)=>n+r.estimatedJevUsd!,0)||b.rows.length-a.rows.length);},[runs]);
 const visible=groups.filter(g=>(g.tool+' '+(names[g.tool]??'')).toLowerCase().includes(search.toLowerCase()));
 const records=selected?runs.filter(r=>r.tool===selected):runs;
 const measured=runs.filter(r=>r.estimatedJevUsd!=null).length,reported=runs.filter(r=>r.inputTokens!=null||r.outputTokens!=null).length;
 const fmt=(n:number|undefined)=>n==null?'—':number(n);
 return <div className="ops-split">
  <Panel title="Usage by tool" meta={reported+' / '+runs.length+' report tokens · '+measured+' report estimated cost'} pad="none" actions={<input className={control} aria-label="Filter usage tools" placeholder="Find tool" value={search} onChange={e=>Search(e.target.value)}/>}>
   <ScrollRegion primary aria-label="Usage by tool"><table className="w-full min-w-[570px] text-left"><thead><tr>{['Tool','Calls','Input','Output','Est. USD','Coverage'].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{visible.map(g=><tr key={g.tool} className="border-b" aria-selected={selected===g.tool}><td><button className="text-left font-medium hover:underline" onClick={()=>Select(g.tool)}>{names[g.tool]??g.tool}</button></td><td className="tabular-nums">{g.rows.length}</td><td className="tabular-nums">{g.rows.some(r=>r.inputTokens!=null)?number(g.rows.reduce((n,r)=>n+(r.inputTokens??0),0)):'—'}</td><td className="tabular-nums">{g.rows.some(r=>r.outputTokens!=null)?number(g.rows.reduce((n,r)=>n+(r.outputTokens??0),0)):'—'}</td><td className="tabular-nums">{g.cost.length?money(g.cost.reduce((n,r)=>n+r.estimatedJevUsd!,0)):'—'}</td><td className="tabular-nums">{g.tokens.length}/{g.rows.length}</td></tr>)}</tbody></table>{!visible.length&&<p role="status" className="p-3 text-sm text-muted-foreground">No matching usage records.</p>}</ScrollRegion>
  </Panel>
  <Panel title={selected?names[selected]??selected:'Call ledger'} meta={records.length+' calls'} pad="none" actions={selected&&<Button size="sm" variant="ghost" onClick={()=>Select('')}>All tools</Button>}>
   <ScrollRegion primary aria-label="Usage ledger"><table className="w-full min-w-[450px] text-left"><thead><tr>{['Call','Input','Output','Est. USD','Coverage'].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{records.map(r=><tr key={r.id} className="border-b"><td><a href={'#/overview/activity/'+encodeURIComponent(r.id)} className="text-signal hover:underline" title={r.id}>{names[r.tool]??r.tool}</a><div className="text-xs text-muted-foreground">{new Date(r.started).toLocaleTimeString()}</div></td><td>{fmt(r.inputTokens)}</td><td>{fmt(r.outputTokens)}</td><td>{r.estimatedJevUsd==null?'—':money(r.estimatedJevUsd)}</td><td>{r.inputTokens==null&&r.outputTokens==null?'Unknown':r.usagePartial?'Partial':'Reported'}</td></tr>)}</tbody></table></ScrollRegion>
   <p className="border-t p-2 text-xs text-muted-foreground">Historical estimate: $0.042 per million input tokens. Not a bill. Missing usage is unknown; direct Cua calls are excluded.</p>
  </Panel>
 </div>;
}
function HealthView({runtime,error}:{runtime:Runtime|null;error:string}){
 const [selected,Select]=useState('');
 const checks=runtime?.checks??[],chosen=checks.find(c=>c.id===selected)??checks.find(c=>c.state==='attention')??checks[0];
 return <div className="ops-split">
  <Panel title="Runtime checks" meta={runtime?'Latest observation · refreshes every 30 seconds':'Awaiting runtime observations'} pad="none">
   {error&&<p role="alert" className="p-2 text-sm text-warning">{error}</p>}
   <ScrollRegion aria-label="Runtime checks"><table className="w-full text-left"><thead><tr><th>Component</th><th>State</th><th>Observation</th></tr></thead><tbody>{checks.map(c=><tr key={c.id} className="border-b" aria-selected={chosen?.id===c.id}><td><button className="font-medium text-left hover:underline" onClick={()=>Select(c.id)}>{c.name}</button></td><td><State value={c.state}/></td><td className="break-words">{c.summary}</td></tr>)}</tbody></table>{!checks.length&&<p className="p-3 text-sm text-muted-foreground">No checks reported.</p>}</ScrollRegion>
  </Panel>
  <Panel title={chosen?.name??'Check details'} actions={chosen&&<State value={chosen.state}/>} pad="none">
   {chosen?<><p className="p-2 text-sm font-medium">{chosen.summary}</p><p className="px-2 pb-2 text-sm text-muted-foreground">{chosen.detail}</p><dl className="border-t">{chosen.metrics.map(m=><div key={m.label} className="ops-fact"><dt>{m.label}</dt><dd>{m.value==null?'Not reported':typeof m.value==='number'?number(m.value)+(m.unit?' '+m.unit:''):m.value}</dd></div>)}</dl></>:<p className="p-2 text-sm text-muted-foreground">Select a check.</p>}
   <p className="border-t p-2 text-xs text-muted-foreground">Read-only observations. Configured or installed does not prove a successful provider request or agent task.</p>
  </Panel>
 </div>;
}
