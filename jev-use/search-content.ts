import {runSearch} from './local-search.js';
import {LIMITS} from './jev-policy.js';
import {rankSearch} from './search-ranking.js';

export async function searchContent(root:string,pattern:string,query:string,addUsage:(u:unknown)=>void){
 const started=Date.now(),{matches,truncated}=await runSearch({root,pattern,limit:LIMITS.rankedExcerpts},{semantic:true});
 const ranked=matches.length?await rankSearch(matches,query,LIMITS.rankedExcerpts,addUsage):{decisions:0};
 return JSON.stringify({status:'done',matches,truncated,...ranked,steps:0,elapsed_ms:Date.now()-started});
}
