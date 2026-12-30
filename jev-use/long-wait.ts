// One wait that lasts until a command ends, also for a command on another computer, with progress so the client knows the call is alive.
import {WAIT_CAP,type LongWait} from './terminal-sessions.js';

/** How long one call waits for a client that lets a call run long. Claude Code moves such a call to the background after two minutes. */
export const LONG_MS=25*60_000;
const PROGRESS_MS=10_000;
type Args=Record<string,unknown>;
type Context={mcpReq:{signal?:AbortSignal;notify:(notification:any)=>Promise<void>}};

/** The clients known to wait for a long call. Others, such as Codex, stop a call at 60 s. */
const waitsLong=(client:string)=>/claude[-_ ]?code/i.test(client);
// Which calls wait for the end of a command without saying for how long.
const UNTIL_END:Record<string,(args:Args,tasks:boolean)=>boolean>={
  // A client with MCP Tasks gets a task handle instead and follows that.
  run_script:(args,tasks)=>args.wait_ms===undefined&&!tasks,
  run_long_task:args=>args.until_exit===true,
  read_process_output:args=>args.until_exit===true&&args.timeout_ms===undefined,
};

/** The wait of this call, or undefined when it keeps its ordinary limit. */
export function longWait(tool:string,args:Args,caller:{client:string;tasks:boolean;token?:unknown},context:Context):LongWait|undefined {
  if(!UNTIL_END[tool]?.(args,caller.tasks))return undefined;
  const long=waitsLong(caller.client);
  // run_long_task has no ordinary wait of its own: a client with a short limit gets the longest one it allows.
  if(!long&&tool!=='run_long_task')return undefined;
  let told=0;
  return {ms:long?LONG_MS:WAIT_CAP,signal:context.mcpReq.signal,tick(elapsed){
    if(caller.token===undefined||elapsed-told<PROGRESS_MS)return;
    told=elapsed;
    const seconds=Math.round(elapsed/1000);
    void context.mcpReq.notify({method:'notifications/progress',params:{progressToken:caller.token,progress:seconds,message:`Still running after ${seconds} s`}}).catch(()=>{});
  }};
}

type Answer={isError?:boolean;content?:{type:string;text?:string}[]};
const parsed=(answer:Answer)=>{try{return JSON.parse(answer.content?.[0]?.text??'') as {session_id?:string;state?:string;outcome?:string};}catch{return {};}};
const stillRuns=(answer:Answer)=>{const {state,outcome}=parsed(answer);return !answer.isError&&(outcome==='running'||state==='running'||state==='starting');};

/** What to ask first: the other computer may run a Nexus that does not know a long wait, so it gets calls it already knows. */
export function firstRemoteArgs(tool:string,args:Args,long:LongWait|undefined):Args {
  if(tool==='run_long_task'){const {until_exit,...rest}=args;return rest;}
  return long&&tool==='read_process_output'?{...args,timeout_ms:WAIT_CAP}:args;
}
/** Waits for a command on another computer by asking again and again, then reads its end the way the first call would. */
export async function followRemote(tool:string,args:Args,answer:Answer,long:LongWait,call:(tool:string,args:Args)=>Promise<Answer>):Promise<Answer> {
  const session_id=parsed(answer).session_id;
  if(!stillRuns(answer)||!session_id)return answer;
  const started=Date.now(),left=()=>long.ms-(Date.now()-started);
  let last=answer;
  while(stillRuns(last)&&left()>0&&!long.signal?.aborted){
    long.tick(Date.now()-started);
    last=await call('read_process_output',{session_id,until_exit:true,timeout_ms:Math.min(WAIT_CAP,left()),offset:-1,length:1});
  }
  if(last.isError)return last;
  if(tool==='run_script')return call('list_runs',{action:'get',session_id,...(args.output_lines===undefined?{}:{output_lines:args.output_lines})});
  const page=tool==='read_process_output'?{offset:args.offset??0,...(args.length===undefined?{}:{length:args.length})}:{offset:-40};
  return call('read_process_output',{session_id,timeout_ms:0,...page});
}
