import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import * as z from 'zod';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {followRemote,firstRemoteArgs,longWait,LONG_MS} from '../long-wait.js';
import {WAIT_CAP} from '../terminal-sessions.js';
import {tempFolder} from '../../tests/temp-folder.mjs';

const context={mcpReq:{notify:async()=>{}}};
const ms=(tool:string,args:object,client:string,tasks=false)=>longWait(tool,args as Record<string,unknown>,{client,tasks},context)?.ms;

test('only a call that waits for the end, from a client that lets it run long, waits past the usual limit',()=>{
  assert.equal(ms('run_script',{},'claude-code'),LONG_MS);
  assert.equal(ms('read_process_output',{until_exit:true},'claude-code'),LONG_MS);
  assert.equal(ms('run_long_task',{until_exit:true},'claude-code'),LONG_MS);
  assert.equal(ms('run_long_task',{until_exit:true},'codex-mcp-client'),WAIT_CAP,'a short limit: the longest wait it allows');
  assert.equal(ms('run_script',{},'codex-mcp-client'),undefined);
  assert.equal(ms('read_process_output',{until_exit:true},'codex-mcp-client'),undefined);
  assert.equal(ms('run_script',{wait_ms:1000},'claude-code'),undefined,'a stated wait is kept');
  assert.equal(ms('read_process_output',{until_exit:true,timeout_ms:5},'claude-code'),undefined);
  assert.equal(ms('run_script',{},'claude-code',true),undefined,'a client with tasks gets a task handle');
  assert.equal(ms('run_long_task',{},'claude-code'),undefined);
  assert.equal(ms('find_files',{},'claude-code'),undefined);
});

test('a command on another computer is followed with calls it knows until it ends',async()=>{
  const answer=(body:object)=>({content:[{type:'text',text:JSON.stringify(body)}]});
  const asked:[string,Record<string,unknown>][]=[];
  const replies=[answer({state:'running'}),answer({state:'exited'}),answer({outcome:'succeeded'})];
  const long={ms:LONG_MS,tick:()=>{}};
  const end=await followRemote('run_script',{output_lines:5},answer({session_id:'s1',outcome:'running'}),long,async(tool,args)=>{asked.push([tool,args]);return replies.shift()!;});
  assert.match(end.content![0]!.text!,/succeeded/);
  assert.deepEqual(asked.map(a=>a[0]),['read_process_output','read_process_output','list_runs']);
  assert.deepEqual(asked[2]![1],{action:'get',session_id:'s1',output_lines:5});
  assert.deepEqual(firstRemoteArgs('run_long_task',{command:'x',until_exit:true},long),{command:'x'},'an older Nexus there does not know until_exit');
});

test('the agent that started a run is told when it ends, unless a call already answered with the end',{timeout:90_000},async t=>{
  const env={...process.env,NEXUS_DATA_DIR:tempFolder('nexus-run-data-'),NEXUS_TERMINAL_DIR:tempFolder('nexus-run-terminal-'),HARNESS_MONITOR_OBSERVATION:'1'} as Record<string,string>;
  delete env.NEXUS_EVENTS_DIR;
  const connect=async()=>{
    const client=new Client({name:'claude-code',version:'1.0.0'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
    await client.connect(new StdioClientTransport({command:process.execPath,args:[join(import.meta.dirname,'..','start.mjs')],env,stderr:'ignore'}));
    t.after(()=>client.close());
    return client;
  };
  const starter=await connect(),other=await connect();
  await other.listTools();
  const poll=(client:Client,cursor:string|null)=>client.request({method:'events/poll',params:{name:'run.finished',cursor}},z.looseObject({})) as Promise<any>;
  const from=(await poll(starter,null)).cursor;
  const call=async(name:string,args:Record<string,unknown>,options?:object)=>JSON.parse(((await starter.callTool({name,arguments:args},options)).content as {text:string}[])[0]!.text);

  let progress=0;
  const waited=await call('run_long_task',{command:'sleep 12',until_exit:true,idempotency_key:randomUUID()},{onprogress:()=>{progress++;},timeout:60_000});
  assert.equal(waited.state,'exited');
  assert.ok(progress>=1,'progress while waiting');
  const left=await call('run_long_task',{command:'sleep 1',idempotency_key:randomUUID()});
  const id=left.session_id;
  let events:any[]=[];
  for(let i=0;i<40&&!events.length;i++){await new Promise(resolve=>setTimeout(resolve,500));events=(await poll(starter,from)).events;}
  assert.deepEqual(events.map(e=>[e.data.session_id,e.data.outcome,e.data.exit_code]),[[id,'succeeded',0]],'only the run nobody waited for');
  assert.deepEqual((await poll(other,from)).events,[],'another agent is not told');

  // Claude Code on the 2025 handshake is told through its channel.
  const channel=new Client({name:'claude-code',version:'1.0.0'}),told:any[]=[];
  channel.fallbackNotificationHandler=async notification=>{if(notification.method==='notifications/claude/channel')told.push(notification.params);};
  await channel.connect(new StdioClientTransport({command:process.execPath,args:[join(import.meta.dirname,'..','start.mjs')],env,stderr:'ignore'}));
  t.after(()=>channel.close());
  await channel.callTool({name:'run_script',arguments:{script:'await new Promise(resolve=>setTimeout(resolve,3000))',language:'node',wait_ms:0,label:'channel check'}});
  for(let i=0;i<40&&!told.length;i++)await new Promise(resolve=>setTimeout(resolve,500));
  assert.deepEqual(told.map(n=>[n.meta.event,n.meta.outcome]),[['run.finished','succeeded']]);
  assert.match(told[0].content,/channel check/);
});
