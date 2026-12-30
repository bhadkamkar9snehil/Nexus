import {guardPath} from './read-text-file.js';
import {readBounded,missing,decodeText,encodeText,sha256,publishBytes,type TextEncoding} from './file-io.js';
import {changeFiles,type ChangeOptions} from './change-files.js';
import {writeItems} from './change-store.js';
import {reviewed} from './edit-review.js';
const MAX_BYTES=16*1024*1024;
type Target={path:string;allowedRoots?:string[];store?:string;client?:string;allow_broken?:boolean};

async function existing(path:string) {
  try { return await readBounded(path,MAX_BYTES,'File exceeds 16 MiB; use run_script'); }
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
/** A file that is replaced can be undone with change_files; a new one has nothing to lose. */
async function save({client,store,allow_broken}:Target,path:string,content:string,current:Buffer|null,encoding:TextEncoding='utf-8') {
  checkedContent(content);
  const bytes=encodeText(content,encoding),found=await reviewed([{path,before:current&&decodeText(current).text,after:content}],allow_broken);
  const change_id=current?current.equals(bytes)?undefined:await writeItems([{path,before:current,after:bytes}],client,store):void await publishBytes(path,bytes);
  return {status:'done',change_id,path,created:!current,bytes:bytes.length,sha256:sha256(content),encoding,...found,decisions:0};
}

export async function writeTextFile(options:Target&{content:string;overwrite?:boolean;expected_sha256?:string}) {
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS',true);
  const current=await existing(resolved);
  if(current&&options.overwrite!==true)throw new Error('File exists; set overwrite=true to replace it');
  // Keeps the byte order mark that Windows PowerShell needs; an ANSI file becomes UTF-8.
  const encoding=current?decodeText(current).encoding:'utf-8';
  checkHash(current,options.expected_sha256);
  return save(options,resolved,options.content,current,encoding==='windows-1252'?'utf-8':encoding);
}
export async function appendTextFile(options:Target&{content:string;expected_sha256:string}) {
  const resolved=await guardPath(options.path,options.allowedRoots,'NEXUS_WRITE_ROOTS');
  const current=await existing(resolved);
  if(!current||typeof options.expected_sha256!=='string')throw new Error('Existing file and expected_sha256 required');
  checkHash(current,options.expected_sha256);
  const {text,encoding}=decodeText(current);
  return save(options,resolved,text+checkedContent(options.content),current,encoding);
}
type Swap={old_text?:string;new_text:string;symbol?:string;place?:string;after?:string;regex?:boolean;replace_all?:boolean;expected_replacements?:number;expected_sha256?:string};
/** One edit of change_files, with the answer of a single file. */
export async function editTextFile({path,allowedRoots,store,client,allow_broken,...edit}:Target&Swap) {
  if(typeof edit.old_text!=='string'&&edit.symbol===undefined||typeof edit.new_text!=='string')throw new Error('new_text required, with old_text or symbol');
  const {files,...answer}=await changeFiles({edits:[{path,...edit}],allow_broken,allowedRoots,store} as ChangeOptions,client) as Record<string,any>;
  return {...answer,...files?.[0]} as Record<string,any>;
}
