import {readdir,stat} from 'node:fs/promises';
import {basename,join,matchesGlob,relative} from 'node:path';
import {createContext,Script,type Context} from 'node:vm';
import {guardPath,hiddenPath,noisyPath} from './read-text-file.js';
import {writeItems} from './change-store.js';
import {notes,review} from './edit-review.js';
import {decodeText,encodeText,readBounded} from './file-io.js';

export type ReplaceOptions={path:string;include?:string[];old_text:string;new_text:string;regex?:boolean;ignore_case?:boolean;apply?:boolean;expected_replacements?:number;allow_broken?:boolean;allowedRoots?:string[];store?:string};
type Change={path:string;count:number;line:number;before:string;after:string;original:Buffer;bytes:Buffer};
const MAX_FILE=16*1024*1024,MAX_FILES=50_000,MAX_CHANGED=256*1024*1024,SHOWN=100;

async function* walk(folder:string):AsyncGenerator<string> {
  for(const entry of await readdir(folder,{withFileTypes:true})){
    const path=join(folder,entry.name);
    if(noisyPath(path)||hiddenPath(path))continue;
    if(entry.isDirectory())yield* walk(path); // Links are neither followed nor changed.
    else if(entry.isFile())yield path;
  }
}
// A separate context gives the caller's pattern a time limit; a bad one would otherwise stop the whole server.
const REPLACE=new Script('(()=>{const re=new RegExp(pattern,flags);let count=0,first=-1;for(const m of text.matchAll(re)){if(!count++)first=m.index;}return JSON.stringify({count,first,text:count?text.replace(re,to):""});})()');
export function replacer(o:ReplaceOptions) {
  const pattern=o.regex?o.old_text:o.old_text.replace(/\r\n/g,'\n').replace(/[\\^$.*+?()[\]{}|]/g,'\\$&');
  const flags='gm'+(o.ignore_case?'i':'');
  new RegExp(pattern,flags); // Reports a wrong pattern before any file is read.
  const literal=!o.regex&&!o.ignore_case&&!/[\r\n]/.test(o.old_text); // Most files hold no match; this finds out fastest.
  const context:Context=createContext({pattern,flags});
  return (text:string):{count:number;first:number;text:string}=>{
    // A file with only Windows line ends is matched and written as if it had \n, then gets them back.
    const windows=text.includes('\r\n')&&!/(^|[^\r])\n/.test(text),plain=windows?text.replaceAll('\r\n','\n'):text;
    const to=windows||!text.includes('\r\n')?o.new_text.replaceAll('\r\n','\n'):o.new_text;
    Object.assign(context,{text:plain,to:o.regex?to:to.replaceAll('$','$$$$')});
    if(literal&&!plain.includes(o.old_text))return {count:0,first:-1,text:''};
    let result;
    try{result=JSON.parse(REPLACE.runInContext(context,{timeout:2000}));}
    catch(error){throw (error as NodeJS.ErrnoException).code==='ERR_SCRIPT_EXECUTION_TIMEOUT'?new Error('The pattern took over 2 s on one file; make it simpler. Nothing changed'):error;}
    return {...result,line:0,text:windows?result.text.replaceAll('\n','\r\n'):result.text,first:windows&&result.count?result.first+plain.slice(0,result.first).split('\n').length-1:result.first};
  };
}
const lineAt=(text:string,at:number)=>{
  const start=at?text.lastIndexOf('\n',at-1)+1:0,end=text.indexOf('\n',at);
  return text.slice(Math.max(start,at-100),Math.min(end<0?text.length:end,at+200)).trim();
};
async function change(path:string,replace:ReturnType<typeof replacer>):Promise<Change|'skipped'|undefined> {
  let original:Buffer,decoded:ReturnType<typeof decodeText>;
  try{original=await readBounded(path,MAX_FILE,'File exceeds 16 MiB');decoded=decodeText(original);}
  catch{return 'skipped';}
  const {text,encoding}=decoded,result=replace(text);
  if(!result.count||result.text===text)return undefined;
  let bytes:Buffer;
  try{bytes=encodeText(result.text,encoding);}catch(error){throw new Error(path+': '+(error as Error).message+'. Nothing changed');}
  return {path,count:result.count,line:text.slice(0,result.first).split('\n').length,before:lineAt(text,result.first),after:lineAt(result.text,result.first),original,bytes};
}
/** Looks at all results together. A wrong one stops the write, and a preview already names it. */
async function look(changes:Change[],{apply,allow_broken}:ReplaceOptions) {
  const {problems,warnings,unchecked}=await review(changes.map(({path,original,bytes})=>({path,before:decodeText(original).text,after:decodeText(bytes).text})),false);
  if(apply&&problems.length&&!allow_broken)throw new Error(problems.slice(0,20).join('\n')+'\nallow_broken=true writes it anyway. No file was touched: nothing changed');
  return notes([...problems,...warnings].slice(0,20),unchecked);
}
/** Replaces the same text in many files. Every result is worked out before the first file is written. */
export async function replaceInFiles(o:ReplaceOptions,client='agent') {
  if(typeof o.old_text!=='string'||!o.old_text||typeof o.new_text!=='string')throw new Error('old_text and new_text required');
  if(o.include!==undefined&&(!Array.isArray(o.include)||o.include.length>20||o.include.some(item=>typeof item!=='string'||!item||item.length>200)))throw new Error('Invalid include');
  if(o.apply&&!Number.isSafeInteger(o.expected_replacements))throw new Error('apply needs expected_replacements: the count from a preview');
  const root=await guardPath(o.path,o.allowedRoots,'NEXUS_WRITE_ROOTS'),single=(await stat(root)).isFile(),replace=replacer(o);
  const wanted=(path:string)=>!o.include||o.include.some(glob=>matchesGlob(/[\\/]/.test(glob)?relative(root,path):basename(path),glob));
  const changes:Change[]=[];
  let scanned=0,skipped=0,total=0,held=0,batch:string[]=[];
  const flush=async()=>{
    for(const result of await Promise.all(batch.map(path=>change(path,replace)))){
      if(result==='skipped')skipped++;
      else if(result){
        total+=result.count;held+=result.bytes.length+result.original.length;
        if(held>MAX_CHANGED)throw new Error('Over 256 MiB of files would change; use a narrower path or include. Nothing changed');
        changes.push(result);
      }
    }
    batch=[];
  };
  for await(const path of single?[root]:walk(root)){
    if(!single&&!wanted(path))continue;
    if(++scanned>MAX_FILES)throw new Error('Over 50000 files; use a narrower path or include. Nothing changed');
    batch.push(path);
    if(batch.length===16)await flush();
  }
  await flush();
  const summary={path:root,files_scanned:scanned,files_skipped:skipped,files_matched:changes.length,replacements:total,
    files:changes.slice(0,SHOWN).map(({path,count,line,before,after})=>({path,count,line,before,after})),files_omitted:Math.max(0,changes.length-SHOWN),decisions:0};
  if(!o.apply)return {status:'preview',...summary,...await look(changes,o)};
  if(total!==o.expected_replacements)throw new Error('Found '+total+' replacements in '+changes.length+' files, expected '+o.expected_replacements+'; nothing changed');
  const found=await look(changes,o);
  const change_id=changes.length?await writeItems(changes.map(({path,original,bytes})=>({path,before:original,after:bytes})),client,o.store):undefined;
  return {status:'done',change_id,...summary,...found,files_written:changes.length};
}
