import {strict as assert} from 'node:assert';
import {after,test} from 'node:test';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import {join} from 'node:path';
import {runScript,runs} from '../script-runs.js';
import {forceTerminate,listProcesses,readProcessOutput,startProcess} from '../terminal-sessions.js';
import {listTaskViews} from '../task-state.mjs';
import { tempFolder } from '../../tests/temp-folder.mjs';

const base=tempFolder('nexus scripts '),work=join(base,'wörk dir');
process.env.NEXUS_TERMINAL_DIR=join(base,'sessions');
await mkdir(work);
after(()=>rm(base,{recursive:true,force:true,maxRetries:20,retryDelay:200}));
const caller={client:'test',traceId:'a'.repeat(32)};
const run=(args:object)=>runScript({cwd:work,...args},caller) as Promise<any>;

test('every language prints UTF-8, takes arguments and stdin, and reports its exit code',{ skip: process.platform !== 'win32', concurrency:true},async t=>{
  const cases:Record<string,string>={
    powershell:"param($Name,[switch]$Loud)\n\"$Name|$Loud|\u20b9 \u00e9|$([Console]::In.ReadToEnd().Trim())\"\nexit 7",
    python:"import sys\nprint(f'{sys.argv[2]}|{sys.argv[3]}|\u20b9 \u00e9|{sys.stdin.read().strip()}')\nsys.exit(7)",
    node:"import {readFileSync} from 'node:fs';\nconsole.log(process.argv[3]+'|'+process.argv[4]+'|\u20b9 \u00e9|'+readFileSync(0,'utf8').trim());process.exit(7)",
    bash:"echo \"$2|$3|\u20b9 \u00e9|$(cat)\"\r\nexit 7",
  };
  await Promise.all(Object.entries(cases).map(([language,script])=>t.test(language,async()=>{
    const result=await run({language,script,args:['-Name','a "b" c%PATH% \\','-Loud'],stdin:'in\u20b9'});
    assert.equal(result.output,`a "b" c%PATH% \\|${language==='powershell'?'True':'-Loud'}|\u20b9 \u00e9|in\u20b9`,JSON.stringify(result));
    assert.deepEqual([result.outcome,result.ok,result.exit_code],['failed',false,7]);
  })));
});

test('cmd scripts run, and arguments cmd cannot carry safely are refused before anything starts',{ skip: process.platform !== 'win32' }, async()=>{
  const result=await run({language:'cmd',script:'@echo off\necho "%~1" \u20b9\nexit /b 3',args:['a & b']});
  assert.equal(result.output,'"a & b" \u20b9');
  assert.equal(result.exit_code,3);
  await assert.rejects(run({language:'cmd',script:'echo',args:['%PATH%']}),/cannot pass arguments/);
});

test('PowerShell stops at the first error, names the line, and reports a failed program',{ skip: process.platform !== 'win32' }, async()=>{
  const thrown=await run({language:'powershell',script:"'before'\nGet-Item C:\\no\\such\\file\n'after'"});
  assert.equal(thrown.exit_code,1);
  assert.match(thrown.output,/before/);assert.doesNotMatch(thrown.output,/after/);assert.match(thrown.output,/line 2/);
  assert.equal((await run({language:'powershell',script:'cmd /c exit 5'})).exit_code,5);
  assert.equal((await run({language:'powershell',script:"'fine'"})).outcome,'succeeded');
});

test('inline scripts import from cwd; a file runs from its own folder',async()=>{
  await writeFile(join(work,'helper.py'),'value="py"');
  await writeFile(join(work,'helper.mjs'),'export const value="js"');
  const [py,js]=await Promise.all([run({language:'python',script:'import helper;print(helper.value)'}),run({language:'node',script:"import {value} from './helper.mjs';console.log(value)"})]);
  assert.equal(py.output,'py',JSON.stringify(py));assert.equal(js.output,'js',JSON.stringify(js));
  await writeFile(join(work,'main.py'),'import helper,os;print(helper.value,os.path.basename(os.getcwd()))');
  assert.equal((await runScript({path:join(work,'main.py')},caller)).output,'py wörk dir');
});

