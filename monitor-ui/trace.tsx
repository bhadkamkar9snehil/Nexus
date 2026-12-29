import {memo} from 'react';
import {BINS,type Trace as Bars} from './network';
/** The calls of the last hour as bars, failed ones on top. Drawn from recorded calls, without measuring the page. */
export const Trace=memo(function Trace({trace,step,height}:{trace:Bars;step:number;height:number}){
 const most=Math.max(4,...trace.ok.map((v,i)=>v+trace.bad[i])),unit=(height-2)/most;
 const path=(bad:boolean)=>(bad?trace.bad:trace.ok).map((v,i)=>v?`M${(i+.5)*step} ${(height-(bad?trace.ok[i]*unit:0)).toFixed(1)}v${(-v*unit).toFixed(1)}`:'').join('');
 return <svg className="dv-trace" width={BINS*step} height={height} aria-hidden="true"><path strokeWidth={step*.62} d={path(false)}/><path className="bad" strokeWidth={step*.62} d={path(true)}/></svg>;
});
