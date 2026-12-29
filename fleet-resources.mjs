import {reportedTokenCount} from './fleet-accounts.mjs';
// Host capacity observations and reservations. This is an admission policy, not OS isolation.
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile),MiB=1024*1024,cache=new Map(),active=new Map();
const int=(v,min,max,name)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw Error('Invalid '+name);return v};
export function resourcePolicy(raw={}){
 return {maxConcurrent:int(raw.maxConcurrent??4,1,16,'host concurrent turns'),maxCpuPercent:int(raw.maxCpuPercent??100,1,100,'CPU ceiling'),minFreeRamMiB:int(raw.minFreeRamMiB??0,0,1048576,'RAM floor'),maxTurnsPerHour:raw.maxTurnsPerHour==null?null:int(raw.maxTurnsPerHour,1,10000,'host hourly turns'),maxTokensPerHour:raw.maxTokensPerHour==null?null:int(raw.maxTokensPerHour,1,100000000,'host reported tokens')};
}
export function resourceRequest(raw={}){
 return {ramMiB:int(raw.ramMiB??0,0,1048576,'RAM request'),gpuMiB:int(raw.gpuMiB??0,0,1048576,'GPU request'),gpuIndex:int(raw.gpuIndex??0,0,31,'GPU index'),exclusive:Array.isArray(raw.exclusive)&&raw.exclusive.length<=8&&raw.exclusive.every(v=>typeof v==='string'&&/^[a-z0-9][a-z0-9_.:-]{0,79}$/.test(v))?[...new Set(raw.exclusive)].sort():raw.exclusive==null?[]:(()=>{throw Error('Invalid exclusive resources')})()};
}
const cpus=()=>os.cpus().reduce((a,c)=>{const t=c.times;a.total+=Object.values(t).reduce((n,v)=>n+v,0);a.idle+=t.idle;return a},{total:0,idle:0});
// macOS keeps almost no memory "free": it holds inactive pages it gives back at once, so count those too.
async function freeRamMiB(){
 if(process.platform==='darwin')try{
  const {stdout}=await exec('/usr/bin/vm_stat',{timeout:2000}),size=Number(stdout.match(/page size of (\d+)/)[1]);
  const pages=['free','speculative','inactive'].reduce((n,k)=>n+Number(stdout.match(RegExp('Pages '+k+':\\s+(\\d+)'))[1]),0);
  return Math.floor(pages*size/MiB);
 }catch{}
 return Math.floor(os.freemem()/MiB);
}
export async function observeResources(root,{now=Date.now(),gpu=false}={}){
 const prev=cache.get(root);
 if(prev&&now>=prev.at&&now-prev.at<3000&&(!gpu||prev.gpuObserved))return prev;
 const a=cpus();await new Promise(r=>setTimeout(r,150));const b=cpus(),delta=b.total-a.total;
 const cpu=delta>0?Math.max(0,Math.min(100,Math.round(100*(1-(b.idle-a.idle)/delta)))):null;
 let gpus=[];
 if(gpu)try{
  const {stdout}=await exec('nvidia-smi',['--query-gpu=index,memory.total,memory.free,utilization.gpu','--format=csv,noheader,nounits'],{windowsHide:true,timeout:2000,maxBuffer:16384});
  gpus=stdout.trim().split(/\r?\n/).flatMap(l=>{const [index,totalMiB,freeMiB,utilization]=l.split(',').map(s=>Number(s.trim()));return [index,totalMiB,freeMiB,utilization].every(Number.isFinite)?[{index,totalMiB,freeMiB,utilization}]:[]});
 }catch{}
 const result={at:now,cpuPercent:cpu,logicalCpus:os.cpus().length,totalRamMiB:Math.floor(os.totalmem()/MiB),freeRamMiB:await freeRamMiB(),gpus,gpuObserved:gpu,source:'local OS observations; not guaranteed resource isolation'};
 cache.set(root,result);return result;
}
function runs(root){return [...(active.get(root)?.values()??[])];}
export function resourceReasons(policy,request,observation,reservations){
 const reasons=[];
 if(reservations.length>=policy.maxConcurrent)reasons.push('host concurrency limit');
 if(policy.maxCpuPercent<100&&(observation.cpuPercent==null||observation.cpuPercent>policy.maxCpuPercent))reasons.push('host CPU capacity unavailable');
 const ram=reservations.reduce((n,r)=>n+r.ramMiB,0);
 if(!Number.isFinite(observation.freeRamMiB)||observation.freeRamMiB-policy.minFreeRamMiB-ram<request.ramMiB)reasons.push('host RAM capacity unavailable');
 if(request.gpuMiB){const g=observation.gpus.find(g=>g.index===request.gpuIndex),reserved=reservations.filter(r=>r.gpuIndex===request.gpuIndex).reduce((n,r)=>n+r.gpuMiB,0);if(!g||g.freeMiB-reserved<request.gpuMiB)reasons.push('GPU capacity unavailable or unknown');}
 if(reservations.some(r=>r.exclusive.some(x=>request.exclusive.includes(x))))reasons.push('exclusive host resource reserved');
 return reasons;
}
export async function resourceView(root,policy,profiles,{observe=observeResources}={}){
 const observation=await observe(root,{gpu:profiles.some(p=>p.resources?.gpuMiB>0)}),reservations=runs(root);
 return {policy,observation,reservations:reservations.map(r=>({...r})),profiles:Object.fromEntries(profiles.map(p=>[p.id,resourceReasons(policy,p.resources??resourceRequest(),observation,reservations)]))};
}
export async function reserveResources(root,id,profile,policy,{observe=observeResources}={}){
 const request=profile.resources??resourceRequest(),observation=await observe(root,{gpu:request.gpuMiB>0});
 const reasons=resourceReasons(policy,request,observation,runs(root));if(reasons.length)throw Error(reasons.join('; '));
 if(!active.has(root))active.set(root,new Map());
 active.get(root).set(id,{...request,id,agent:profile.id});
 return ()=>{const m=active.get(root);m?.delete(id);if(!m?.size)active.delete(root)};
}
export function hostBudget(policy,rows,promptChars,now=Date.now()){
 const since=now-3600000,starts=rows.filter(r=>r.state==='started'&&r.at>=since),ends=rows.filter(r=>r.state!=='started'&&r.at>=since),known=ends.filter(r=>reportedTokenCount(r)!==null);
 const reportedTokens=known.reduce((n,r)=>n+reportedTokenCount(r),0);
 const unknownUsage=ends.length-known.length+starts.filter(r=>!rows.some(e=>e.id===r.id&&e.state!=='started')).length;
 const reasons=[];
 if(policy.maxTurnsPerHour!=null&&starts.length>=policy.maxTurnsPerHour)reasons.push('host hourly turn budget');
 if(policy.maxTokensPerHour!=null&&(unknownUsage||reportedTokens+Math.ceil(promptChars/3)>policy.maxTokensPerHour))reasons.push('host token budget unavailable or exceeded');
 return {turns:starts.length,reportedTokens,unknownUsage,maxTokensPerHour:policy.maxTokensPerHour,remainingReportedTokens:policy.maxTokensPerHour==null||unknownUsage?null:Math.max(0,policy.maxTokensPerHour-reportedTokens),reasons,providerCost:'unknown',scope:'managed local Nexus turns'};
}
