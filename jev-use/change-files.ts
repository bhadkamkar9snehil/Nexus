// change_files: different edits in several files as one step. Either all are written or none, and the step can be undone.
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {accountFolder} from '../data-folder.mjs';
import {begin,exclusively,finish,load,MAX_FILE,prune,put,read,recent,repair,restore,save,writable,type Item,type Manifest} from './change-store.js';
import {difference,linesAt,replaceText,whyMissing} from './change-text.js';
import {decodeText,encodeText,missing,sha256,type TextEncoding} from './file-io.js';
import {guardPath} from './read-text-file.js';
import {replacer} from './replace-in-files.js';
import {runScript} from './script-runs.js';

type Edit={path:string;old_text?:string;new_text?:string;expected_replacements?:number;replace_all?:boolean;regex?:boolean;content?:string;overwrite?:boolean;delete?:boolean};
type Check={script:string;language:string;cwd?:string;timeout_s?:number};
export type ChangeOptions={edits?:Edit[];check?:Check;preview?:boolean;undo?:string;show?:string;allowedRoots?:string[];store?:string};
/** One file while the edits are worked out. text is null while the file does not exist. */
type Draft={path:string;before:Buffer|null;was:string|null;text:string|null;encoding:TextEncoding;replacements:number;failed:boolean};

const MAX_TOTAL=64*1024*1024,SHOWN=12_000,FILES='NEXUS_WRITE_ROOTS';
const storeOf=(o:ChangeOptions)=>o.store??join(accountFolder(),'changes');

