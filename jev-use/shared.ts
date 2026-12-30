import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { basename, join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { McpServer, ProtocolError } from '@modelcontextprotocol/server';
import {createFiles,FILES,filesCapability} from './files-extension.js';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { nexusSkills } from './skill-source.js';
import { attachEvents } from './events-extension.js';
import {attachTasks,supportsTasks,taskHandle} from './tasks-extension.js';
import { followRemote, firstRemoteArgs, longWait } from './long-wait.js';
import type { LongWait } from './terminal-sessions.js';
import { attachClaudeChannel, eventInstructions } from './channel.js';
import { joinAgents, myAddress, newsForMe } from '../agents.mjs';
import { traceContext, traceMeta, withTrace } from './trace-context.js';
import { appendRun } from '../run-history.mjs';
import { currentName } from '../tool-names.mjs';
import { SEARCH_HINTS } from './tool-hints.js';
import { callTarget } from './call-target.js';
import { currentVersion } from '../version.mjs';
import { createPatternWatch, PATTERNS, withFix } from '../agent-advice.mjs';
import { ACTION, JEV_MODEL, LIMITS } from './jev-policy.js';
import { jevClient, requireJevKey, withToolKey } from './key-routing.js';
import { chooseBoundedWithTypeSafe } from './typescript/jev_adapter.js';
import { parseWindowState } from './typescript/native.js';
import { Driver } from './typescript/run.js';
import { NativeAccessibilitySource } from './typescript/sources.js';
import { selectWindow } from './window-selection.js';
import { askForControl } from './mac-helper.js';
import { restoreWindow } from './restore-window.js';
import { driverArgs, driverExecutable } from './cua-driver.js';
import { browserProgram, profileFolder, type BrowserChoice } from './browser-support.js';
import { callDevice, listDevices, LIST_DEVICES, ownDevices, withDevice } from './devices.mjs';
import { NOT_ON_MAC, ONLY_ON_MAC } from './tool-catalog.js';
import { annotationsOf } from './tool-annotations.js';
import { OUTPUTS, structured } from './tool-outputs.js';
import { clientCapabilities } from './client-capabilities.js';
import { createApprovals } from './approvals.js';
import { attachApps, showsApps, viewOf } from './apps-extension.js';
import { answerCode, callStatus, changedPaths, errorCode, resultCode, runOutcome } from './call-outcome.js';
import { createCoreRegistry } from './tool-handlers/index.js';

const root = join(import.meta.dirname, '..');
const mac = process.platform === 'darwin';
const browser = join(root, 'jev-browse', 'bundled', 'mcp.mjs');

async function warmBrowserEndpoint(profile: string) {
  try {
    const [port, socketPath] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    if (!/^\d{1,5}$/.test(port) || !socketPath?.startsWith('/devtools/browser/')) return '';
    const origin = 'http://127.0.0.1:' + port;
    const response = await fetch(origin + '/json/version', { signal: AbortSignal.timeout(700) });
    if (!response.ok) return '';
    const info = await response.json();
    return info.webSocketDebuggerUrl === 'ws://127.0.0.1:' + port + socketPath ? origin : '';
  } catch {
    return '';
  }
}

async function browserTask(args: object, choice: BrowserChoice, addUsage: (usage: unknown) => void) {
  const key=requireJevKey();
  const profile = profileFolder(choice);
  const cdpUrl = await warmBrowserEndpoint(profile);
  const program = cdpUrl ? undefined : await browserProgram(choice);
  if (choice === 'edge' && !program && !cdpUrl) throw new Error('Microsoft Edge executable was not found');
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', new URL('./browser-usage.mjs', import.meta.url).href, browser], {
      windowsHide: true,
      cwd: root,
      env: { ...process.env, TYPESAFE_API_KEY: key, TYPESAFE_MODEL: JEV_MODEL, JEV_PROVIDER:'typesafe', JEV_PROFILE: profile, JEV_CDP_URL: cdpUrl, CHROME_PATH: program },
      stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
    });
    const { stdin, stdout } = child;
    if (!stdin || !stdout) {
      child.kill();
      reject(new Error('Browser MCP pipes unavailable'));
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Browser task exceeded 120 seconds'));
    }, 120_000);
    child.on('error', reject);
    child.on('message', (message: { usage?: unknown }) => addUsage(message.usage));
    child.on('close', () => {
      clearTimeout(timer);
      reject(new Error('Browser MCP exited before returning a result'));
    });
    const rpc = (message: object) => stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    stdin.on('error', reject);
    createInterface({ input: stdout }).on('line', (line) => {
      try {
        const message = JSON.parse(line);
        if (message.id === 1) {
          rpc({ method: 'notifications/initialized' });
          rpc({ id: 2, method: 'tools/call', params: { name: 'jev_browse', arguments: args, _meta: traceMeta() } });
        }
        if (message.id === 2) {
          if (message.error) reject(new Error('Browser MCP error: ' + String(message.error.message).slice(0, 300)));
          else resolve(message.result?.content?.[0]?.text ?? 'Browser MCP returned no result');
          stdin.end();
          if (child.connected) child.disconnect();
        }
      } catch (error) {
        child.kill();
        reject(error);
      }
    });
    rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'shared-jev', version: '1.0.0' } } });
  });
}

