// show_to_user: opens text or a file on the screen of a computer, in the editor or viewer its user already has.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,open,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname,join} from 'node:path';
import {markOf,publishBytes} from './file-io.js';
import {guardPath} from './read-text-file.js';

export type ShowOptions={path?:string;text?:string;title?:string;extension?:string;line?:number};
type Program={name:string;file:string;args:string[]};
const mac=process.platform==='darwin',MAX_TEXT=8*1024*1024;
/** Documents and pictures go to the program their type is set to. Everything else that is text goes to the editor, so nothing is ever run. */
const VIEWED=new Set(['.pdf','.docx','.doc','.xlsx','.xls','.pptx','.ppt','.png','.jpg','.jpeg','.gif','.webp','.bmp','.tif','.tiff','.mp4','.mov','.mp3','.wav','.vsdx','.drawio']);

const editors=()=>[process.env.NEXUS_EDITOR,...[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).map(folder=>join(folder!,'Notepad++','notepad++.exe'))].filter((path):path is string=>!!path&&existsSync(path));
/** Which program shows this file, and how it is started. Pure, so the choice can be tested without opening anything. */
export function programFor(path:string,line:number|undefined,found:string|undefined,onMac=mac):Program {
  const viewed=VIEWED.has(extname(path).toLowerCase());
  if(onMac)return {name:viewed?'the default app':'the default text editor',file:'/usr/bin/open',args:viewed?[path]:['-t',path]};
  if(viewed)return {name:'the default app',file:join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),args:[path]};
  const editor=found??join(process.env.SystemRoot||'C:\\Windows','notepad.exe');
  return {name:editor.split('\\').at(-1)!.replace(/\.exe$/i,''),file:editor,args:[...(line&&/notepad\+\+\.exe$/i.test(editor)?['-n'+line]:[]),path]};
}
async function isText(path:string) {
  const file=await open(path,'r');
  try{const bytes=Buffer.alloc(8192),{bytesRead}=await file.read(bytes,0,8192,0),head=bytes.subarray(0,bytesRead);return !!markOf(head)||!head.includes(0);}finally{await file.close();}
}
async function written(o:ShowOptions) {
  if(typeof o.text!=='string'||!o.text||Buffer.byteLength(o.text)>MAX_TEXT)throw new Error('text must be 1 byte to 8 MiB');
  const extension=o.extension??'txt';
  if(!/^[a-z0-9]{1,10}$/i.test(extension))throw new Error('extension must be letters and digits, such as md');
  const name=(o.title??'From your agent').replace(/[^\p{L}\p{N} ._-]+/gu,' ').trim().slice(0,80)||'From your agent';
  const folder=join(tmpdir(),'nexus-shown');
  await mkdir(folder,{recursive:true});
  const path=join(folder,`${name} ${new Date().toISOString().slice(0,19).replaceAll(':','-')}-${process.hrtime.bigint()%10000n}.${extension}`);
  await publishBytes(path,o.text);
  return path;
}
function start(program:Program) {
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(program.file,program.args,{detached:true,stdio:'ignore',windowsHide:false});
    child.once('error',reject);
    // explorer.exe always ends with 1, so only a program that cannot be started counts as a failure there.
    child.once('exit',code=>{if(mac&&code)reject(new Error('macOS could not open the file (exit '+code+')'));else resolve();});
    child.once('spawn',()=>{child.unref();setTimeout(resolve,1500);});
  });
}
export async function showToUser(o:ShowOptions,run=start) {
  if((o.path===undefined)===(o.text===undefined))throw new Error('Supply either path (a file) or text');
  if(o.line!==undefined&&(!Number.isInteger(o.line)||o.line<1))throw new Error('line must be 1 or more');
  const path=o.path===undefined?await written(o):await guardPath(o.path,undefined,'NEXUS_READ_ROOTS');
  if(!(await stat(path)).isFile())throw new Error('path must be a file');
  if(!VIEWED.has(extname(path).toLowerCase())&&!await isText(path))throw new Error('This is a program or another binary file, which show_to_user does not open');
  const program=programFor(path,o.line,mac?undefined:editors()[0]);
  await run(program);
  return {status:'done',opened:path,with:program.name,note:'Opened on the screen of this computer; whether the user has looked at it is not known',decisions:0};
}