function checkSwap(edit:Edit) {
  if(typeof edit.old_text!=='string'||!edit.old_text||typeof edit.new_text!=='string')throw new Error('old_text and new_text must be text');
  if(edit.old_text===edit.new_text)throw new Error('old_text and new_text must be different');
  const expected=edit.expected_replacements;
  if(expected!==undefined&&(!Number.isSafeInteger(expected)||expected<1||expected>1000))throw new Error('invalid expected_replacements');
}
function checkEdit(edit:Edit) {
  const swaps=edit.old_text!==undefined||edit.new_text!==undefined;
  if([swaps,edit.content!==undefined,edit.delete===true].filter(Boolean).length!==1)throw new Error('must have one of: old_text with new_text, content, or delete=true');
  if(edit.content!==undefined&&typeof edit.content!=='string')throw new Error('content must be text');
  if(swaps)checkSwap(edit);
}
async function open(edit:Edit,drafts:Map<string,Draft>,o:ChangeOptions) {
  const path=await guardPath(edit.path,o.allowedRoots,FILES,true),key=process.platform==='win32'?path.toLowerCase():path,known=drafts.get(key);
  if(known)return known;
  const before=await read(path),draft:Draft={path,before,was:null,text:null,encoding:'utf-8',replacements:0,failed:false};
  if(before){
    if(!await writable(path))throw new Error('the file is read-only (access is denied)');
    try{const {text,encoding}=decodeText(before);Object.assign(draft,{was:text,text,encoding});}
    catch(error){if(!edit.delete)throw error;draft.text='';} // Any file can be deleted, also a binary one.
  }
  drafts.set(key,draft);
  return draft;
}
function byPattern(text:string,edit:Edit) {
  const {count,text:result}=replacer({path:'',old_text:edit.old_text!,new_text:edit.new_text!,regex:true})(text);
  if(!count)throw new Error('old_text found 0 times: the pattern matches nothing');
  return {text:result,count,lines:''};
}
function byText(text:string,edit:Edit) {
  const {text:result,at}=replaceText(text,edit.old_text!,edit.new_text!);
  if(!at.length)throw new Error('old_text found 0 times: '+whyMissing(text,edit.old_text!,edit.new_text!));
  return {text:result,count:at.length,lines:` (lines ${linesAt(text,at).join(', ')}${at.length>10?', ...':''})`};
}
function swap(draft:Draft,edit:Edit) {
  if(draft.text===null)throw new Error('the file does not exist');
  const {text,count,lines}=edit.regex?byPattern(draft.text,edit):byText(draft.text,edit),expected=edit.expected_replacements??(edit.replace_all?count:1);
  if(count!==expected)throw new Error(`old_text found ${count} times, expected ${expected}${lines}; add surrounding text, or set expected_replacements or replace_all`);
  draft.text=text;draft.replacements+=count;
}
function apply(draft:Draft,edit:Edit) {
  if(edit.delete){if(draft.text===null)throw new Error('the file does not exist');draft.text=null;return;}
  if(edit.content===undefined)return swap(draft,edit);
  if(draft.text!==null&&!edit.overwrite)throw new Error('the file exists already; use old_text and new_text, or overwrite=true to replace all of it');
  draft.text=edit.content;
}
const jsonProblem=(text:string)=>{try{JSON.parse(text);return undefined;}catch(error){return (error as Error).message;}};
/** Turns a draft into bytes. A JSON file that could be read before must still be readable. */
function finished(draft:Draft):Item {
  if(draft.text===null)return {path:draft.path,before:draft.before,after:null};
  const problem=/\.json$/i.test(draft.path)&&draft.was!==null&&!jsonProblem(draft.was)?jsonProblem(draft.text):undefined;
  if(problem)throw new Error('the result must be valid JSON: '+problem);
  const after=encodeText(draft.text,draft.encoding);
  if(after.length>MAX_FILE)throw new Error('the result exceeds 16 MiB');
  return {path:draft.path,before:draft.before,after};
}
/** Applies the edits in order. After a misfit the other edits of that file are skipped, because they may build on it. */
async function draftAll(edits:Edit[],o:ChangeOptions,problems:string[]) {
  const drafts=new Map<string,Draft>();
  for(const [index,edit] of edits.entries()){
    let draft:Draft|undefined;
    try{checkEdit(edit);draft=await open(edit,drafts,o);if(!draft.failed)apply(draft,edit);}
    catch(error){problems.push(`Edit ${index+1} (${edit?.path}): ${(error as Error).message}`);if(draft)draft.failed=true;}
  }
  return [...drafts.values()].filter(draft=>!draft.failed);
}
/** Works out every file before the first one is written. All edits that do not fit are named at once, so one more call can fix them all. */
async function prepare(edits:Edit[],o:ChangeOptions) {
  if(!Array.isArray(edits)||!edits.length||edits.length>200)throw new Error('edits must be a list of 1-200 changes');
  const problems:string[]=[],ready:{item:Item;draft:Draft}[]=[];
  for(const draft of await draftAll(edits,o,problems)){
    try{ready.push({item:finished(draft),draft});}catch(error){problems.push(`${draft.path}: ${(error as Error).message}`);}
  }
  if(problems.length)throw new Error((problems.length>1?problems.length+' problems. ':'')+problems.slice(0,20).join('\n')+(problems.length>20?`\nand ${problems.length-20} more`:'')+'\nNo file was touched: nothing changed.');
  if(ready.reduce((sum,{item})=>sum+(item.after?.length??0)+(item.before?.length??0),0)>MAX_TOTAL)throw new Error('The changes exceed 64 MiB together; nothing changed');
  return ready.filter(({item})=>item.before?!item.after?.equals(item.before):item.after);
}
const cut=(diff:string)=>diff.length>SHOWN?diff.slice(0,SHOWN)+`\n... ${diff.length-SHOWN} more characters`:diff;
const kindOf=({before,after}:Item)=>!before?{created:true}:!after?{deleted:true}:{};

/** Everything up to the check happens while no other change runs, so two agents can edit the same file one after the other. */
async function write(o:ChangeOptions,client:string) {
  const store=storeOf(o),repaired=await repair(store),ready=await prepare(o.edits!,o),items=ready.map(one=>one.item);
  const shown=ready.map(({draft})=>difference(draft.path,draft.before?draft.was??'(binary)':null,draft.text));
  const files=ready.map(({item,draft},index)=>{
    const {added,removed,lines}=shown[index]!;
    return {path:item.path,...kindOf(item),...(draft.replacements?{replacements:draft.replacements}:{}),added,removed,lines,bytes:item.after?.length??0};
  });
  const answer={files,...(repaired.length?{repaired}:{}),decisions:0};
  if(o.preview)return {answer:{status:'preview',...answer,diff:cut(shown.map(one=>one.diff).join(''))}};
  if(!items.length)return {answer:{status:'done',unchanged:true,...answer}};
  const change=await begin(store,randomUUID(),client,items,shown);
  try{for(const item of items)await put(item.path,item.after,item.before);}
  catch(error){return {answer:await putBack('Writing failed: '+(error as Error).message,store,change)};}
  if(o.check){change.state='checking';await save(store,change);}
  else await finish(store,change,'done');
  await prune(store).catch(()=>{}); // Old copies that cannot be removed now go another day.
  return {change,answer:{status:'done',change_id:change.id,...answer}};
}
async function putBack(reason:string,store:string,change:Manifest) {
  const {kept}=await restore(store,change);
  await finish(store,change,'put_back',reason);
  return {status:'error',error:reason+(kept.length?`. Some files could not be put back; their earlier versions are in ${join(store,change.id)}`:'. All files are as they were before; nothing changed'),change_id:change.id,...(kept.length?{not_restored:kept}:{}),decisions:0};
}
async function runCheck(check:Check,client:string) {
  const run=await runScript({script:check.script,language:check.language,cwd:check.cwd,timeout_s:check.timeout_s??40,wait_ms:50_000,output_lines:60,label:'check after change_files'},{client}) as {outcome?:string;exit_code?:number|null;output?:string};
  return {passed:run.outcome==='succeeded',outcome:run.outcome,exit_code:run.exit_code,output:run.output};
}
function checkCheck(check?:Check) {
  if(check&&(typeof check.script!=='string'||typeof check.language!=='string'))throw new Error('check must have script and language');
  if(check?.timeout_s!==undefined&&(!Number.isInteger(check.timeout_s)||check.timeout_s<1||check.timeout_s>45))throw new Error('timeout_s of check must be 1-45');
}

