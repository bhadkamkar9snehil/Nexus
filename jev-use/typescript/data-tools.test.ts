import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {queryData} from '../query-data.js';
import {replaceInFiles} from '../replace-in-files.js';
import { tempFolder } from '../../tests/temp-folder.mjs';

async function folder(t:TestContext) {
  const root=tempFolder('nexus-data-');
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,allowedRoots:[root],put:async(name:string,content:string|Buffer)=>{const path=join(root,name);await writeFile(path,content);return path;}};
}

test('query_data filters, sorts, pages and groups CSV with quoted cells', async t=>{
  const {allowedRoots,put}=await folder(t);
  const path=await put('a.csv','\ufeffid,name,kg\r\n007,"Pipe, 5"" long",10\r\n8,"two\nlines",9\r\n9,Bar,\r\n10,Bar,100\r\n');
  const sorted=await queryData({path,allowedRoots,sort:['-kg'],select:['id','name'],limit:2});
  assert.deepEqual(sorted.rows,[{id:'10',name:'Bar'},{id:'007',name:'Pipe, 5" long'}]);
  assert.equal(sorted.rows_matched,4);
  assert.equal(sorted.next_offset,2);
  assert.deepEqual((await queryData({path,allowedRoots,where:[{field:'kg',op:'lt',value:50}]})).rows.map(row=>row.id),['007','8']);
  assert.equal((await queryData({path,allowedRoots,where:[{field:'id',op:'eq',value:'7'}]})).rows_matched,0);
  assert.equal((await queryData({path,allowedRoots,where:[{field:'id',op:'eq',value:7}]})).rows_matched,1);
  const grouped=await queryData({path,allowedRoots,group_by:['name'],metrics:[{op:'count'},{op:'sum',field:'kg'}],sort:['-count'],limit:1});
  assert.deepEqual(grouped.rows,[{name:'Bar',count:2,sum_kg:100}]);
  assert.equal(grouped.groups,3);
  await assert.rejects(queryData({path,allowedRoots,where:[{field:'weight',op:'gt',value:1}]}),/No column "weight"; columns: id, name, kg/);
});

test('query_data reads ANSI and UTF-16 CSV, JSONL with bad lines, nested JSON and Excel', async t=>{
  const {root,allowedRoots,put}=await folder(t);
  assert.deepEqual((await queryData({path:await put('ansi.csv',Buffer.from('n;p\nM\xfcller;\x805\n','latin1')),allowedRoots})).rows,[{n:'Müller',p:'€5'}]);
  assert.deepEqual((await queryData({path:await put('wide.csv',Buffer.concat([Buffer.from([255,254]),Buffer.from('a,b\n1,ü\n','utf16le')])),allowedRoots})).rows,[{a:'1',b:'ü'}]);
  const lines=await queryData({path:await put('a.jsonl','{"a":{"b":1}}\nbroken\n{"a":{"b":5}}\n'),allowedRoots,metrics:[{op:'max',field:'a.b'},{op:'avg',field:'a.b'}]});
  assert.deepEqual(lines.rows,[{'max_a.b':5,'avg_a.b':3}]);
  assert.equal((lines as {invalid_lines?:number}).invalid_lines,1);
  const path=await put('a.json','{"data":{"items":[{"id":1},{"id":2}]}}');
  assert.deepEqual((await queryData({path,allowedRoots,rows_path:'data.items',where:[{field:'id',op:'in',value:[2,3]}]})).rows,[{id:2}]);
  await assert.rejects(queryData({path,allowedRoots,rows_path:'nope'}),/top level holds: data/);
  const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook(),sheet=book.addWorksheet('S');
  sheet.addRows([['day','n'],[new Date('2026-01-02T00:00:00Z'),3],[null,{formula:'B2*2',result:6}]]);
  await book.xlsx.writeFile(join(root,'a.xlsx'));
  assert.deepEqual((await queryData({path:join(root,'a.xlsx'),allowedRoots})).rows,[{day:'2026-01-02T00:00:00.000Z',n:3},{day:null,n:6}]);
});

test('query_data keeps the answer small', async t=>{
  const {allowedRoots,put}=await folder(t);
  const path=await put('big.jsonl',Array.from({length:3000},(_,id)=>JSON.stringify({id,text:'x'.repeat(id?100:5000)})).join('\n'));
  const answer=await queryData({path,allowedRoots,limit:1000});
  assert.ok(JSON.stringify(answer).length<60_000);
  assert.equal(answer.values_clipped,true);
  assert.equal(answer.next_offset,answer.rows.length);
  assert.equal((await queryData({path,allowedRoots,limit:1000,offset:answer.next_offset!})).rows[0]!.id,answer.rows.length);
});

test('replace_in_files previews, needs the right count, and keeps encoding and line ends', async t=>{
  const {root,allowedRoots,put}=await folder(t);
  const crlf=await put('a.txt','\ufeffone\r\ntwo\r\none\r\n'),ansi=await put('b.txt',Buffer.from('one\ntwo \xfc\n','latin1')),other=await put('c.md','one\ntwo\n');
  await put('d.txt',Buffer.from([1,0,2]));
  await mkdir(join(root,'node_modules'));await put(join('node_modules','e.txt'),'one\ntwo');
  const request={path:root,allowedRoots,include:['*.txt'],old_text:'one\ntwo',new_text:'$& 1\n2'};
  const preview=await replaceInFiles(request);
  assert.deepEqual([preview.status,preview.replacements,preview.files_matched,preview.files_skipped],['preview',2,2,1]);
  assert.deepEqual([preview.files[0]!.line,preview.files[0]!.before,preview.files[0]!.after],[1,'one','$& 1']);
  await assert.rejects(replaceInFiles({...request,apply:true}),/expected_replacements/);
  await assert.rejects(replaceInFiles({...request,apply:true,expected_replacements:3}),/nothing changed/);
  assert.equal(await readFile(crlf,'utf8'),'\ufeffone\r\ntwo\r\none\r\n');
  assert.equal((await replaceInFiles({...request,apply:true,expected_replacements:2})).status,'done');
  assert.equal(await readFile(crlf,'utf8'),'\ufeff$& 1\r\n2\r\none\r\n');
  assert.equal(await readFile(ansi,'latin1'),'$& 1\n2 \xfc\n');
  assert.equal(await readFile(other,'utf8'),'one\ntwo\n');
});

test('replace_in_files handles regex groups, refuses text the encoding cannot hold and stops a runaway pattern', async t=>{
  const {allowedRoots,put}=await folder(t);
  const path=await put('a.txt','x=1\r\ny=22\r\n');
  assert.equal((await replaceInFiles({path,allowedRoots,old_text:'^(\\w)=(\\d+)$',new_text:'$2:$1',regex:true,apply:true,expected_replacements:2})).status,'done');
  assert.equal(await readFile(path,'utf8'),'1:x\r\n22:y\r\n');
  await assert.rejects(replaceInFiles({path:await put('b.txt',Buffer.from('\xfc a','latin1')),allowedRoots,old_text:'a',new_text:'\u4e2d'}),/Nothing changed/);
  await assert.rejects(replaceInFiles({path:await put('c.txt','a'.repeat(40)+'!'),allowedRoots,old_text:'^(a+)+$',new_text:'',regex:true}),/2 s/);
});
