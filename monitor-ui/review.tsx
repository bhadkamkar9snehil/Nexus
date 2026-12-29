import {useState} from 'react';
import {MetricStrip,ScrollRegion} from './layout';
import {Panel} from './upstream/viz';
import {time,toolName,number,seconds,words} from './data';
import {usePoll} from './mail';

type Finding={id:string;title:string;fix:string;count:number;wasted_calls:number;wasted_ms:number;wasted_tokens:number;tools:string[];clients:string[];last_at:number;examples:{trace_id?:string;tool:string;at:number}[]};
type Totals={calls:number;errors:number;error_percent:number|null;blocked:number;avoidable_calls:number;avoidable_percent:number|null;p50_ms:number|null;p95_ms:number|null;answer_tokens:number};
type Group=Pick<Totals,'calls'|'errors'|'error_percent'|'p50_ms'|'answer_tokens'>&{name:string};
type Review={hours:number;summary:Totals;trend:{verdict:string;previous:Totals};findings:Finding[];findings_total:number;clients:Group[]};
const percent=(n:number|null)=>n==null?'—':Math.round(n*10)/10+'%';

/** The same review agents get from nexus_review. */
// Findings start with the technical tool name when a tool failed.
const plainTitle=(title:string)=>title.replace(/^[a-z]+(?:_[a-z]+)+/,toolName);
export function ReviewView({age}:{age:string}){
 const hours=age==='all'?168:Number(age);
 const [data,Data]=useState<Review|null>(null),[client,Client]=useState(''),[clients,Clients]=useState<string[]>([]),[selected,Select]=useState(''),[error,ErrorText]=useState('');
 usePoll('/api/review?hours='+hours+(client?'&client='+encodeURIComponent(client):''),15000,(r:Review)=>{Data(r);ErrorText('');if(!client)Clients(r.clients.map(c=>c.name));},()=>ErrorText('The review is not answering. Anything shown is the last one received.'));
 if(!data)return <p role="status" className="p-3 text-sm text-muted-foreground">{error||'Reading the run log…'}</p>;
 const {summary:s,trend:{verdict,previous:p}}=data,finding=data.findings.find(f=>f.id===selected)??data.findings[0];
 const metrics=[['Calls',number(s.calls),number(p.calls)],['Avoidable calls',percent(s.avoidable_percent),percent(p.avoidable_percent)],['Failed calls',percent(s.error_percent),percent(p.error_percent)],['Tokens read',number(s.answer_tokens),number(p.answer_tokens)]];
 return <div className="min-w-0 space-y-3">
  {error&&<p role="alert" className="p-2 text-sm text-warning">{error}</p>}
  <MetricStrip aria-label="Agent review metrics">{metrics.map(([label,value,before])=><div key={label} className="nexus-kpi"><p className="text-xs text-muted-foreground">{label}</p><p className="nexus-kpi-value">{value}</p>{!['0','—'].includes(String(before))&&<p className="nexus-kpi-note">{before} before</p>}</div>)}</MetricStrip>
  <div className="nx-split">
   <Panel title="What to change" meta={words(verdict)+' than the period before · costliest first'} pad="none" actions={<select aria-label="Agent client" className="nx-input" value={client} onChange={e=>{Client(e.target.value);Select('');}}><option value="">All clients</option>{clients.map(c=><option key={c}>{c}</option>)}</select>}>
    <ScrollRegion primary aria-label="Review findings"><table className="w-full min-w-[380px] text-left"><thead><tr>{['Habit','Times','Avoidable','Time lost'].map((h,i)=><th key={h} className={i?'num':undefined}>{h}</th>)}</tr></thead><tbody>{data.findings.map(f=><tr key={f.id} className="border-b" aria-selected={finding?.id===f.id}><td><button className="nx-open" onClick={()=>Select(f.id)}>{plainTitle(f.title)}</button></td><td className="num">{number(f.count)}</td><td className="num">{number(f.wasted_calls)}</td><td className="num">{seconds(f.wasted_ms)}</td></tr>)}</tbody></table>{!data.findings.length&&<p className="p-3 text-sm text-muted-foreground">Nothing to improve in this period.</p>}</ScrollRegion>
   </Panel>
   <Panel title={finding?plainTitle(finding.title):'Details'} pad="none">
    {finding?<><p className="px-3 py-3 text-sm">{finding.fix}</p><dl className="border-t">{[['Tools',finding.tools.map(t=>toolName(t)).join(', ')],['Clients',finding.clients.join(', ')],['Last seen',time(finding.last_at)],...(finding.wasted_tokens?[['Tokens read (est.)',number(finding.wasted_tokens)]]:[])].map(([k,v])=><div key={k} className="ops-fact"><dt>{k}</dt><dd className="break-words">{v}</dd></div>)}</dl>
     <div className="border-t px-3 py-2 text-[13px]">{finding.examples.filter(e=>e.trace_id).map(e=><a key={e.trace_id} className="block text-signal hover:underline" href={'#/activity/calls/'+e.trace_id}>{toolName(e.tool)}, {time(e.at)}</a>)}</div></>:<p className="p-2 text-sm text-muted-foreground">Select a habit.</p>}
   </Panel>
  </div>
 </div>;
}
