// What to do about a failed or wasteful call. One source for error messages, tips in results and review_my_calls.
export const ERROR_FIX={
 switched_off:'The owner keeps this switched off. Do not repeat the call or change the setting; use a local tool or tell the user which setting it needs.',
 not_found:'Look it up first: find_files for a file or folder, list_runs or list_sessions for a run.',
 path_not_allowed:'This call is limited to its allowed folders. Use a path inside them or ask the user.',
 access_denied:'Windows refused access. Do not repeat the call; use another path or tell the user which rights are missing.',
 busy:'Another program or call holds it. Wait until that ends, then retry once.',
 already_exists:'Choose a new name, or change the existing file with edit_file or append_file.',
 broken_result:'The edit itself is wrong: correct new_text or old_text. Set allow_broken=true only when the file is meant to be like that.',
 conflict:'The text is not in the file as given, or it changed after it was read. Use the place the error names, or read it again.',
 timeout:'Run long work with run_script, then wait with read_process_output and until_exit=true.',
 unsupported_content:'Use read_document for Office and PDF files, read_image for pictures, transfer_file for other binary files.',
 connection:'Check the other side with pair_computers or network_probe before retrying.',
 unavailable:'The program or service it needs is not running or not installed. Use another tool instead of repeating the call.',
 invalid_input:'Compare the arguments with the tool schema; the same arguments will fail again.',
 too_large:'Send or ask for less: a smaller part, a lower limit, or several smaller calls.',
 not_allowed:'It needs an approval or is protected. Do not repeat the call; ask the user.',
 not_supported:'This computer or version cannot do it. Use another tool, or the computer that can.',
 program_failed:'The program it ran did not work. Check its state or run the step with run_script to see why, before repeating.',
 bad_answer:'The other side answered with something unexpected. Check that it works and is up to date before retrying.',
 TypeError:'This looks like a fault in Nexus. Do not repeat the call; tell the user so it can be reported.',
 RangeError:'This looks like a fault in Nexus. Do not repeat the call; tell the user so it can be reported.',
 ReferenceError:'This looks like a fault in Nexus. Do not repeat the call; tell the user so it can be reported.',
 SyntaxError:'Something that should be data could not be read. Check the input or file it names before retrying.',
 declined:'The user did not approve it. Do not repeat the call; ask what they want instead.',
};
export const PATTERNS={
 polling:{title:'Asked again and again whether a run had finished',fix:'Call read_process_output once with until_exit=true and timeout_ms up to 50000; it returns the moment the run ends.'},
 start_then_read:{title:'Started a command, then fetched its output in a second call',fix:'Use run_script: one call runs it and returns outcome, exit code and output.'},
 write_then_run:{title:'Wrote a file only to run it',fix:'Pass the text to run_script as script; no file is needed.'},
 single_reads:{title:'Read many files one at a time',fix:'Use read_multiple_files with up to 8 paths per call.'},
 repeated_call:{title:'Repeated a call with the same arguments and nothing changed in between',fix:'Reuse the earlier answer.'},
 retried_error:{title:'Repeated a failed call unchanged',fix:'Change the arguments or the tool first; the same call fails the same way.'},
 large_answers:{title:'Answers so large that they crowd the context',fix:'Ask for less: a lower limit, output_lines, or a line range with offset and length.'},
 failed_scripts:{title:'Scripts that ended with an error or timed out',fix:'Read stderr_tail and script line in the answer, fix that line, and give each recurring script a label so list_runs can compare them.'},
 unfinished:{title:'Calls that never reported an end',fix:'The client or Nexus stopped during the call. Use run_long_task for work that must survive that.'},
};
const POLL='read_process_output',READ='read_file';
const STARTERS=new Set(['start_process','run_long_task']);
const WRITERS=new Set(['write_file','append_file']);
// Asking these twice is normal: their answer changes by itself.
const LIVE=/^(?:read_process_output|interact_with_process|restart_status|file_index_status|network_probe|get_more_search_results|visual_.*|judge_.*|get_time|get_call_trace|rank_results|diagnose_failure|suggest_workflow|search_files_by_meaning|browse_website|operate_app|read_browser_tab|read_web_page|message_agents|poll_events|pair_computers|gitlab_webhooks|review_my_calls|list_.*)$/;
// After one of these an identical read may answer differently.
const PURE=/^(?:find_files|search_file_contents|get_file_info|read_multiple_files|read_file|read_document|read_image|map_files)$/;
export const tokens=bytes=>Math.round(bytes/4);

// Each watch below follows one habit. It gets a finished call and adds how many calls of that habit were not needed.
/** Whether this read of a running command brought nothing new: the same question got an answer of the same size. Paging asks for another page. */
function watchNews(){
 const last=new Map();
 return ({session,key,bytes,running})=>{
  const before=last.get(session);last.set(session,{key,bytes});
  return Boolean(running&&key&&before?.key===key&&before.bytes===bytes);
 };
}
function watchPolling(){
 const polls=new Map(),started=new Map(),nothingNew=watchNews();
 return (call,add)=>{
  const {tool,at,session,waited,paged}=call;
  if(!session)return;
  if(STARTERS.has(tool))started.set(session,at);
  if(tool!==POLL)return;
  const stale=nothingNew(call);
  if(waited||paged&&!stale)return;
  const n=(polls.get(session)??0)+1;polls.set(session,n);
  if(n===1&&!paged&&at-(started.get(session)??-Infinity)<60_000)add('start_then_read',1);
  if(n>=3)add('polling',n===3?2:1);
 };
}
function watchWriteThenRun(){
 let written=-Infinity;
 return ({tool,at,failed},add)=>{
  if(WRITERS.has(tool)&&!failed)written=at;
  if(STARTERS.has(tool)&&at-written<120_000)add('write_then_run',1);
  if(STARTERS.has(tool)||tool==='run_script')written=-Infinity;
 };
}
function watchSingleReads(){
 let reads=[];
 return ({tool,at},add)=>{
  if(tool!==READ){if(!PURE.test(tool))reads=[];return}
  reads=[...reads.filter(t=>at-t<60_000),at];
  if(reads.length===4)add('single_reads',3);
  else if(reads.length>4&&reads.length%8!==1)add('single_reads',1); // one call of eight files stays needed
 };
}
function watchRepeats(){
 const answered=new Map(); // key -> the last call with these arguments failed
 const verdict=(before,failed)=>before===undefined||before!==failed?null:failed?'retried_error':'repeated_call';
 return ({tool,key,failed},add)=>{
  if(!key||LIVE.test(tool))return;
  const id=verdict(answered.get(key),failed);
  if(id)add(id,1);
  if(!PURE.test(tool)&&!failed)answered.clear();
  answered.set(key,failed);
  if(answered.size>500)answered.delete(answered.keys().next().value);
 };
}
/**
 * Finds wasteful patterns in one agent's calls, in the order they happened.
 * Feed every finished call; returns the patterns this call completed, as {id, calls: calls that were not needed}.
 */
export function createPatternWatch(){
 const watches=[watchPolling(),watchWriteThenRun(),watchSingleReads(),watchRepeats()];
 return call=>{
  const found=[];
  for(const watch of watches)watch(call,(id,calls)=>found.push({id,calls}));
  return found;
 };
}
const HINTED=/\b(?:[Uu]se|[Ss]et|[Ss]upply|[Cc]all|[Cc]heck|[Rr]efresh|[Ii]nstall|must be)\b/;
/** Error text with the fix for its kind, unless the message already says what to do. */
export const withFix=(message,code)=>ERROR_FIX[code]&&!HINTED.test(message)?`${message}\nFix: ${ERROR_FIX[code]}`:message;
