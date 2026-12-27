export type HistoryRow={id:string;source:string;tool:string;status:string;started:number;taskId:string|null;fleetJobId:string|null;traceId:string|null;[key:string]:unknown};
export type HistoryResult={status:'done';scope:string;rows:HistoryRow[];nextCursor:string|null;hasMore:boolean;truncated:boolean;coverage:Record<string,unknown>;inspector:{view:string;route:string;note:string}};
export function readRunSnapshot(root:string,cursor?:unknown):Promise<{rows:unknown[];gap?:boolean;missing?:boolean;key?:string}>;
export function queryRunHistory(root:string,args:Record<string,unknown>,options:{tools:string[];scope?:{jobId:string|null;agentId:string}|null}):Promise<HistoryResult>;
export function recentRuns(root:string,since:number,maxWindows?:number):Promise<{rows:any[];complete:boolean}>;
export function appendRun(root:string,row:object):boolean;
