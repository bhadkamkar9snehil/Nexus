import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile,link,mkdir,readdir,stat,unlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {guardPath,hiddenPath,readTextFile} from './read-text-file.js';
import {sha256,fileDigest,checkDigest,publishNew,regularFile,checkUnchanged} from './file-io.js';

type PathOptions={path:string;allowedRoots?:string[]};
const readPath=(o:PathOptions)=>guardPath(o.path,o.allowedRoots,'NEXUS_READ_ROOTS');
const writePath=(o:PathOptions,newPath=false)=>guardPath(o.path,o.allowedRoots,'NEXUS_WRITE_ROOTS',newPath);
function bounded(value:number,min:number,max:number,label:string){
  if(!Number.isSafeInteger(value)||value<min||value>max)throw new Error('Invalid '+label);
  return value;
}
const done={status:'done',decisions:0} as const;
export async function listDirectory(o:PathOptions&{offset?:number;limit?:number;expected_snapshot?:string}){
  const offset=bounded(o.offset??0,0,1_000_000,'offset'),limit=bounded(o.limit??100,1,200,'limit');
  const path=await readPath(o);
  const entries=(await readdir(path,{withFileTypes:true}))
    .filter(entry=>!hiddenPath(join(path,entry.name)))
    .map(entry=>({name:entry.name,kind:entry.isSymbolicLink()?'link':entry.isDirectory()?'directory':entry.isFile()?'file':'other'}))
    .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const snapshot=sha256(JSON.stringify(entries));
  if(o.expected_snapshot!==undefined&&o.expected_snapshot!==snapshot)throw new Error('Directory changed; restart listing');
  const page=entries.slice(offset,offset+limit),next=offset+page.length;
  return {...done,path,entries:page,snapshot,total:entries.length,next_offset:next<entries.length?next:null,truncated:next<entries.length};
}

export async function getFileInfo(o:PathOptions&{hash?:boolean}){
  const path=await readPath(o),info=await stat(path);
  let digest:string|undefined;
  if(o.hash===true){
    if(!info.isFile())throw new Error('Hash requires a regular file');
    digest=await fileDigest(path);await checkUnchanged(path,info);
  }
  return {...done,path,kind:info.isFile()?'file':info.isDirectory()?'directory':'other',
    bytes:info.isFile()?info.size:null,created_at:info.birthtime.toISOString(),modified_at:info.mtime.toISOString(),sha256:digest};
}

export async function readMultipleFiles(o:{paths:string[];offset?:number;length?:number;allowedRoots?:string[]}){
  if(!Array.isArray(o.paths)||!o.paths.length||o.paths.length>8||o.paths.some(p=>typeof p!=='string'||!p.length||p.length>2000))throw new Error('Supply 1-8 file paths');
  const maxChars=Math.floor(48*1024/o.paths.length);
  const files=await Promise.all(o.paths.map(async path=>{
    try{return await readTextFile({path,offset:o.offset,length:o.length,allowedRoots:o.allowedRoots,maxChars});}
    catch(error){return {status:'error',path,error:error instanceof Error?error.message:'Read failed'};}
  }));
  return {...done,files};
}

export async function createDirectory(o:PathOptions){
  const path=await writePath(o,true);
  return {...done,path,created:await mkdir(path,{recursive:true})!==undefined};
}

type CopyOptions={source:string;destination:string;expected_sha256?:string;allowedRoots?:string[]};
async function copyNew(source:string,destination:string,original:Awaited<ReturnType<typeof stat>>,expected?:string){
  const temp=destination+'.nexus-'+randomUUID()+'.tmp';
  await copyFile(source,temp,constants.COPYFILE_EXCL);
  try {
    const digest=await fileDigest(temp);
    checkDigest(digest,expected);
    await checkUnchanged(source,original);
    // Compare the bytes, not just names and lengths, before publishing.
    if(await fileDigest(source)!==digest)throw new Error('Source changed or copy digest mismatch');
    await checkUnchanged(source,original);
    await publishNew(temp,destination);
    return digest;
  }finally{await unlink(temp).catch(()=>{});}
}
async function moveLinked(source:string,destination:string,original:Awaited<ReturnType<typeof stat>>,expected?:string){
  const digest=await fileDigest(source);
  checkDigest(digest,expected);
  await checkUnchanged(source,original);
  try{await link(source,destination);}
  catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw error;return undefined;} // This drive has no hard links: copy instead.
  return digest;
}
export async function copyOrMoveFile(o:CopyOptions,move=false){

  const source=await readPath({path:o.source,allowedRoots:o.allowedRoots});
  await regularFile(o.source); // Refuse final-component links.
  if(move)await writePath({path:source,allowedRoots:o.allowedRoots});
  const destination=await writePath({path:o.destination,allowedRoots:o.allowedRoots},true);
  const original=await regularFile(source);
  await mkdir(dirname(destination),{recursive:true});
  const linkedDigest=move&&original.dev===(await stat(dirname(destination))).dev?await moveLinked(source,destination,original,o.expected_sha256):undefined;
  const linked=linkedDigest!==undefined,digest=linkedDigest??await copyNew(source,destination,original,o.expected_sha256);
  if(move){
    // A failed source removal leaves a verified copy. Never delete that copy automatically.
    try{
      if(linked)await checkUnchanged(destination,original,true);
      else if(await fileDigest(destination)!==digest)throw new Error('Destination changed before source removal');
      await checkUnchanged(source,original,linked);
      await unlink(source);
    }
    catch(error){return {...done,status:'partial',source,destination,bytes:original.size,sha256:digest,source_removed:false,shared_identity:linked,error:'Destination published; source removal not confirmed'};}
  }
  return {...done,source,destination,bytes:original.size,sha256:digest,source_removed:move};
}
