import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { McpServer, ProtocolError } from '@modelcontextprotocol/server';
import {createFiles,FILES,filesCapability} from './files-extension.js';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { skillFiles } from './skill-files.js';
import { attachEvents } from './events-extension.js';
import {attachTasks,supportsTasks,taskHandle} from './tasks-extension.js';
import { attachClaudeChannel, eventInstructions } from './channel.js';
import { traceContext, traceMeta, withTrace } from './trace-context.js';
import { appendRun } from '../run-history.mjs';
import { currentVersion } from '../version.mjs';
import { createPatternWatch, PATTERNS, withFix } from '../agent-advice.mjs';
import { jevClient, requireJevKey, withToolKey } from './key-routing.js';
import { chooseBoundedWithTypeSafe } from './typescript/jev_adapter.js';
import { parseWindowState } from './typescript/native.js';
import { Driver } from './typescript/run.js';
import { NativeAccessibilitySource } from './typescript/sources.js';
import { selectWindow } from './window-selection.js';
import { restoreWindow } from './restore-window.js';
import { callStatus, errorCode, runOutcome } from './call-outcome.js';
import { createCoreRegistry } from './tool-handlers/index.js';

const root = join(import.meta.dirname, '..');
const bundledDriver = join(root, 'runtime', 'cua-driver.exe');
const driverExe = existsSync(bundledDriver) ? bundledDriver : join(process.env.LOCALAPPDATA!, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe');
const driverArgs = ['mcp', '--socket', '\\\\.\\pipe\\cua-driver'];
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

async function browserTask(args: object, choice: 'chrome' | 'edge', addUsage: (usage: unknown) => void) {
  const key=requireJevKey();
  const profile = join(root, choice === 'edge' ? 'EdgeProfile' : 'ChromeProfile');
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter((path): path is string => Boolean(path))
    .map(path => join(path, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find(existsSync);
  const cdpUrl = await warmBrowserEndpoint(profile);
  if (choice === 'edge' && !edge && !cdpUrl) throw new Error('Microsoft Edge executable was not found');
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', new URL('./browser-usage.mjs', import.meta.url).href, browser], {
      windowsHide: true,
      cwd: root,
      env: { ...process.env, TYPESAFE_API_KEY: key, JEV_PROVIDER:'typesafe', JEV_PROFILE: profile, JEV_CDP_URL: cdpUrl, CHROME_PATH: choice === 'edge' ? edge : undefined },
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

async function desktopTask(goal: string, app: string, expect: string, text: string | undefined, limit: number, addUsage: (usage: unknown) => void, windowId?: number, launchAumid?: string) {
  requireJevKey();
  const client = new Client({ name: 'shared-jev', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: driverExe, args: driverArgs, stderr: 'ignore' });
  const trace: string[] = [];
  let calls = 0;
  const started = performance.now();
  const result = (status: string) => JSON.stringify({ status, calls, elapsed_ms: Math.round(performance.now() - started), trace });
  try {
    await client.connect(transport);
    const driver = new Driver(client, 'shared-jev-' + randomUUID());
    const launched = launchAumid ? await driver.call('launch_app', { aumid: launchAumid }) : undefined;
    const windows = launched
      ? (launched.windows ?? []).map((w: any) => ({ ...w, pid: w.pid ?? launched.pid }))
      : (await driver.call('list_windows', {})).windows ?? [];
    let selected = selectWindow(windows, app, windowId);
    if (selected.minimized) {
      // The exact target is minimized: restore it without taking focus and wait until the window manager reports it on screen.
      await restoreWindow(selected.minimized.window_id!);
      trace.push('Restored the minimized window without activating it');
      for (let attempt = 0; attempt < 10 && !selected.window; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 200));
        selected = selectWindow((await driver.call('list_windows', {})).windows ?? [], app, windowId);
      }
    }
    if (!selected.window) return result(selected.error ?? 'The minimized window did not restore');
    const { pid, window_id } = selected.window as any;
    const jev = jevClient({ timeout: 30_000, retry: { maxRetries: 1 }, logLevel: 'off' });
    const deadline = performance.now() + 45_000;
    const words = new Set(goal.toLowerCase().match(/[a-z0-9]+/g));
    for (let step = 0; step <= limit; step++) {
      const state = await driver.call('get_window_state', { pid, window_id, full_output: true, include_accessibility_tree: true, include_screenshot: false });
      const observation = parseWindowState(state, pid, window_id);
      if (observation.elements.some((item: any) => [item.name, item.label, item.value].includes(expect))) return result('verified');
      if (step === limit) return result('step limit');
      if (performance.now() > deadline) return result('time limit');
      const source = NativeAccessibilitySource.fromObservation(observation, 'windows');
      const matchesGoal = (label: string) => label.toLowerCase().split(/\W+/).some(word => words.has(word));
      const candidates = source.controls.filter(c => c.risk.size === 0)
        .filter(c => c.roleClass !== 'text_input' || text !== undefined)
        .sort((a, b) => Number(matchesGoal(b.label)) - Number(matchesGoal(a.label)))
        .slice(0, 24).map((c, i) => c.roleClass === 'text_input'
          ? source.typeText(source.control(c), text!, 'a' + i, 'Enter supplied text in ' + c.label)
          : source.click(source.control(c), 'a' + i, 'Click ' + c.label));
      if (!candidates.length) return result('No eligible accessibility actions');
      const criteria = Object.fromEntries(candidates.map(c => [c.id, c.description]));
      criteria.abstain = 'No offered action advances the goal';
      calls++;
      const { selectedId, usage } = await chooseBoundedWithTypeSafe(jev, goal, { prior_actions: trace }, criteria);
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

// Skills over MCP (io.modelcontextprotocol/skills, SEP-2640): every folder under skills/ is served as an Agent Skill —
// skills/list, skills/get, resources/read of skill:// files with per-file SHA-256 digests, and resources/directory/read.
// One catalog serves every connection. A missing or invalid skills folder is reported and the tools still serve.
const skills = await SkillsExtension.load(skillFiles(join(root, 'skills')), { cacheHint: { ttlMs: 300_000, cacheScope: 'public' } })
  .catch((error: unknown) => { console.error('WARNING: Skills over MCP is unavailable: ' + String(error)); return undefined; });
const SKILL_INSTRUCTIONS = 'Nexus ships its operating guide as a skill. Start with skill://shared-harness/SKILL.md (confirm with skills/get, read with resources/read); it routes each task to the right tool.';

/** Adds tips to an ordinary answer; a task handle or another protocol result stays as it is. */
const withTips = <T extends { content?: unknown[] }>(result: T, tips: unknown[]): T => tips.length && Array.isArray(result.content) ? { ...result, content: [...result.content, ...tips] } : result;
async function formatToolResult(name:string,output:string,metrics:any,id:string,envelope:unknown,meta:unknown){
    if(name==='nexus_start_task'&&metrics.task_id&&supportsTasks(envelope,meta))return await taskHandle(metrics.task_id) as any;
    if(name==='nexus_read_image'&&typeof metrics.blob==='string'){
      const {blob,...summary}=metrics;
      return {content:[{type:'text' as const,text:JSON.stringify(summary)},{type:'image' as const,mimeType:'image/jpeg',data:blob}]};
    }
    if(name==='nexus_transfer_file'&&metrics.action==='download'&&typeof metrics.blob==='string'){
      const {blob,...summary}=metrics;
      return {content:[{type:'text' as const,text:JSON.stringify(summary)},{type:'resource' as const,resource:{uri:'nexus-file://transfer/'+id+'/'+encodeURIComponent(metrics.name),mimeType:'application/octet-stream',blob}}]};
    }
    return { content: [{ type: 'text', text: output }] };
}

const { version } = await currentVersion(root, { readText: async path => readFileSync(path, 'utf8') });

// Claude Code hides MCP tools behind a search by default. These few stay visible, because an agent that never sees them never uses them.
const ALWAYS_VISIBLE = new Set(['nexus_run_script', 'read_process_output', 'find_files', 'nexus_read_document', 'nexus_review']);
const NEXUS_INSTRUCTIONS = 'Nexus: tools for this Windows computer and the owner\'s other computers. Use them for: finding any file on the PC at once (find_files), searching inside files (search_local), running and waiting for scripts in one call (nexus_run_script), ' +
  'Office and PDF files (nexus_read_document), text in screenshots (visual_ocr), browser pages (browser_read_page, web_scrape, jev_browse), Windows apps (jev_desktop), work on or messages to other computers and agents (nexus_peers, nexus_mail, nexus_fleet), long tasks that survive this session (nexus_start_task). ' +
  'If a tool is not listed, search for it by these names. After a long piece of work call nexus_review: it shows which of your calls failed or were avoidable, and the fix. ';

/** Remembers this connection's calls: a keyed fingerprint tells repeated calls apart without logging arguments, and each kind of tip is given once. */
function callWatch() {
  const salt = randomBytes(16), id = randomBytes(6).toString('hex'), watch = createPatternWatch(), told = new Set<string>();
  return {
    id,
    key: (tool: string, args: unknown) => createHmac('sha256', salt).update(tool + JSON.stringify(args ?? {})).digest('hex').slice(0, 12),
    /** The tip this finished call earns, as extra answer text: none or one. An offset reads the next page of output, so it is not polling. */
    tips(call: { tool: string; at: number; key: string; failed: boolean; session?: string }, args: Record<string, unknown> = {}) {
      const pattern = watch({ ...call, waited: args.until_exit === true || args.offset !== undefined }).find(found => !told.has(found.id))?.id;
      if (!pattern) return [];
      told.add(pattern);
      return [{ type: 'text' as const, text: `Nexus tip: ${PATTERNS[pattern].title.toLowerCase()}. ${PATTERNS[pattern].fix}` }];
    },
  };
}

function createServer(era: 'legacy' | 'modern') {
const calls = callWatch();
const registry = createCoreRegistry();
const mcp = new McpServer({ name: 'shared-jev', version }, { capabilities: { tools: {} }, extensions: skills ? [skills] : [], instructions: NEXUS_INSTRUCTIONS + (skills ? SKILL_INSTRUCTIONS + ' ' : '') + eventInstructions(era) });
const server = mcp.server;
const files=createFiles();
server.registerCapabilities({extensions:{[FILES]:files.capabilities}});
const fields=(obj:unknown,allowed:readonly string[])=>{if(!obj||typeof obj!=='object')return [];return allowed.filter(k=>Object.hasOwn(obj,k)).slice(0,24).map(k=>{const v=(obj as Record<string,unknown>)[k];return {name:k,type:v===null?'null':Array.isArray(v)?'array':typeof v,...(typeof v==='string'?{bytes:Buffer.byteLength(v)}:Array.isArray(v)?{count:v.length}:{})};});};
attachEvents(server, root);
attachTasks(server);
// Claude Code delivers channel messages only on the 2025-era handshake; 2026-07-28 connections use the Events extension.
if (era === 'legacy') attachClaudeChannel(server, root);
server.setRequestHandler('tools/list', async (request,ctx) => {
 const extension=filesCapability(ctx.mcpReq.envelope,request.params?._meta);
 return {tools:registry.list().filter(t=>t.name!=='nexus_upload_file'||extension).map(t=>ALWAYS_VISIBLE.has(t.name)?{...t,_meta:{'anthropic/alwaysLoad':true}}:t)};
});
server.setRequestHandler('tools/call', async ({ params },ctx) => {
 setFlagsFromString('--semi-space-growth-factor=2'); // start.mjs holds it at 1 while loading
 const trace=traceContext(params._meta);
 return withTrace(trace,()=>withToolKey(params.name, async () => {
  const {traceId,parentSpanId,spanId}=trace;
  const toolUse=(params._meta as Record<string,unknown>|undefined)?.['claudecode/toolUseId'];
  const toolCallId=typeof toolUse==='string'&&/^[\w-]{1,128}$/.test(toolUse)?toolUse:undefined;
  const id = randomUUID();
  const argKey=calls.key(params.name,params.arguments);
  const started = Date.now();
  const monotonicStart=performance.now();
  const envelope=ctx.mcpReq.envelope as Record<string,any>|undefined;
  const client=envelope?.clientInfo??envelope?.['io.modelcontextprotocol/clientInfo']??server.getClientVersion();
  const identity=String(client?.name??'Unknown').slice(0,100);
  const clientVersion=String(client?.version??'').slice(0,60);
  const requestBytes=Buffer.byteLength(JSON.stringify(params.arguments??{}));
  const requestFields=fields(params.arguments,Object.keys(registry.list().find(t=>t.name===params.name)?.inputSchema.properties??{}));
  const usageSamples:{atMs:number;inputTokens:number;outputTokens:number}[]=[];
  let executionMs:number|undefined;
  let preparationMs:number|undefined;
  const monitored = registry.has(params.name) && !(['search_status','list_sessions'].includes(params.name) && process.env.HARNESS_MONITOR_OBSERVATION === '1');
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
  // Preserve explicit managed-agent correlation without logging prompt or project contents.
  const scopedId=(value:string|undefined)=>value&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(value)?value:undefined;
  const assignment={fleetJobId:scopedId(process.env.NEXUS_FLEET_JOB_ID),agentId:scopedId(process.env.NEXUS_FLEET_AGENT),workflowId:scopedId(process.env.NEXUS_WORKFLOW_ID),workflowStepId:scopedId(process.env.NEXUS_WORKFLOW_STEP_ID)};
  const record = (details: object) => {
    if (!monitored) return;
    appendRun(root, { id, tool: params.name, at: Date.now(), source:'mcp',...assignment,spanId,client:identity, clientVersion,era,requestId:String(ctx.mcpReq.id).slice(0,64),toolCallId,traceId,parentSpanId,conn:calls.id,argKey,requestBytes, requestFields, ...details });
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
    const goal = ['jev_browse','jev_desktop'].includes(params.name) ? required('goal') : '';
    preparationMs=Math.round(performance.now()-monotonicStart);
    const executionStart=performance.now();
    const output = fileResult?.content[0]?.text ?? await registry.execute(params.name, { name: params.name, args, required, limit, goal, addUsage, root, browserTask, desktopTask,traceId,spanId,client:identity,connection:calls.id });
    executionMs=Math.round(performance.now()-executionStart);
    let metrics;
    try { metrics = JSON.parse(output); } catch { metrics = {}; }
    const status = callStatus(params.name, metrics);
    const decisions = metrics.decisions ?? metrics.calls;
    // Only bounded non-content visual telemetry. No image, prompt, label, path or criteria values.
    const visual = params.name.startsWith('visual_') ? { model: metrics.model==='jev-1.14.0'?metrics.model:undefined, cacheHit: typeof metrics.cache_hit==='boolean'?metrics.cache_hit:undefined, verdict: ['satisfied','not_satisfied','uncertain','found','absent','rated'].includes(metrics.verdict)?metrics.verdict:undefined, assetHashes:Array.isArray(metrics.asset_hashes)?metrics.asset_hashes.filter((v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)).slice(0,4):undefined, contractHash:typeof metrics.contract_hash==='string'&&/^[a-f0-9]{64}$/.test(metrics.contract_hash)?metrics.contract_hash:undefined, deduplicated:typeof metrics.deduplicated==='boolean'?metrics.deduplicated:undefined, observations:Number.isSafeInteger(metrics.observations)?metrics.observations:undefined } : undefined;
    record({ status, outcome: runOutcome(metrics), errorType: status === 'error' ? errorCode(metrics.error) : undefined, ms: Math.round(performance.now()-monotonicStart), preparationMs, executionMs, responseBytes:Buffer.byteLength(output), responseFields:fields(metrics,['status','steps','decisions','calls','backend','session','bytes','sha256','action','truncated','content','blob','exit_code','pid','error','message','trace']), transferBytes:['nexus_transfer_file','nexus_upload_file'].includes(params.name)?metrics.bytes:undefined, transferDirection:['nexus_transfer_file','nexus_upload_file'].includes(params.name)?metrics.action:undefined, decisions: decisions ?? null, steps: metrics.steps ?? metrics.trace?.length ?? null, backend: metrics.backend ?? null, session: metrics.session_id ?? metrics.session ?? null, taskId:metrics.task_id??undefined, visual, ...usageMetrics(decisions) });
    const tips=calls.tips({tool:params.name,at:started,key:argKey,failed:status==='error',session:metrics.session_id},params.arguments);
    if(fileResult)return fileResult as any;
    const result=await formatToolResult(params.name,output,metrics,id,envelope,params._meta);
    return withTips(result,tips);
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
