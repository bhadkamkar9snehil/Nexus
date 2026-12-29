type Pattern='polling'|'start_then_read'|'write_then_run'|'single_reads'|'repeated_call'|'retried_error'|'large_answers'|'failed_scripts'|'unfinished';
export const PATTERNS:Record<Pattern,{title:string;fix:string}>;
export const ERROR_FIX:Record<string,string>;
export function createPatternWatch():(call:{tool:string;at:number;key?:string;failed:boolean;session?:string;waited?:boolean;paged?:boolean;running?:boolean;bytes?:number})=>{id:Pattern;calls:number}[];
export function withFix(message:string,code:string):string;
