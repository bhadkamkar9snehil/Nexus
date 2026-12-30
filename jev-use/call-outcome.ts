// Turns a tool result or failure into the words the run log keeps. Messages can hold paths and content, so only a fixed code is logged.
// The first match wins, so the narrower causes come first. agent-advice.mjs says what to do about each.
const CODES:[RegExp,string][]=[
  [/_OUTBOUND|opt-in|disabled|not enabled|turned off|switched off/i,'switched_off'],
  [/the result has a syntax error|stands for code that was left out/i,'broken_result'],
  [/found \d+ times/i,'conflict'],
  [/ENOENT|not found|does not exist|must be an existing/i,'not_found'],
  [/outside allowed roots|Protected (?:file path|search root)/i,'path_not_allowed'],
  [/EACCES|EPERM|access is denied/i,'access_denied'],
  [/EBUSY|in use|session_busy|session busy/i,'busy'],
  [/EEXIST|already (?:exists|used)|File exists|Destination exists|exists already/i,'already_exists'],
  [/changed since|changed during|changed while|was changed|identity changed|(?:destination|directory|image) changed|mismatch|nothing changed|integrity|checksum/i,'conflict'],
  [/ETIMEDOUT|timed? ?out|time limit|exceeded \d+ seconds|no answer within|not finished after|did not (?:answer|start)/i,'timeout'],
  [/Binary file|not valid UTF-8|exceeds \d+ (?:MiB|KiB)/i,'unsupported_content'],
  [/ECONN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|fetch failed|unreachable|connection failed/i,'connection'],
  [/unavailable|not installed|not running|not ready|not connected|is offline|not open\b|not available/i,'unavailable'],
  [/too (?:large|many|long)|exceeds|size limit|registry full|outbox full|capacity|at most|maximum|\bover \d|bounds|more than \d/i,'too_large'],
  [/not approved|needs the user|requires explicit|not permitted|not allowed|blocked|protected|permission|authorization/i,'not_allowed'],
  [/\bonly (?:for|on)\b|on a mac only|this computer runs|needs the installed|newer nexus|update nexus|client of windows|not supported|not possible|cannot do this/i,'not_supported'],
  [/command failed|failed to start|could not (?:start|be)|cannot be read|did not (?:keep|accept|open|stay)|exited|was closed|not confirmed|failed\b/i,'program_failed'],
  [/unexpected|did not return|returned (?:no|a non)|answered HTTP|\bHTTP \d|without an answer|gave no/i,'bad_answer'],
  [/unknown (?:computer|device|peer|app|tool|plugin)|no such|no longer|does not know|no \w+(?: \w+)? (?:with this|has this|yet)|nothing is shared|holds no/i,'not_found'],
  [/invalid|required|must\b|supply|unsupported|unknown|duplicate|needs?\b|\bonly\b|\bexpected\b|cannot|not a |^\S* (?:use|give|type|provide|specify|set|each)\b/i,'invalid_input'],
];
/** Errors of the language itself point at a fault in Nexus and keep their name; every other unnamed failure is `other`. */
const FAULTS=['TypeError','RangeError','ReferenceError','SyntaxError'];
export function errorCode(error:unknown) {
  const {code,message,name,killed}=(error??{}) as {code?:unknown;message?:unknown;name?:unknown;killed?:unknown},text=`${typeof code==='string'?code:''} ${message??error}`;
  if(killed===true)return 'timeout'; // a program that ran past its time limit and was stopped
  return CODES.find(([pattern])=>pattern.test(text))?.[1]??(FAULTS.includes(name as string)?name as string:'other');
}
/** The cause of a failed answer, from the field that says it. */
export const answerCode=(metrics:{error?:unknown;reason?:unknown;message?:unknown;summary?:unknown})=>errorCode(metrics.error??metrics.reason??metrics.message??metrics.summary??'');
/** The same for the answer of another computer, which arrives as a tool result. */
export function resultCode(result:unknown) {
  const text=String((result as {content?:{text?:unknown}[]})?.content?.[0]?.text??'');
  try { return answerCode(JSON.parse(text)); } catch { return errorCode(text); }
}
/** The files a change really touched, for the owner's record. */
export function changedPaths(tool:string,metrics:{status?:unknown;files?:unknown}) {
  if(!['change_files','replace_in_files'].includes(tool)||!['done','partial'].includes(metrics.status as string)||!Array.isArray(metrics.files))return undefined;
  return metrics.files.map(file=>file?.path).filter(path=>typeof path==='string').slice(0,50) as string[];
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
