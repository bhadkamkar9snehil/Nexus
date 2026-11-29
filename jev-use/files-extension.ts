import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {createReadStream,createWriteStream,unlinkSync,rmdirSync} from 'node:fs';
import {link,lstat,mkdtemp,rmdir,unlink} from 'node:fs/promises';
import {join,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {isDeepStrictEqual} from 'node:util';
import {ProtocolError} from '@modelcontextprotocol/server';
import {guardPath} from './read-text-file.js';
import {fileDigest,missing,checkDigest,checkUnchanged,regularFile} from './file-io.js';
import {binaryTransfer,fileInput,INLINE_BYTES,FILE_BYTES} from './binary-transfer.js';

export const FILES='io.modelcontextprotocol/files';
const CAP='io.modelcontextprotocol/clientCapabilities';
const TTL=5*60_000,MAX_ACTIVE=4;
const token=()=>randomBytes(32).toString('hex');
const invalid=()=>new ProtocolError(-32602,'Invalid or expired file request state');
const needUpload=()=>new ProtocolError(-32021,'Missing required client capability',{requiredCapabilities:{extensions:{[FILES]:{upload:{}}}}});
const record=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function filesCapability(envelope:any,meta:any){
 const x=meta?.[CAP]?.extensions?.[FILES]??envelope?.[CAP]?.extensions?.[FILES];
 return record(x)&&x.revision===undefined?x:undefined;
}
type Ticket={kind:'upload'|'download';dir:string;file:string;size:number;digest:string;expires:number;phase:'staging'|'waiting'|'receiving'|'ready'|'consumed';state?:string;args?:unknown;cap?:unknown;destination?:string};
function response(value:unknown){return {resultType:'complete',content:[{type:'text',text:JSON.stringify(value)}]};}
function checkTarget(req:IncomingMessage,t:Ticket,host:string){
 if(req.headers.host!==host||req.headers.origin||req.headers.authorization||req.headers.cookie)return false;
 return Date.now()<t.expires;
}
async function stageStream(input:NodeJS.ReadableStream,t:Ticket){
 let bytes=0;const hash=createHash('sha256');
 const meter=new Transform({transform(chunk,_enc,cb){bytes+=chunk.length;if(bytes>t.size)return cb(Error('File exceeds declared size'));hash.update(chunk);cb(null,chunk);}});
 await pipeline(input,meter,createWriteStream(t.file,{flags:'wx',mode:0o600}),{signal:AbortSignal.timeout(Math.max(1,t.expires-Date.now()))});
 if(bytes!==t.size)throw Error('Size mismatch');
 const digest=hash.digest('hex');checkDigest(digest,t.digest||undefined);return digest;
}
async function receive(req:IncomingMessage,t:Ticket){
 if(req.headers['content-length']!==String(t.size)||req.headers['content-encoding']||req.headers['transfer-encoding'])throw Error('Invalid transfer size or encoding');
 await stageStream(req,t);
}
async function vacant(path:string){
 const dest=await guardPath(path,undefined,'NEXUS_WRITE_ROOTS',true);
 const info=await lstat(dest).catch(e=>{if(!missing(e))throw e;return null});
 if(info)throw Error('Destination exists');
 return dest;
}
export function createFiles(){
 const enabled=process.env.NEXUS_MCP_FILES_LOOPBACK==='1';
 const tickets=new Map<string,Ticket>();
 const cleanup=async(id:string,t:Ticket)=>{
  t.phase='consumed';
  if(t.file)await unlink(t.file).catch(()=>{});
  if(t.dir)await rmdir(t.dir).catch(()=>{});
  tickets.delete(id);
 };
 // On normal stdio shutdown, remove only files and directories created by this instance.
 function closeStaging(){
  for(const t of tickets.values()){
   try{if(t.file)unlinkSync(t.file);}catch{}
   try{if(t.dir)rmdirSync(t.dir);}catch{}
  }
 }
 if(enabled){process.once('exit',closeStaging);process.stdin.once('end',closeStaging);}
 const sweep=()=>{for(const [id,t] of tickets)if(t.expires<=Date.now()&&['waiting','ready'].includes(t.phase))void cleanup(id,t);};
 if(enabled)setInterval(sweep,30_000).unref();
 let host='',starting:Promise<string>|undefined;
 async function serve(req:IncomingMessage,res:ServerResponse){
  const id=req.url?.slice(1)??'',t=tickets.get(id);
  const finish=(code:number)=>{res.writeHead(code,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end();};
  if(!t||!checkTarget(req,t,host))return finish(404);
  if(req.method==='PUT'&&t.kind==='upload'&&t.phase==='waiting'){
   t.phase='receiving';
   try{await receive(req,t);t.phase='ready';finish(204);}
   catch{await cleanup(id,t);if(!res.destroyed&&!res.headersSent)finish(400);}
   return;
  }
  if(req.method!=='GET'||t.kind!=='download'||t.phase!=='ready')return finish(404);
  t.phase='receiving';
  try{
   res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':t.size,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   await pipeline(createReadStream(t.file),res,{signal:AbortSignal.timeout(Math.max(1,t.expires-Date.now()))});
  }catch{res.destroy();}finally{await cleanup(id,t);}
 }
 function endpoint(){
  if(!starting)starting=new Promise<string>((resolve,reject)=>{
   const http=createServer((req,res)=>void serve(req,res).catch(()=>res.destroy()));
   http.requestTimeout=TTL;http.headersTimeout=10_000;http.maxConnections=8;
   http.once('error',reject);http.listen(0,'127.0.0.1',()=>{
    const addr=http.address();if(!addr||typeof addr==='string')return reject(Error('No transfer address'));
    host='127.0.0.1:'+addr.port;http.unref();resolve('http://'+host);
   });
  });
  return starting;
 }
 async function allocate(kind:Ticket['kind'],parent:string,size:number,digest:string){
  sweep();if(tickets.size>=MAX_ACTIVE)throw Error('File transfer capacity reached');
  const id=token(),t:Ticket={kind,dir:'',file:'',size,digest,expires:Date.now()+TTL,phase:'staging'};
  tickets.set(id,t);
  try{t.dir=await mkdtemp(join(parent,'.nexus-transfer-'));t.file=join(t.dir,'bytes');const url=(await endpoint())+'/'+id;return {id,t,url};}
  catch{await cleanup(id,t);throw Error('Transfer staging unavailable');}
 }
 async function upload(args:any,cap:any,state:unknown){
  if(state!==undefined){
   const found=[...tickets].find(([,t])=>t.state===state);
   if(!found)throw invalid();
   const [id,t]=found;
   if(t.expires<=Date.now()||!isDeepStrictEqual(t.args,args)||!isDeepStrictEqual(t.cap,cap)||t.phase==='consumed')throw invalid();
   if(t.phase!=='ready')throw Error('Uploaded bytes not confirmed');
   t.phase='consumed'; // atomic in this process before any asynchronous publication
   try{
    const dest=await vacant(args.path);
    const info=await regularFile(t.file);
    if(dest!==t.destination||info.size!==t.size)throw Error('Uploaded file or destination changed');
    checkDigest(await fileDigest(t.file),t.digest);
    await checkUnchanged(t.file,info);
    await link(t.file,dest);
    return response({status:'done',action:'upload',name:basename(dest),bytes:t.size,sha256:t.digest,decisions:0});
   }finally{await cleanup(id,t);}
  }
  if(!record(args)||Object.keys(args).some(k=>!['path','file'].includes(k)))throw Error('Invalid upload arguments');
  const f=fileInput(args.file);
  if(f.data!==undefined||f.size===0)return response(await binaryTransfer({action:'upload',path:args.path,...f,data:f.data??''}));
  if(!enabled)throw Error('Out-of-band file transfer is not enabled');
  if(!record(cap?.upload))throw needUpload();
  const destination=await vacant(args.path),{t,url}=await allocate('upload',dirname(destination),f.size,f.sha256);
  t.state='nexus-files:'+token();t.args=structuredClone(args);t.cap=structuredClone(cap);t.destination=destination;t.phase='waiting';
  return {resultType:'upload_required',content:[],uploads:[{fileId:f.id,url,credentials:'omit',expiresAt:new Date(t.expires).toISOString()}],requestState:t.state};
 }
 async function download(path:string){
  const source=await guardPath(path,undefined,'NEXUS_READ_ROOTS'),info=await regularFile(source);
  if(info.size>FILE_BYTES)throw Error('Regular file required, maximum 150 MiB');
  const {id,t,url}=await allocate('download',tmpdir(),info.size,'');
  try{
   t.digest=await stageStream(createReadStream(source),t);
   await checkUnchanged(source,info);
   t.phase='ready';
   return {...response({status:'done',action:'download',name:basename(source),bytes:t.size,sha256:t.digest,decisions:0}),_meta:{[FILES]:{downloads:[{name:basename(source),mimeType:'application/octet-stream',size:t.size,digest:{algorithm:'sha-256',value:Buffer.from(t.digest,'hex').toString('base64url')},url,credentials:'omit',expiresAt:new Date(t.expires).toISOString()}]}}};
  }catch{await cleanup(id,t);throw Error('Download staging failed');}
 }
 return {capabilities:{maxInlineBytes:INLINE_BYTES,...(enabled?{upload:{}}:{})},
  async call(name:string,args:any,cap:any,state:unknown){
   if(name==='nexus_upload_file')return upload(args,cap,state);
   if(state!==undefined&&(name==='nexus_transfer_file'||(typeof state==='string'&&state.startsWith('nexus-files:'))))throw invalid();
   if(enabled&&name==='nexus_transfer_file'&&args.action==='download'&&record(cap?.download))return download(args.path);
  }};
}
