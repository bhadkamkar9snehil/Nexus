// Nexus passes its own installer between the owner's computers, so one download from the internet serves all of them.
// Only own computers over Tailscale may ask (the same rule as remote tools). The receiving updater checks the file against the
// SHA-256 of the published release, so a peer is a faster source and never a trusted one.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {join} from 'node:path';
import {accountFolder} from './data-folder.mjs';
import {toolsPeer,ownRoutes} from './peers.mjs';
import {ownDevice} from './jev-use/remote-host.mjs';
import {currentVersion,isNewer} from './version.mjs';
import {checkForUpdate} from './auto-update.mjs';

const PATH='/peer/installer',NAME=/^Nexus-Harness-Setup-\d+\.\d+\.\d+-(windows-x64\.exe|macos-arm64\.tar\.gz)$/,SHA=/^[0-9a-f]{64}$/;
const FIND_MS=3000,NUDGE_GAP_MS=60_000;
const stagedFolder=()=>join(accountFolder(),'staged');
const hashes=new Map();
async function sha256(path,{size,mtimeMs}){
 const key=[path,size,mtimeMs].join('|');
 if(!hashes.has(key)){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path))hash.update(chunk);
  hashes.clear();hashes.set(key,hash.digest('hex'));
 }
 return hashes.get(key);
}
async function stagedInstaller(folder,file,checksum){
 if(!NAME.test(file??'')||!SHA.test(checksum??''))return null;
 const path=join(folder,file),info=await stat(path).catch(()=>null);
 return info?.isFile()&&await sha256(path,info)===checksum?{path,size:info.size}:null;
}
const wholeOffset=(value,size)=>Number.isSafeInteger(value)&&value>=0&&value<size?value:null;
let nudgedAt=0;
async function nudged(root,version,check){
 const {version:own,source}=await currentVersion(root);
 if(source!=='installed'||!isNewer(version,own)||Date.now()-nudgedAt<NUDGE_GAP_MS)return false;
 nudgedAt=Date.now();void check(root).catch(()=>{});
 return true;
}
/** POST /peer/installer: has (is this exact file here), get (send it from an offset) or update (a newer version is out: check now). */
export async function handlePeerInstaller(root,remoteIp,authorization,body,{run,folder=stagedFolder(),check=checkForUpdate}={}){
 const {status}=await toolsPeer(root,authorization);
 if(status!==200)return {status,json:{error:'Not one of this owner\'s computers'}};
 if(!await ownDevice(remoteIp,run))return {status:403,json:{error:'Installers pass only between your own computers over Tailscale'}};
 const {action,file,sha256:checksum,offset=0,version}=body??{};
 if(action==='update')return {status:200,json:{checking:await nudged(root,version,check)}};
 if(action!=='has'&&action!=='get')return {status:400,json:{error:'action has, get or update required'}};
 const found=await stagedInstaller(folder,file,checksum);
 if(!found)return {status:404,json:{error:'This installer is not here'}};
 if(action==='has')return {status:200,json:{size:found.size}};
 const from=wholeOffset(offset,found.size);
 return from===null?{status:416,json:{error:'Invalid offset'}}:{status:200,file:{...found,from}};
}
const ask=(peer,body,fetcher,signal)=>fetcher(peer.url+PATH,{method:'POST',redirect:'error',signal,
 headers:{'Content-Type':'application/json',Authorization:'Bearer '+peer.token},body:JSON.stringify(body)});
/** The installer from the first own computer that has it, as {response, size, peer}, or null. */
export async function installerFromPeer(root,{file,sha256:checksum,offset=0},fetcher=fetch){
 if(!NAME.test(file??'')||!SHA.test(checksum??''))return null;
 const has=async peer=>{
  const reply=await ask(peer,{action:'has',file,sha256:checksum},fetcher,AbortSignal.timeout(FIND_MS));
  if(!reply.ok)throw Error('absent');
  return {peer,size:(await reply.json()).size};
 };
 const found=await Promise.any((await ownRoutes(root)).map(has)).catch(()=>null);
 if(!found||wholeOffset(offset,found.size)===null)return null;
 const response=await ask(found.peer,{action:'get',file,sha256:checksum,offset},fetcher).catch(()=>null);
 return response?.ok?{response,size:found.size,peer:found.peer.name}:null;
}
/** After a start on a new version: tell the owner's other computers, so they update now instead of at their next check. */
export async function announceVersion(root,{fetcher=fetch}={}){
 const {version,source}=await currentVersion(root);
 if(source!=='installed')return [];
 const tell=async peer=>(await ask(peer,{action:'update',version},fetcher,AbortSignal.timeout(FIND_MS))).ok?peer.name:null;
 return (await Promise.all((await ownRoutes(root)).map(peer=>tell(peer).catch(()=>null)))).filter(Boolean);
}
