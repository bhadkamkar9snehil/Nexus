// Turns a tool result or failure into the words the run log keeps. Messages can hold paths and content, so only a fixed code is logged.
const CODES:[RegExp,string][]=[
  [/_OUTBOUND|opt-in|disabled|not enabled|turned off/i,'switched_off'],
  [/ENOENT|not found|does not exist|must be an existing/i,'not_found'],
  [/outside allowed roots|Protected (?:file path|search root)/i,'path_not_allowed'],
  [/EACCES|EPERM|access is denied/i,'access_denied'],
  [/EBUSY|in use|session_busy/i,'busy'],
  [/EEXIST|already (?:exists|used)|File exists|Destination exists/i,'already_exists'],
  [/changed since|changed during|changed while|mismatch|nothing changed/i,'conflict'],
  [/timed? ?out|exceeded \d+ seconds|did not (?:answer|start)/i,'timeout'],
  [/Binary file|not valid UTF-8|exceeds \d+ (?:MiB|KiB)/i,'unsupported_content'],
  [/ECONN|ENOTFOUND|fetch failed|unreachable|connection failed/i,'connection'],
  [/unavailable|not installed|not running/i,'unavailable'],
  [/invalid|required|must (?:be|contain|have)|supply|unsupported/i,'invalid_input'],
];
export function errorCode(error:unknown) {
  const {code,message}=(error??{}) as {code?:unknown;message?:unknown},text=`${typeof code==='string'?code:''} ${message??error}`;
  return CODES.find(([pattern])=>pattern.test(text))?.[1]??(error instanceof Error?error.name:'UnknownError');
}
type Metrics={status?:unknown;error?:unknown;outcome?:unknown};
export function callStatus(tool:string,{status,error}:Metrics) {
  if(status==='done'||status==='verified'||tool==='file_index_status'&&status==='idle')return 'passed';
  // Several tools answer without a status field; those answers were once logged as errors.
  if(status===undefined)return error?'error':'passed';
  return status==='error'?'error':'blocked';
}
const RESULTS=['running','succeeded','failed','timed_out','stopped','lost'];
export const runOutcome=(metrics:Metrics)=>metrics.status==='preview'?'preview':RESULTS.includes(metrics.outcome as string)?metrics.outcome as string:undefined;
