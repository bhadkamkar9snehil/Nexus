// Only resume completed Nexus-owned native sessions, in their original scope.
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const validSessionId=v=>typeof v==='string'&&uuid.test(v);
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const directory=root=>join(process.env.NEXUS_PEERS_DIR||join(root,'secrets'),'fleet-sessions');
function file(root,owner,id){
 if(!validSessionId(id)||typeof owner!=='string'||!owner||owner.length>100)throw Error('Invalid session checkpoint identity');
 return join(directory(root),digest([owner,id])+'.json');
}
async function identity(profile,cwd,project){
 return {profile:profile.id,runtime:profile.runtime,profileHash:digest(profile),workspace:await realpath(cwd),project:project??null};
}
export async function recordSession(root,{owner,jobId,profile,cwd,project,sessionId,full=false}){
 if(full||!validSessionId(jobId)||!validSessionId(sessionId)||!['claude','codex'].includes(profile.runtime))return false;
 const f=file(root,owner,jobId),row={schema:1,owner,jobId,...await identity(profile,cwd,project),sessionId,createdAt:Date.now()};
 await mkdir(directory(root),{recursive:true});
 const temp=f+'.'+randomUUID()+'.tmp';
 try{await writeFile(temp,JSON.stringify(row),{mode:0o600,flag:'wx'});await rename(temp,f);return true}finally{await rm(temp,{force:true}).catch(()=>{})}
}
export async function claimSession(root,{owner,from,profile,cwd,project,jobId,full=false}){
 if(full||!validSessionId(jobId)||from===jobId)throw Error('Only read-only Nexus sessions may continue');
 const f=file(root,owner,from),row=JSON.parse(await readFile(f,'utf8'));
 const expected=await identity(profile,cwd,project);
 if(row.schema!==1||row.owner!==owner||row.jobId!==from||!validSessionId(row.sessionId)||Object.keys(expected).some(k=>row[k]!==expected[k]))throw Error('Session checkpoint scope changed');
 // A previous checkpoint has exactly one successor. A crash after claiming cannot silently replay.
 await writeFile(f+'.claimed',JSON.stringify({jobId,at:Date.now()}),{flag:'wx',mode:0o600});
 return row.sessionId;
}
