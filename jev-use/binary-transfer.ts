import {basename} from 'node:path';
import {guardPath} from './read-text-file.js';
import {readBounded,sha256,publishBytes,checkDigest} from './file-io.js';
// MCP sets no size limit. Encoded as text, 10 MiB still fits one message through the internet relay (16 MiB).
export const INLINE_BYTES=10*1024*1024,FILE_BYTES=150*1024*1024;
export function fileInput(f:any){
 if(!f||typeof f.id!=='string'||!f.id.length||f.id.length>128||typeof f.mimeType!=='string'||!f.mimeType||f.digest?.algorithm!=='sha-256'||typeof f.digest?.value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(f.digest.value))throw Error('Invalid file metadata or digest');
 if(Object.keys(f).some(k=>!['id','name','mimeType','size','digest','data'].includes(k))||Object.keys(f.digest).length!==2)throw Error('Invalid file metadata fields');
 if(f.mimeType.length>256||(f.name!==undefined&&(typeof f.name!=='string'||f.name.length>1024)))throw Error('Invalid file name or media type');
 if(!Number.isSafeInteger(f.size)||f.size<0||f.size>FILE_BYTES||(f.data!==undefined&&typeof f.data!=='string'))throw Error('Invalid file size or data');
 const digest=Buffer.from(f.digest.value,'base64url');
 if(digest.length!==32||digest.toString('base64url')!==f.digest.value)throw Error('Invalid digest');
 return {id:f.id,size:f.size,data:f.data,sha256:digest.toString('hex')};
}
export async function binaryTransfer(args:{action:string;path:string;data?:string;sha256?:string;size?:number;allowedRoots?:string[]}){
 const {action,path}=args;
 if(action==='download'){
  const resolved=await guardPath(path,args.allowedRoots,'NEXUS_READ_ROOTS');
  const b=await readBounded(resolved,INLINE_BYTES,'Regular file, maximum 10 MiB; between your computers use local_path for larger files');
  return {status:'done',action,name:basename(resolved),bytes:b.length,sha256:sha256(b),blob:b.toString('base64'),decisions:0};
 }
 if(action!=='upload')throw Error('Invalid action');
 if(typeof args.data!=='string'||args.data.length>Math.ceil(INLINE_BYTES/3)*4)throw Error('Invalid base64 or size limit exceeded');
 const b=Buffer.from(args.data,'base64'),digest=sha256(b);
 if(b.length>INLINE_BYTES||b.toString('base64')!==args.data||args.size!==b.length||typeof args.sha256!=='string')throw Error('Size or SHA-256 mismatch');
 checkDigest(digest,args.sha256);
 const resolved=await guardPath(path,args.allowedRoots,'NEXUS_WRITE_ROOTS',true);
 try{await publishBytes(resolved,b);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw Error('Destination exists');throw e;}
 return {status:'done',action,name:basename(resolved),bytes:b.length,sha256:digest,decisions:0};
}
