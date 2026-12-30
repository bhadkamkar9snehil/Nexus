import { startProcess, readProcessOutput, interactWithProcess, listSessions, forceTerminate, listProcesses, killProcess, waitForEnd, WAIT_CAP } from '../terminal-sessions.js';
import { restartApplication, restartStatus } from '../restart-application.js';
import { runScript, runs } from '../script-runs.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

export function registerTerminalTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('start_process', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await startProcess({ command: args.command as string, shell: args.shell as string | undefined, cwd: args.cwd as string | undefined, timeout_ms: args.timeout_ms as number | undefined, until_exit: args.until_exit === true }));
    return output;
  });
  registry.bind('run_script', async ({ args, traceId, client, wait }) => JSON.stringify(await runScript(args, { client: client ?? 'Unknown', traceId }, wait)));
  registry.bind('list_runs', async ({ args }) => JSON.stringify(await runs(args)));
  registry.bind('run_long_task',async ({args,required,traceId,client,wait})=>{
   const key=required('idempotency_key',128);
   if(!/^[A-Za-z0-9_.:-]{16,128}$/.test(key))throw new Error('Invalid idempotency_key');
   const started=await startProcess({command:required('command',16384),shell:args.shell,cwd:args.cwd,timeout_ms:0,task:{key,client:client??'Unknown',traceId}});
   if(args.until_exit!==true)return JSON.stringify(started);
   await waitForEnd(started.session_id,wait?.ms??WAIT_CAP,wait);
   return JSON.stringify(await readProcessOutput({session_id:started.session_id,offset:-40,timeout_ms:0}));
  });
  registry.bind('read_process_output', async ({ args, wait }) => {
    let output: string;
    output = JSON.stringify(await readProcessOutput({ session_id: args.session_id as string | undefined, pid: args.pid as number | undefined, offset: args.offset as number | undefined, length: args.length as number | undefined, timeout_ms: args.timeout_ms as number | undefined, char_offset: args.char_offset as number | undefined, until_exit: args.until_exit === true }, wait));
    return output;
  });
  registry.bind('interact_with_process', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await interactWithProcess({ session_id: args.session_id as string | undefined, pid: args.pid as number | undefined, input: args.input as string, append_newline: args.append_newline as boolean | undefined, timeout_ms: args.timeout_ms as number | undefined }));
    return output;
  });
  registry.bind('list_sessions', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await listSessions());
    return output;
  });
  registry.bind('force_terminate', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await forceTerminate({ session_id: args.session_id as string | undefined, pid: args.pid as number | undefined }));
    return output;
  });
  registry.bind('list_processes', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await listProcesses({ pid: args.pid as number | undefined, name: args.name as string | undefined, limit: args.limit as number | undefined }));
    return output;
  });
  registry.bind('kill_process', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await killProcess({ pid: args.pid as number, expected_name: required('expected_name'), expected_start_time: required('expected_start_time'), confirm: args.confirm as boolean }));
    return output;
  });
  registry.bind('restart_application', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await restartApplication({ pid: args.pid as number, expected_name: required('expected_name'), expected_start_time: required('expected_start_time'), confirm: args.confirm as boolean, quit_via_ctrl_q: args.quit_via_ctrl_q as boolean | undefined }));
    return output;
  });
  registry.bind('restart_status', async ({ name, args, required, limit, goal, addUsage, root, browserTask, desktopTask }) => {
    let output: string;
    output = JSON.stringify(await restartStatus(required('id')));
    return output;
  });
}
