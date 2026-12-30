// After an edit removed or renamed a function: says so, and where the old name is still used.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import type {Changed} from './syntax-check.js';

export type Compared={path:string;gone:string[];added:Set<string>;warnings:string[]};
type Hit={path:string;line:string;text:string};
const key=(path:string)=>process.platform==='win32'?path.toLowerCase().replaceAll('/','\\'):path;
function projectOf(path:string) {
  for(let folder=dirname(path);dirname(folder)!==folder;folder=dirname(folder))if(existsSync(join(folder,'.git')))return folder;
  return undefined;
}
const wordIn=(name:string)=>new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[\\^$.*+?()[\]{}|]/g,'\\$&')}(?![\\p{L}\\p{N}_])`,'u');
function readHit(row:string):Hit[] {
  const found=/^([^\0]+)\0(\d+):(.*)$/.exec(row);
  return found?[{path:found[1]!,line:found[2]!,text:found[3]!}]:[];
}
/** Lines of the project that hold one of the names. Gives up after 1.5 s; the edit does not wait longer for a hint. */
function linesWith(root:string,names:string[]) {
  const args=['--no-config','--no-messages','--null','--line-number','--no-heading','--with-filename','--word-regexp','--fixed-strings','--max-count=5','--max-columns=300','--max-filesize=1M','--iglob','!node_modules/**'];
  return new Promise<Hit[]>(resolve=>{
    const child=spawn('rg',[...args,...names.flatMap(name=>['-e',name]),'--',root],{windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:1500});
    let out='';
    child.on('error',()=>resolve([]));
    child.stdout.on('data',chunk=>{out+=chunk;if(out.length>500_000)child.kill();});
    child.on('close',()=>resolve(out.split(/\r?\n/).flatMap(readHit)));
  });
}
function inChanged(is:RegExp,files:Changed[]) {
  return files.flatMap(({path,after})=>{
    const at=after===null?-1:after.split('\n').findIndex(line=>is.test(line));
    return at<0?[]:[`${path}:${at+1}`];
  });
}
/** Where each name still stands, one place for each file. A name in more than ten files is an ordinary word and left out. */
async function uses(path:string,names:string[],files:Changed[]) {
  const words=names.map(name=>name.split('.').at(-1)!).filter(name=>name.length>3).slice(0,20);
  if(!words.length)return [];
  const root=projectOf(path),mine=new Set(files.map(file=>key(file.path))),outside=root?(await linesWith(root,words)).filter(hit=>!mine.has(key(hit.path))):[];
  return words.map(word=>{
    const is=wordIn(word),first=new Map(outside.filter(hit=>is.test(hit.text)).reverse().map(hit=>[hit.path,`${hit.path}:${hit.line}`]));
    return {word,places:[...inChanged(is,files),...first.values()]};
  }).filter(({places})=>places.length>0&&places.length<=10);
}
/** A name that the same change defines in another file was moved, not lost. */
export async function lost(all:Compared[],files:Changed[]) {
  const warnings:string[]=[];
  for(const {path,gone} of all.slice(0,20)){
    const names=gone.filter(name=>!all.some(other=>other.path!==path&&other.added.has(name)));
    if(!names.length)continue;
    const used=await uses(path,names,files);
    warnings.push(`${path}: no longer has ${names.slice(0,10).join(', ')}${names.length>10?` and ${names.length-10} more`:''}`+used.slice(0,5).map(({word,places})=>`; ${word} is still named at ${places.slice(0,5).join(', ')}`).join(''));
  }
  return warnings;
}