/** The Jev version that answered, kept with every run. */
function answeringModel(metrics: any): string | undefined {
  const model = metrics.model ?? metrics.semantic?.model;
  return typeof model === 'string' && /^[\w.-]{1,60}$/.test(model) ? model : undefined;
}
const DESKTOP = mac ? 'macos' : 'windows', launchArguments = (id: string) => mac ? { bundle_id: id } : { aumid: id };
/** The window to work in: of the app it opens first, or the exact match, restored when it is minimized. */
async function targetWindow(driver: Driver, app: string, trace: string[], windowId?: number, launchAumid?: string) {
  const launched = launchAumid ? await driver.call('launch_app', launchArguments(launchAumid)) : undefined;
  const windows = launched
    ? (launched.windows ?? []).map((w: any) => ({ ...w, pid: w.pid ?? launched.pid }))
    : (await driver.call('list_windows', {})).windows ?? [];
  let selected = selectWindow(windows, app, windowId);
  if (selected.minimized) {
    // The exact target is minimized: restore it without taking focus and wait until the window manager reports it on screen.
    await restoreWindow(selected.minimized.window_id!);
    trace.push('Restored the minimized window without activating it');
  }
  // A restored window, or the first window of an app that just started, needs a moment to appear.
  for (let attempt = 0; attempt < 15 && !selected.window && (selected.minimized || launched); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    const next = selectWindow((await driver.call('list_windows', {})).windows ?? [], app, windowId);
    if (next.window) selected = next;
  }
  return selected;
}
/** Throws when the app does not save, for example because the document has no name yet. */
async function saveDocument(driver: Driver, pid: number, window_id: number) {
  await driver.call('invoke_menu', { pid, window_id, path: ['File', 'Save'] });
  return 'Saved with File > Save';
}
async function desktopTask(goal: string, app: string, expect: string, text: string | undefined, limit: number, addUsage: (usage: unknown) => void, windowId?: number, launchAumid?: string, save = false) {
  requireJevKey();
  const client = new Client({ name: 'shared-jev', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: driverExecutable(), args: driverArgs(), stderr: 'ignore' });
  const trace: string[] = [];
  let calls = 0;
  const started = performance.now();
  const result = (status: string) => JSON.stringify({ status, calls, elapsed_ms: Math.round(performance.now() - started), trace });
  try {
    await client.connect(transport);
    const driver = new Driver(client, 'shared-jev-' + randomUUID());
    const selected = await targetWindow(driver, app, trace, windowId, launchAumid);
    if (!selected.window) return result(selected.error ?? 'The minimized window did not restore');
    const { pid, window_id } = selected.window as any;
    const refused = await askForControl(pid);
    if (refused) return result(refused);
    const jev = jevClient(LIMITS.actionMs);
    const deadline = performance.now() + 45_000;
    const words = new Set(goal.toLowerCase().match(/[a-z0-9]+/g));
    for (let step = 0; step <= limit; step++) {
      const state = await driver.call('get_window_state', { pid, window_id, full_output: true, include_accessibility_tree: true, include_screenshot: false });
      const observation = parseWindowState(state, pid, window_id);
      if (observation.elements.some((item: any) => [item.name, item.label, item.value].includes(expect))) {
        if (save) trace.push(await saveDocument(driver, pid, window_id));
        return result('verified');
      }
      if (step === limit) return result('step limit');
      if (performance.now() > deadline) return result('time limit');
      const source = NativeAccessibilitySource.fromObservation(observation, DESKTOP);
      const matchesGoal = (label: string) => label.toLowerCase().split(/\W+/).some(word => words.has(word));
      const candidates = source.controls.filter(c => c.risk.size === 0)
        .filter(c => c.roleClass !== 'text_input' || text !== undefined)
        .sort((a, b) => Number(matchesGoal(b.label)) - Number(matchesGoal(a.label)))
        .slice(0, 24).map((c, i) => c.roleClass === 'text_input'
          ? source.typeText(source.control(c), text!, 'a' + i, 'Enter supplied text in ' + c.label)
          : source.click(source.control(c), 'a' + i, 'Click ' + c.label));
      if (!candidates.length) return result('No eligible accessibility actions');
      const criteria = Object.fromEntries(candidates.map(c => [c.id, c.description]));
      criteria.abstain = ACTION.abstain;
      calls++;
      const { selectedId, usage } = await chooseBoundedWithTypeSafe(jev, goal, { screen: { window: selected.window.title, controls: source.controls.slice(0, 80).map(c => c.label) }, done: trace }, criteria);
      addUsage(usage);
      const action = candidates.find(c => c.id === selectedId);
      if (!action?.tool) return result('abstained');
      await driver.call(action.tool, action.arguments);
      trace.push(action.description);
    }
  } catch (error) {
    return result(error instanceof Error ? error.name + ('code' in error ? ' ' + error.code : '') : 'error');
  } finally {
    await transport.close();
  }
  return result('step limit');
}

