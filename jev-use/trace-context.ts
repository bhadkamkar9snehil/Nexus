import {AsyncLocalStorage} from 'node:async_hooks';
import {randomBytes} from 'node:crypto';

// W3C trace context over MCP (SEP-414): a tool call joins the caller's trace from params._meta, else the managed-agent
// environment, else starts one; calls Nexus makes while serving it carry the same trace. Baggage is never forwarded.
export type TraceContext={traceId:string;spanId:string;parentSpanId?:string;meta:{traceparent:string;tracestate?:string}};
const active=new AsyncLocalStorage<TraceContext>();
const id=(value:unknown,length:number)=>typeof value==='string'&&value.length===length&&/^[a-f0-9]+$/.test(value)&&!/^0+$/.test(value)?value:undefined;

function incoming(meta:Record<string,unknown>|undefined){
 const header=meta?.traceparent;
 const m=typeof header==='string'?/^(?!ff)([a-f0-9]{2})-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})(-.*)?$/.exec(header):null;
 if(!m||(m[1]==='00'&&m[5])||!id(m[2],32)||!id(m[3],16))return undefined;
 const state=meta?.tracestate;
 return {traceId:m[2],parentSpanId:m[3],flags:m[4],tracestate:typeof state==='string'&&state.length<=512?state:undefined};
}
export function traceContext(meta:unknown,env:NodeJS.ProcessEnv=process.env):TraceContext{
 const from=incoming(meta as Record<string,unknown>|undefined);
 const envTrace=id(env.NEXUS_TRACE_ID,32);
 const traceId=from?.traceId??envTrace??randomBytes(16).toString('hex');
 const parentSpanId=from?from.parentSpanId:envTrace?id(env.NEXUS_PARENT_SPAN_ID,16):undefined;
 const spanId=randomBytes(8).toString('hex');
 return {traceId,spanId,parentSpanId,meta:{traceparent:`00-${traceId}-${spanId}-${from?.flags??'01'}`,...(from?.tracestate?{tracestate:from.tracestate}:{})}};
}
export const withTrace=<T>(context:TraceContext,task:()=>T):T=>active.run(context,task);
/** `_meta` for a request made while serving a tool call; undefined outside one. */
export const traceMeta=()=>active.getStore()?.meta;
