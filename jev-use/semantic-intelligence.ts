import {noul} from '@typesafe-ai/sdk';
import {jevClient,type JevClient} from './key-routing.js';
import {LIMITS,SEMANTIC,THRESHOLDS,semanticQuestion} from './jev-policy.js';
const text=(v:unknown,max:number)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw new Error('Invalid semantic input');return v;};
const prob=(p:unknown):p is number=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=1;
export async function semanticJudge(args:Record<string,any>,addUsage:(usage:unknown)=>void,client?:JevClient){
 if(process.env.NEXUS_SEMANTIC_OUTBOUND!=='1'||args.confirm_upload!==true)throw new Error('Semantic text inference requires operator opt-in and explicit task authorization');
 if(!Object.hasOwn(SEMANTIC,args.mode))throw new Error('Unsupported semantic judgment mode');
 const mode=args.mode as keyof typeof SEMANTIC,query=text(args.query,4000),threshold=args.threshold??THRESHOLDS.asked;
 if(!prob(threshold)||threshold<=0.5)throw new Error('Threshold must exceed 0.5');
 if(!Array.isArray(args.candidates)||args.candidates.length<1||args.candidates.length>100)throw new Error('Supply 1-100 bounded candidates');
 const candidates=args.candidates.map((c:any)=>({id:text(c?.id,80),text:text(c?.text,2000)}));
 if(new Set(candidates.map((c:any)=>c.id)).size!==candidates.length)throw new Error('Duplicate candidate ID');
 const state:Record<string,string>={query}; candidates.forEach((c:any,i:number)=>{state['candidate_'+i]=c.text;});
 const questions=Object.fromEntries(candidates.map((_:unknown,i:number)=>{const q=semanticQuestion(mode,'candidate_'+i);return ['candidate_'+i,noul(q.instructions,q.criteria)];}));
 if(Buffer.byteLength(JSON.stringify([state,questions]))>LIMITS.stateAndQuestionBytes)throw new Error('The candidates are too long for one request; shorten them or send fewer');
 const started=Date.now();
 const response=await (client??jevClient()).systemOne({state,questions});
 addUsage(response.usage);
 const judgments=candidates.map((c:any,i:number)=>{
  const a=response.answers['candidate_'+i];
  if(a?.type!=='noul'||!prob(a.noul))throw new Error('Invalid semantic response');
  return {id:c.id,probability:a.noul,verdict:a.noul>=threshold?'supported':a.noul<=1-threshold?'not_supported':'uncertain'};
 });
 return {status:'done',mode,model:response.model,decisions:1,elapsed_ms:Date.now()-started,judgments,selected_ids:judgments.filter((j:any)=>j.verdict==='supported').map((j:any)=>j.id),executed:false,limitation:'Judgment of supplied text only. No independent source retrieval, memory write, tool execution or authorization.'};
}
