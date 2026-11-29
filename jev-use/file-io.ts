import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {open,link,rename,unlink,lstat,stat} from 'node:fs/promises';

export const sha256 = (value: Buffer|string) => createHash('sha256').update(value).digest('hex');
export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export function utf8(buffer: Buffer) {
  if (buffer.includes(0)) throw new Error('Binary file; text tools accept UTF-8 only');
  try { return new TextDecoder('utf-8', {fatal:true}).decode(buffer); }
  catch { throw new Error('File is not valid UTF-8'); }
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

// Stage data in the destination folder. Only this operation's own temporary file is removed.
export async function publishBytes(path:string, content:Buffer|string, beforeReplace?:()=>Promise<void>) {
  const temp = path+'.nexus-'+randomUUID()+'.tmp';
  const file = await open(temp, 'wx');
  try {
    try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
    if (beforeReplace) { await beforeReplace(); await rename(temp,path); }
    else await link(temp,path);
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