// Skills over MCP (io.modelcontextprotocol/skills, SEP-2640): the packaged guide and the skills of the owner's other computers, as
// skills/list, skills/get, resources/read of skill:// files with SHA-256 digests, and resources/directory/read. One catalog serves every connection.
const connected = new Set<McpServer>();
const skills = nexusSkills(root, () => { for (const one of connected) try { one.sendResourceListChanged(); } catch { /* that client has gone */ } });
const SKILL_INSTRUCTIONS = 'Nexus ships its operating guide as a skill. Start with skill://use-computer/SKILL.md (confirm with skills/get, read with resources/read); it routes each task to the right tool. Skills under skill://<computer>/ are installed on that other computer of the owner: use them like any skill, and run their scripts and paths there by passing that name as device.';

/** Adds tips to an ordinary answer; a task handle or another protocol result stays as it is. */
const withTips = <T extends { content?: unknown[] }>(result: T, tips: unknown[]): T => tips.length && Array.isArray(result.content) ? { ...result, content: [...result.content, ...tips] } : result;
async function formatToolResult(name:string,output:string,metrics:any,id:string,envelope:unknown,meta:unknown){
    // A script still running becomes a task for a client that follows tasks; tasks/get answers with the run's report.
    if(name==='run_script'&&metrics.outcome==='running'&&supportsTasks(envelope,meta))return await taskHandle(metrics.session_id) as any;
    if(name==='run_long_task'&&metrics.task_id&&supportsTasks(envelope,meta))return await taskHandle(metrics.task_id) as any;
    if(['read_image','safari_read'].includes(name)&&typeof metrics.blob==='string'){
      const {blob,...summary}=metrics;
      return {content:[{type:'text' as const,text:JSON.stringify(summary)},{type:'image' as const,mimeType:'image/jpeg',data:blob}]};
    }
    if(name==='transfer_file'&&metrics.action==='download'&&typeof metrics.blob==='string'){
      const {blob,...summary}=metrics;
      return {content:[{type:'text' as const,text:JSON.stringify(summary)},{type:'resource' as const,resource:{uri:'nexus-file://transfer/'+id+'/'+encodeURIComponent(metrics.name),mimeType:'application/octet-stream',blob}}]};
    }
    return { content: [{ type: 'text', text: output }] };
}

