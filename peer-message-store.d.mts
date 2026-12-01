export type DeliveryState='queued'|'sending'|'delivered'|'failed'|'expired'|'cancelled'|'uncertain'|'stored'|'legacy-http';
export type Delivery={id:string;messageId:string;requestKey?:string;peer?:string;state:DeliveryState;delivered:boolean;confirmation?:string;consumptionState?:string;consumptionEvidence?:string;attempts?:number;createdAt?:number;lastAttemptAt?:number;nextAttemptAt?:number;expiresAt?:number;lastError?:string;acknowledgedAt?:number};
export function outboundStatus(root:string,id:string):Delivery|null;
export function outboxStatus(root:string,options?:{peer?:string;limit?:number;beforeSeq?:number}):{queues:{peer:string;depth:number;oldestAt:number;nextAttemptAt:number;bytes:number}[];messages:Delivery[];nextBefore:number|null};
export function cancelOutbound(root:string,id:string,options?:{now?:number}):Delivery;
export function retryOutbound(root:string,id:string,options?:{now?:number}):Delivery;

export type ConsumerIdentity={agent:string;replay_safe:number};
export type ConsumptionRow={recordId:string;messageId:string;taskId:string|null;agent:string;peer:string;state:string;sequence:number;generation:number;updatedAt:number;evidence:string|null;attempts:number;leaseUntil:number|null};
export function consumerIdentity(root:string,token:string|undefined):ConsumerIdentity;
export function claimMessage(root:string,opts:{agent:string;owner:string;token?:string;managed?:boolean;now?:number}):{claim?:ConsumptionRow;message?:unknown;gap?:ConsumptionRow}|null;
export function advanceClaim(root:string,opts:{agent:string;owner:string;token?:string;recordId:string;generation:number;action:string;evidence?:string;managed?:boolean;now?:number}):ConsumptionRow;
export function consumptionView(root:string,opts?:{agent?:string;recordId?:string;limit?:number;before?:number}):{rows:ConsumptionRow[];history?:unknown[];cursors:unknown[];legacyHistoryBefore:number;nextBefore:number|null};
export function noticeRows(root:string,agent:string,now?:number):{recordId:string;peer:string;kind:string;messageId:string;subject:string}[];
export function markNotified(root:string,agent:string,ids:string[],now?:number):void;
export function remoteHistory(root:string,id:string):unknown[];
