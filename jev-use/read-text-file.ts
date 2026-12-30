import {realpath,lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {missing,readBounded,decodeText,readLargeLines,sha256,pageUnits} from './file-io.js';
import {stat} from 'node:fs/promises';
import {codeMap,findPart} from './code-map.js';

export function fileRoots(envName:string) {
  return process.env[envName]?.split(';').map(s=>s.trim()).filter(Boolean) ??
    [join(homedir(),'Documents'),join(homedir(),'Downloads')];
}
/** Folders that are huge or generated. Searches skip them by default; they are not secret. */
export const noisyPath=(path:string)=>/(^|[\\/])(?:\.git|ChromeProfile|EdgeProfile|node_modules|\.nexus-transfer-[^\\/]*)(?:[\\/]|$)/i.test(path);
/** The owner's own agents reach every file their user account can (owner direction 2026-12-27). Configured roots still narrow access. */
export function fullAccess(envName='NEXUS_READ_ROOTS') {
  return ['NEXUS_READ_ROOTS','NEXUS_WRITE_ROOTS'].includes(envName)&&process.env[envName]===undefined&&
    process.env.NEXUS_FILE_ACCESS!=='limited';
}
/** Names left out of listings and searches when access is limited. */
export const hiddenPath=(path:string)=>!fullAccess()&&protectedPath(path);
export function protectedPath(path:string) {
  return /(^|[\\/])(?:\.git|secrets|ChromeProfile|EdgeProfile|node_modules|\.nexus-transfer-[^\\/]*)(?:[\\/]|$)/i.test(path) ||
    /(^|[\\/])(?:\.env(?:\.[^\\/]*)?|runs\.jsonl)(?:[\\/]|$)/i.test(path) ||
    /\.(?:pem|p12|pfx|key)$/i.test(path);
}
function within(root:string,path:string) {
  const part=relative(root,path);
  return part==='' || (part!=='..' && !part.startsWith('..'+sep) && !isAbsolute(part));
}
async function resolvePath(path:string,mayBeNew:boolean):Promise<string> {
  try { return await realpath(path); }
  catch(error) {
    if (!mayBeNew || !missing(error)) throw error;
    // Do not treat a dangling symlink as a new file.
    const existing=await lstat(path).catch(e=>{if(!missing(e))throw e;return null});
    if(existing)throw new Error('Destination is an unresolved link');
    const parent=dirname(path);
    // Folders that do not exist yet are created by the write itself, after this check.
    return join(await (missing(await lstat(parent).catch(e=>e))&&parent!==path?resolvePath(parent,true):realpath(parent)),basename(path));
  }
}
/** Resolve both roots and targets, including junctions. Never follow a path outside the grant. */
export async function guardPath(path:string,allowedRoots:string[]|undefined,envName:string,mayBeNew=false) {
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))throw new Error('path must be absolute');
  if(process.platform==='win32'&&(/^[\\/]{2}[?.][\\/]/.test(path)||path.slice(2).includes(':')))throw new Error('Device paths and NTFS streams are not supported');
  if(!allowedRoots&&fullAccess(envName))return resolvePath(path,mayBeNew);
  if(protectedPath(path))throw new Error('Protected file path');
  const roots=allowedRoots??fileRoots(envName);
  if(!roots.length||roots.some(r=>!isAbsolute(r)))throw new Error('Invalid roots');
  const resolved=await resolvePath(path,mayBeNew);
  if(protectedPath(resolved))throw new Error('Protected file path');
  for(const root of roots){
    const anchor=await realpath(root).catch(()=>null);
    if(anchor&&within(anchor,resolved))return resolved;
  }
  throw new Error('Path outside allowed roots: '+roots.join('; ')+'. '+(process.env[envName]?envName+' limits this installation.':'NEXUS_FILE_ACCESS=limited keeps this session to them.'));
}

/** The names in a file with their lines, instead of its text. */
async function outline(path:string,text:string) {
  const map=await codeMap(path,text);
  if(!map)throw new Error('outline is not possible for this kind of file; read it by lines');
  return {status:'done',path,language:map.language,total_lines:text.split('\n').length,parts:map.parts.length,outline:map.parts.slice(0,800).map(one=>`${one.line}-${one.last} ${one.kind} ${one.name}`).join('\n'),truncated:map.parts.length>800,sha256:sha256(text),decisions:0};
}
type ReadOptions={path:string;symbol?:string;outline?:boolean;offset?:number;length?:number;allowedRoots?:string[];maxChars?:number};
/** One function, class or section: where it stands and which lines to show. */
async function linesOfPart(path:string,text:string,{symbol,offset,length}:ReadOptions) {
  if(offset!==undefined)throw new Error('symbol cannot be used with offset');
  const part=await findPart(path,text,symbol!);
  return {shown:{symbol:part.name,kind:part.kind,last_line:part.last},offset:part.line-1,length:Math.min(length??2000,part.last-part.line+1)};
}
export async function readTextFile(options:ReadOptions) {
  const {path,offset=0,length=100}=options,byName=options.symbol!==undefined||options.outline===true;
  if(!Number.isSafeInteger(offset)||Math.abs(offset)>1_000_000)throw new Error('Invalid offset');
  if(!Number.isSafeInteger(length)||length<1||length>2000)throw new Error('Invalid length');
  const resolved=await guardPath(path,options.allowedRoots,'NEXUS_READ_ROOTS');
  if((await stat(resolved)).size>8*1024*1024&&!byName)return {status:'done',path:resolved,...await readLargeLines(resolved,offset,length,options.maxChars),decisions:0};
  const buffer=await readBounded(resolved,8*1024*1024,'File grew past 8 MiB while opening; read it again');
  if(/\.(?:docx|xlsx|pdf)$/i.test(resolved))throw new Error('Binary file; use read_document for .docx, .xlsx and .pdf');
  const {text,encoding}=decodeText(buffer),lines=text.length?text.split(/\r\n|\n|\r/):[];
  if(options.outline)return outline(resolved,text);
  if(lines.length&&/(?:\r\n|\r|\n)$/.test(text))lines.pop();
  const wanted=options.symbol===undefined?{shown:{},offset:offset<0?Math.max(0,lines.length+offset):offset,length}:await linesOfPart(resolved,text,options);
  const {start,units_read,total,unit_truncated,...page}=pageUnits(lines,wanted.offset,wanted.length,'\n',options.maxChars);
  return {status:'done',path:resolved,...wanted.shown,start_line:start+1,total_lines:total,lines_read:units_read,
    sha256:sha256(text),encoding,...page,line_truncated:unit_truncated,decisions:0};
}
