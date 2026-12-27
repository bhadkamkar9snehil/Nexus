import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPatternWatch,withFix} from '../../agent-advice.mjs';
import {review,reviewRuns,sessionLessons} from '../../agent-review.mjs';
import {appendRun} from '../../run-history.mjs';

const NOW=1_800_000_000_000,HOUR=3600_000;
let n=0;
const row=(tool:string,at:number,more:object={})=>({id:randomUUID(),traceId:'t'+ ++n,tool,started:at,at,status:'done',ms:10,responseBytes:100,client:'agent',conn:'c1',...more});
const ids=(calls:object[])=>{const watch=createPatternWatch();return calls.flatMap(c=>watch({at:0,failed:false,tool:'',...c} as any).map(f=>f.id));};

test('patterns name wasteful sequences and leave normal ones alone',()=>{
  assert.deepEqual(ids([{tool:'start_process',session:'s',at:0},{tool:'read_process_output',session:'s',at:9e4},{tool:'read_process_output',session:'s',at:9e4},{tool:'read_process_output',session:'s',at:9e4}]),['polling']);
  assert.deepEqual(ids([{tool:'start_process',session:'s'},{tool:'read_process_output',session:'s',waited:true}]),[]);
  assert.deepEqual(ids([{tool:'nexus_write_file'},{tool:'start_process',session:'s'}]),['write_then_run']);
  assert.deepEqual(ids([1,2,3,4].map(i=>({tool:'nexus_read_file',key:'k'+i}))),['single_reads']);
  assert.deepEqual(ids([{tool:'find_files',key:'a'},{tool:'find_files',key:'a'}]),['repeated_call']);
  assert.deepEqual(ids([{tool:'find_files',key:'a',failed:true},{tool:'find_files',key:'a',failed:true}]),['retried_error']);
  assert.deepEqual(ids([{tool:'nexus_read_file',key:'a'},{tool:'nexus_edit_file',key:'b'},{tool:'nexus_read_file',key:'a'}]),[],'a change in between makes the same read useful');
  assert.deepEqual(ids([{tool:'network_probe',key:'a'},{tool:'network_probe',key:'a'}]),[],'live state may be asked twice');
});
test('an error message gets a fix only when it has none',()=>{
  assert.match(withFix('Error: gone','not_found'),/\nFix: Look it up/);
  assert.equal(withFix('Error: use find_files','not_found'),'Error: use find_files');
  assert.equal(withFix('Error: odd','unknown'),'Error: odd');
});
test('a review ranks findings, keeps connections apart and compares with the period before',()=>{
  const old=Array.from({length:20},(_,i)=>row('jev_browse',NOW-30*HOUR+i*1000,{status:'error',errorType:'timeout'}));
  const now=Array.from({length:20},(_,i)=>row('find_files',NOW-2*HOUR+i*1000,{argKey:'k'+i}));
  const twice=[row('find_files',NOW-HOUR,{argKey:'x',conn:'c2'}),row('find_files',NOW-HOUR+1,{argKey:'x',conn:'c3'})];
  const result=review([...old,...now,...twice],{now:NOW,hours:24});
  assert.equal(result.summary.calls,22);assert.equal(result.summary.errors,0);
  assert.deepEqual(result.findings,[],'the same arguments on two connections are not a repeat');
  assert.equal(result.trend.verdict,'better');
  const bad=review([...now,row('nexus_run_script',NOW-HOUR,{outcome:'failed'}),row('find_files',NOW-HOUR,{status:'running'})],{now:NOW,hours:24});
  assert.deepEqual(bad.findings.map((f:any)=>f.id).sort(),['failed_scripts','unfinished']);
  assert.equal(bad.trend.verdict,'not enough calls to compare');
});
test('a review reads the run log by scope, and a session starts with lessons or a pointer to the tools',async t=>{
  const root=await mkdtemp(join(tmpdir(),'nexus-review-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const now=Date.now();
  for(let i=0;i<8;i++)appendRun(root,row('nexus_edit_file',now-60_000+i,{status:'error',errorType:'conflict',conn:i%2?'a':'b'}));
  appendRun(root,row('find_files',now-50_000,{client:'other',conn:'z'}));
  const calls=async(o:object)=>((await reviewRuns(root,{...o})) as any).summary.calls;
  assert.deepEqual([await calls({}),await calls({scope:'client',client:'agent'}),await calls({scope:'session',connection:'a'})],[9,8,4]);
  assert.equal(await calls({allowed:(r:any)=>r.conn==='z'}),1);
  assert.match(sessionLessons(await reviewRuns(root,{hours:168,scope:'client',client:'agent'})),/nexus_edit_file failed: conflict \(8 times\)/);
  assert.match(sessionLessons(await reviewRuns(root,{hours:168,scope:'client',client:'other'})),/hardly used/);
});
