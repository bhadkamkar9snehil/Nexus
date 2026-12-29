import {More} from './layout';
import {memo,type ReactNode} from 'react';
import {SegmentBar} from './upstream/viz';
import {Run,toolName,number,money,many,tones,words} from './data';
import {cn} from './utils';
/** Only a state that needs somebody colours its words; the others keep a coloured dot. */
const alarm=/warning|destructive/;
export function State({value,label}:{value:string;label?:string}) {return <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium',alarm.test(tones[value])?tones[value]:'text-muted-foreground')}><span className={cn('size-1.5 rounded-full bg-current',tones[value])} aria-hidden/>{label??words(value)}</span>;}
export function Facts({items}:{items:{label:string;value:ReactNode}[]}) {return <dl className="grid gap-x-4 sm:grid-cols-2">{items.map(m=><div className="flex min-w-0 items-baseline justify-between gap-3 border-b py-1 text-xs" key={m.label}><dt className="text-muted-foreground">{m.label}</dt><dd className="min-w-0 break-words text-right font-medium tabular-nums">{m.value??'Not reported'}</dd></div>)}</dl>;}
const bins:[string,number,number][]=[['Under 1 s',0,1000],['1 to 5 s',1000,5000],['5 to 20 s',5000,20000],['20 to 60 s',20000,60000],['Over 60 s',60000,Infinity]];
export const Workload=memo(function Workload({runs}:{runs:Run[]}) {
 const grouped=new Map<string,Run[]>();
 for(const r of runs){const rows=grouped.get(r.tool);if(rows)rows.push(r);else grouped.set(r.tool,[r]);}
 const tools=[...grouped].map(([tool,rows])=>({tool,rows})).sort((a,b)=>b.rows.length-a.rows.length);
 const counts=bins.map(([label,min,max])=>({label,count:runs.filter(r=>r.ms!=null&&r.ms>=min&&r.ms<max).length})),most=Math.max(1,...counts.map(b=>b.count));
 return <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
  <div className="grid max-h-72 content-start gap-x-6 gap-y-2 overflow-auto sm:grid-cols-2">{tools.map(t=><div key={t.tool}><div className="mb-1 flex justify-between gap-3 text-xs"><span className="truncate" title={t.tool}>{toolName(t.tool)}</span><span className="tabular-nums text-muted-foreground">{t.rows.length}</span></div><SegmentBar label={toolName(t.tool)} segments={['passed','blocked','error','running','unconfirmed'].map((s,i)=>({label:s,value:t.rows.filter(r=>r.status===s).length,tone:(['signal','warn','danger','mid','faint'] as const)[i]}))}/></div>)}</div>
  <div className="space-y-2" role="img" aria-label={counts.map(b=>b.label+': '+b.count).join(', ')}>{counts.map(b=><div key={b.label} className="grid grid-cols-[72px_minmax(0,1fr)_40px] items-center gap-2 text-xs"><span className="text-muted-foreground">{b.label}</span><span className="h-3 rounded-sm bg-surface-3"><span className="block h-full rounded-sm bg-signal" style={{width:b.count/most*100+'%'}}/></span><span className="text-right tabular-nums">{b.count}</span></div>)}</div>
 </div>;
});
/** Image and screen checks in this period; the calls themselves are under Calls, kind Visual. */
export function VisualUse({runs}:{runs:Run[]}){
 const visual=runs.filter(r=>r.tool.startsWith('visual_'));if(!visual.length)return null;
 const asked=visual.filter(r=>r.visual?.cacheHit!==undefined),cost=visual.reduce((n,r)=>n+(r.estimatedJevUsd??0),0);
 const facts=[['Answered from saved results',asked.length?number(asked.filter(r=>r.visual?.cacheHit).length)+' of '+number(asked.length):null],['Uncertain answers',number(visual.filter(r=>r.visual?.verdict==='uncertain').length)],['Failed or blocked',number(visual.filter(r=>['error','blocked'].includes(r.status)).length)],['Estimated cost',cost?money(cost):null]];
 return <More title="Image and screen checks" note={many(visual.length,'call')}><Facts items={facts.filter(([,v])=>v!=null).map(([label,value])=>({label:label!,value}))}/></More>;
}