async function find(store:string,id:string) {
  if(!/^[0-9a-f-]{36}$/.test(id))throw new Error('The change_id of an earlier change_files call is required');
  return load(store,id).catch(error=>{throw missing(error)?new Error('This change_id does not exist on this computer; earlier files are kept for 30 days'):error;});
}
/** Refuses unless every file still is what the change left. Names the later change when that is the reason. */
async function checkUndo(change:Manifest,store:string,o:ChangeOptions) {
  if(change.state==='undone'||change.state==='put_back')throw new Error(`This change was already ${change.state==='undone'?'undone':'put back'} at ${change.ended}`);
  if(change.state==='checking')throw new Error('Its check is still running; undo it afterwards');
  for(const file of change.files){
    await guardPath(file.path,o.allowedRoots,FILES,true);
    const now=await read(file.path),is=now?sha256(now):null;
    if(is===file.after)continue;
    const later=(await recent(store)).find(other=>other.at>change.at&&other.state==='done'&&other.files.some(one=>one.path===file.path&&one.after===is));
    throw new Error(`${file.path} ${now?'was changed since':'is no longer there'}${later?` by change ${later.id}; undo that one first`:''}; nothing was undone. The earlier version is in ${join(store,change.id)}`);
  }
}
async function undo(id:string,o:ChangeOptions) {
  const store=storeOf(o);
  await repair(store);
  const change=await find(store,id);
  await checkUndo(change,store,o);
  const {restored,kept}=await restore(store,change);
  if(!kept.length)await finish(store,change,'undone');
  return {status:kept.length?'partial':'done',change_id:id,files:restored.map(path=>({path})),...(kept.length?{not_restored:kept}:{}),decisions:0};
}
const brief=({id,at,state,client,files,reason}:Manifest)=>({change_id:id,at,state,client,...(reason?{reason}:{}),files:files.slice(0,10).map(({path,added,removed})=>({path,added,removed})),...(files.length>10?{more_files:files.length-10}:{})});
async function show(what:string,store:string) {
  if(what==='recent'){
    const all=await recent(store);
    return {status:'done',total:all.length,changes:all.slice(0,20).map(brief),decisions:0};
  }
  const change=await find(store,what),diff=await readFile(join(store,what,'change.diff'),'utf8').catch(()=>'');
  return {status:'done',...brief(change),diff:cut(diff),earlier_files:join(store,what),decisions:0};
}
export async function changeFiles(o:ChangeOptions,client='agent') {
  const store=storeOf(o);
  if([o.undo,o.show,o.edits].filter(value=>value!==undefined).length!==1)throw new Error('Exactly one of edits, undo or show is required');
  if(o.show!==undefined)return show(o.show,store);
  if(o.undo!==undefined)return exclusively(store,()=>undo(o.undo!,o));
  checkCheck(o.check);
  const {change,answer}=await exclusively(store,()=>write(o,client));
  if(!change||!o.check)return answer;
  const check=await runCheck(o.check,client).catch(error=>({passed:false,outcome:'not started',exit_code:null,output:(error as Error).message}));
  if(!check.passed)return {...await exclusively(store,()=>putBack('The check did not pass',store,change)),check};
  await finish(store,change,'done');
  return {...answer,check};
}