test('waits only as long as needed, then continues in the background and can be waited for once',{ skip: process.platform !== 'win32' }, async()=>{
  const started=Date.now(),result=await run({language:'node',script:"console.log('first');setTimeout(()=>console.log('last'),2500)",wait_ms:600});
  assert.equal(result.outcome,'running');assert.ok(Date.now()-started<2400);
  const end=await readProcessOutput({session_id:result.session_id,until_exit:true});
  assert.equal(end.state,'exited');assert.match(end.content,/first\nlast/);
  const command=await startProcess({command:"'one'; Start-Sleep -Milliseconds 900; 'two'",until_exit:true}) as any;
  assert.equal(command.state,'exited');assert.match(command.content,/one\ntwo/);
});

test('a time limit stops the script and what it started; force_terminate is reported as stopped',{ skip: process.platform !== 'win32' }, async()=>{
  const limited=await run({language:'powershell',script:"$p=Start-Process ping -ArgumentList '-n','60','127.0.0.1' -NoNewWindow -PassThru; $p.Id; Start-Sleep 60",timeout_s:3});
  assert.equal(limited.outcome,'timed_out',JSON.stringify(limited));
  assert.equal((await listProcesses({pid:Number(limited.output.split('\n')[0])})).count,0);
  const open=await run({language:'node',script:'setInterval(()=>{},1000)',wait_ms:0});
  await forceTerminate({session_id:open.session_id});
  assert.equal(((await runs({action:'get',session_id:open.session_id})) as any).outcome,'stopped');
});

test('a background program does not keep a finished script running',async()=>{
  const started=Date.now(),result=await run({language:'node',script:"import {spawn} from 'node:child_process';spawn('ping',[process.platform==='win32'?'-n':'-c','8','127.0.0.1'],{stdio:'inherit',detached:true}).unref();console.log('done');process.exit(0)"});
  assert.equal(result.outcome,'succeeded',JSON.stringify(result));
  assert.equal(result.background_children,true);assert.ok(Date.now()-started<6000);
});

test('long output returns its end, counts the rest and keeps the errors',async()=>{
  const result=await run({language:'node',script:"console.error('the reason');for(let i=0;i<3000;i++)console.log('line '+i);process.exitCode=2",output_lines:5});
  assert.equal(result.output.split('\n').at(-1),'line 2999');assert.equal(result.total_lines,3001);assert.equal(result.omitted_lines,2996);
  assert.equal(result.stderr_tail,'the reason');
});

test('an idempotency key runs a script once',async()=>{
  const args={language:'node',script:"import {appendFileSync} from 'node:fs';appendFileSync('count.txt','x')",idempotency_key:'count-once-0123456789'};
  const [one,two]=await Promise.all([run(args),run(args)]);
  assert.equal(one.session_id,two.session_id);assert.equal(await readFile(join(work,'count.txt'),'utf8'),'x');
  await assert.rejects(run({...args,script:'1'}),/Task key already used/);
});

test('runs can be listed, summarised and inspected; environment values are never stored',async()=>{
  const result=await run({language:'node',script:'console.log(process.env.MY_TOKEN.length)',env:{MY_TOKEN:'hunter2-secret'},label:'nightly'});
  assert.equal(result.output,'14');
  const list=await runs({label:'nightly'}) as any;
  assert.deepEqual([list.total,list.runs[0].outcome,list.runs[0].client,list.runs[0].trace_id,list.runs[0].env_names],[1,'succeeded','test',caller.traceId,['MY_TOKEN']]);
  const nightly=((await runs({action:'stats'})) as any).groups.find((g:any)=>g.name==='nightly');
  assert.deepEqual([nightly.runs,nightly.succeeded,nightly.failed],[1,1,0]);assert.ok(nightly.p50_ms>0);
  const detail=await runs({action:'get',session_id:result.session_id,include_script:true}) as any;
  assert.match(detail.script,/MY_TOKEN\.length/);
  assert.ok((await listTaskViews() as any[]).some(t=>t.taskId===result.session_id&&t.type==='node script: nightly'));
  const folder=join(process.env.NEXUS_TERMINAL_DIR!,result.session_id);
  for(const name of await readdir(folder))if(!name.includes('inbox'))assert.doesNotMatch(await readFile(join(folder,name),'utf8'),/hunter2/,name);
});

test('bad input is refused with a reason',{ skip: process.platform !== 'win32' }, async()=>{
  await assert.rejects(run({script:'1'}),/Set language to one of/);
  await assert.rejects(run({}),/either script/);
  await assert.rejects(run({language:'python',script:'1',interpreter:'C:\\none\\python.exe'}),/existing absolute path/);
  await assert.rejects(run({language:'node',script:'1',wait_ms:60_000}),/wait_ms must be/);
});
