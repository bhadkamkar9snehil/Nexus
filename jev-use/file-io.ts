import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {open,link,rename,unlink,lstat,stat,mkdir,copyFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

export const sha256 = (value: Buffer|string) => createHash('sha256').update(value).digest('hex');
export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

// Node's own windows-1252 decoder treats these 32 bytes as control characters.
const ANSI='\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178';
const ansiByte=(char:string)=>{
  const at=ANSI.indexOf(char),point=char.codePointAt(0)!;
  return at>=0?at+128:point<128||point>159&&point<256?point:-1;
};
export type TextEncoding='utf-8'|'utf-8-bom'|'utf-16le'|'utf-16be'|'windows-1252';
const BOM:Record<string,Buffer>={'utf-8-bom':Buffer.from([0xef,0xbb,0xbf]),'utf-16le':Buffer.from([0xff,0xfe]),'utf-16be':Buffer.from([0xfe,0xff])};
export const markOf=(bytes:Buffer)=>Object.keys(BOM).find(name=>bytes.subarray(0,BOM[name]!.length).equals(BOM[name]!)) as TextEncoding|undefined;
/** Windows tools write UTF-8, UTF-16 and ANSI text. Reads all of them and reports which, so an edit can write the same bytes back. */
export function decodeText(buffer:Buffer):{text:string;encoding:TextEncoding} {
  const mark=markOf(buffer);
  if(mark)return {text:new TextDecoder(mark==='utf-8-bom'?'utf-8':mark,{fatal:true}).decode(buffer),encoding:mark};
  if(buffer.includes(0))throw new Error('Binary file; use nexus_read_document, nexus_read_image, nexus_transfer_file or nexus_run_script');
  try{return {text:new TextDecoder('utf-8',{fatal:true}).decode(buffer),encoding:'utf-8'};}
  catch{return {text:buffer.toString('latin1').replace(/[\x80-\x9f]/g,char=>ANSI[char.charCodeAt(0)-128]!),encoding:'windows-1252'};}
}
export function encodeText(text:string,encoding:TextEncoding='utf-8'):Buffer {
  if(encoding==='utf-8')return Buffer.from(text);
  if(encoding==='utf-8-bom')return Buffer.concat([BOM[encoding]!,Buffer.from(text)]);
  if(encoding==='windows-1252'){
    const bytes=Array.from(text,ansiByte);
    const lost=bytes.indexOf(-1);
    if(lost>=0)throw new Error('The file is windows-1252 and cannot hold '+JSON.stringify(Array.from(text)[lost])+'; rewrite it with nexus_write_file to make it UTF-8');
    return Buffer.from(bytes);
  }
  const body=Buffer.from(text,'utf16le');
  return Buffer.concat([BOM[encoding]!,encoding==='utf-16be'?body.swap16():body]);
}
/** Pages a text file too large to hold in memory. Every line is counted, so offsets match the small-file reader. */
export async function readLargeLines(path:string,offset:number,length:number,maxChars=48*1024) {
  const kept:string[]=[],decoder=new TextDecoder(await markOfFile(path));
  let total=0,line='',cut=false;
  const keep=()=>{
    if(offset<0){kept.push(line);if(kept.length>-offset)kept.shift();}
    else if(total>=offset&&kept.length<length)kept.push(line);
    total++;line='';
  };
  const add=(part:string)=>{if(line.length+part.length>maxChars)cut=true;line=(line+part).slice(0,maxChars);};
  for await(const chunk of createReadStream(path,{highWaterMark:1024*1024})){
    const parts=decoder.decode(chunk,{stream:true}).split('\n');
    if(parts[0]!.includes('\0'))throw new Error('Binary file; use nexus_transfer_file or nexus_run_script');
    for(let i=0;i<parts.length;i++){if(i)keep();add(parts[i]!);}
  }
  if(line)keep();
  const first=offset<0?Math.max(0,total+offset):Math.min(offset,total);
  const {start,units_read,total:_,unit_truncated,...page}=pageUnits(kept.slice(0,length).map(text=>text.replace(/\r$/,'')),0,length,'\n',maxChars);
  const next=first+units_read;
  return {start_line:first+1,total_lines:total,lines_read:units_read,sha256:null,encoding:decoder.encoding,...page,
    next_offset:next<total?next:null,truncated:next<total||unit_truncated,line_truncated:unit_truncated||cut};
}
async function markOfFile(path:string) {
  const file=await open(path,'r');
  try{const head=Buffer.alloc(3);await file.read(head,0,3,0);return (markOf(head)??'utf-8').replace('-bom','');}finally{await file.close();}
}
export async function readBounded(path: string, max: number, sizeError: string) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Path is not a regular file');
    if (info.size > max) throw new Error(sizeError);
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await file.read(bytes, offset, bytes.length-offset, offset);
      if (!bytesRead) throw new Error('File changed while reading');
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('File changed while reading');
    return bytes;
  } finally { await file.close(); }
}

