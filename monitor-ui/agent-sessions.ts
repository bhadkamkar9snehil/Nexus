// Calls put together as the work of one agent: one connection, until it rests for half an hour.
import type {Run} from './data';
export const REST=30*60000;
export type Work={id:string;client:string;agent?:string;folder?:string;runs:Run[];started:number;ended:number;failed:number;running:boolean;computers:string[];changed:{path:string;tool:string;at:number;device?:string}[];messages:number};
const CHANGES=new Set(['write_file','edit_file','append_file','copy_file','move_file','create_directory','upload_file','transfer_file','replace_in_files','change_files','map_files','build_diagram']);
export const isBad=(r:Run)=>r.status==='error'||r.status==='blocked';
const appOf=(agent:string)=>agent.replace(/-[0-9a-f]{6}$/,'');
const endOf=(r:Run)=>r.started+(r.ms??0);
function describe(id:string,runs:Run[]):Work{
 const last=runs[runs.length-1],newest=[...runs].reverse(),named=newest.find(r=>r.agentId),changed=new Map<string,Work['changed'][number]>();
 for(const r of runs)if(CHANGES.has(r.tool)&&r.target&&r.status==='passed'&&r.outcome!=='preview')for(const path of r.paths??[r.target])changed.set((r.device??'')+path,{path,tool:r.tool,at:r.started,device:r.device});
 return {id,client:named?.agentId?appOf(named.agentId):last.client??'Unknown',agent:named?.agentId,folder:newest.find(r=>r.folder)?.folder,runs,started:runs[0].started,ended:Math.max(...runs.map(endOf)),
  failed:runs.filter(isBad).length,running:runs.some(r=>r.status==='running'),computers:[...new Set(runs.flatMap(r=>r.device?[r.device]:[]))],changed:[...changed.values()].reverse(),messages:runs.filter(r=>r.tool==='message_agents').length};
}
/** Newest first. Records from before connections were noted go by client. */
export function agentSessions(runs:Run[]):Work[]{
 const streams=new Map<string,Run[]>();
 for(const r of runs){if(r.source==='peer'||!Number.isFinite(r.started))continue;const key=r.conn??'client:'+(r.client??'');const rows=streams.get(key);if(rows)rows.push(r);else streams.set(key,[r]);}
 const found:Work[]=[];
 for(const [key,rows] of streams){
  rows.sort((a,b)=>a.started-b.started);
  let from=0,end=endOf(rows[0]);
  for(let i=1;i<=rows.length;i++){
   if(i<rows.length&&rows[i].started-end<=REST){end=Math.max(end,endOf(rows[i]));continue;}
   found.push(describe(key+'@'+rows[from].started,rows.slice(from,i)));
   if(i<rows.length){from=i;end=endOf(rows[i]);}
  }
 }
 return found.sort((a,b)=>b.ended-a.ended);
}
