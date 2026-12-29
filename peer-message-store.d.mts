export type DeliveryState='queued'|'sending'|'delivered'|'failed'|'expired'|'cancelled'|'uncertain'|'stored'|'legacy-http';
export type Delivery={id:string;messageId:string;requestKey?:string;peer?:string;state:DeliveryState;delivered:boolean;confirmation?:string;attempts?:number;createdAt?:number;lastAttemptAt?:number;nextAttemptAt?:number;expiresAt?:number;lastError?:string;acknowledgedAt?:number};
export function outboundStatus(root:string,id:string):Delivery|null;
export function outboxStatus(root:string,options?:{peer?:string;limit?:number;beforeSeq?:number}):{queues:{peer:string;depth:number;oldestAt:number;nextAttemptAt:number;bytes:number}[];messages:Delivery[];nextBefore:number|null};
export function cancelOutbound(root:string,id:string,options?:{now?:number}):Delivery;
export function retryOutbound(root:string,id:string,options?:{now?:number}):Delivery;

export type AgentMessage={id:string;messageId:string;peer:string;at:number;kind:string;subject?:string;body:string;thread?:string;fromAgent?:string;toAgent:string|null;inReplyTo?:string;readBy?:string;readAt?:number};
export function agentMail(root:string,options?:{all?:boolean;sinceAt?:number;limit?:number}):AgentMessage[];
export function takeMail(root:string,ids:string[],agent:string,now?:number):string[];
export function findMessage(root:string,id:string):AgentMessage&{box:'in'|'out'}|null;
export function answersTo(root:string,messageId:string):AgentMessage[];
