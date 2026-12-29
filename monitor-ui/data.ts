export type FieldShape={name:string;type:string;bytes?:number;count?:number};
export type VisualTelemetry={model?:string;cacheHit?:boolean;verdict?:string;assetHashes?:string[];contractHash?:string;deduplicated?:boolean;observations?:number};
export type Run = {fleetJobId?:string;agentId?:string;workflowId?:string;workflowStepId?:string;visual?:VisualTelemetry;source?:string;taskId?:string;traceId?:string;spanId?:string;parentSpanId?:string;messageId?:string;device?:string;peer?:string;messageKind?:string;hop?:number;outcome?:string;queueMs?:number;httpStatus?:number;responder?:string;requestFields?:FieldShape[];responseFields?:FieldShape[];client?:string;clientVersion?:string;requestBytes?:number;responseBytes?:number;preparationMs?:number;executionMs?:number;errorType?:string;transferBytes?:number;transferDirection?:string;usageSamples?:{atMs:number;inputTokens:number;outputTokens:number}[];id:string;tool:string;status:string;started:number;ms?:number;decisions?:number;steps?:number;inputTokens?:number;outputTokens?:number;estimatedJevUsd?:number;usagePartial?:boolean;backend?:string;session?:string};
export type Check = {id:string;name:string;state:string;summary:string;detail:string;metrics:{label:string;value:string|number|null;unit?:string}[]};
export type Runtime = {checkedAt:number;checks:Check[];agents:{name:string;registered:boolean}[];scope:string};
export type Tool = {name:string;description:string;inputSchema:{properties:Record<string,{type?:string;description?:string;enum?:string[];default?:unknown}>;required?:string[]}};
export const names:Record<string,string>={jev_browse:'Browser tasks',jev_desktop:'App tasks',find_files:'Find files & folders',map_files:'Organize a file map',jev_search_content:'Search inside files with Jev',search_local:'Local content search',network_probe:'Network investigation',search_status:'Search readiness',jev_select_workflow:'Select a workflow',jev_rank_results:'Rank search results',jev_classify_failure:'Classify a failure',jev_verify_result:'Verify an outcome',start_process:'Start a process',read_process_output:'Read process output',interact_with_process:'Send process input',list_sessions:'List terminal sessions',force_terminate:'Terminate a session',list_processes:'List processes',kill_process:'Terminate a process',nexus_read_file:'Read a text file',nexus_read_document:'Read Word, Excel or PDF',nexus_write_file:'Write a text file',nexus_edit_file:'Edit a text file',nexus_peers:'Peer connections',nexus_mail:'Agent mail and chat',nexus_webhooks:'GitLab webhooks',nexus_events:'Nexus events',jev_ask:'Ask Jev',visual_ocr:'Read text in an image',visual_find:'Find something in an image',web_scrape:'Read a web page',browser_read_page:'Read an open web page'};
names.nexus_upload_file='Upload client file';
names.nexus_transfer_file='Transfer binary file';
names.restart_application='Restart an application';
names.restart_status='Check restart status';
names.nexus_start_task='Start managed task';
names.nexus_run_script='Run a script';
names.nexus_runs='Script and command runs';
names.safari='Use Safari';
names.safari_read='Look at Safari';
const terminalTools=['nexus_run_script','nexus_runs','nexus_start_task','start_process','read_process_output','interact_with_process','list_sessions','force_terminate','list_processes','kill_process','restart_application','restart_status'];
const groups:[string,string[]][]=[
 ['Agents',['nexus_peers','nexus_mail','nexus_webhooks','nexus_events','nexus_workflow','nexus_fleet','list_devices','peer_send','peer_receive','peer_responder']],
 ['Terminal',terminalTools],['Browser',['jev_browse','browser_read_page','web_scrape','safari','safari_read']],['Desktop',['jev_desktop']],['Network',['network_probe']],
 ['Search',['find_files','map_files','jev_search_content','search_local','search_status','start_search','get_more_search_results','stop_search','list_searches','list_directory','get_file_info','read_multiple_files','create_directory','copy_file','move_file','nexus_read_file','nexus_read_image','nexus_read_document','nexus_write_file','nexus_append_file','nexus_edit_file','nexus_transfer_file','nexus_upload_file']],
];
const groupOf=new Map(groups.flatMap(([name,tools])=>tools.map(tool=>[tool,name] as const)));
export const group=(name:string)=>groupOf.get(name)??(name.startsWith('visual_')?'Visual':name.startsWith('jev_')?'Decisions':'Nexus');
export const money=(n:number)=>'$'+n.toFixed(n<.01?6:4);
export const number=(n:number)=>new Intl.NumberFormat('en',{notation:n>=100000?'compact':'standard',maximumFractionDigits:1}).format(n);
export const seconds=(ms:number)=>{
 if(ms<1000)return Math.round(ms)+' ms';
 if(ms<59995)return (ms/1000).toFixed(2)+' s';
 const s=Math.round(ms/1000);
 if(s<3600)return Math.floor(s/60)+' min'+(s%60?' '+s%60+' s':'');
 const m=Math.round(s/60);
 return Math.floor(m/60)+' h'+(m%60?' '+m%60+' min':'');
};
/** "waiting_review" to "Waiting review": recorded states read as words. */
/** A workflow step that will not run again. Blocked and uncertain steps still need a person. */
export const stepDone=(s:string)=>['accepted','failed','cancelled','skipped','rejected','replaced'].includes(s);
export const words=(s:string)=>{const t=s.replaceAll('_',' ');return t.charAt(0).toUpperCase()+t.slice(1);};
/** A moment, written the same on every screen. */
export const time=(at:number|string)=>new Date(at).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
/** The plain name of a tool. */
export const toolName=(tool:string)=>names[tool]??words(tool.replace(/^nexus_/,''));
export const quantile=(values:number[],p:number)=>{const s=[...values].sort((a,b)=>a-b);if(!s.length)return null;const at=(s.length-1)*p,lower=Math.floor(at);return s[lower]+(at-lower)*(s[Math.min(s.length-1,lower+1)]-s[lower]);};
export const apiUrl=(path:string)=>typeof location!=='undefined'&&location.origin==='http://127.0.0.1:8769'?path:'http://127.0.0.1:8769'+path;
const toned=(tone:string,states:string)=>states.split(' ').map(k=>[k,tone]);
/** Every recorded state and its colour, for all screens. A state not listed here stays grey. */
export const tones:Record<string,string>=Object.fromEntries([
 ...toned('text-success','passed healthy completed accepted verified online processed delivered'),
 ...toned('text-info','ready configured running working active'),
 ...toned('text-warning','blocked attention approval review uncertain unconfirmed delivery_unknown ci_wait'),
 ...toned('text-destructive','error failed rejected worker_error command_failed'),
]);
export const many=(n:number,one:string)=>n+' '+one+(n===1?'':'s');
