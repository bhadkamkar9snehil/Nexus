import {useEffect,useState} from 'react';
import {Button} from './upstream/button';
import {many,number} from './data';
import {api,field} from './mail';
import {Field} from './pickers';
import type {HostPolicy} from './fleet-types';
export const hostDefault:HostPolicy={maxConcurrent:4,maxCpuPercent:100,minFreeRamMiB:0,maxTurnsPerHour:null,maxTokensPerHour:null};
type Capacity={observation:{cpuPercent:number|null;freeRamMiB:number;totalRamMiB:number;gpus:{index:number;freeMiB:number;totalMiB:number;utilization:number}[]};reservations:{id:string;agent:string;ramMiB:number;gpuMiB:number}[];budget:{turns:number;reportedTokens:number;unknownUsage:number;reasons:string[]};profiles:Record<string,string[]>};
export function CapacityControls({policy,change}:{policy:HostPolicy;change:(p:HostPolicy)=>void}){
 const [v,V]=useState<Capacity|null>(null),[error,ErrorState]=useState('');
 async function refresh(){try{V(await api('/api/fleet/capacity'));ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Capacity unavailable')}}
 useEffect(()=>{void refresh();const t=setInterval(()=>void refresh(),5000);return()=>clearInterval(t)},[]);
 return <div className="nx-form">
 {error&&<p role="alert" className="text-xs">{error}</p>}
 {v&&<><p>{[v.observation.cpuPercent!==null&&"CPU at "+v.observation.cpuPercent+"%",(v.observation.freeRamMiB/1024).toFixed(1)+" GB memory free",many(v.reservations.length,"running agent"),many(v.budget.turns,"turn")+" in the last hour",number(v.budget.reportedTokens)+" tokens reported",v.budget.unknownUsage&&v.budget.unknownUsage+" turns did not report tokens"].filter(Boolean).join(" · ")}</p>{v.observation.gpus.map(g=><p key={g.index} >GPU {g.index}: {g.freeMiB} / {g.totalMiB} MiB free; {g.utilization}% utilization</p>)}{Object.entries(v.profiles).filter(([,r])=>r.length).map(([id,r])=><p key={id}>{id}: {r.join('; ')}</p>)}</>}
 <div className="nx-grid">{([{k:'maxConcurrent',label:'Agents running at once',max:16,min:1},{k:'maxCpuPercent',label:'Most CPU to use (%)',max:100,min:1},{k:'minFreeRamMiB',label:'Memory to keep free (MB)',max:1048576,min:0},{k:'maxTurnsPerHour',label:'Turns per hour',max:10000,min:1},{k:'maxTokensPerHour',label:'Reported tokens per hour',max:100000000,min:1}] as const).map(({k,label,max,min})=><Field key={k} label={label}><input type="number" className={field} placeholder="No limit" min={min} max={max} value={policy[k]??''} onChange={e=>change({...policy,[k]:e.target.value===''?null:Number(e.target.value)})}/></Field>)}</div>
 <p className="nw-muted">Only work that Nexus starts here counts. Your provider's own allowance is not known.</p>
 </div>;
}
type ReplayScore={strategy:string;matched:number;changed:number;unroutable:number;acceptanceRate:number|null;medianDurationMs:number|null;durationSamples:number;medianTokens:number|null;tokenSamples:number;medianReportedCostUsd:number|null;costSamples:number;ci:Record<string,number>;ciSamples:number;reworkSamples:number;steeredSamples:number;overrides:Record<string,number>}; type Replay={revision:number;evidenceHash:string;minSamples:number;groups:{kind:string;samples:number;baseline:string|null;recommendation:string|null;reason:string;baselineReplay:ReplayScore;alternatives:ReplayScore[]}[];history:{id:string;action:string;state:string;appliedRevision:number}[];limitations:string};
export function ReplayPanel({dirty,onChange}:{dirty:boolean;onChange:()=>Promise<void>}){
 const [v,V]=useState<Replay|null>(null),[error,ErrorState]=useState(''),[busy,Busy]=useState(false);
 async function refresh(){try{V(await api('/api/fleet/policy-replay'));ErrorState('')}catch(e){ErrorState(e instanceof Error?e.message:'Replay unavailable')}}
 useEffect(()=>{void refresh()},[]);
 async function control(action:string,kind?:string,strategy?:string){if(!v||dirty||!confirm('Apply this routing policy change?'))return;Busy(true);try{await api('/api/fleet/policy-change',{action,kind,strategy,revision:v.revision,evidenceHash:v.evidenceHash,confirm:true});await onChange();await refresh()}catch(e){ErrorState(e instanceof Error?e.message:'Change failed')}finally{Busy(false)}}
 return <div className="nx-form">
 {error&&<p >{error}</p>}
 {v&&<>{!v.groups.length&&<p >No reviewed tasks yet, so there is nothing to compare.</p>}{v.groups.map(g=><div className="nx-entry" key={g.kind}><p className="font-semibold">{g.kind}: {g.samples} records / baseline {g.baseline??'Mixed'}</p>{[g.baselineReplay,...g.alternatives].map((a,i)=><div key={i} ><p>{i===0?'Current policy':a.strategy}: {a.matched} matched, {a.changed} unknown alternatives, {a.unroutable} unroutable; acceptance {a.acceptanceRate===null?'Unknown':Math.round(a.acceptanceRate*100)+'%'}</p><p>Median runtime {a.medianDurationMs??'Unknown'} ms ({a.durationSamples}); tokens {a.medianTokens??'Unknown'} ({a.tokenSamples}); reported USD {a.medianReportedCostUsd?.toFixed(4)??'Unknown'} ({a.costSamples})</p><p>CI {a.ciSamples?Object.entries(a.ci).map(([k,n])=>k+': '+n).join(', '):'Unknown'}; rework {a.reworkSamples}; steering {a.steeredSamples}; {Object.entries(a.overrides).map(([k,n])=>k.replaceAll('_',' ')+': '+n).join(', ')}</p></div>)}<p >{g.reason}</p>{g.recommendation&&<Button size="sm" disabled={dirty||busy} onClick={()=>control('promote',g.kind,g.recommendation!)}>Promote {g.recommendation}</Button>}</div>)}<p className="nw-muted">{v.limitations}</p>{v.history.map(h=><p key={h.id} >{h.action} / revision {h.appliedRevision} / {h.state}</p>)}{v.history[0]?.state==='applied'&&<Button size="sm" variant="outline" disabled={dirty||busy||v.revision!==v.history[0].appliedRevision} onClick={()=>control('rollback')}>Restore the previous rules</Button>}</>}
 </div>;
}