const { version } = await currentVersion(root, { readText: async path => readFileSync(path, 'utf8') });

// Claude Code hides MCP tools behind a search by default. These few stay visible, because an agent that never sees them never uses them.
const ALWAYS_VISIBLE = new Set(['run_script', 'read_process_output', 'find_files', 'read_document', 'message_agents', 'list_devices', 'playwright', 'change_files', 'wait_for', 'run_long_task', 'transfer_file', 'run_sql', 'query_data']);
// Some clients show only the first 200 characters, so the most useful habit comes first.
const NEXUS_INSTRUCTIONS = `These tools work on this whole computer and on the owner's other ones: add device to any call (names from list_devices; paths and commands are then for that computer). Looking for a file? find_files searches every folder in under a second; use it before ${mac ? 'mdfind or find' : 'dir or Get-ChildItem'}. ` +
  'Also use: run_script to run code in one call; run_long_task for builds and tests that must outlive this session; read_document for Word, Excel and PDF; read_text_in_image for text in screenshots; search_files_by_meaning when you do not know the exact words, search_file_contents when you do; playwright to use and test websites, read_web_page to read one; operate_app for desktop apps; message_agents to talk to other AI agents here or on other computers; transfer_file to copy files between computers; tailscale_network for the network, phones included; the visual_ tools to check, compare, search and watch screenshots; the judge_ tools and rank_results to have a small model read many items for you. ' +
  'Set a confirm argument only when the user agreed; leave it out and Nexus asks them where the client can. If a tool is not listed, search for it by these names. After long work call review_my_calls: it shows which of your calls failed or were avoidable, and the fix. ';

/** Remembers this connection's calls: a keyed fingerprint tells repeated calls apart without logging arguments, and each kind of tip is given once. */
function callWatch() {
  const salt = randomBytes(16), id = randomBytes(6).toString('hex'), watch = createPatternWatch(), told = new Set<string>();
  return {
    id,
    key: (tool: string, args: unknown) => createHmac('sha256', salt).update(tool + JSON.stringify(args ?? {})).digest('hex').slice(0, 12),
    /** The tip this finished call earns, as extra answer text: none or one. An offset that brings new text is paging, not polling. */
    tips(call: { tool: string; at: number; key: string; failed: boolean; session?: string; running?: boolean; bytes?: number }, args: Record<string, unknown> = {}) {
      const pattern = watch({ ...call, waited: args.until_exit === true, paged: args.offset !== undefined }).find(found => !told.has(found.id))?.id;
      if (!pattern) return [];
      told.add(pattern);
      return [{ type: 'text' as const, text: `Nexus tip: ${PATTERNS[pattern].title.toLowerCase()}. ${PATTERNS[pattern].fix}` }];
    },
  };
}

/** Who called and what it was about, for the owner's record of an agent's work. */
const caller = (args?: Record<string, unknown>) => ({ agentId: myAddress(), folder: myAddress() && basename(process.env.CLAUDE_PROJECT_DIR || process.cwd()), target: callTarget(args) });
/** The answer from another computer, or undefined for a call that runs here. Both computers record the run: that one what it did, this one which agent asked. */
async function otherComputer(params: { name: string; arguments?: Record<string, unknown> }, record: object, wait: (args: Record<string, unknown>) => LongWait | undefined) {
  if (params.name === LIST_DEVICES.name) return listDevices(root);
  if (params.arguments?.device === undefined) return undefined;
  const { device, ...args } = params.arguments;
  const started = Date.now(), run = { id: randomUUID(), tool: params.name, source: 'mcp', started, device: String(device).slice(0, 63), ...caller(args), ...record };
  const long = wait(args), ask = (tool: string, input: Record<string, unknown>) => callDevice(root, device, tool, input);
  const answer = await ask(params.name, firstRemoteArgs(params.name, args, long)).then(first => first && long ? followRemote(params.name, args, first as any, long, ask as any) : first).catch(error => { appendRun(root, { ...run, at: Date.now(), ms: Date.now() - started, status: 'error', errorType: errorCode(error) }); throw error; });
  const failed = (answer as { isError?: boolean } | undefined)?.isError === true;
  if (answer) appendRun(root, { ...run, at: Date.now(), ms: Date.now() - started, status: failed ? 'error' : 'passed', errorType: failed ? resultCode(answer) : undefined });
  else params.arguments = args;
  return answer;
}

