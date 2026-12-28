import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {findFiles,searchStatus} from '../find-files.js';
import {mapFiles,rootPlan} from '../file-map.js';
import {searchContent} from '../search-content.js';
import {searchLocal,startSearch,searchResults,stopSearch,listSearches} from '../local-search.js';
import {readTextFile} from '../read-text-file.js';
import {readDocument} from '../read-document.js';
import {buildDrawioDiagram} from '../drawio-diagram.js';
import {binaryTransfer,fileInput} from '../binary-transfer.js';
import {readPart,writePart} from '../file-parts.js';
const transferPart=(action:string,path:string,args:any)=>action==='download'?readPart(path,args.offset):writePart(path,args);
import {writeTextFile,editTextFile,appendTextFile} from '../write-text-file.js';
import {listDirectory,getFileInfo,readMultipleFiles,createDirectory,copyOrMoveFile} from '../file-operations.js';
import {readImage} from '../file-formats.js';
import {NOT_ON_MAC} from '../tool-catalog.js';
import type {ToolRegistry} from '../tool-registry.js';
import type {ToolInvocation} from '../tool-context.js';

const json=async(value:unknown)=>JSON.stringify(await value);

async function find({args,required,addUsage}:ToolInvocation){
  const drive=args.drive??'C',kind=args.kind??'any',limit=args.limit??20;
  if(typeof drive!=='string'||!/^[A-Za-z]$/.test(drive))throw new Error('drive must be one letter');
  if(!['any','file','folder'].includes(kind))throw new Error('Invalid kind');
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new Error('Invalid limit');
  return findFiles({pattern:required('pattern'),drive,kind,limit,pathFilter:args.path_filter===undefined?undefined:required('path_filter'),query:args.query===undefined?undefined:required('query')},addUsage);
}
async function map({args,required,addUsage}:ToolInvocation){
  if(process.platform!=='win32')throw new Error(NOT_ON_MAC.map_files);
  const action=args.action??'build',roots=args.roots??[join(homedir(),'Downloads'),join(homedir(),'Documents')],limitUnits=args.limit_units;
  if(!['build','view','root_plan','serve'].includes(action))throw new Error('Invalid action');
  if(!Array.isArray(roots)||roots.length>5||roots.some(r=>typeof r!=='string'||!/^[A-Za-z]:\\/.test(r)))throw new Error('roots must be absolute Windows paths');
  if(limitUnits!==undefined&&(!Number.isInteger(limitUnits)||limitUnits<1))throw new Error('Invalid limit_units');
  const outDir=args.out_dir===undefined?join(homedir(),'tools','file-map'):required('out_dir');
  if(action==='serve'){
    spawn(process.execPath,[join(import.meta.dirname,'..','file-map-serve.mjs'),outDir,'8766'],{windowsHide:true,detached:true,stdio:'ignore'}).unref();
    if(args.open!==false)spawn('cmd.exe',['/c','start','','http://127.0.0.1:8766/root_plan.html'],{windowsHide:true,detached:true,stdio:'ignore'}).unref();
    return JSON.stringify({status:'done',action:'serve',url:'http://127.0.0.1:8766/',pages:['root_plan.html','review.html','treemap.html'],steps:0});
  }
  return action==='root_plan'?rootPlan({roots,outDir,limit:limitUnits,open:args.open===true},addUsage):mapFiles({action,roots,outDir,limitUnits,open:args.open===true},addUsage);
}
const searchArgs=({args,required}:ToolInvocation)=>({root:required('root'),pattern:required('pattern'),glob:args.glob===undefined?undefined:required('glob'),regex:args.regex,limit:args.limit,kind:args.kind});
export function registerSearchTools(r:ToolRegistry<ToolInvocation>){
  r.bind('nexus_build_diagram',({args,required})=>json(buildDrawioDiagram(required('title'),args.nodes,args.edges)));
  r.bind('search_status',()=>searchStatus());
  r.bind('find_files',find);
  r.bind('map_files',map);
  r.bind('jev_search_content',({required,addUsage})=>searchContent(required('root'),required('pattern'),required('query'),addUsage));
  r.bind('search_local',c=>json(searchLocal(searchArgs(c))));
  r.bind('nexus_read_file',({args,required})=>json(readTextFile({path:required('path'),offset:args.offset,length:args.length})));
  r.bind('nexus_read_document',({args,required})=>json(readDocument({path:required('path'),offset:args.offset,length:args.length,sheet:args.sheet===undefined?undefined:required('sheet')})));
  r.bind('nexus_write_file',({args,required})=>json(writeTextFile({path:required('path'),content:args.content,overwrite:args.overwrite,expected_sha256:args.expected_sha256})));
  r.bind('nexus_edit_file',({args,required})=>json(editTextFile({path:required('path'),old_text:args.old_text,new_text:args.new_text,expected_replacements:args.expected_replacements})));
  r.bind('nexus_transfer_file',({args,required})=>json(Number.isSafeInteger(args.offset)&&args.offset>=0?transferPart(required('action'),required('path'),args):binaryTransfer({action:required('action'),path:required('path'),data:args.data,size:args.size,sha256:args.sha256})));
  r.bind('nexus_upload_file',({args,required})=>{const f=fileInput(args.file);return json(binaryTransfer({action:'upload',path:required('path'),...f,data:f.size===0&&f.data===undefined?'':f.data}));});
  r.bind('list_directory',({args,required})=>json(listDirectory({path:required('path'),offset:args.offset,limit:args.limit,expected_snapshot:args.expected_snapshot})));
  r.bind('get_file_info',({args,required})=>json(getFileInfo({path:required('path'),hash:args.hash})));
  r.bind('read_multiple_files',({args})=>json(readMultipleFiles({paths:args.paths,offset:args.offset,length:args.length})));
  r.bind('create_directory',({required})=>json(createDirectory({path:required('path')})));
  r.bind('copy_file',({args,required})=>json(copyOrMoveFile({source:required('source'),destination:required('destination'),expected_sha256:args.expected_sha256})));
  r.bind('move_file',({args,required})=>json(copyOrMoveFile({source:required('source'),destination:required('destination'),expected_sha256:args.expected_sha256},true)));
  r.bind('nexus_append_file',({args,required})=>json(appendTextFile({path:required('path'),content:args.content,expected_sha256:required('expected_sha256')})));
  r.bind('start_search',c=>json(startSearch(searchArgs(c))));
  r.bind('get_more_search_results',({args,required})=>json(searchResults(required('search_id'),args.offset,args.limit)));
  r.bind('stop_search',({args,required})=>json(stopSearch(required('search_id'),args.release===true)));
  r.bind('list_searches',()=>json(listSearches()));
  r.bind('nexus_read_image',({required})=>json(readImage({path:required('path')})));
}
