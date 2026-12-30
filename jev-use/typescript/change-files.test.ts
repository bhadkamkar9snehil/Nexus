import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync,readdirSync} from 'node:fs';
import {link,mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {callTarget} from '../call-target.js';
import {changedPaths,errorCode} from '../call-outcome.js';
import {changeFiles,type ChangeOptions} from '../change-files.js';
import {begin,load,prune,recent,writeItems} from '../change-store.js';
import {difference,replaceIndented,replaceText,whyMissing} from '../change-text.js';
import {tempFolder} from '../../tests/temp-folder.mjs';

async function setup(t:TestContext) {
  const root=tempFolder('nexus-change-'),store=join(root,'store');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const at=(name:string)=>join(root,name),text=(name:string)=>readFile(at(name),'utf8');
  return {root,store,at,text,put:async(name:string,value:string|Buffer)=>{await writeFile(at(name),value);return at(name);},run:(o:ChangeOptions)=>changeFiles({allowedRoots:[root],store,...o}) as Promise<any>};
}

test('every edit that does not fit is named at once, with the place that was meant', async t=>{
  const {put,run,text}=await setup(t),a=await put('a.js','function one() {\n    return 1;\n}\nconst x = 1;\nconst x = 1;\n'),b=await put('b.js','done already\n');
  await assert.rejects(run({edits:[{path:a,old_text:'function one() {\n    return  1;',new_text:'q'},{path:b,old_text:'was open before',new_text:'done already'},{path:join(a,'..','none.js'),old_text:'a',new_text:'b'}]}),(error:Error)=>{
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
  await assert.rejects(run({edits:[{path:json,old_text:'1',new_text:'1,'}]}),/syntax error/);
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
test('an edit finds its lines in another indentation, below an anchor, and never guesses between two places', async t=>{
  const {put,run,text}=await setup(t),a=await put('a.txt','class A {\r\n\tone() {\r\n\t\treturn total;\r\n\t}\r\n}\r\n');
  const done=await run({edits:[{path:a,old_text:'one() {\n    return total;\n}',new_text:'one() {\n    check();\n\n    return total;\n}'}]});
  assert.equal(await text('a.txt'),'class A {\r\n\tone() {\r\n\t\tcheck();\r\n\r\n\t\treturn total;\r\n\t}\r\n}\r\n');
  assert.match(done.files[0].matched,/indentation/);
  const b=await put('b.txt','[x]\nvalue = 1000\n[y]\nvalue = 1000\n  value = 2000\n    value = 2000\n');
  await run({edits:[{path:b,after:'[y]\n',old_text:'value = 1000',new_text:'value = 5'}]});
  assert.match(await text('b.txt'),/^\[x\]\nvalue = 1000\n\[y\]\nvalue = 5\n/);
  await assert.rejects(run({edits:[{path:b,after:'value',old_text:'x',new_text:'z'}]}),/after found 4 times/);
  await assert.rejects(run({edits:[{path:b,old_text:'\tvalue = 2000\n',new_text:'\tq\n'}]}),/another indentation at lines 5, 6/);
  assert.equal(replaceIndented('  first line\nend','first line\n','')!.text,'end');
  assert.equal(replaceIndented('  first line\n  other line','first line\nother line','first line\n\tnew'),undefined,'tabs and spaces do not mix');
  await assert.rejects(run({edits:[{path:b,old_text:'[x]',new_text:'q',expected_sha256:'0'.repeat(64)}]}),/changed since it was read/);
});
test('an edit that breaks the code is refused, in every language there is a parser for', async t=>{
  const {put,run,text}=await setup(t),good:Record<string,[string,string,string]>={'a.ts':['enum A{B}\nfunction f(){\n  return 1;\n}\n','}\n','\n'],'a.mjs':['function f(){\n  return 1;\n}\n','}\n','\n'],'a.yml':['a: [1]\n','1]','1']},python:[string,string,string]=['def f():\n    return 1\n','f():','f(:'];
  if(spawnSync(process.platform==='win32'?'python':'python3',['-c','']).status===0)good['a.py']=python;
  else assert.equal((await run({edits:[{path:await put('a.py',python[0]),old_text:python[1],new_text:python[2]}]})).syntax_not_checked.length,1);
  if(process.platform==='win32')good['a.ps1']=['function F { "\u20ac" }\n',' }',''];
  for(const [name,[value,old_text,new_text]] of Object.entries(good)){
    const path=await put(name,value);
    if(name==='a.ts')await put(name,value.replace('enum A{B}\n',''));
    await assert.rejects(run({edits:[{path,old_text,new_text}]}),(error:Error)=>/syntax error/.test(error.message)&&errorCode(error)==='broken_result',name);
    await run({edits:[{path,old_text,new_text}],allow_broken:true});
    await run({edits:[{path,old_text:/\S+/.exec(value.replace('enum A{B}\n',''))![0],new_text:'broken before (('}]}); // It was broken already.
  }
  const settings=await put('settings.json','// comment\n{"a":1}');
  await run({edits:[{path:settings,old_text:'1',new_text:'2'}]});
  assert.match(await text('settings.json'),/"a":2/);
});
test('a file stays the same file, and secrets stay out of diffs', async t=>{
  const {root,store,put,run,at}=await setup(t),path=await put('a.txt','one two'),env=await put('b.env.txt','x'),twin=at('twin.txt');
  await link(path,twin);
  const born=(await stat(path)).birthtimeMs;
  const done=await run({edits:[{path,old_text:'one two',new_text:'1'}]});
  assert.deepEqual([await readFile(twin,'utf8'),(await stat(path)).birthtimeMs],['1',born]);
  await run({undo:done.change_id});
  assert.equal(await readFile(twin,'utf8'),'one two');
  await writeItems([{path:env,before:Buffer.from('x'),after:Buffer.from('y')}],'x',store);
  const file=join(root,'.env');
  await writeFile(file,'KEY=made-up');
  const id=await writeItems([{path:file,before:Buffer.from('KEY=made-up'),after:Buffer.from('KEY=other')}],'x',store);
  assert.doesNotMatch(await readFile(join(store,id,'change.diff'),'utf8'),/made-up|other/);
  if(process.platform==='win32')assert.doesNotMatch(spawnSync('icacls.exe',[join(store,id,'0.bak')],{encoding:'utf8'}).stdout,/BUILTIN\\Users|Everyone|Sandbox/);
});
test('no other program reads half of a file while it is written',{skip:process.platform!=='win32'&&'only Windows can lock a file for this'}, async t=>{
  const {put,run}=await setup(t),long=(char:string)=>char.repeat(400_000),path=await put('a.txt',long('a'));
  const reader=spawn(process.execPath,['-e',`const fs=require('fs');let reads=0,half=0;process.stdin.on('data',()=>{console.log(JSON.stringify({reads,half}));process.exit()});(function next(){try{const text=fs.readFileSync(process.argv[1],'latin1');reads++;if(text.length!==400000||text.includes(text[0]==='a'?'b':'a'))half++;}catch(error){if(error.code!=='EBUSY')throw error;}setTimeout(next,1)})()`,path],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  let out='';
  reader.stdout.on('data',chunk=>{out+=chunk;});
  for(let i=0;i<30;i++)await run({edits:[{path,content:long(i%2?'a':'b'),overwrite:true}]});
  const ended=once(reader,'close');
  reader.stdin.write('x');
  await ended;
  const {reads,half}=JSON.parse(out);
  assert.ok(reads>20,'reads: '+reads);
  assert.equal(half,0);
});
test('a file that a crash left half written is put back, and one edited by hand is not', async t=>{
  const {store,put,run,text}=await setup(t),dead=spawnSync(process.execPath,['-e','']).pid;
  for(const [digit,now,wanted] of [['1','NEW ld text','old old text'],['2','my own text','my own text']] as const){
    const path=await put(digit+'.txt','old old text'),id=digit.repeat(8)+'-0000-4000-8000-000000000000';
    await mkdir(store,{recursive:true});
    const change=await begin(store,id,'x',[{path,before:Buffer.from('old old text'),after:Buffer.from('NEW NEW text')}],[{added:1,removed:1,diff:''}]);
    await writeFile(join(store,id,'change.json'),JSON.stringify({...change,pid:dead}));
    await writeFile(path,digit==='1'?'NEW NEW text'.slice(0,6)+'old old text'.slice(6):now);
    await run({edits:[{path:await put('z.txt','z'),old_text:'z',new_text:'y'}]});
    assert.equal(await text(digit+'.txt'),wanted);
  }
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
