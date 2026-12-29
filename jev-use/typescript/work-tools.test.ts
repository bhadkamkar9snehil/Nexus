import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {changeFiles} from '../change-files.js';
import {findSession} from '../find-session.js';
import {difference,runSql} from '../run-sql.js';
import {programFor,showToUser} from '../show-to-user.js';
import {changesData,splitBatches} from '../sql-text.js';
import {waitFor} from '../wait-for.js';
import { tempFolder } from '../../tests/temp-folder.mjs';

async function folder(t:TestContext) {
  const root=tempFolder('nexus-work-');
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
const why=(sql:string)=>splitBatches(sql).map(batch=>changesData(batch.masked)).find(Boolean);

test('run_sql lets reading scripts through and stops everything else', ()=>{
  for(const sql of ["SELECT 'DELETE FROM x' -- drop table y",'/* a /* nested */ UPDATE t SET a=1 */ SELECT 1','SELECT [delete],[update] FROM [insert]','SELECT * INTO #t FROM a; INSERT INTO #t SELECT * FROM a; DROP TABLE IF EXISTS #t',
    'DECLARE @t TABLE(a int); INSERT @t VALUES(1); SELECT * FROM @t','WITH x AS (SELECT 1 a) SELECT * FROM x','EXEC sp_helptext \'dbo.x\'','sp_help','SELECT * FROM a INNER MERGE JOIN b ON 1=1','SELECT UpdateDate,CreatedBy FROM a'])assert.equal(why(sql),undefined,sql);
  for(const sql of ['DELETE FROM a','update a set b=1','SELECT * INTO real FROM a','EXEC dbo.usp_Do','usp_Do 1','dbo.usp_Do','SELECT 1\nGO\nusp_Do','EXEC(\'x\')','INSERT INTO [#t] VALUES(1)','SELECT 1; TRUNCATE TABLE a','MERGE a USING b ON 1=1 WHEN MATCHED THEN DELETE;',
    'SELECT * FROM OPENROWSET(BULK \'x\',SINGLE_BLOB) a','COMMIT; SELECT 1','DISABLE TRIGGER x ON y','SELECT NEXT VALUE FOR s','CREATE TABLE a(b int)','SELECT "a" /* x */ INTO b FROM c',"SELECT 'it''s'; DROP VIEW v",'KILL 55','EXEC @p'])assert.ok(why(sql),sql);
});
test('run_sql splits at GO and keeps line numbers', ()=>{
  const batches=splitBatches("SELECT 1\r\nGO\r\n\r\nSELECT '\r\nGO\r\n'\r\n/*\r\nGO\r\n*/\r\ngo 3 -- again\r\nSELECT 2");
  assert.deepEqual(batches.map(({line,times})=>({line,times})),[{line:1,times:1},{line:3,times:3},{line:11,times:1}]);
});
test('run_sql compares results as sets of rows and refuses unclear calls', async t=>{
  const set=(rows:unknown[][])=>({batch:-1,columns:['id','v'],types:['int','int'],rows,total_rows:rows.length});
  assert.deepEqual(difference(set([[1,1],[1,1],[2,5]]),set([[1,1],[2,6]])),{rows_before:3,rows_after:2,changed:true,only_before:[{id:1,v:1},{id:2,v:5}],only_before_count:2,only_after:[{id:2,v:6}],only_after_count:1});
  if(process.platform!=='win32')return assert.rejects(runSql({},'x'),/Windows/);
  const root=await folder(t);
  await mkdir(join(root,'secrets'));
  assert.deepEqual(await runSql({},root),{status:'done',connections:[],decisions:0});
  await assert.rejects(runSql({connection:'a',save_connection:{server:'s',database:'d',credential_file:join(root,'none.xml')}},root),/Export-Clixml/);
  await assert.rejects(runSql({connection:'a',save_connection:{server:'s;Password=x',database:'d'}},root),/Invalid server/);
  await runSql({connection:'a',save_connection:{server:'s',database:'d'}},root);
  await assert.rejects(runSql({sql:'DELETE FROM x'},root),/Nothing was run/);
  await assert.rejects(runSql({sql:'UPDATE x SET a=1; COMMIT',dry_run:true},root),/cannot undo/);
  await assert.rejects(runSql({sql:'SELECT 1',write:true,compare:'DELETE x'},root),/compare can change/);
});

test('wait_for ends when a file arrives, changes, settles or holds a text', async t=>{
  const root=await folder(t),path=join(root,'a.txt');
  const arriving=waitFor({kind:'file',target:path,timeout_ms:8000},root);
  setTimeout(()=>void writeFile(path,'one'),300);
  assert.equal((await arriving).outcome,'ready');
  const now=await waitFor({kind:'file',target:path,state:'changed',timeout_ms:0},root);
  assert.equal(now.outcome,'waiting');
  await appendFile(path,' two');
  assert.equal((await waitFor({kind:'file',target:path,state:'changed',seen:now.seen,timeout_ms:0},root)).outcome,'ready');
  assert.equal((await waitFor({kind:'file',target:path,text:'three',timeout_ms:200},root)).outcome,'waiting');
  assert.equal((await waitFor({kind:'file',target:path,text:'two',timeout_ms:200},root)).outcome,'ready');
  assert.equal((await waitFor({kind:'file',target:path,state:'settled',timeout_ms:9000},root)).outcome,'ready');
  await assert.rejects(waitFor({kind:'file',target:path,state:'open'},root),/state for file/);
});
test('wait_for watches ports, websites and programs, and keeps the token to its own GitLab', async t=>{
  const root=await folder(t),server=createServer((_,reply)=>reply.end('all ready'));
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address() as AddressInfo,url=`http://127.0.0.1:${port}/`;
  assert.equal((await waitFor({kind:'port',target:'127.0.0.1:'+port,timeout_ms:3000},root)).last,'open');
  assert.equal((await waitFor({kind:'url',target:url,text:'ready',timeout_ms:3000},root)).outcome,'ready');
  assert.equal((await waitFor({kind:'url',target:url,text:'nothing',timeout_ms:100},root)).outcome,'waiting');
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  assert.equal((await waitFor({kind:'port',target:String(port),state:'closed',timeout_ms:5000},root)).outcome,'ready');
  assert.equal((await waitFor({kind:'process',target:String(process.pid),timeout_ms:0},root)).outcome,'ready');
  await assert.rejects(waitFor({kind:'pipeline',target:'http://evil.example/a/b/-/pipelines/1'},root),/For a pipeline/);
});

const claude='11111111-2222-4333-8444-555555555555',codex='01a2c1c5-2285-7d30-815a-676ea810ceda';
test('find_session finds sessions by words, title and folder, and tells where one stopped', async t=>{
  const root=await folder(t),homes={claude:join(root,'c'),codex:join(root,'x')},project=join(homes.claude,'projects','C--Work-Mill'),day=join(homes.codex,'sessions','2026','12','29');
  await mkdir(join(project,claude,'subagents'),{recursive:true});await mkdir(day,{recursive:true});
  const lines=(...items:object[])=>items.map(item=>JSON.stringify(item)).join('\n')+'\n';
  await writeFile(join(project,claude+'.jsonl'),lines({type:'user',cwd:'C:\\Work\\Mill',message:{role:'user',content:'Fix the furnace chart'}},{type:'user',isMeta:true,message:{content:'furnace note'}},
    {type:'assistant',message:{content:[{type:'tool_use',name:'Edit',input:{file_path:'C:\\Work\\Mill\\a.js'}}]}},{type:'user',message:{content:'<system-reminder>x</system-reminder>'}},{type:'assistant',message:{content:[{type:'text',text:'The chart is fixed.'}]}},{type:'custom-title',customTitle:'Mill screens'}));
  await writeFile(join(project,claude,'subagents','agent-'+claude+'.jsonl'),lines({type:'user',message:{content:'furnace helper'}}));
  await writeFile(join(day,`rollout-2026-12-29T17-57-32-${codex}.jsonl`),lines({type:'session_meta',payload:{id:codex,cwd:'C:\\Work\\Relay'}},{type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'<environment_context>furnace</environment_context>'}]}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Repair the relay'}]}},{type:'response_item',payload:{type:'custom_tool_call',name:'apply_patch',input:'*** Begin Patch\n*** Update File: relay.ts\n*** End Patch'}}));
  await writeFile(join(homes.codex,'session_index.jsonl'),lines({id:codex,thread_name:'Relay repair'}));
  const found=await findSession({homes,query:'FURNACE'}) as any;
  assert.deepEqual(found.sessions.map((s:any)=>[s.app,s.title,s.match.role]),[['claude','Mill screens','user'],['codex','Relay repair','elsewhere']]);
  assert.deepEqual((await findSession({homes,folder:'C:\\Work\\Relay'}) as any).sessions.map((s:any)=>s.folder),['C:\\Work\\Relay']);
  assert.equal((await findSession({homes,query:'relay repair'}) as any).sessions[0].session_id,codex);
  const one=await findSession({homes,session_id:claude.slice(0,8)}) as any;
  assert.deepEqual([one.last_requests.map((r:any)=>r.text),one.last_answer.text,one.files_changed],[['Fix the furnace chart'],'The chart is fixed.',['C:\\Work\\Mill\\a.js']]);
  assert.deepEqual((await findSession({homes,session_id:codex}) as any).files_changed,['relay.ts']);
  assert.equal((await findSession({homes,since:'2999-01-01'}) as any).total,0);
});

test('change_files writes all or nothing, keeps line ends, and can be undone', async t=>{
  const root=await folder(t),allowedRoots=[root],store=join(root,'store'),a=join(root,'a.txt'),b=join(root,'b.txt'),c=join(root,'new','c.txt');
  await writeFile(a,'one\r\ntwo\r\n');await writeFile(b,'x x');
  const both=[{path:a,old_text:'one\ntwo',new_text:'1\n2'},{path:a,old_text:'2',new_text:'3'},{path:c,content:'fresh'}];
  await assert.rejects(changeFiles({allowedRoots,store,edits:[...both,{path:b,old_text:'x',new_text:'y'}]}),/Edit 4 .*found 2 times, expected 1; nothing/);
  assert.equal(await readFile(a,'utf8'),'one\r\ntwo\r\n');
  const done=await changeFiles({allowedRoots,store,edits:both}) as any;
  assert.equal(await readFile(a,'utf8'),'1\r\n3\r\n');
  await writeFile(c,'edited by hand');
  await assert.rejects(changeFiles({allowedRoots,store,undo:done.change_id}),/changed since; nothing was undone/);
  await writeFile(c,'fresh');
  assert.equal((await changeFiles({allowedRoots,store,undo:done.change_id}) as any).status,'done');
  assert.equal(await readFile(a,'utf8'),'one\r\ntwo\r\n');
  await assert.rejects(readFile(c),/ENOENT/);
  await assert.rejects(changeFiles({allowedRoots,store,undo:done.change_id}),/already undone/);
  await assert.rejects(changeFiles({allowedRoots,store,edits:[{path:a,content:'x'}]}),/exists already/);
});
test('change_files puts the files back when the check fails', async t=>{
  const root=await folder(t),path=join(root,'a.txt'),options={allowedRoots:[root],store:join(root,'store')};
  t.after(()=>{delete process.env.NEXUS_TERMINAL_DIR;});
  process.env.NEXUS_TERMINAL_DIR=join(root,'terminal');
  await writeFile(path,'good');
  const edits=[{path,old_text:'good',new_text:'bad'}],script=(code:number)=>({language:'node',script:`import {readFileSync} from 'node:fs';console.log(readFileSync(${JSON.stringify(path)},'utf8'));process.exit(${code})`});
  const failed=await changeFiles({...options,edits,check:script(3)}) as any;
  assert.deepEqual([failed.status,failed.check.exit_code,/bad/.test(failed.check.output),await readFile(path,'utf8')],['error',3,true,'good']);
  assert.equal((await changeFiles({...options,edits,check:script(0)}) as any).check.passed,true);
  assert.equal(await readFile(path,'utf8'),'bad');
});

test('show_to_user opens text in the editor and never runs a program', async t=>{
  const root=await folder(t),script=join(root,'a.cmd'),program=join(root,'b.exe'),opened:any[]=[];
  await writeFile(script,'echo hi');await writeFile(program,Buffer.from([77,90,0,1]));
  const run=async(item:any)=>{opened.push(item);};
  await showToUser({path:script},run);
  assert.ok(!/cmd\.exe|explorer/i.test(opened[0].file));
  await assert.rejects(showToUser({path:program},run),/does not open/);
  const text=await showToUser({text:'hello',title:'../Plan: x',extension:'md'},run);
  t.after(()=>rm(text.opened,{force:true}));
  assert.equal(await readFile(text.opened,'utf8'),'hello');
  assert.deepEqual(programFor('C:\\a.sql',7,'C:\\P\\Notepad++\\notepad++.exe',false).args,['-n7','C:\\a.sql']);
  assert.deepEqual(programFor('/a.sh',undefined,undefined,true).args,['-t','/a.sh']);
});
