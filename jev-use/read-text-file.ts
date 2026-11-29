import {realpath,lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {missing,readBounded,utf8,sha256,pageUnits} from './file-io.js';

export function fileRoots(envName:string) {
  return process.env[envName]?.split(';').map(s=>s.trim()).filter(Boolean) ??
    [join(homedir(),'Documents'),join(homedir(),'Downloads')];
}
export function protectedPath(path:string) {
  return /(^|[\\/])(?:\.git|secrets|ChromeProfile|EdgeProfile|node_modules|\.nexus-transfer-[^\\/]*)(?:[\\/]|$)/i.test(path) ||
    /(^|[\\/])(?:\.env(?:\.[^\\/]*)?|runs\.jsonl)(?:[\\/]|$)/i.test(path) ||
    /\.(?:pem|p12|pfx|key)$/i.test(path);
}
function within(root:string,path:string) {
  const part=relative(root,path);
  return part==='' || (part!=='..' && !part.startsWith('..'+sep) && !isAbsolute(part));
}
async function resolvePath(path:string,mayBeNew:boolean) {
  try { return await realpath(path); }
  catch(error) {
    if (!mayBeNew || !missing(error)) throw error;
    // Do not treat a dangling symlink as a new file.
    const existing=await lstat(path).catch(e=>{if(!missing(e))throw e;return null});
    if(existing)throw new Error('Destination is an unresolved link');
    return join(await realpath(dirname(path)),basename(path));
  }
}
/** Resolve both roots and targets, including junctions. Never follow a path outside the grant. */
export async function guardPath(path:string,allowedRoots:string[]|undefined,envName:string,mayBeNew=false) {
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))throw new Error('path must be absolute');
  if(process.platform==='win32'&&(/^[\\/]{2}[?.][\\/]/.test(path)||path.slice(2).includes(':')))throw new Error('Device paths and NTFS streams are not supported');
  if(protectedPath(path))throw new Error('Protected file path');
  const roots=allowedRoots??fileRoots(envName);
  if(!roots.length||roots.some(r=>!isAbsolute(r)))throw new Error('Invalid roots');
  const resolved=await resolvePath(path,mayBeNew);
  if(protectedPath(resolved))throw new Error('Protected file path');
  for(const root of roots){
    const anchor=await realpath(root).catch(()=>null);
    if(anchor&&within(anchor,resolved))return resolved;
  }
  throw new Error('Path outside allowed roots');
}

export async function readTextFile(options:{path:string;offset?:number;length?:number;allowedRoots?:string[];maxChars?:number}) {
  const {path,offset=0,length=100}=options;
  if(!Number.isSafeInteger(offset)||Math.abs(offset)>1_000_000)throw new Error('Invalid offset');
  if(!Number.isSafeInteger(length)||length<1||length>250)throw new Error('Invalid length');
  const resolved=await guardPath(path,options.allowedRoots,'NEXUS_READ_ROOTS');
  if(process.env.NEXUS_FLEET_AGENT&&process.env.NEXUS_FLEET_PROJECT){
    const workspace=process.env.NEXUS_FLEET_WORKSPACE;
    if(!workspace)throw new Error('Project file retrieval requires an assigned workspace');
    await guardPath(resolved,[workspace],'NEXUS_READ_ROOTS');
  }
  const buffer=await readBounded(resolved,8*1024*1024,'File exceeds 8 MiB; use search_local');
  if(buffer.includes(0)&&/\.(?:docx|xlsx|pdf)$/i.test(resolved))throw new Error('Binary file; use nexus_read_document for .docx, .xlsx and .pdf');
  const text=utf8(buffer),lines=text.length?text.split(/\r\n|\n|\r/):[];
  if(lines.length&&/(?:\r\n|\r|\n)$/.test(text))lines.pop();
  const first=offset<0?Math.max(0,lines.length+offset):offset;
  const {start,units_read,total,unit_truncated,...page}=pageUnits(lines,first,length,'\n',options.maxChars);
  return {status:'done',path:resolved,start_line:start+1,total_lines:total,lines_read:units_read,
    sha256:sha256(text),...page,line_truncated:unit_truncated,decisions:0};
}
