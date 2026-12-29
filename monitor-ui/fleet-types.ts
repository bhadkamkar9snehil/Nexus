import type {AccountConfig,AccountSummary,RoutingRule} from './fleet-controls';
export const kinds=['chat','research','plan','implement','test','review','other'];
export const roleOptions=['planner','developer','tester','reviewer','docs','operations'];
export type HostPolicy={maxConcurrent:number;maxCpuPercent:number;minFreeRamMiB:number;maxTurnsPerHour:number|null;maxTokensPerHour:number|null};
export type ProfileResources={ramMiB:number;gpuMiB:number;gpuIndex:number;exclusive:string[]};
export type Profile={id:string;resources?:ProfileResources;chatMode?:'off'|'batch'|'resume';roles?:string[];skills?:string[];projects?:string[];aliases?:string[];provider?:string|null;adapterOptIn?:boolean;runtime:string;model:string|null;effort:string|null;workspace:string|null;workspaceMode?:'exclusive'|'worktree';accountBucket?:string|null;executable:string|null;enabled:boolean;allowFull:boolean;capabilities:string[];priority:number;maxPromptChars:number;maxReportedTokensPerHour?:number|null};
export type Config={schema:1;revision:number;defaultAgent:string|null;autoRoute:boolean;profiles:Profile[];resources?:HostPolicy;accounts?:AccountConfig[];routingPolicy?:{rules:RoutingRule[]}};
export type Agent={address:string;id:string;peer:string;runtime:string;model:string|null;enabled:boolean;available:boolean;busy:boolean;adapter:string;recentTurns:number;maxTurnsPerHour:number|null;allowFull?:boolean};
export type Inventory={self:string;checking?:boolean;agents:Agent[];peers:{peer:string;status:string}[];runtimes:{runtime:string;available:boolean;adapter:string;modelCatalog?:{models:{id:string;contextTokens:number|null}[]}|string}[];config:Config;accounts?:AccountSummary[]};
export type Job={id:string;state:string;request?:{goal:string;kind:string;project?:string};context?:{version:string;text:string;chars?:number}};
const usual=['planning','coding','testing','review','docs','research'];
/** Skills and projects already in use, offered as choices. */
export const suggestions=(profiles:Profile[],jobs:Job[])=>({
 skillOptions:[...new Set([...usual,...profiles.flatMap(p=>p.skills??[])])],
 projectOptions:[...new Set([...profiles.flatMap(p=>p.projects??[]),...jobs.flatMap(j=>j.request?.project?[j.request.project]:[])])].sort(),
});
