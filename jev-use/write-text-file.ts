import {guardPath} from './read-text-file.js';
import {readBounded,missing,utf8,sha256,publishBytes} from './file-io.js';
const MAX_BYTES=1024*1024;
type Target={path:string;allowedRoots?:string[]};

async function existing(path:string) {
  try { return await readBounded(path,MAX_BYTES,'File exceeds 1 MiB; use a terminal tool'); }
  catch(error) { if(missing(error))return null;throw error; }
}
function checkedContent(content:string) {
  if(typeof content!=='string'||Buffer.byteLength(content)>MAX_BYTES)throw new Error('content required, at most 1 MiB');
  return content;
}
function checkHash(current:Buffer|null,expected?:string) {
  if(expected===undefined)return;
  if(!current)throw new Error('expected_sha256 given but the file does not exist');
  if(typeof expected!=='string'||sha256(utf8(current))!==expected.toLowerCase())throw new Error('File changed since it was read (expected_sha256 mismatch)');
}
async function save(path:string,content:string,current:Buffer|null) {
  checkedContent(content);
  await publishBytes(path,content,current?async()=>{
    const now=await existing(path);
    if(!now?.equals(current))throw new Error('File changed since it was read');
  }:undefined);
  return {status:'done',path,created:!current,bytes:Buffer.byteLength(content),sha256:sha256(content),decisions:0};
}

export async function writeTextFile(options:Target&{content:string;overwrite?:boolean;expected_sha256?:string}) {
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS',true);
  const current=await existing(resolved);
  if(current&&options.overwrite!==true)throw new Error('File exists; set overwrite=true to replace it');
  if(current)utf8(current);
  checkHash(current,options.expected_sha256);
  return save(resolved,options.content,current);
}
export async function appendTextFile(options:Target&{content:string;expected_sha256:string}) {
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS');
  const current=await existing(resolved);
  if(!current||typeof options.expected_sha256!=='string')throw new Error('Existing file and expected_sha256 required');
  checkHash(current,options.expected_sha256);
  return save(resolved,utf8(current)+checkedContent(options.content),current);
}
export async function editTextFile(options:Target&{old_text:string;new_text:string;expected_replacements?:number}) {
  const {old_text,new_text,expected_replacements:expected=1}=options;
  if(typeof old_text!=='string'||!old_text||typeof new_text!=='string')throw new Error('old_text and new_text required');
  if(!Number.isSafeInteger(expected)||expected<1||expected>1000)throw new Error('Invalid expected_replacements');
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS');
  const current=await existing(resolved);
  if(!current)throw new Error('File does not exist');
  const parts=utf8(current).split(old_text),found=parts.length-1;
  if(found!==expected)throw new Error('old_text found '+found+' times, expected '+expected+'; nothing changed');
  const updated=parts.join(new_text);
  if(Buffer.byteLength(updated)>MAX_BYTES)throw new Error('Result exceeds 1 MiB');
  const {created,...result}=await save(resolved,updated,current);
  return {...result,replacements:found};
}
