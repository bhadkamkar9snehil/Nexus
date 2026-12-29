import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
import {mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {callTarget} from '../call-target.js';
import {changedPaths,errorCode} from '../call-outcome.js';
import {changeFiles,type ChangeOptions} from '../change-files.js';
import {begin,load,prune,recent} from '../change-store.js';
import {difference,replaceText,whyMissing} from '../change-text.js';
import {tempFolder} from '../../tests/temp-folder.mjs';

async function setup(t:TestContext) {
  const root=tempFolder('nexus-change-'),store=join(root,'store');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const at=(name:string)=>join(root,name),text=(name:string)=>readFile(at(name),'utf8');
  return {root,store,at,text,put:async(name:string,value:string|Buffer)=>{await writeFile(at(name),value);return at(name);},run:(o:ChangeOptions)=>changeFiles({allowedRoots:[root],store,...o}) as Promise<any>};
}

test('every edit that does not fit is named at once, with the place that was meant', async t=>{
  const {put,run,text}=await setup(t),a=await put('a.js','function one() {\n    return 1;\n}\nconst x = 1;\nconst x = 1;\n'),b=await put('b.js','done already\n');
  await assert.rejects(run({edits:[{path:a,old_text:'function one() {\n  return 1;',new_text:'q'},{path:b,old_text:'was open before',new_text:'done already'},{path:join(a,'..','none.js'),old_text:'a',new_text:'b'}]}),(error:Error)=>{
    assert.match(error.message,/^3 problems/);
    assert.match(error.message,/Edit 1 .*only spaces differ: line 2 is " {4}return 1;"/);
    assert.match(error.message,/Edit 2 .*already there at line 1/);
    assert.match(error.message,/Edit 3 .*does not exist/);
    assert.equal(errorCode(error),'conflict');
    return true;
  });
  await assert.rejects(run({edits:[{path:a,old_text:'const x = 1;',new_text:'y'}]}),/found 2 times, expected 1 \(lines 4, 5\)/);
  assert.match(whyMissing('a\nlet total = sum(items);\nb','let total = add(items);',''),/closest place is line 2; line 2 is "let total = sum\(items\);"/);
  assert.match(whyMissing('abc','zzz yyy',''),/nothing similar/);
  assert.match(await text('a.js'),/^function one/);
});
test('patterns, every place, whole files and deleting work together and come back with undo', async t=>{
  const {put,run,text,at}=await setup(t),a=await put('a.txt','v1 v2 v3'),b=await put('b.txt','old'),c=await put('c.bin',Buffer.from([0,1,2]));
  const edits=[{path:a,old_text:'v(\\d)',new_text:'n$1',regex:true,replace_all:true},{path:a,old_text:'n2',new_text:'$& $1'},{path:b,content:'new\n',overwrite:true},{path:c,delete:true},{path:at('new/deep/d.txt'),content:'d'}];
  const seen=await run({edits,preview:true});
  assert.match(seen.diff,/-v1 v2 v3\n\+n1 \$& \$1 n3/);
  assert.equal(await text('a.txt'),'v1 v2 v3');
  const done=await run({edits});
  assert.deepEqual([await text('a.txt'),await text('b.txt'),await text('new/deep/d.txt')],['n1 $& $1 n3','new\n','d']);
  await assert.rejects(stat(c),/ENOENT/);
  assert.deepEqual(changedPaths('change_files',done),done.files.map((file:any)=>file.path));
  assert.equal(changedPaths('change_files',seen),undefined);
  assert.equal((await run({undo:done.change_id})).status,'done');
  assert.deepEqual([await text('a.txt'),await text('b.txt'),[...await readFile(c)]],['v1 v2 v3','old',[0,1,2]]);
  await assert.rejects(stat(at('new')),/ENOENT/,'folders the change made are gone');
});
test('show lists changes, and undo names the later change that is in the way', async t=>{
  const {put,run}=await setup(t),path=await put('a.txt','1\n'),first=await run({edits:[{path,old_text:'1',new_text:'2'}]});
  await new Promise(resolve=>setTimeout(resolve,5));
  const second=await run({edits:[{path,old_text:'2',new_text:'3'}]}),list=await run({show:'recent'});
  assert.deepEqual(list.changes.map((c:any)=>[c.change_id,c.state]),[[second.change_id,'done'],[first.change_id,'done']]);
  assert.match((await run({show:first.change_id})).diff,/-1\n\+2\n/);
  await assert.rejects(run({undo:first.change_id}),new RegExp('by change '+second.change_id));
  assert.equal((await run({edits:[{path,content:'3\n',overwrite:true}]})).unchanged,true);
});
test('mixed line ends, encoding and JSON stay right', async t=>{
  const {put,run,text}=await setup(t),mixed=await put('m.txt','a\r\nb\nc\nd\n'),ansi=await put('l.txt',Buffer.from('caf\xe9 1','latin1')),json=await put('p.json','{"a":1}');
  await run({edits:[{path:mixed,old_text:'a\nb',new_text:'x\ny'},{path:ansi,old_text:'1',new_text:'\u20ac'}]});
  assert.equal(await text('m.txt'),'x\r\ny\nc\nd\n');
  assert.deepEqual([...await readFile(ansi)].slice(-3),[0xe9,0x20,0x80]);
  await assert.rejects(run({edits:[{path:json,old_text:'1',new_text:'1,'}]}),/valid JSON/);
  assert.equal(replaceText('a\r\n','a','b\nc').text,'b\r\nc\r\n');
});
test('agents that change one file at the same moment do not lose an edit', async t=>{
  const {put,run,text}=await setup(t),path=await put('a.txt',Array.from({length:12},(_,i)=>`line${i};`).join('\n'));
  await Promise.all(Array.from({length:12},(_,i)=>run({edits:[{path,old_text:`line${i};`,new_text:`done${i};`}]})));
  assert.equal(await text('a.txt'),Array.from({length:12},(_,i)=>`done${i};`).join('\n'));
});
test('a change that a crash cut in half is put back by the next call', async t=>{
  const {root,store,put,run,text}=await setup(t),a=await put('a.txt','a'),b=await put('b.txt','b');
  const dead=spawnSync(process.execPath,['-e','']).pid,id='00000000-0000-4000-8000-000000000000';
  await mkdir(store,{recursive:true});
  const change=await begin(store,id,'x',[{path:a,before:Buffer.from('a'),after:Buffer.from('A')},{path:b,before:Buffer.from('b'),after:Buffer.from('B')}],[{added:1,removed:1,diff:''},{added:1,removed:1,diff:''}]);
  await writeFile(join(store,id,'change.json'),JSON.stringify({...change,pid:dead}));
  await writeFile(a,'A'); // The process died before it wrote b.
  const next=await run({edits:[{path:join(root,'c.txt'),content:'c'}]});
  assert.deepEqual([next.repaired[0].change_id,await text('a.txt'),await text('b.txt'),(await load(store,id)).state],[id,'a','b','put_back']);
  assert.ok(!readdirSync(store).some(name=>name.startsWith('unfinished-')));
});
test('earlier files go after 30 days', async t=>{
  const {store,put,run}=await setup(t),path=await put('a.txt','1');
  await run({edits:[{path,old_text:'1',new_text:'2'}]});
  await prune(store,Date.now()+29*86_400_000,true);
  assert.equal((await recent(store)).length,1);
  await prune(store,Date.now()+31*86_400_000,true);
  assert.equal((await recent(store)).length,0);
});
test('the diff turns the old text into the new one', ()=>{
  let seed=7;
  const random=(n:number)=>(seed=seed*48271%2147483647)%n,lines=(n:number)=>Array.from({length:n},()=>'l'+random(12));
  for(let round=0;round<300;round++){
    const a=lines(random(25)+1),b=[...a];
    for(let i=random(6);i>=0;i--)b.splice(random(b.length+1),random(3),...lines(random(3)));
    if(!b.length)b.push('z');
    const {diff}=difference('f',a.join('\n')+'\n',b.join('\n')+'\n'),result=[...a];
    let shift=0;
    for(const hunk of diff.split(/^(?=@@)/m).slice(1)){
      const [head,...body]=hunk.replace(/\n$/,'').split('\n'),from=Number(/-(\d+)/.exec(head!)![1])-1,old=body.filter(l=>l[0]!=='+').map(l=>l.slice(1)),fresh=body.filter(l=>l[0]!=='-').map(l=>l.slice(1));
      assert.deepEqual(result.slice(from+shift,from+shift+old.length),old);
      result.splice(from+shift,old.length,...fresh);shift+=fresh.length-old.length;
    }
    assert.deepEqual(result,b);
  }
});
test('the owner\'s record names the files of an edit, and few tools are always in sight', ()=>{
  assert.equal(callTarget({edits:[{path:'C:\\a.txt',old_text:'secret'},{path:'C:\\b.txt'}]}),'C:\\a.txt and 1 more');
  const source=readFileSync(new URL('../shared.ts',import.meta.url),'utf8'),names=/ALWAYS_VISIBLE = new Set\(\[([^\]]+)/.exec(source)![1]!.split(',');
  assert.ok(names.length<=14,'every tool here costs each session context');
});
