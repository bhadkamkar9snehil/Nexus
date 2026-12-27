export function reviewRuns(root:string,options?:{hours?:number;limit?:number;scope?:string;client?:string;connection?:string;allowed?:(row:any)=>boolean;now?:number;windows?:number}):Promise<Record<string,unknown>>;
export function review(rows:any[],options?:{now?:number;hours?:number;limit?:number}):any;
export function sessionLessons(result:any):string;
