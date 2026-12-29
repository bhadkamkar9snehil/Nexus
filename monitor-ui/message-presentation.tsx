import {useState} from 'react';
import {describe,type Msg,type GitEvent} from './mail';
import {words} from './data';

const failureStates=new Set(['failed','error','expired','rejected']);
const attentionStates=new Set(['blocked','uncertain','gap','unconfirmed','pending','manual']);
const pendingStates=new Set(['queued','sending','failed','uncertain','expired','pending']);
const explicitSignal=/^\s*(?:>\s*)?(?:\[!(?:IMPORTANT|WARNING|CAUTION)\]|#{1,6}\s+(?:Important|Warning|Blockers?|Action required)\b|\*\*(?:Important|Warning|Blockers?|Action required)\s*:)/im;
export type Presented=ReturnType<typeof presentMessage>;
export function presentMessage(m:Msg){
 const description=describe(m);
 const states=[m.deliveryState,description.event?.status];
 const danger=states.some(s=>s&&failureStates.has(s));
 const warning=states.some(s=>s&&attentionStates.has(s));
 const important=!!(danger||warning||m.lastError||description.event?.kind==='release'||explicitSignal.test(description.event?'':m.body));
 const deliveryIssue=pendingStates.has(m.deliveryState??'')||!!m.lastError;
 return {...description,important,deliveryIssue,tone:danger?'danger':warning||m.lastError?'warning':description.event?.status==='success'?'success':'neutral'};
}
export type MessageScope='all'|'important'|'saved'|'events'|'pending';
export function matchesMessage(m:Msg,d:Presented,{scope,agent,query,saved}:{scope:MessageScope;agent:string;query:string;saved:Set<string>}){
 if(agent&&m.fromAgent!==agent&&m.toAgent!==agent)return false;
 const matches={all:true,important:d.important||saved.has(m.id),saved:saved.has(m.id),events:!!d.event,pending:d.deliveryIssue};
 if(!matches[scope])return false;
 return !query||[d.title,d.detail,m.body,m.fromAgent,m.toAgent,m.messageId,m.lastError].join(' ').toLowerCase().includes(query);
}
export const stateLabel=(s:string)=>s.replaceAll('_',' ');
export function deliveryLabel(m:Msg){
 if(m.deliveryState==='stored'||m.deliveryState==='delivered'&&m.confirmation==='stored')return 'Stored';
 if(m.deliveryState==='legacy-http'||m.deliveryState==='delivered'&&m.confirmation==='legacy-http')return 'HTTP accepted';
 if(m.deliveryState==='pending')return 'Delivery unconfirmed';
 if(m.deliveryState==='kept')return 'Kept by the relay';
 return stateLabel(m.deliveryState??'');
}
export function MessageActions({m,saved,toggle}:{m:Msg;saved:boolean;toggle:()=>void}){
 const [copy,Copy]=useState('');
 return <span className="chat-actions"><button type="button" aria-pressed={saved} onClick={toggle} title={saved?'Remove local bookmark':'Bookmark on this device'}>{saved?'Saved':'Save'}</button><button type="button" onClick={()=>{void navigator.clipboard.writeText(m.body).then(()=>Copy('Copied')).catch(()=>Copy('Copy failed'));}}>{copy||'Copy'}</button>{m.trace&&<a href={'#/calls/calls/'+encodeURIComponent(m.trace)}>Calls</a>}</span>;
}
const text=(v:unknown)=>typeof v==='string'?v:'';
/** The title without what the state, the commit and the job list beside it already say. */
export function eventTitle(e:GitEvent,title:string){
 const branch=/^Pipeline #\d+ \S+ on (.+?)(?: @\w+)?(?:;|$)/.exec(title);
 if(e.kind==='pipeline'&&branch)return 'Pipeline #'+e.pipelineId+' on '+branch[1];
 if(e.kind==='merge_request')return title.replace(/^(MR !\d+) \w+:/,'$1:');
 return e.kind==='release'?title.replace(/ create$/,' released'):title;
}
const subject=(e:GitEvent|null)=>e?.pipelineId?e.project+'#'+e.pipelineId:e?.mrIid?e.project+'!'+e.mrIid:'';
/** A pipeline or merge request is one line in the conversation: its newest state. */
export function latestEvents(messages:Msg[],presented:Map<string,Presented>){
 const last=new Map(messages.map(m=>[subject(presented.get(m.id)!.event),m.id]));
 return messages.filter(m=>{const key=subject(presented.get(m.id)!.event);return !key||last.get(key)===m.id;});
}
function EventJobs({jobs}:{jobs:NonNullable<GitEvent['jobs']>}){
 const failed=jobs.filter(j=>j.status==='failed'),passed=jobs.filter(j=>j.status==='success').length;
 return <>{failed.length>0&&<div className="chat-failed-jobs">Failed jobs: {failed.map(j=>j.name).join(', ')}</div>}
  {jobs.length>1&&<details className="chat-event-jobs"><summary>{passed} of {jobs.length} jobs passed</summary><div className="chat-job-list">{jobs.map((j,i)=><div key={i}><span>{j.name}</span><span className={j.status==='failed'?'chat-tone danger':''}>{words(j.status)}</span></div>)}</div></details>}</>;
}
export function GitEventBody({event:e,title,tone}:{event:GitEvent;title:string;tone:string}){
 const jobs=Array.isArray(e.jobs)?e.jobs.filter(j=>j&&text(j.name)&&text(j.status)):[];
 const facts=[e.project,text(e.sha)&&'commit '+text(e.sha).slice(0,8),e.kind==='release'?'':text(e.tag)].filter(Boolean);
 return <div className="chat-event-content"><div className="chat-event-title"><strong>{eventTitle(e,title)}</strong>{text(e.status)&&<span className={'chat-tone '+tone}>{words(text(e.status))}</span>}</div><div className="chat-event-context">{facts.join(' · ')}</div>{jobs.length>0&&<EventJobs jobs={jobs}/>}</div>;
}
