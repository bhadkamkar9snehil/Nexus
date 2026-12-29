// How long recorded calls took, and when, as bars on one time axis.
import type {Run} from './data';
const tone=(s:string)=>s==='error'?'danger':s==='blocked'||s==='unconfirmed'?'warning':s==='passed'?'success':s==='running'?'active':'neutral';
export const recordedDuration=(r:Run,now?:number)=>r.ms!=null?Math.max(0,r.ms):r.status==='running'&&now!=null?Math.max(0,now-r.started):null;
export function runTimeAxis(runs:Run[],now?:number){
 const start=runs.length?Math.min(...runs.map(r=>r.started)):0;
 const end=Math.max(start,...runs.map(r=>r.started+(recordedDuration(r,now)??0)));
 return {start,end,span:Math.max(1,end-start)};
}
export function RunTimingBar({run,axis,now}:{run:Run;axis:ReturnType<typeof runTimeAxis>;now?:number}){
 const ms=recordedDuration(run,now);
 return <span aria-hidden className="relative mt-1 block h-1.5 overflow-hidden bg-surface-3">{ms!=null&&<span className="nf-timing absolute h-full min-w-px" data-tone={tone(run.status)} style={{background:'currentColor',left:(run.started-axis.start)/axis.span*100+'%',width:ms/axis.span*100+'%'}}/>}</span>;
}
