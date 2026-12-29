// The official SDK extension clients against the Nexus server, and one trace across a tool call.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,rmdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/client';
import {EventsClientExtension} from '@modelcontextprotocol/client/ext/events';
import {TasksClientExtension} from '@modelcontextprotocol/client/ext/tasks';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {emit} from '../../events.mjs';
import {appendRun,queryRunHistory} from '../../run-history.mjs';
import {traceContext,traceMeta,withTrace} from '../trace-context.js';
import {Driver} from './run.js';

const dir=await mkdtemp(join(tmpdir(),'nexus-interop-'));
process.env.NEXUS_EVENTS_DIR=dir;
const trace='a1'.repeat(16),parent='b2'.repeat(8),traceparent=`00-${trace}-${parent}-01`;
const connect=async(extensions:any[]=[],mode:any={pin:'2026-07-28'})=>{
 const client=new Client({name:'claude-code',version:'1.0.0'},{versionNegotiation:{mode},extensions});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[join(import.meta.dirname,'..','start.mjs')],env:{...process.env,NEXUS_TERMINAL_DIR:dir} as Record<string,string>,stderr:'ignore'}));
 return client;
};

test('a Claude Code client on 2026-07-28 is offered events, not an undeliverable channel',async()=>{
 const client=await connect([],'auto');
 try{
  assert.equal(client.getProtocolEra(),'modern');
  const caps=client.getServerCapabilities() as any;
  assert.equal(caps.experimental?.['claude/channel'],undefined);
  for(const name of ['events','tasks','skills','files'])assert.ok(caps.extensions['io.modelcontextprotocol/'+name],name);
  assert.match(String(client.getInstructions()),/poll_events/);
  assert.doesNotMatch(String(client.getInstructions()),/<channel/);
 }finally{await client.close();}
});

test('the official Events client receives a Nexus event over push and over poll',{timeout:30000},async()=>{
 const events=new EventsClientExtension(),client=await connect([events]);
 try{
  assert.ok((await events.list()).events.some((e:any)=>e.name==='gitlab.event'));
  for(const delivery of ['push','poll'] as const){
   const sub=await events.subscribe({name:'gitlab.event',arguments:{kind:'pipeline'},delivery});
   assert.equal(sub.deliveryMode,delivery);
   const next=sub[Symbol.asyncIterator]().next();
   await emit('',{name:'gitlab.event',eventId:'ignored-'+delivery,data:{kind:'issue',title:'filtered'}});
   await emit('',{name:'gitlab.event',eventId:'seen-'+delivery,data:{kind:'pipeline',title:'passed'}});
   assert.equal(((await next).value as any).eventId,'seen-'+delivery);
   await sub.cancel();
  }
 }finally{await client.close();}
});

test('the official Tasks client follows a Nexus task to its result',{timeout:60000,skip:process.platform!=='win32'},async()=>{
 const tasks=new TasksClientExtension(),client=await connect([tasks]);
 try{
  const outcome:any=await tasks.callTool({name:'run_long_task',arguments:{command:'Write-Output INTEROP_OK',shell:'powershell',cwd:dir,idempotency_key:randomUUID()}});
  const taskId=outcome.taskId??outcome.task?.taskId;
  assert.ok(taskId,JSON.stringify(outcome));
  assert.match(JSON.stringify(await tasks.waitFor(taskId)),/INTEROP_OK/);
 }finally{await client.close();}
});

test('a call joins the caller trace and records its request and model tool-call IDs',async()=>{
 const client=await connect(),root=join(import.meta.dirname,'..','..');
 try{await client.callTool({name:'poll_events',arguments:{action:'list'},_meta:{traceparent,'claudecode/toolUseId':'toolu_interop'}} as any);}finally{await client.close();}
 const row=(await readFile(join(root,'runs.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l)).filter(r=>r.traceId===trace).at(-1);
 assert.equal(row.parentSpanId,parent);assert.equal(row.toolCallId,'toolu_interop');assert.equal(row.era,'modern');assert.ok(row.requestId);
});

test('trace context reaches the desktop driver; invalid or absent input starts a clean trace',async()=>{
 const calls:any[]=[],driver=new Driver({callTool:async(p:any)=>{calls.push(p);return {structuredContent:{ok:true}};}} as never,'s');
 const context=traceContext({traceparent:traceparent.replace(/01$/,'00'),tracestate:'v=1',baggage:'user=x'},{});
 await withTrace(context,()=>driver.call('list_windows',{}));
 assert.deepEqual(calls[0]._meta,{traceparent:`00-${trace}-${context.spanId}-00`,tracestate:'v=1'});
 assert.equal(context.parentSpanId,parent);assert.equal(traceMeta(),undefined);
 for(const bad of [undefined,{traceparent:'00-'+'0'.repeat(32)+'-'+parent+'-01'},{traceparent:'ff'+traceparent.slice(2)},{traceparent:7}]){
  const fresh=traceContext(bad,{});assert.match(fresh.traceId,/^[a-f0-9]{32}$/);assert.notEqual(fresh.traceId,trace);assert.equal(fresh.parentSpanId,undefined);
 }
 const managed=traceContext({},{NEXUS_TRACE_ID:trace,NEXUS_PARENT_SPAN_ID:parent});
 assert.equal(managed.traceId,trace);assert.equal(managed.parentSpanId,parent);
});

test('history pages through a log larger than one window without losing or repeating a call',async()=>{
 const root=await mkdtemp(join(tmpdir(),'nexus-history-')),entries:[number,string][]=[],total=12000,pad='x'.repeat(200);
 for(let i=0;i<total;i++){
  const id=randomUUID(),base={id,tool:'file_index_status',source:'mcp',client:'codex',pad,traceId:i===3?trace:undefined};
  // Some completions land 900 rows later, so calls straddle a window boundary.
  entries.push([i*2,JSON.stringify({...base,at:1000+i,status:'running'})],[i%7===0?(i+900)*2+1.5:i*2+1,JSON.stringify({...base,at:1000+i,ms:0,status:'passed'})]);
 }
 await writeFile(join(root,'runs.jsonl'),entries.sort((a,b)=>a[0]-b[0]).map(e=>e[1]).join('\n')+'\n');
 const options={tools:['file_index_status']},seen=new Map<string,string>();
 let cursor:string|null|undefined;
 do{
  const page:any=await queryRunHistory(root,{limit:100,...(cursor?{cursor}:{})},options);
  assert.equal(page.coverage.cursorGap,false);assert.equal(page.coverage.invalidLines,0);
  for(const r of page.rows){assert.ok(!seen.has(r.id),'repeated');seen.set(r.id,r.status);}
  cursor=page.nextCursor;
 }while(cursor);
 assert.equal(seen.size,total);assert.ok([...seen.values()].every(s=>s==='passed'));
 const oldest:any=await queryRunHistory(root,{limit:10,trace_id:trace},options);
 assert.equal(oldest.rows.length,1);assert.equal(oldest.hasMore,false);assert.equal(oldest.truncated,false);
 await rm(root,{recursive:true});
});

test('a failed run-log write is kept and stored in order by the next one',async()=>{
 const root=await mkdtemp(join(tmpdir(),'nexus-held-')),path=join(root,'runs.jsonl');
 await mkdir(path); // a directory in its place makes the append fail
 assert.equal(appendRun(root,{id:1}),false);assert.equal(appendRun(root,{id:2}),false);
 await rmdir(path);
 assert.equal(appendRun(root,{id:3}),true);
 assert.deepEqual((await readFile(path,'utf8')).trim().split('\n').map(l=>JSON.parse(l).id),[1,2,3]);
 await rm(root,{recursive:true});
});
