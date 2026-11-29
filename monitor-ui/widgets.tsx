import {Activity,Clock3} from 'lucide-react';
import {memo,type ReactNode} from 'react';
import {Panel,SegmentBar} from './upstream/viz';
import {Run,Runtime,names,number,money,seconds,quantile,tones} from './data';
import {cn} from './utils';
export function State({value,label}:{value:string;label?:string}) {return <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-2xs font-medium',tones[value]??tones.unknown)}><span className="size-1.5 rounded-full bg-current" aria-hidden/>{label??value.replaceAll('_',' ')}</span>;}
export function Facts({items}:{items:{label:string;value:ReactNode}[]}) {return <dl className="grid gap-x-6 sm:grid-cols-2">{items.map(m=><div className="flex min-w-0 items-baseline justify-between gap-3 border-b py-2.5 text-xs" key={m.label}><dt className="text-muted-foreground">{m.label}</dt><dd className="min-w-0 break-words text-right font-medium tabular-nums">{m.value??'Not reported'}</dd></div>)}</dl>;}
export const Metrics=memo(function Metrics({runs,loading=false}:{runs:Run[];loading?:boolean}) {
 const finished=runs.filter(r=>!['running','unconfirmed'].includes(r.status)),passed=finished.filter(r=>r.status==='passed').length;
 const durations=runs.flatMap(r=>r.ms==null?[]:[r.ms]),p50=quantile(durations,.5),p95=quantile(durations,.95);
 const decisions=runs.reduce((n,r)=>n+(r.decisions??0),0),decisionSamples=runs.filter(r=>r.decisions!=null).length;
 const input=runs.reduce((n,r)=>n+(r.inputTokens??0),0),output=runs.reduce((n,r)=>n+(r.outputTokens??0),0);
 const usage=runs.filter(r=>r.inputTokens!=null||r.outputTokens!=null),measured=runs.filter(r=>r.estimatedJevUsd!=null),cost=measured.reduce((n,r)=>n+(r.estimatedJevUsd??0),0);
 const cards=[
  ['Recorded calls',number(runs.length),number(runs.filter(r=>r.status==='running').length)+' running'],
  ['Successful calls',finished.length?Math.round(passed/finished.length*100)+'%':'—',passed+' of '+finished.length+' finished'],
  ['Median duration',p50==null?'—':seconds(p50),p95==null?'No timing samples':'P95 · '+seconds(p95)],
  ['Jev decisions',decisionSamples?number(decisions):'—',decisionSamples+' of '+runs.length+' calls report decisions'],
  ['Reported tokens',usage.length?number(input+output):'—',usage.length?number(input)+' in · '+number(output)+' out':'No usage reported'],
  ['Estimated Jev cost',measured.length?money(cost):'—',measured.length+' of '+runs.length+' calls report cost'],
 ];
 return <div aria-label="Recorded activity metrics" className="nexus-kpis" role="group" tabIndex={0}>{cards.map(([label,value,note])=><section key={label} className="nexus-kpi"><h2 className="text-xs text-muted-foreground">{label}</h2><div className="nexus-kpi-value">{loading?'—':value}</div><p className="nexus-kpi-note">{loading?'Loading records':note}</p></section>)}</div>;
});
export function RuntimeSummary({runtime,error,checking,refresh}:{runtime:Runtime|null;error:string;checking:boolean;refresh:()=>void}){
 const checks=runtime?.checks??[],attention=checks.filter(c=>c.state==='attention').length;
 const message=error?'Runtime check unavailable':!runtime?'Waiting for runtime checks':checks.length?attention+' runtime checks need attention':'No runtime checks recorded';
 return <Panel title="Runtime health" meta={message} actions={<button className="min-h-8 px-2 text-xs font-medium hover:bg-surface-2 disabled:opacity-50" onClick={refresh} disabled={checking}>{checking?'Checking…':'Check now'}</button>} pad="none"><div className="nexus-scroll divide-y" role="region" aria-label="Runtime checks" tabIndex={0}>{checks.map(c=><div key={c.id} className="flex items-start justify-between gap-2 px-3 py-2"><div className="min-w-0"><p className="text-sm font-medium">{c.name}</p><p className="break-words text-xs text-muted-foreground">{c.summary}</p></div><span className={cn('shrink-0 text-xs font-medium',c.state==='attention'?'text-warning':'text-muted-foreground')}>{c.state}</span></div>)}</div><div className="flex flex-wrap justify-between gap-2 border-t px-3 py-2 text-xs"><a className="font-medium text-signal hover:underline" href="#/health">Full health checks</a><a className="font-medium text-signal hover:underline" href="#/observability">Open observability</a></div></Panel>;
}
export const Workload=memo(function Workload({runs,stacked=false}:{runs:Run[];stacked?:boolean}) {
 const grouped=new Map<string,Run[]>();
 for(const r of runs){const rows=grouped.get(r.tool);if(rows)rows.push(r);else grouped.set(r.tool,[r]);}
 const tools=Array.from(grouped,([tool,rows])=>({tool,rows})).sort((a,b)=>b.rows.length-a.rows.length);
 const bins=[{label:'Under 1s',min:0,max:1000},{label:'1–5s',min:1000,max:5000},{label:'5–20s',min:5000,max:20000},{label:'20–60s',min:20000,max:60000},{label:'Over 60s',min:60000,max:Infinity}].map(b=>({...b,count:runs.filter(r=>r.ms!=null&&r.ms>=b.min&&r.ms<b.max).length}));
 return <div className={cn("grid gap-2",!stacked&&"xl:grid-cols-5")}><Panel icon={Activity} title="Execution mix" meta="Calls by tool · this recorded window" className={stacked?undefined:"xl:col-span-3"} pad="tight"><div className={cn("grid max-h-52 gap-x-5 overflow-auto px-2",!stacked&&"sm:grid-cols-2")}>{tools.map(t=><div key={t.tool} className="py-1"><div className="mb-1.5 flex justify-between gap-3 text-xs"><span className="truncate" title={names[t.tool]??t.tool}>{names[t.tool]??t.tool}</span><span className="tabular-nums text-muted-foreground">{t.rows.length}</span></div><SegmentBar label={names[t.tool]??t.tool} segments={['passed','blocked','error','running','unconfirmed'].map((s,i)=>({label:s,value:t.rows.filter(r=>r.status===s).length,tone:(['signal','warn','danger','mid','faint'] as const)[i]}))}/></div>)}</div>{!tools.length&&<p className="p-3 text-sm text-muted-foreground">Call a harness tool to begin recording activity.</p>}</Panel><Panel icon={Clock3} title="Duration distribution" meta="Calls with a timing sample" className={stacked?undefined:"xl:col-span-2"}><div className="space-y-1" role="img" aria-label={bins.map(b=>b.label+': '+b.count).join(', ')}>{bins.map(b=><div key={b.label} className="grid grid-cols-[66px_minmax(0,1fr)_32px] items-center gap-2 text-xs"><span className="text-muted-foreground">{b.label}</span><span className="h-3 bg-surface-3"><span className="block h-full bg-signal" style={{width:b.count/Math.max(1,...bins.map(v=>v.count))*100+'%'}}/></span><span className="text-right tabular-nums">{b.count}</span></div>)}</div><p className="mt-3 text-2xs text-subtle-foreground">Each measured call counts once.</p></Panel></div>;
});
