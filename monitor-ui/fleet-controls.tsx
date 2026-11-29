import {useEffect,useState} from 'react';
import {Activity,Network} from 'lucide-react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {api,field} from './mail';
export type AccountConfig={id:string;runtime:string;maxConcurrent:number;maxTurnsPerHour:number|null;maxTokensPerHour:number|null};
export type RoutingRule={project:string|null;kind:string|null;strategy:string|null;allowedRuntimes:string[]|null;allowedPeers:string[]|null;requireKnownQuota:boolean;denyFull:boolean};
export type AccountSummary={key:string;runtime:string;id:string;observedTokens:number;observedTurns:number;activeRuns:number;unknownUsage:number;coverage:string;unreachablePeers:string[];contributions:{peer:string;conflict:boolean;snapshot:{observedAt:number;reportedTokens:number;turns:number;maxConcurrent:number}}[]};
const runtimes=['claude','codex','hermes'],kinds=['chat','research','plan','implement','test','review','other'];
const Field=({label,children}:{label:string;children:React.ReactNode})=><label className="block space-y-1 text-xs font-medium"><span>{label}</span>{children}</label>;
const cell='border-b p-2 text-left align-top';
const optionalNumber=(v:string)=>v===''?null:Number(v);
export function AccountControls({accounts,summary,change,inUse,peerCount}:{accounts:AccountConfig[];summary:AccountSummary[];change:(accounts:AccountConfig[])=>void;inUse:string[];peerCount:number}){
 const edit=(i:number,v:Partial<AccountConfig>)=>change(accounts.map((a,n)=>i===n?{...a,...v}:a));
 return <Panel icon={Activity} title="Shared subscription buckets" meta="Observed Nexus usage, not provider allowance" actions={<Button size="sm" variant="outline" disabled={accounts.length>=24} onClick={()=>change([...accounts,{id:'account-'+crypto.randomUUID().slice(0,8),runtime:'claude',maxConcurrent:1,maxTurnsPerHour:null,maxTokensPerHour:null}])}>Add account bucket</Button>}>
  <p className="text-sm">Use the same opaque bucket ID on each owner device for profiles that share a subscription. Do not enter email addresses, account numbers or credentials. Save with the profile settings.</p>
  <div className="mt-3 overflow-auto"><table className="w-full text-xs"><thead><tr>{['Bucket','Observed tokens / hour','Turns / hour','Active','Unknown usage','Coverage'].map(h=><th className={cell} key={h}>{h}</th>)}</tr></thead><tbody>{summary.map(a=><tr key={a.key}><td className={cell}>{a.key}</td><td className={cell}>{a.observedTokens.toLocaleString()}</td><td className={cell}>{a.observedTurns}</td><td className={cell}>{a.activeRuns}</td><td className={cell}>{a.unknownUsage}</td><td className={cell}>{a.coverage}{a.unreachablePeers.length>0&&<p>{a.unreachablePeers.join(', ')}</p>}<details className="mt-1"><summary>Device contributions</summary>{a.contributions.map(c=><p key={c.peer}>{c.peer}: {c.conflict?'Conflicting snapshot':c.snapshot.reportedTokens.toLocaleString()+' tokens'} · {new Date(c.snapshot.observedAt).toLocaleTimeString()}</p>)}</details></td></tr>)}</tbody></table></div>
  {!summary.length&&<p className="mt-2 text-sm text-muted-foreground">No configured account buckets observed. Refresh fleet for remote contributions.</p>}
  {accounts.map((a,i)=><div key={i} className="border p-3 mt-3 space-y-2"><div className="flex justify-between items-center"><p className="font-medium text-sm">{a.id}</p><Button size="sm" variant="outline" disabled={inUse.includes(a.id)} onClick={()=>change(accounts.filter((_,n)=>n!==i))}>Remove</Button></div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
   <Field label="Opaque bucket ID"><input className={field} value={a.id} disabled={inUse.includes(a.id)} onChange={e=>edit(i,{id:e.target.value})}/></Field>
   <Field label="Runtime"><select className={field} value={a.runtime} disabled={inUse.includes(a.id)} onChange={e=>edit(i,{runtime:e.target.value})}>{a.runtime==='antigravity'&&<option value="antigravity" disabled>Antigravity (suspended)</option>}{runtimes.map(r=><option key={r}>{r}</option>)}</select></Field>
   <Field label="Concurrent local turns"><input className={field} type="number" min={1} max={4} value={a.maxConcurrent} onChange={e=>edit(i,{maxConcurrent:Number(e.target.value)})}/></Field>
   <Field label="Local hourly turn budget"><input className={field} type="number" min={1} max={1000} value={a.maxTurnsPerHour??''} placeholder="No local cap" onChange={e=>edit(i,{maxTurnsPerHour:optionalNumber(e.target.value)})}/></Field>
   <Field label="Local hourly reported token budget"><input className={field} type="number" min={1} max={100000000} value={a.maxTokensPerHour??''} placeholder="No local cap" onChange={e=>edit(i,{maxTokensPerHour:optionalNumber(e.target.value)})}/></Field>
  </div></div>)}
  <p className="mt-3 text-xs text-muted-foreground">Provider quota and reset time remain unknown. Limits apply per device, not across all devices. Remote observations can be incomplete. No automatic paid fallback.</p>
 </Panel>;
}
const blank=():RoutingRule=>({project:null,kind:null,strategy:null,allowedRuntimes:null,allowedPeers:null,requireKnownQuota:false,denyFull:false});
export function PolicyControls({rules,change,revision}:{rules:RoutingRule[];change:(rules:RoutingRule[])=>void;revision:number}){
 const edit=(i:number,v:Partial<RoutingRule>)=>change(rules.map((r,n)=>n===i?{...r,...v}:r));
 return <Panel icon={Network} title="Coordinator routing policy" meta={'Configuration revision '+revision} actions={<Button size="sm" variant="outline" disabled={rules.length>=32} onClick={()=>change([...rules,blank()])}>Add rule</Button>}>
  <p className="text-sm">Rules apply from fleet default to task kind, project, and project task kind. Restrictions intersect. Save with the profile settings. A project label selects policy; it does not grant access.</p>
  {rules.map((r,i)=><div key={i} className="border p-3 mt-3 space-y-3"><div className="flex items-center justify-between"><p className="font-medium text-sm">{r.project||'All projects'} / {r.kind||'All kinds'}</p><Button variant="outline" size="sm" onClick={()=>change(rules.filter((_,n)=>n!==i))}>Remove rule</Button></div>
   <div className="grid gap-3 md:grid-cols-3"><Field label="Project scope"><input className={field} value={r.project??''} placeholder="All projects" onChange={e=>edit(i,{project:e.target.value||null})}/></Field><Field label="Task kind"><select className={field} value={r.kind??''} onChange={e=>edit(i,{kind:e.target.value||null})}><option value="">All kinds</option>{kinds.map(k=><option key={k}>{k}</option>)}</select></Field><Field label="Routing strategy"><select className={field} value={r.strategy??''} onChange={e=>edit(i,{strategy:e.target.value||null})}><option value="">Inherit</option><option value="priority">Priority</option><option value="fastest">Observed fastest</option><option value="lowest_tokens">Observed lowest tokens</option></select></Field>
    <Field label="Allowed peers (comma separated)"><input className={field} disabled={r.allowedPeers===null} value={r.allowedPeers?.join(',')??''} onChange={e=>edit(i,{allowedPeers:e.target.value.split(',')})}/></Field><label className="text-sm"><input type="checkbox" checked={r.allowedPeers!==null} onChange={e=>edit(i,{allowedPeers:e.target.checked?[]:null})}/> Restrict peers</label><label className="text-sm"><input type="checkbox" checked={r.allowedRuntimes!==null} onChange={e=>edit(i,{allowedRuntimes:e.target.checked?[...runtimes]:null})}/> Restrict runtimes</label></div>
   {r.allowedRuntimes!==null&&<div className="flex flex-wrap gap-3 text-sm">{runtimes.map(v=><label key={v}><input type="checkbox" checked={r.allowedRuntimes?.includes(v)} onChange={e=>edit(i,{allowedRuntimes:e.target.checked?[...(r.allowedRuntimes??[]),v]:(r.allowedRuntimes??[]).filter(x=>x!==v)})}/> {v}</label>)}</div>}
   <div className="flex flex-wrap gap-4 text-sm"><label><input type="checkbox" checked={r.requireKnownQuota} onChange={e=>edit(i,{requireKnownQuota:e.target.checked})}/> Require reported provider quota</label><label><input type="checkbox" checked={r.denyFull} onChange={e=>edit(i,{denyFull:e.target.checked})}/> Disallow Full execution</label></div>
  </div>)}
  {!rules.length&&<p className="mt-2 text-xs text-muted-foreground">No additional routing rules; profile restrictions still apply.</p>}
 </Panel>;
}
type Outcome={kind:string;target:string;runtime:string;model:string;samples:number;accepted:number;rejected:number;acceptanceRate:number;medianDurationMs:number|null;medianTokens:number|null;tokenSamples:number};
type Report={rows:Outcome[];recommendations:{kind:string;status:string;recommendation:string|null}[];minSamples:number;limitations:string};
export function OutcomesPanel(){
 const [report,Report]=useState<Report|null>(null),[error,ErrorState]=useState('');
 async function refresh(){try{Report(await api('/api/fleet/outcomes'));ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Outcomes unavailable')}}
 useEffect(()=>{void refresh();},[]);
 return <Panel icon={Activity} title="Routing outcome evidence" meta="Independent review records only" actions={<Button variant="outline" size="sm" onClick={refresh}>Refresh</Button>}>
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 {report&&<><div className="overflow-auto"><table className="w-full text-xs"><thead><tr>{['Kind','Agent / model','Reviewed','Accepted','Median runtime','Median tokens'].map(h=><th key={h} className={cell}>{h}</th>)}</tr></thead><tbody>{report.rows.map((r,i)=><tr key={i}><td className={cell}>{r.kind}</td><td className={cell}>{r.target} / {r.model}</td><td className={cell}>{r.samples}</td><td className={cell}>{Math.round(r.acceptanceRate*100)}%</td><td className={cell}>{r.medianDurationMs===null?'Unknown':Math.round(r.medianDurationMs/1000)+'s'}</td><td className={cell}>{r.medianTokens===null?'Unknown':r.medianTokens.toLocaleString()+' ('+r.tokenSamples+' samples)'}</td></tr>)}</tbody></table></div>
 {!report.rows.length&&<p className="text-sm text-muted-foreground mt-2">No independent review evidence recorded yet.</p>}
 <div className="mt-3 grid gap-2 sm:grid-cols-2">{report.recommendations.map(r=><div key={r.kind} className="border p-2 text-xs"><p className="font-medium">{r.kind}</p><p>{r.recommendation||r.status}</p></div>)}</div><p className="mt-2 text-xs text-muted-foreground">Minimum {report.minSamples} reviewed outcomes per candidate. {report.limitations}</p></>}
 </Panel>;
}
