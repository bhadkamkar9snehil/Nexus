export type FieldShape={name:string;type:string;bytes?:number;count?:number};
export type VisualTelemetry={model?:string;cacheHit?:boolean;verdict?:string;assetHashes?:string[];contractHash?:string;deduplicated?:boolean;observations?:number};
export type Run = {agentId?:string;conn?:string;folder?:string;target?:string;paths?:string[];visual?:VisualTelemetry;source?:string;taskId?:string;traceId?:string;spanId?:string;parentSpanId?:string;messageId?:string;device?:string;peer?:string;messageKind?:string;hop?:number;outcome?:string;queueMs?:number;httpStatus?:number;requestFields?:FieldShape[];responseFields?:FieldShape[];client?:string;clientVersion?:string;requestBytes?:number;responseBytes?:number;preparationMs?:number;executionMs?:number;errorType?:string;transferBytes?:number;transferDirection?:string;usageSamples?:{atMs:number;inputTokens:number;outputTokens:number}[];id:string;tool:string;status:string;started:number;ms?:number;decisions?:number;steps?:number;inputTokens?:number;outputTokens?:number;estimatedJevUsd?:number;usagePartial?:boolean;backend?:string;session?:string};
export type Check = {id:string;name:string;state:string;summary:string;detail:string;metrics:{label:string;value:string|number|null;unit?:string}[]};
export type Runtime = {checkedAt:number;checks:Check[];agents:{name:string;registered:boolean}[];scope:string};
export type Tool = {name:string;description:string;inputSchema:{properties:Record<string,{type?:string;description?:string;enum?:string[];default?:unknown}>;required?:string[]}};
export const names:Record<string,string>={browse_website:'Browser tasks',playwright:'Use a browser',operate_app:'App tasks',find_files:'Find files & folders',map_files:'Organize a file map',search_files_by_meaning:'Search inside files with Jev',search_file_contents:'Local content search',network_probe:'Network investigation',file_index_status:'Search readiness',suggest_workflow:'Select a workflow',rank_results:'Rank search results',diagnose_failure:'Classify a failure',judge_result:'Verify an outcome',start_process:'Start a process',read_process_output:'Read process output',interact_with_process:'Send process input',list_sessions:'List terminal sessions',force_terminate:'Terminate a session',list_processes:'List processes',kill_process:'Terminate a process',read_file:'Read a text file',read_document:'Read Word, Excel or PDF',write_file:'Write a text file',edit_file:'Edit a text file',pair_computers:'Computers and agents',message_agents:'Messages between agents',tailscale_network:'Tailscale',gitlab_webhooks:'GitLab webhooks',poll_events:'Nexus events',judge_questions:'Ask Jev',read_text_in_image:'Read text in an image',visual_find:'Find something in an image',read_web_page:'Read a web page',read_browser_tab:'Read an open web page'};
names.upload_file='Upload client file';
names.transfer_file='Transfer binary file';
names.restart_application='Restart an application';
names.restart_status='Check restart status';
names.run_long_task='Start managed task';
names.run_script='Run a script';
names.query_data='Query a data file';
names.replace_in_files='Replace in many files';
Object.assign(names,{run_sql:'Run SQL',wait_for:'Wait until ready',find_session:'Find a session',change_files:'Change several files',show_to_user:'Show to the user'});
names.list_runs='Script and command runs';
names.safari='Use Safari';
names.safari_read='Look at Safari';
const terminalTools=['run_script','list_runs','run_long_task','start_process','read_process_output','interact_with_process','list_sessions','force_terminate','list_processes','kill_process','restart_application','restart_status'];
const groups:[string,string[]][]=[
 ['Agents',['pair_computers','message_agents','gitlab_webhooks','poll_events','list_devices','peer_send','peer_receive']],
 ['Terminal',terminalTools],['Browser',['playwright','browse_website','read_browser_tab','read_web_page','safari','safari_read']],['Desktop',['operate_app']],['Network',['network_probe','tailscale_network']],
 ['Search',['find_files','map_files','search_files_by_meaning','search_file_contents','file_index_status','start_search','get_more_search_results','stop_search','list_searches','list_directory','get_file_info','read_multiple_files','create_directory','copy_file','move_file','read_file','read_image','read_document','write_file','append_file','edit_file','transfer_file','upload_file','query_data','replace_in_files']],
];
const groupOf=new Map(groups.flatMap(([name,tools])=>tools.map(tool=>[tool,name] as const)));
export const group=(name:string)=>groupOf.get(name)??(name.startsWith('visual_')?'Visual':/^(judge_|rank_results|diagnose_failure|suggest_workflow)/.test(name)?'Decisions':'Nexus');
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
export const words=(s:string)=>{const t=s.replaceAll('_',' ');return t.charAt(0).toUpperCase()+t.slice(1);};
/** A moment, written the same on every screen. */
export const time=(at:number|string)=>new Date(at).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
/** The plain name of a tool. */
export const toolName=(tool:string)=>names[tool]??words(tool);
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
