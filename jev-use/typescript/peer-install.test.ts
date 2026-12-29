import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import {join} from 'node:path';
import {addPeer,setPeer} from '../../peers.mjs';
import {announceVersion,handlePeerInstaller,installerFromPeer} from '../../peer-install.mjs';
import { tempFolder } from '../../tests/temp-folder.mjs';

const FILE='Nexus-Harness-Setup-9.9.9-windows-x64.exe',DATA=Buffer.from('installer bytes'.repeat(100));
const SHA=createHash('sha256').update(DATA).digest('hex'),IP='100.90.0.1';
const run=async()=>({Self:{HostName:'pc',UserID:1,TailscaleIPs:['100.90.0.2'],Online:true},Peer:{
  laptop:{HostName:'laptop',UserID:1,TailscaleIPs:[IP],Online:true},guest:{HostName:'guest',UserID:2,TailscaleIPs:['100.90.0.9'],Online:true}}});

async function pair(t:any){
  const [sender,receiver]=await Promise.all(['send','receive'].map(async name=>{
    const root=tempFolder(`nexus-${name}-`);t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'secrets'),{recursive:true});await writeFile(join(root,'secrets','peers.json'),JSON.stringify({self:name,peers:[]}));
    return root;
  }));
  const folder=join(sender,'staged');await mkdir(folder);await writeFile(join(folder,FILE),DATA);
  const checks:string[]=[];
  const {inbound}=await addPeer(sender,{name:'laptop',url:'http://100.90.0.1:8770',own:true} as any) as any;
  await addPeer(receiver,{name:'pc',url:'http://100.90.0.2:8770',own:true,outbound:inbound} as any);
  const call=(body:object,ip=IP,token=inbound)=>handlePeerInstaller(sender,ip,'Bearer '+token,body,{run,folder,check:async(r:string)=>{checks.push(r);}} as any) as Promise<any>;
  const fetcher=(async(url:string,init:any)=>{
    assert.equal(url,'http://100.90.0.2:8770/peer/installer');
    const reply=await call(JSON.parse(init.body),IP,init.headers.Authorization.slice(7));
    return reply.file?new Response(new Uint8Array(await readFile(reply.file.path)).subarray(reply.file.from)):new Response(JSON.stringify(reply.json),{status:reply.status});
  }) as any;
  return {sender,receiver,call,fetcher,inbound,checks};
}

test('an installer passes between own computers, whole or from an offset',async t=>{
  const {receiver,fetcher}=await pair(t);
  for(const offset of [0,700]){
    const found=await installerFromPeer(receiver,{file:FILE,sha256:SHA,offset},fetcher) as any;
    assert.deepEqual([found.peer,found.size],['pc',DATA.length]);
    assert.deepEqual(Buffer.from(await found.response.arrayBuffer()),DATA.subarray(offset));
  }
  assert.equal(await installerFromPeer(receiver,{file:FILE,sha256:'0'.repeat(64)},fetcher),null,'another checksum is another file');
  assert.equal(await installerFromPeer(receiver,{file:FILE,sha256:SHA,offset:DATA.length},fetcher),null);
  assert.equal(await installerFromPeer(receiver,{file:'..\\secrets\\peers.json',sha256:SHA},fetcher),null);
});
test('strangers, other owners, disabled computers and path tricks get nothing',async t=>{
  const {sender,call,inbound}=await pair(t),has={action:'has',file:FILE,sha256:SHA};
  assert.equal((await call(has)).status,200);
  assert.equal((await call(has,IP,'x'.repeat(48))).status,401);
  assert.equal((await call(has,'100.90.0.9')).status,403);
  assert.equal((await call({...has,file:'../'+FILE})).status,404);
  assert.equal((await call({...has,action:'get',offset:-1})).status,416);
  assert.equal((await call({action:'run'})).status,400);
  await setPeer(sender,'laptop',{enabled:false} as any);
  assert.equal((await call(has,IP,inbound)).status,403);
});
test('a newer computer makes an older one check at once, but only when it is older and not twice in a minute',async t=>{
  const {sender,receiver,call,fetcher,checks}=await pair(t);
  await writeFile(join(sender,'VERSION'),'1.0.0');
  assert.equal((await call({action:'update',version:'1.0.0'})).json.checking,false);
  await writeFile(join(receiver,'VERSION'),'1.1.0');
  assert.deepEqual(await announceVersion(receiver,{fetcher}),['pc']);
  assert.deepEqual(checks,[sender]);
  assert.equal((await call({action:'update',version:'1.2.0'})).json.checking,false);
});
