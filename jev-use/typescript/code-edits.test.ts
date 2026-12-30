import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {errorCode} from '../call-outcome.js';
import {changeFiles,type ChangeOptions} from '../change-files.js';
import {mergeLines} from '../change-text.js';
import {codeMap} from '../code-map.js';
import {searchLocal} from '../local-search.js';
import {readTextFile} from '../read-text-file.js';
import {replaceInFiles} from '../replace-in-files.js';
import {fit} from '../symbol-edit.js';
import {editTextFile,writeTextFile} from '../write-text-file.js';
import {tempFolder} from '../../tests/temp-folder.mjs';

async function setup(t:TestContext) {
  const root=tempFolder('nexus-code-'),store=join(root,'store'),at=(name:string)=>join(root,name);
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,store,at,text:(name:string)=>readFile(at(name),'utf8'),put:async(name:string,value:string)=>{await writeFile(at(name),value);return at(name);},run:(o:ChangeOptions)=>changeFiles({allowedRoots:[root],store,...o}) as Promise<any>};
}

test('the parts of a file are known in every language', async()=>{
  const names:Record<string,[string,string]>={
    'a.ts':['export class A<T>{ private x=1; get v(){return 1} run(){ const f=()=>2; return f }}\nexport const go=async()=>{};\nexport default function main(){}\nnamespace Q{export function z(){}}\ninterface I{}','A A.v A.run A.run.f go main Q Q.z I'],
    'a.tsx':['export const View=()=><b>x</b>;\nfunction Row(){return <i/>}','View Row'],
    'a.py':['class A:\n    @property\n    def x(self):\n        return 1\n\n@dec\ndef top():\n    pass\n','A A.x top'],
    'a.cs':['namespace N.M;\npublic class C { public int P {get;set;} public C(){} void Do(){ } }\nrecord R(int A);','C C.P C.C C.Do R'],
    'a.ps1':['function Get-A([int]$x) { 1 }\nclass K { [void] Run() { } }\nfunction script:Zed { }','Get-A K K.Run Zed'],
    'a.sh':['foo() { echo; }\nfunction bar { :; }\n','foo bar'],'a.css':['.a, .b { color:red }\n@media print{ .c{} }','.a, .b .c'],
    'a.go':['package m\n\nfunc (r *R) Go() {}\n\ntype R struct{}\n','Go R'],'a.rs':['struct P;\nimpl P { fn n(&self){} }','P impl P P.n'],'a.java':['class A { void m(){} }','A A.m'],
    'a.sql':['USE X\nGO\nCREATE OR ALTER PROCEDURE [dbo].[usp_A]\n @x int\nAS\nBEGIN SELECT 1 END\nGO\nCREATE VIEW dbo.v AS SELECT 1\nGO\n','dbo.usp_A dbo.v'],
    'a.md':['# T\ntext\n## One\n```\n# no\n```\n## Two\ny','T One Two'],
  };
  for(const [path,[text,wanted]] of Object.entries(names))assert.equal((await codeMap(path,text))!.parts.map(part=>part.name).join(' '),wanted,path);
  assert.equal(await codeMap('a.txt','x'),undefined);
});
test('a function is replaced, removed or put next to another one by its name', async t=>{
  const {root,store,put,run,text}=await setup(t),a=await put('a.ts','class Reader {\r\n  /** Reads. */\r\n  read() {\r\n    return 1;\r\n  }\r\n\r\n  close() { return 0; }\r\n}\r\n\r\n// Old.\r\nfunction old() {}\r\n');
  const done=await run({edits:[{path:a,symbol:'Reader.read',new_text:'read() {\n  return 2;\n}'},{path:a,symbol:'close',place:'before',new_text:'open() {\n  return 3;\n}'},{path:a,symbol:'old',new_text:''}]});
  assert.equal(await text('a.ts'),'class Reader {\r\n  /** Reads. */\r\n  read() {\r\n    return 2;\r\n  }\r\n\r\n  open() {\r\n    return 3;\r\n  }\r\n\r\n  close() { return 0; }\r\n}\r\n\r\n');
  assert.equal(done.files[0].replacements,3);
  assert.match(done.warnings[0],/no longer has old$/);
  const p=await put('p.py','class A:\n    def x(self):\n        return 1\n\n    def y(self):\n        return 1\n');
  await run({edits:[{path:p,symbol:'A.y',old_text:'return 1',new_text:'return 2'},{path:p,symbol:'A.x',place:'after',new_text:'def z(self):\n    return 3\n'}]});
  assert.equal(await text('p.py'),'class A:\n    def x(self):\n        return 1\n\n    def z(self):\n        return 3\n\n    def y(self):\n        return 2\n');
  const s=await put('s.sql','CREATE PROCEDURE dbo.a AS SELECT 1\nGO\n');
  await run({edits:[{path:s,symbol:'dbo.a',place:'after',new_text:'CREATE PROCEDURE dbo.b AS SELECT 2\nGO'}]});
  assert.equal(await text('s.sql'),'CREATE PROCEDURE dbo.a AS SELECT 1\nGO\nCREATE PROCEDURE dbo.b AS SELECT 2\nGO\n');
  const o=await put('o.js','const o = {\n  a() { return 1; },\n  b() { return 2; },\n};\n');
  assert.equal((await editTextFile({path:o,symbol:'o.a',new_text:'a() { return 9; },',allowedRoots:[root],store})).status,'done');
  assert.equal(await text('o.js'),'const o = {\n  a() { return 9; },\n  b() { return 2; },\n};\n');
  const m=await put('m.md','# T\r\n\nold\r\n');
  await run({edits:[{path:m,symbol:'T',new_text:'# T\n\nnew\nmore'}]});
  assert.equal(await text('m.md'),'# T\r\n\nnew\r\nmore\r\n');
  const c=await put('c.css','#top { a: b; }\n.x::before { a: b; }\n');
  await run({edits:[{path:c,symbol:'.x::before',new_text:''},{path:c,symbol:'#top',new_text:'#top { a: c; }'}]});
  assert.equal(await text('c.css'),'#top { a: c; }\n');
});
test('a name that fits twice or not at all changes nothing and says what is there', async t=>{
  const {put,run,text}=await setup(t),source='class A { go() { return 1; } }\nclass B { go() { return 1; } }\n',a=await put('a.js',source),x=await put('x.txt','go');
  await assert.rejects(run({edits:[{path:a,symbol:'go',new_text:'x'}]}),(error:Error)=>/found 2 times.*A\.go \(line 1\), B\.go \(line 2\).*go@1/.test(error.message)&&errorCode(error)==='conflict');
  await assert.rejects(run({edits:[{path:a,symbol:'gone',new_text:'x'}]}),/found 0 times: gone; similar: A\.go/);
  await assert.rejects(run({edits:[{path:x,symbol:'go',new_text:'x'}]}),/not possible in this kind of file/);
  await assert.rejects(run({edits:[{path:a,symbol:'A.go',place:'after',new_text:'b() {}'}]}),/shares its line/);
  await assert.rejects(run({edits:[{path:a,symbol:'A',delete:true}]}),/symbol goes with new_text/);
  await assert.rejects(run({edits:[{path:a,symbol:'A.go',old_text:'return 2',new_text:'q'}]}),/found 0 times in A\.go/);
  assert.equal(await text('a.js'),source);
  await run({edits:[{path:a,symbol:'go@2',new_text:'go() { return 2; }'}]});
  assert.equal(await text('a.js'),'class A { go() { return 1; } }\nclass B { go() { return 2; } }\n');
});
test('new text takes the indentation of the place', ()=>{
  assert.equal(fit('def a():\n    return 1','    '),'    def a():\n        return 1');
  assert.equal(fit('a() {\n    b;\n  }','  '),'  a() {\n    b;\n  }');
  assert.equal(fit('  a() {\n    b;\n  }',''),'a() {\n  b;\n}');
});
test('left-out code is refused by every tool that writes, and lost or doubled functions are named', async t=>{
  const {root,store,put,run,text}=await setup(t),old='export function one() { return 1; }\nexport function two() { return 2; }\n',a=await put('a.js',old),options={allowedRoots:[root],store};
  mkdirSync(join(root,'.git'));
  await put('user.js','import {two} from "./a.js";\ntwo();\n');
  const short='export function one() { return 3; }\n// ... rest of the code unchanged ...\n';
  await assert.rejects(writeTextFile({...options,path:a,content:short,overwrite:true}),(error:Error)=>/line 2 stands for code that was left out/.test(error.message)&&errorCode(error)==='broken_result');
  await assert.rejects(run({edits:[{path:a,content:short,overwrite:true}]}),/stands for code/);
  await assert.rejects(replaceInFiles({...options,path:a,old_text:'return 2;',new_text:'return (;',apply:true,expected_replacements:1}),/syntax error/);
  await assert.rejects(writeTextFile({...options,path:join(root,'b.js'),content:'let = ;'}),/syntax error/);
  assert.equal(await text('a.js'),old);
  for(const fine of ['// Loading... uses the existing cache\n','// ...args are the values\n'])assert.equal((await writeTextFile({...options,path:join(root,'fine.js'),content:fine,overwrite:true}) as any).status,'done');
  const done=await run({edits:[{path:a,symbol:'two',new_text:'export function one() { return 2; }'}],allow_broken:true,preview:true});
  assert.match(done.warnings.join('\n'),/defines one more than once/);
  const rg=spawnSync('rg',['--version']).status===0,renamed=await run({edits:[{path:a,old_text:'function two',new_text:'function zwei'}]});
  assert.match(renamed.warnings.join('\n'),/a\.js: no longer has two/);
  const named=await run({edits:[{path:a,old_text:'function zwei',new_text:'function drei'}]});
  if(rg){await put('user.js','import {drei} from "./a.js";\n');assert.match((await run({edits:[{path:a,old_text:'function drei',new_text:'function vier'}]})).warnings[0],/drei is still named at .*user\.js:1/);}
  assert.equal(named.status,'done');
  const css=await put('c.css','.a { color: red; }\n');
  assert.match((await run({edits:[{path:css,old_text:'red; }',new_text:'red;'}]})).warnings[0],/may have a syntax error/);
});
test('undo takes out its own change and keeps later edits elsewhere in the file', async t=>{
  const {put,run,text}=await setup(t),lines=Array.from({length:12},(_,i)=>`line ${i}`),a=await put('a.txt',lines.join('\r\n')+'\r\n');
  const first=await run({edits:[{path:a,old_text:'line 2',new_text:'second'}]});
  await writeFile(a,(await text('a.txt')).replace('line 9','ninth')); // Any program, not only this tool.
  const undone=await run({undo:first.change_id});
  assert.deepEqual([undone.status,undone.files[0].later_edits_kept],['done',true]);
  assert.equal(await text('a.txt'),lines.join('\r\n').replace('line 9','ninth')+'\r\n');
  await run({undo:undone.undo_change_id});
  assert.match(await text('a.txt'),/second[^]*ninth/);
  const near=await run({edits:[{path:a,old_text:'line 5',new_text:'fifth'}]});
  await run({edits:[{path:a,old_text:'fifth',new_text:'fifth again'}]});
  await assert.rejects(run({undo:near.change_id}),/changed since in the same place \(line 6\) by change .*nothing was undone/);
  assert.deepEqual(mergeLines('a\nb\nc\nd','a\nb\nc\nD','A\nb\nc\nd'),{text:'A\nb\nc\nD'});
  assert.deepEqual(mergeLines('a\nb\nc','x\nb\nc','x\nb\nc'),{text:'x\nb\nc'});
});
test('undo of a merged change does not leave broken code', async t=>{
  const {put,run,text}=await setup(t),a=await put('a.js','const a = 1;\nlet x;\nlet y;\nlet z;\n');
  const first=await run({edits:[{path:a,old_text:'const a = 1;',new_text:'const a = {'},{path:a,old_text:'let z;',new_text:'};'},{path:a,old_text:'let x;\nlet y;',new_text:'  x: 1,\n  y: 2,\n  k: 3,\n  l: 4,'}]});
  const now=(await text('a.js')).replace('  k: 3,','  k: 5,');
  await writeFile(a,now);
  await assert.rejects(run({undo:first.change_id}),/nothing was undone|nothing changed/);
  assert.equal(await text('a.js'),now);
});
test('a file can be read by names, and search says where a match stands', async t=>{
  const {root,put}=await setup(t),path=await put('a.ts','import x from "y";\nclass Reader {\n  read() {\n    return "needle";\n  }\n}\n'),options={path,allowedRoots:[root]};
  const map=await readTextFile({...options,outline:true}) as any;
  assert.equal(map.outline,'2-6 class Reader\n3-5 method Reader.read');
  const part=await readTextFile({...options,symbol:'read'}) as any;
  assert.deepEqual([part.symbol,part.start_line,part.last_line,part.content],['Reader.read',3,5,'  read() {\n    return "needle";\n  }']);
  await assert.rejects(readTextFile({...options,symbol:'read',offset:3}),/cannot be used/);
  if(spawnSync('rg',['--version']).status===0)assert.equal((await searchLocal({root,pattern:'needle'})).matches[0]!.in,'Reader.read');
});