const code=(error:unknown)=>String((error as NodeJS.ErrnoException).code);
/** Virus scanners and indexers hold a new file for a moment. Repeats only a rename that did not happen. */
async function whileBusy(action:()=>Promise<void>) {
  for(let attempt=0;;attempt++){
    try{return await action();}
    catch(error){if(attempt>=6||!['EPERM','EACCES','EBUSY'].includes(code(error)))throw error;await pause(25*2**attempt);}
  }
}
/** Publishes without ever replacing a file. Network shares and exFAT drives have no hard links, so they get an exclusive copy. */
export async function publishNew(temp:string,path:string) {
  try{await link(temp,path);}
  catch(error){
    if(code(error)==='EEXIST')throw error;
    await copyFile(temp,path,constants.COPYFILE_EXCL);
  }
}
// Stage data in the destination folder. Only this operation's own temporary file is removed.
export async function publishBytes(path:string, content:Buffer|string, beforeReplace?:()=>Promise<void>) {
  const temp = path+'.nexus-'+randomUUID()+'.tmp';
  if(!beforeReplace)await mkdir(dirname(path),{recursive:true});
  const file = await open(temp, 'wx');
  try {
    try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
    if (beforeReplace) { await beforeReplace(); await whileBusy(()=>rename(temp,path)); }
    else await publishNew(temp,path);
  } finally { await unlink(temp).catch(()=>{}); }
}

export function pageUnits(units:string[], offset:number, length:number, joiner='\n', maxChars=48*1024) {
  const start = Math.min(offset,units.length), out:string[]=[];
  let chars=0,index=start,cut=false;
  while (index<units.length && out.length<length) {
    const room=maxChars-chars-(out.length?joiner.length:0),unit=units[index];
    if (room<=0) break;
    if (unit.length>room) {
      if (!out.length) { out.push(unit.slice(0,room)); cut=true; index++; }
      break;
    }
    out.push(unit); chars+=unit.length+(out.length>1?joiner.length:0); index++;
  }
  return {content:out.join(joiner),start,units_read:out.length,total:units.length,
    next_offset:index<units.length?index:null,truncated:index<units.length||cut,unit_truncated:cut};
}

export async function fileDigest(path:string){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path))hash.update(chunk);
  return hash.digest('hex');
}
export function checkDigest(actual:string,expected?:string){
  if(expected!==undefined&&(typeof expected!=='string'||actual!==expected.toLowerCase()))throw new Error('Source SHA-256 mismatch');
}
const same=(a:Awaited<ReturnType<typeof stat>>,b:Awaited<ReturnType<typeof stat>>)=>
  a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs;
export async function regularFile(path:string){
  const info=await lstat(path);
  if(!info.isFile())throw new Error('Regular file required; links and directories are not moved or copied');
  return info;
}
export async function checkUnchanged(path:string,original:Awaited<ReturnType<typeof stat>>,linked=false){
  const current=await regularFile(path);
  if(!same(original,current)||(!linked&&original.ctimeMs!==current.ctimeMs))throw new Error('File changed during operation');
}
