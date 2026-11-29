import {jevClient,optionalJev} from './key-routing.js';
import {chooseBoundedWithTypeSafe} from './typescript/jev_adapter.js';

export async function rankSearch<T>(matches:T[],query:string,source:string,addUsage:(u:unknown)=>void,choose=chooseBoundedWithTypeSafe,client?:Parameters<typeof chooseBoundedWithTypeSafe>[0]){
 const candidates=matches.slice(0,24),criteria=Object.fromEntries(candidates.map((r,i)=>['r'+i,JSON.stringify(r)]));
 criteria.none='None of these candidates answers the query';
 const ranked=await optionalJev(()=>choose(client??jevClient({timeout:8000,retry:{maxRetries:0},logLevel:'off'}),query,{source,candidate_count:candidates.length},criteria,'Does the supplied candidate evidence contain a result that directly answers the search request?'));
 if(ranked.status==='unavailable')return {best:null,confidence:null,semantic:ranked,decisions:0};
 const a=ranked.result;addUsage(a.usage);
 const p=a.probabilities[a.selectedId]??0,fit=a.fit??0;
 const best=fit>=0.8&&p>=0.8&&a.selectedId!=='none'?candidates[Number(a.selectedId.slice(1))]??null:null;
 return {best,confidence:a.confidence,semantic:{status:best?'ranked':'uncertain',fit,probability:p,ranking:candidates.map((_,i)=>({index:i,probability:a.probabilities['r'+i]??null})).sort((x,y)=>(y.probability??-1)-(x.probability??-1))},decisions:1};
}
