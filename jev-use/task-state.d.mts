export type TaskMeta={version:1;taskId:string;owner:string;client:string;createdAt:number;traceId?:string;title?:string;fingerprint:string};
export function taskBase():string;
export function ledgerPath():string;
export function principal():string;
export function validTaskId(id:unknown):id is string;
export function taskMeta(id:string):Promise<TaskMeta>;
export function taskStatus(state?:string,stale?:boolean):string;
export function listTaskViews():Promise<unknown[]>;

export function requestTaskStop(id:string):Promise<void>;

export const HEARTBEAT_STALE_MS:number;
export function liveSession(s:{status:string}):boolean;
export function reconcileSession(dir:string):Promise<unknown>;
export function stopSession(dir:string):Promise<void>;
