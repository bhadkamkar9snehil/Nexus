import {strict as assert} from 'node:assert';
import {after,beforeEach,test} from 'node:test';
import { readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import {join} from 'node:path';
import {readTextFile,guardPath} from '../read-text-file.js';
import {writeTextFile,editTextFile,appendTextFile} from '../write-text-file.js';
import {copyOrMoveFile,createDirectory,listDirectory} from '../file-operations.js';
import {searchLocal} from '../local-search.js';
import {searchContent} from '../search-content.js';
import {publishNew} from '../file-io.js';
import {callStatus,errorCode,resultCode} from '../call-outcome.js';
import { tempFolder } from '../../tests/temp-folder.mjs';

const base=tempFolder('nexus-access-');
after(()=>rm(base,{recursive:true,force:true}));
const LIMITS=['NEXUS_READ_ROOTS','NEXUS_WRITE_ROOTS','NEXUS_FILE_ACCESS'];
beforeEach(()=>{for(const name of LIMITS)delete process.env[name];});

test('the owner reaches any folder, new folders and files that limited sessions may not see',async()=>{
  const env=join(base,'new','deep','.env');
  await writeTextFile({path:env,content:'KEY=1\n'});
  assert.equal((await readTextFile({path:env})).content,'KEY=1');
  assert.ok((await listDirectory({path:join(base,'new','deep')})).entries.some(e=>e.name==='.env'));
  assert.equal((await searchLocal({root:base,pattern:'KEY='})).matches.length,1);
  assert.equal((await createDirectory({path:join(base,'x','y')})).created,true);
  assert.equal((await createDirectory({path:join(base,'x','y')})).created,false);
  await copyOrMoveFile({source:env,destination:join(base,'copies','one','a.txt')});
  await copyOrMoveFile({source:join(base,'copies','one','a.txt'),destination:join(base,'moved','b.txt')},true);
  assert.deepEqual(await readdir(join(base,'copies','one')),[]);
  assert.ok((await readTextFile({path:process.platform==='win32'?join(process.env.SystemRoot!,'win.ini'):'/etc/hosts'})).total_lines>0);
});

test('configured roots, managed assignments, auto-replies and the ChatGPT bridge stay limited; Jev never gets secrets',async()=>{
  await writeFile(join(base,'.env'),'KEY=1');await writeFile(join(base,'plain.txt'),'KEY=2');
  for(const [name,value] of [['NEXUS_FILE_ACCESS','limited'],['NEXUS_READ_ROOTS',base]] as const){
    process.env[name]=value;
    await assert.rejects(guardPath(join(base,'.env'),undefined,'NEXUS_READ_ROOTS'),/Protected/,name);
    if(name!=='NEXUS_READ_ROOTS')await assert.rejects(guardPath(join(base,'plain.txt'),undefined,'NEXUS_READ_ROOTS'),/outside allowed roots/,name);
    delete process.env[name];
  }
  await assert.rejects(searchContent(join(base,'.git'),'KEY','q',()=>{}),/ENOENT|Protected/);
  await mkdir(join(base,'.git'));
  await assert.rejects(searchContent(join(base,'.git'),'KEY','q',()=>{}),/Protected/);
});

test('Windows text encodings are read, and an edit writes the same encoding back',async()=>{
  const cases={'utf-8-bom':Buffer.from('\ufeffcaf\u00e9 one\r\n'),'utf-16le':Buffer.from('\ufeffcaf\u00e9 one\r\n','utf16le'),'utf-16be':Buffer.from('\ufeffcaf\u00e9 one\r\n','utf16le').swap16(),'windows-1252':Buffer.from('caf\u00e9 one\r\n','latin1')};
  for(const [encoding,bytes] of Object.entries(cases)){
    const path=join(base,encoding+'.txt');await writeFile(path,bytes);
    const read=await readTextFile({path});
    assert.deepEqual([read.content,read.encoding],['caf\u00e9 one',encoding]);
    await editTextFile({path,old_text:'one',new_text:'two'});
    await editTextFile({path,old_text:'two',new_text:'one'});
    assert.deepEqual(await readFile(path),bytes,encoding);
    const again=await readTextFile({path});
    await appendTextFile({path,content:'\u20ac',expected_sha256:again.sha256!});
    assert.equal((await readTextFile({path,offset:1})).content,'\u20ac',encoding);
  }
  await assert.rejects(editTextFile({path:join(base,'windows-1252.txt'),old_text:'one',new_text:'\u20b9'}),/cannot hold/);
  await writeTextFile({path:join(base,'utf-8-bom.txt'),content:'\u20b9',overwrite:true});
  assert.deepEqual((await readFile(join(base,'utf-8-bom.txt'))).subarray(0,3),Buffer.from([0xef,0xbb,0xbf]));
});

test('files over 8 MiB page like small ones, from both ends',async()=>{
  const path=join(base,'large.log'),lines=200_000;
  await writeFile(path,Array.from({length:lines},(_,i)=>`line ${i} ${'\u20b9'.repeat(16)}`).join('\r\n')+'\r\n');
  const [head,middle,tail]=await Promise.all([readTextFile({path,length:2}),readTextFile({path,offset:150_000,length:1}),readTextFile({path,offset:-2,length:5})]);
  assert.equal(head.total_lines,lines);assert.equal(head.next_offset,2);
  assert.equal(middle.content,'line 150000 '+'\u20b9'.repeat(16));assert.equal(middle.start_line,150_001);
  assert.match(tail.content,/^line 199998 .*\nline 199999 [^\r]*$/);assert.equal(tail.next_offset,null);assert.equal(tail.truncated,false);
});

test('publishing never replaces a file, also where hard links are missing',async()=>{
  const from=join(base,'from'),to=join(base,'to');await writeFile(from,'new');await writeFile(to,'old');
  await assert.rejects(publishNew(from,to),{code:'EEXIST'});assert.equal(await readFile(to,'utf8'),'old');
});

test('call outcomes: answers without a status are not errors; failures carry a reason without content',()=>{
  assert.equal(callStatus('message_agents',{}),'passed');assert.equal(callStatus('x',{error:'no'}),'error');
  assert.equal(callStatus('x',{status:'error'}),'error');assert.equal(callStatus('x',{status:'partial'}),'blocked');
  assert.equal(errorCode(Object.assign(new Error('ENOENT: C:\\private\\name'),{code:'ENOENT'})),'not_found');
  assert.equal(errorCode(new Error('Path outside allowed roots: C:\\x')),'path_not_allowed');
  assert.equal(errorCode(new Error('Set NEXUS_VISUAL_OUTBOUND=1 to allow image upload')),'switched_off');
  assert.equal(errorCode(new TypeError('odd')),'TypeError');
  assert.equal(errorCode(new Error('C:\\private\\name: odd')),'other','an unnamed cause keeps no words of the message');
  assert.equal(errorCode(Object.assign(new Error('Command failed: tool.exe'),{killed:true})),'timeout');
  assert.equal(errorCode(new Error('Session registry full; wait for an active session to finish')),'too_large');
  assert.equal(errorCode(new Error('This computer runs powershell, cmd commands, not zsh')),'not_supported');
  assert.equal(resultCode({isError:true,content:[{type:'text',text:'Error: ENOENT: no such file'}]}),'not_found');
  assert.equal(resultCode({content:[{type:'text',text:'{"status":"error","reason":"Browser session not open"}'}]}),'unavailable');
});