/** A tool with everything a client can use to present it: what it may change, the shape of its answer, its view and whether to keep it in sight. */
function described(tool:any,apps:boolean){
 const _meta={...(ALWAYS_VISIBLE.has(tool.name)?{'anthropic/alwaysLoad':true}:{}),...(SEARCH_HINTS[tool.name]?{'anthropic/searchHint':SEARCH_HINTS[tool.name]}:{}),...(apps?viewOf(tool.name):{})};
 return {annotations:annotationsOf(tool.name),...tool,...(OUTPUTS[tool.name]?{outputSchema:OUTPUTS[tool.name]}:{}),...(Object.keys(_meta).length?{_meta}:{})};
}
const clientName=(server:any,ctx:any)=>{const envelope=ctx.mcpReq.envelope as Record<string,any>|undefined;return String((envelope?.clientInfo??envelope?.['io.modelcontextprotocol/clientInfo']??server.getClientVersion())?.name??'');};
/** One line when another agent has written to this one. Each message is announced once. */
const mailTip=(tool:string)=>{
 if(tool==='message_agents')return [];
 const news=newsForMe(root);
 return news.length?[{type:'text' as const,text:`Nexus: ${news.length===1?'a message':news.length+' messages'} for you from ${[...new Set(news.map(m=>m.from))].slice(0,3).join(', ')}. Read with message_agents inbox.`}]:[];
};
function createServer(era: 'legacy' | 'modern') {
const calls = callWatch();
const registry = createCoreRegistry();
const mcp = new McpServer({ name: 'computer', title: 'Nexus', version }, { capabilities: { tools: {} }, extensions: [skills], instructions: NEXUS_INSTRUCTIONS + SKILL_INSTRUCTIONS + ' ' + eventInstructions(era) });
const server = mcp.server;
connected.add(mcp);
server.onclose = () => { connected.delete(mcp); };
const files=createFiles();
server.registerCapabilities({extensions:{[FILES]:files.capabilities}});
const fields=(obj:unknown,allowed:readonly string[])=>{if(!obj||typeof obj!=='object')return [];return allowed.filter(k=>Object.hasOwn(obj,k)).slice(0,24).map(k=>{const v=(obj as Record<string,unknown>)[k];return {name:k,type:v===null?'null':Array.isArray(v)?'array':typeof v,...(typeof v==='string'?{bytes:Buffer.byteLength(v)}:Array.isArray(v)?{count:v.length}:{})};});};
attachEvents(server, root);
attachTasks(server);
attachApps(mcp);
const approve=createApprovals();
// Claude Code delivers channel messages only on the 2025-era handshake; 2026-07-28 connections use the Events extension.
if (era === 'legacy') attachClaudeChannel(server, root);
server.setRequestHandler('tools/list', async (request,ctx) => {
 joinAgents(root,clientName(server,ctx));
 const extension=filesCapability(ctx.mcpReq.envelope,request.params?._meta);
 const remote=ownDevices(root).length>0,tools=registry.list().filter(t=>(t.name!=='upload_file'||extension)&&!(mac?Object.hasOwn(NOT_ON_MAC,t.name):!remote&&ONLY_ON_MAC.has(t.name)));
 return {tools:[...(remote?[LIST_DEVICES]:[]),...tools.map(t=>remote?withDevice(t):t)].map(t=>described(t,showsApps(clientCapabilities(server,ctx.mcpReq.envelope,request.params?._meta))))};
});
server.setRequestHandler('tools/call', async ({ params },ctx) => {
 params.name=currentName(params.name); // other computers, and sessions from before an update, still use names of 3.0
 joinAgents(root,clientName(server,ctx));
 setFlagsFromString('--semi-space-growth-factor=2'); // start.mjs holds it at 1 while loading
 const approval=approve(params.name,params.arguments??{},clientCapabilities(server,ctx.mcpReq.envelope,params._meta),ctx.mcpReq.inputResponses,ctx.mcpReq.requestState());
 if('ask' in approval)return approval.ask as any;
 if('refused' in approval){
  const client=String((ctx.mcpReq.envelope as any)?.clientInfo?.name??server.getClientVersion()?.name??'Unknown').slice(0,100);
  appendRun(root,{id:randomUUID(),tool:params.name,at:Date.now(),source:'mcp',client,era,conn:calls.id,status:'blocked',errorType:'declined',ms:0});
  return {isError:true,content:[{type:'text',text:approval.refused}]};
 }
 params.arguments=approval.args;
 const meta=params._meta as Record<string,unknown>|undefined;
 const wait=(args:Record<string,unknown>)=>longWait(params.name,args,{client:clientName(server,ctx),tasks:supportsTasks(ctx.mcpReq.envelope,meta),token:meta?.progressToken},ctx as any);
 const elsewhere=await otherComputer(params as any,{client:clientName(server,ctx).slice(0,100)||'Unknown',era,conn:calls.id},wait);
 if(elsewhere)return structured(params.name,elsewhere as any);
 const trace=traceContext(params._meta);
 return withTrace(trace,()=>withToolKey(params.name, async () => {
  const {traceId,parentSpanId,spanId}=trace;
  const toolUse=(params._meta as Record<string,unknown>|undefined)?.['claudecode/toolUseId'];
  const toolCallId=typeof toolUse==='string'&&/^[\w-]{1,128}$/.test(toolUse)?toolUse:undefined;
  const id = randomUUID();
  const argKey=calls.key(params.name,params.arguments),about=caller(params.arguments);
  const started = Date.now();
  const monotonicStart=performance.now();
  const envelope=ctx.mcpReq.envelope as Record<string,any>|undefined;
  const client=envelope?.clientInfo??envelope?.['io.modelcontextprotocol/clientInfo']??server.getClientVersion();
  const identity=String(client?.name??'Unknown').slice(0,100);
  const clientVersion=String(client?.version??'').slice(0,60);
  const requestBytes=Buffer.byteLength(JSON.stringify(params.arguments??{}));
  const requestFields=fields(params.arguments,Object.keys(registry.get(params.name)?.inputSchema.properties??{}));
  const usageSamples:{atMs:number;inputTokens:number;outputTokens:number}[]=[];
  let executionMs:number|undefined;
  let preparationMs:number|undefined;
  const monitored = registry.has(params.name) && !(['file_index_status','list_sessions'].includes(params.name) && process.env.HARNESS_MONITOR_OBSERVATION === '1');
  let inputTokens = 0, outputTokens = 0, usageResponses = 0;
  const addUsage = (value: unknown) => {
    const usage = value as { input_tokens?: number; output_tokens?: number } | undefined;
    if (!usage || typeof usage.input_tokens !== 'number' || typeof usage.output_tokens !== 'number' ||
        !Number.isSafeInteger(usage.input_tokens) || !Number.isSafeInteger(usage.output_tokens) ||
        usage.input_tokens < 0 || usage.output_tokens < 0) return;
    inputTokens += usage.input_tokens;
    outputTokens += usage.output_tokens;
    usageResponses++;
    if(usageSamples.length<20)usageSamples.push({atMs:Math.round(performance.now()-monotonicStart),inputTokens:usage.input_tokens,outputTokens:usage.output_tokens});
  };
  const usageMetrics = (decisions?: number) => usageResponses || decisions === 0 ? {
    inputTokens, outputTokens, usageResponses, usageSamples,
    estimatedJevUsd: inputTokens * 0.042 / 1_000_000,
    usagePartial: decisions === undefined || decisions > usageResponses,
  } : {};
  const record = (details: object) => {
    if (!monitored) return;
    appendRun(root, { id, tool: params.name, at: Date.now(), source:'mcp',spanId,client:identity, clientVersion,era,requestId:String(ctx.mcpReq.id).slice(0,64),toolCallId,traceId,parentSpanId,conn:calls.id,...about,argKey,requestBytes, requestFields, ...details });
  };
  record({ status: 'running' });
  try {
    const args = params.arguments ?? {};
    const cap=filesCapability(envelope,params._meta);
    const fileResult=await files.call(params.name,args,cap,ctx.mcpReq.requestState());
    if(fileResult?.resultType==='upload_required'){record({status:'blocked',ms:Math.round(performance.now()-monotonicStart),decisions:0});return fileResult as any;}
    const required = (key: string, maxLength = 2000) => {
      const value = args[key];
      if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error('Invalid ' + key);
      return value;
    };
    const limit = args.max_steps ?? 10;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('Invalid max_steps');
    const goal = ['browse_website','operate_app'].includes(params.name) ? required('goal') : '';
    preparationMs=Math.round(performance.now()-monotonicStart);
    const executionStart=performance.now();
    const output = fileResult?.content[0]?.text ?? await registry.execute(params.name, { name: params.name, args, required, limit, goal, addUsage, root, browserTask, desktopTask,traceId,spanId,client:identity,connection:calls.id,wait:wait(args) });
    executionMs=Math.round(performance.now()-executionStart);
    let metrics;
    try { metrics = JSON.parse(output); } catch { metrics = {}; }
    const status = callStatus(params.name, metrics);
    const decisions = metrics.decisions ?? metrics.calls;
    const jevModel=answeringModel(metrics);
    // Only bounded non-content visual telemetry. No image, prompt, label, path or criteria values.
    const visual = params.name.startsWith('visual_') ? { model: jevModel, cacheHit: typeof metrics.cache_hit==='boolean'?metrics.cache_hit:undefined, verdict: ['satisfied','not_satisfied','uncertain','found','absent','rated'].includes(metrics.verdict)?metrics.verdict:undefined, assetHashes:Array.isArray(metrics.asset_hashes)?metrics.asset_hashes.filter((v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)).slice(0,4):undefined, contractHash:typeof metrics.contract_hash==='string'&&/^[a-f0-9]{64}$/.test(metrics.contract_hash)?metrics.contract_hash:undefined, deduplicated:typeof metrics.deduplicated==='boolean'?metrics.deduplicated:undefined, observations:Number.isSafeInteger(metrics.observations)?metrics.observations:undefined } : undefined;
    record({ status, paths: changedPaths(params.name, metrics), outcome: runOutcome(metrics), errorType: status === 'error' ? answerCode(metrics) : undefined, ms: Math.round(performance.now()-monotonicStart), preparationMs, executionMs, responseBytes:Buffer.byteLength(output), responseFields:fields(metrics,['status','steps','decisions','calls','backend','session','bytes','sha256','action','truncated','content','blob','exit_code','pid','error','message','trace']), transferBytes:['transfer_file','upload_file'].includes(params.name)?metrics.bytes:undefined, transferDirection:['transfer_file','upload_file'].includes(params.name)?metrics.action:undefined, decisions: decisions ?? null, steps: metrics.steps ?? metrics.trace?.length ?? null, backend: metrics.backend ?? null, session: metrics.session_id ?? metrics.session ?? null, taskId:metrics.task_id??undefined, jevModel, visual, ...usageMetrics(decisions) });
    const tips=calls.tips({tool:params.name,at:started,key:argKey,failed:status==='error',session:metrics.session_id,running:metrics.exit_code===null,bytes:Buffer.byteLength(output)},params.arguments);
    tips.push(...mailTip(params.name));
    if(fileResult)return fileResult as any;
    const result=await formatToolResult(params.name,output,metrics,id,envelope,params._meta);
    return structured(params.name,withTips(result,tips));
  } catch (error) {
    record({ status: 'error', ms: Math.round(performance.now()-monotonicStart), preparationMs, executionMs, errorType:errorCode(error), ...usageMetrics() });
    if(error instanceof ProtocolError)throw error;
    const tips=calls.tips({tool:params.name,at:started,key:argKey,failed:true},params.arguments);
    return { isError: true, content: [{ type: 'text', text: withFix(String(error),errorCode(error)) }, ...tips] };
  }
}));
});
return mcp;
}
serveStdio(({ era }) => createServer(era));
