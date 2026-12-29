// change_files: different edits in several files as one step. Either all are written or none, and the step can be undone.
import {randomUUID} from 'node:crypto';
import {chmod,mkdir,readFile,stat,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {accountFolder} from '../data-folder.mjs';
import {decodeText,encodeText,missing,publishBytes,readBounded,sha256,type TextEncoding} from './file-io.js';
import {guardPath} from './read-text-file.js';
import {runScript} from './script-runs.js';

type Edit={path:string;old_text?:string;new_text?:string;expected_replacements?:number;content?:string};
type Check={script:string;language:string;cwd?:string;timeout_s?:number};
export type ChangeOptions={edits?:Edit[];check?:Check;preview?:boolean;undo?:string;allowedRoots?:string[];store?:string};
type Item={path:string;before:Buffer|null;text:string;encoding:TextEncoding;replacements:number};
type Saved={path:string;backup:string|null;after:string};

const MAX_FILE=16*1024*1024,MAX_TOTAL=64*1024*1024,FILES='NEXUS_WRITE_ROOTS';
const storeOf=(o:ChangeOptions)=>o.store??join(accountFolder(),'changes');
const read=(path:string)=>readBounded(path,MAX_FILE,'File exceeds 16 MiB').catch(error=>{if(missing(error))return null;throw error;});

/** Matches across line ends, so text copied from a Windows file as plain lines still fits; the file keeps its own line ends. */
function replaced(text:string,edit:Edit,where:string) {
  const windows=text.includes('\r\n')&&!/(^|[^\r])\n/.test(text),plain=windows?text.replaceAll('\r\n','\n'):text;
  const same=(value:string)=>windows?value.replaceAll('\r\n','\n'):value,parts=plain.split(same(edit.old_text!)),found=parts.length-1,expected=edit.expected_replacements??1;
  if(found!==expected)throw new Error(`${where}: old_text found ${found} times, expected ${expected}; nothing was changed`);
  const result=parts.join(same(edit.new_text!));
  return {text:windows?result.replaceAll('\n','\r\n'):result,found};
}
function checkEdit(edit:Edit,where:string) {
  const whole=edit.content!==undefined,swap=edit.old_text!==undefined||edit.new_text!==undefined,expected=edit.expected_replacements??1;
  if(whole===swap)throw new Error(where+': give either old_text and new_text, or content for a new file');
  if(whole?typeof edit.content!=='string':typeof edit.old_text!=='string'||!edit.old_text||typeof edit.new_text!=='string')throw new Error(where+': old_text and new_text, or content, must be text');
  if(!Number.isSafeInteger(expected)||expected<1||expected>1000)throw new Error(where+': invalid expected_replacements');
}
async function apply(edit:Edit,index:number,items:Map<string,Item>,o:ChangeOptions) {
  const where=`Edit ${index+1} (${edit.path})`;
  checkEdit(edit,where);
  const path=await guardPath(edit.path,o.allowedRoots,FILES,true),key=process.platform==='win32'?path.toLowerCase():path;
  let item=items.get(key);
  if(!item){
    const before=await read(path),decoded=before?decodeText(before):undefined;
    if(edit.content!==undefined&&before)throw new Error(where+': the file exists already; use old_text and new_text. Nothing was changed');
    if(edit.content===undefined&&!before)throw new Error(where+': the file does not exist. Nothing was changed');
    item={path,before,text:decoded?.text??'',encoding:decoded?.encoding??'utf-8',replacements:0};
    items.set(key,item);
  }else if(edit.content!==undefined)throw new Error(where+': an earlier edit already covers this file. Nothing was changed');
  if(edit.content!==undefined){item.text=edit.content;return;}
  const result=replaced(item.text,edit,where);
  item.text=result.text;item.replacements+=result.found;
}
async function prepare(edits:Edit[],o:ChangeOptions) {
  if(!Array.isArray(edits)||!edits.length||edits.length>200)throw new Error('edits must be a list of 1-200 changes');
  const items=new Map<string,Item>();
  for(const [index,edit] of edits.entries())await apply(edit,index,items,o);
  const ready=[...items.values()].map(item=>({...item,bytes:encodeText(item.text,item.encoding)}));
  if(ready.some(item=>item.bytes.length>MAX_FILE)||ready.reduce((sum,item)=>sum+item.bytes.length+(item.before?.length??0),0)>MAX_TOTAL)throw new Error('The changes are too large for one step; nothing was changed');
  return ready;
}
type Ready=Awaited<ReturnType<typeof prepare>>;

/** Replaces a file only while it still holds what was read, and keeps its access rights on a Mac. */
async function put(path:string,bytes:Buffer,now:Buffer|null) {
  if(!now)return publishBytes(path,bytes);
  const {mode}=await stat(path);
  await publishBytes(path,bytes,async()=>{if(!(await read(path))?.equals(now))throw new Error('File changed since it was read');});
  if(process.platform!=='win32')await chmod(path,mode);
}
async function backup(ready:Ready,folder:string) {
  await mkdir(folder,{recursive:true});
  const files:Saved[]=[];
  for(const [index,item] of ready.entries()){
    const name=item.before?`${index}.bak`:null;
    if(name)await writeFile(join(folder,name),item.before!,{mode:0o600});
    files.push({path:item.path,backup:name,after:sha256(item.bytes)});
  }
  await writeFile(join(folder,'change.json'),JSON.stringify({at:new Date().toISOString(),files},null,2),{mode:0o600});
}
/** Puts back what was there before. A file somebody changed since is left alone and named. */
async function restore(folder:string,files:Saved[]) {
  const restored:string[]=[],kept:{path:string;reason:string}[]=[];
  for(const file of [...files].reverse()){
    try{
      const now=await read(file.path);
      if(!now||sha256(now)!==file.after)throw new Error(now?'changed since':'no longer there');
      if(file.backup)await put(file.path,await readFile(join(folder,file.backup)),now);else await unlink(file.path);
      restored.push(file.path);
    }catch(error){kept.push({path:file.path,reason:(error as Error).message});}
  }
  return {restored,kept};
}
const manifest=async(folder:string):Promise<{files:Saved[];undone?:string}>=>JSON.parse(await readFile(join(folder,'change.json'),'utf8'));

async function undo(id:string,o:ChangeOptions) {
  if(!/^[0-9a-f-]{36}$/.test(id))throw new Error('undo needs the change_id of an earlier change_files call');
  const folder=join(storeOf(o),id),saved=await manifest(folder).catch(error=>{throw missing(error)?new Error('No change with this id on this computer'):error;});
  if(saved.undone)throw new Error('This change was already undone at '+saved.undone);
  for(const file of saved.files){
    await guardPath(file.path,o.allowedRoots,FILES,true);
    const now=await read(file.path);
    if(!now||sha256(now)!==file.after)throw new Error(`${file.path} ${now?'was changed since':'is no longer there'}; nothing was undone. The earlier version is in ${folder}`);
  }
  const {restored,kept}=await restore(folder,saved.files);
  if(!kept.length)await writeFile(join(folder,'change.json'),JSON.stringify({...saved,undone:new Date().toISOString()},null,2));
  return {status:kept.length?'partial':'done',change_id:id,restored,...(kept.length?{not_restored:kept}:{}),decisions:0};
}
async function runCheck(check:Check,client:string) {
  const run=await runScript({script:check.script,language:check.language,cwd:check.cwd,timeout_s:check.timeout_s??40,wait_ms:50_000,output_lines:60,label:'check after change_files'},{client}) as {outcome?:string;exit_code?:number|null;output?:string;session_id?:string};
  return {passed:run.outcome==='succeeded',outcome:run.outcome,exit_code:run.exit_code,output:run.output};
}
function checkCheck(check?:Check) {
  if(check&&(typeof check.script!=='string'||typeof check.language!=='string'))throw new Error('check needs script and language');
  if(check?.timeout_s!==undefined&&(!Number.isInteger(check.timeout_s)||check.timeout_s<1||check.timeout_s>45))throw new Error('timeout_s of check must be 1-45');
}
export async function changeFiles(o:ChangeOptions,client='agent') {
  if(o.undo!==undefined){if(o.edits||o.check)throw new Error('undo stands alone');return undo(o.undo,o);}
  checkCheck(o.check);
  const ready=await prepare(o.edits!,o),files=ready.map(item=>({path:item.path,...(item.before?{replacements:item.replacements}:{created:true}),bytes:item.bytes.length}));
  if(o.preview)return {status:'preview',files,decisions:0};
  const id=randomUUID(),folder=join(storeOf(o),id),written:Saved[]=[];
  await backup(ready,folder);
  const {files:saved}=await manifest(folder);
  try{for(const [index,item] of ready.entries()){await put(item.path,item.bytes,item.before);written.push(saved[index]!);}}
  catch(error){return undone('Writing failed: '+(error as Error).message,folder,written);}
  if(!o.check)return {status:'done',change_id:id,files,decisions:0};
  const check=await runCheck(o.check,client).catch(error=>({passed:false,outcome:'not started',exit_code:null,output:(error as Error).message}));
  if(!check.passed)return {...await undone('The check did not pass',folder,written),check};
  return {status:'done',change_id:id,files,check,decisions:0};
}
async function undone(reason:string,folder:string,written:Saved[]) {
  const {kept}=await restore(folder,written);
  return {status:'error',error:reason+(kept.length?`. Some files could not be put back; their earlier versions are in ${folder}`:'. All files are as they were before'),...(kept.length?{not_restored:kept}:{}),decisions:0};
}
