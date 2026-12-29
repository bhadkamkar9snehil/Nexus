// The owner's devices, as Tailscale and Nexus see them together, and the actions on them.
import {useCallback,useMemo,useState} from 'react';
import {Laptop,Monitor,Server,Smartphone} from 'lucide-react';
import {apiUrl,type Run} from './data';
import {api,peerStatus,usePeerInfo,usePoll,type Info,type Peer} from './mail';

export type Device={name:string;os:string;address:string|null;online:boolean;mine:boolean;tags:string[];path:'direct'|'relayed'|'peer relay'|null;received:number;sent:number;networks:string[];offers_exit:boolean;is_exit:boolean;takes_files:boolean;last_seen:string|null;sign_in_expires:string|null;expired:boolean;nexus:string|null;actions:string[]};
export type Share={port:number;path:string|null;target:string;reach:'devices'|'internet';url:string|null};
export type Settings=Record<'use_names'|'use_networks'|'offer_exit'|'keep_local_network'|'block_incoming'|'auto_update'|'web_settings'|'ssh'|'app_connector'|'report_posture',boolean>&{exit:string|null;relay_port:string|null;networks:string[]};
export type Tailnet={this_device:Device&{version:string;newer:string|null;network:string|null;names_ready:boolean;https_ready:boolean;admin:boolean};settings:Settings|null;shared:Share[];warnings:string[];devices:Device[]};
/** One computer on the screens: its Tailscale side, its Nexus side, or both. */
export type Node={id:string;device?:Device;peer?:Peer;online:boolean;os:string};

export const systems:Record<string,string>={windows:'Windows',macOS:'macOS',linux:'Linux',iOS:'iOS',android:'Android',tvOS:'tvOS'};
export const deviceIcon=(os:string,name='')=>/^(iOS|android)$/.test(os)?Smartphone:os==='linux'?Server:os==='macOS'||/laptop|book/i.test(name)?Laptop:Monitor;
export const bytes=(n:number)=>n<1024?n+' B':n<1048576?Math.round(n/1024)+' KB':n<1073741824?(n/1048576).toFixed(n<10485760?1:0)+' MB':(n/1073741824).toFixed(1)+' GB';
const day=86400000;
export const daysLeft=(d:Device)=>d.expired?0:d.sign_in_expires?Math.ceil((Date.parse(d.sign_in_expires)-Date.now())/day):null;
export const signIn=(d:Device)=>{const n=daysLeft(d);return n==null?'No end date':n<=0?'Expired':n+(n===1?' day':' days');};
export const ago=(at:string|null)=>{if(!at)return 'Offline';const m=Math.max(0,Math.round((Date.now()-Date.parse(at))/60000));return m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' days ago';};
export const routes={lan:'Local network',tailscale:'Tailscale',relay:'Nexus relay'};
export const pathName=(n:Node)=>n.device?.path?({direct:'Direct',relayed:'Relayed','peer relay':'Through a device'})[n.device.path]:n.peer?.route?routes[n.peer.route]:'No traffic yet';
export const stateOf=(n:Node)=>n.device?(n.online?'Online':ago(n.device.last_seen)):peerStatus(n.peer!);

/** Paired computers and Tailscale devices, each once. Outside exit servers are only a choice on the Network view. */
function nodesOf(net:Tailnet|null,info:Info|null):Node[]{
 const left=new Map((info?.peers??[]).map(p=>[p.name,p]));
 const both=(net?.devices??[]).filter(d=>!d.tags.some(t=>t.includes('mullvad'))).map((device):Node=>{
  const peer=device.nexus?left.get(device.nexus):undefined;
  // A computer can be paired under two names. It is still one device; Access lists every pairing.
  for(const p of left.values())if(p===peer||p.url.includes('//'+device.address+':'))left.delete(p.name);
  return {id:device.name,device,peer,online:device.online,os:device.os};
 });
 const rest=[...left.values()].map((peer):Node=>({id:peer.name,peer,online:peer.online===true,os:(peer as {os?:string}).os??''}));
 const rank=(n:Node)=>Number(n.online)*4+Number(!!n.peer?.own)*2+Number(!!n.device?.mine);
 return [...both,...rest].sort((a,b)=>rank(b)-rank(a)||(b.device?.last_seen??'').localeCompare(a.device?.last_seen??'')||a.id.localeCompare(b.id));
}
export function useNetwork(){
 const [net,Net]=useState<Tailnet|null>(null),[problem,Problem]=useState(''),[asked,Asked]=useState(0);
 const {info,reload}=usePeerInfo();
 // Every read starts Tailscale's own program, so once a minute is enough. An action reads again at once.
 usePoll('/api/tailscale',60000,(r:Tailnet)=>{Net(r);Problem('');},e=>Problem((e as Error).message),asked);
 const refresh=useCallback(()=>{Asked(n=>n+1);void reload();},[reload]);
 const nodes=useMemo(()=>nodesOf(net,info),[net,info]);
 return {net,info,problem,nodes,refresh,ready:!!info&&(!!net||!!problem)};
}
export type Network=ReturnType<typeof useNetwork>;

/** Runs an action. What opens this computer or ends something is asked first, in the words of the service. */
export async function act<T=any>(path:string,body:object):Promise<T|undefined>{
 const first=await api(path,body);
 if(!first?.question)return first;
 return confirm(first.question)?api(path,{...body,confirm:true}):undefined;
}
export const onDevice=<T=any>(name:string,action:string,more:object={})=>act<T>('/api/device',{action,name,...more});
export const onTailscale=<T=any>(action:string,more:object={})=>act<T>('/api/tailscale',{action,...more});
export async function sendFile(name:string,file:File){
 const r=await fetch(apiUrl('/api/device/file?to='+encodeURIComponent(name)+'&file='+encodeURIComponent(file.name)),{method:'POST',headers:{'X-Nexus':'1','Content-Type':'application/octet-stream'},body:file}).catch(()=>{throw new Error('Nexus is not answering right now.');});
 const answer=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error(answer.error||'The file was not sent.');
 return answer as {sent:string;to:string;bytes:number};
}

// ---- Recorded calls, as small bar charts ----------------------------------------------------------------------------------
/** The computer at the other end of a call. */
export const computerOf=(r:Run)=>r.source==='peer'?r.peer:/^nexus-remote:(.+)/.exec(r.client??'')?.[1];
export const failed=(r:Run)=>r.status==='error'||r.status==='blocked';
export const isNode=(n:Node,name?:string)=>!!name&&(name===n.peer?.name||name===n.id);
export const HOUR=3600000,BINS=28;
export type Trace={ok:number[];bad:number[];count:number;failed:number};
export function traceOf(runs:Run[],now:number):Trace{
 const ok=Array(BINS).fill(0),bad=Array(BINS).fill(0);let count=0,wrong=0;
 for(const r of runs){const at=Math.floor((r.started-(now-HOUR))/HOUR*BINS);if(at<0)continue;count++;const f=failed(r);if(f)wrong++;(f?bad:ok)[Math.min(BINS-1,at)]++;}
 return {ok,bad,count,failed:wrong};
}
