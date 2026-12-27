import {guardPath} from './read-text-file.js';
import {readBounded,missing,decodeText,encodeText,sha256,publishBytes,type TextEncoding} from './file-io.js';
const MAX_BYTES=16*1024*1024;
type Target={path:string;allowedRoots?:string[]};

async function existing(path:string) {
  try { return await readBounded(path,MAX_BYTES,'File exceeds 16 MiB; use nexus_run_script'); }
  catch(error) { if(missing(error))return null;throw error; }
}
function checkedContent(content:string) {
  if(typeof content!=='string'||Buffer.byteLength(content)>MAX_BYTES)throw new Error('content required, at most 16 MiB');
  return content;
}
function checkHash(current:Buffer|null,expected?:string) {
  if(expected===undefined)return;
  if(!current)throw new Error('expected_sha256 given but the file does not exist');
  if(typeof expected!=='string'||sha256(decodeText(current).text)!==expected.toLowerCase())throw new Error('File changed since it was read (expected_sha256 mismatch)');
}
async function save(path:string,content:string,current:Buffer|null,encoding:TextEncoding='utf-8') {
  checkedContent(content);
  const bytes=encodeText(content,encoding);
  await publishBytes(path,bytes,current?async()=>{
    const now=await existing(path);
    if(!now?.equals(current))throw new Error('File changed since it was read');
  }:undefined);
  return {status:'done',path,created:!current,bytes:bytes.length,sha256:sha256(content),encoding,decisions:0};
}

export async function writeTextFile(options:Target&{content:string;overwrite?:boolean;expected_sha256?:string}) {
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS',true);
  const current=await existing(resolved);
  if(current&&options.overwrite!==true)throw new Error('File exists; set overwrite=true to replace it');
  // Keeps the byte order mark that Windows PowerShell needs; an ANSI file becomes UTF-8.
  const encoding=current?decodeText(current).encoding:'utf-8';
  checkHash(current,options.expected_sha256);
  return save(resolved,options.content,current,encoding==='windows-1252'?'utf-8':encoding);
}
export async function appendTextFile(options:Target&{content:string;expected_sha256:string}) {
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS');
  const current=await existing(resolved);
  if(!current||typeof options.expected_sha256!=='string')throw new Error('Existing file and expected_sha256 required');
  checkHash(current,options.expected_sha256);
  const {text,encoding}=decodeText(current);
  return save(resolved,text+checkedContent(options.content),current,encoding);
}
export async function editTextFile(options:Target&{old_text:string;new_text:string;expected_replacements?:number}) {
  const {old_text,new_text,expected_replacements:expected=1}=options;
  if(typeof old_text!=='string'||!old_text||typeof new_text!=='string')throw new Error('old_text and new_text required');
  if(!Number.isSafeInteger(expected)||expected<1||expected>1000)throw new Error('Invalid expected_replacements');
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS');
  const current=await existing(resolved);
  if(!current)throw new Error('File does not exist');
  const {text,encoding}=decodeText(current),parts=text.split(old_text),found=parts.length-1;
  if(found!==expected)throw new Error('old_text found '+found+' times, expected '+expected+'; nothing changed');
  const updated=parts.join(new_text);
  if(Buffer.byteLength(updated)>MAX_BYTES)throw new Error('Result exceeds 16 MiB');
  const {created,...result}=await save(resolved,updated,current,encoding);
  return {...result,replacements:found};
}
