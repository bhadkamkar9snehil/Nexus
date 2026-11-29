import {tools} from './tool-catalog.js';
import {semanticJudge} from './semantic-intelligence.js';
import {withToolKey} from './key-routing.js';

type Judge=typeof semanticJudge;
const words=(value:string)=>new Set(value.toLowerCase().split(/[^a-z0-9]+/).filter(v=>v.length>=3&&!['the','for','with','and','this','from','use','into'].includes(v)));
export async function recommendTools(args:Record<string,unknown>,addUsage:(usage:unknown)=>void,judge:Judge=semanticJudge){
 const query=args.query;
 if(typeof query!=='string'||!query.trim()||query.length>4000)throw Error('Query must have 1-4000 characters');
 const allowed=args.allowed_tools;
 if(allowed!==undefined&&(!Array.isArray(allowed)||allowed.length>100||allowed.some(x=>typeof x!=='string'||!tools.some(t=>t.name===x))))throw Error('Unknown allowed tool');
 const allow=Array.isArray(allowed)?allowed:null;
 const q=words(query),pool=tools.filter(t=>!allow||allow.includes(t.name));
 const ranked=pool.map(t=>{
  const name=words(t.name),description=words(t.description);let score=0;
  for(const w of q){if(name.has(w))score+=3;if(description.has(w))score++}
  return {id:t.name,text:t.description,score};
 }).filter(t=>t.score>0).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,12);
 const baseline=ranked.map(({id,score})=>({id,score}));let selected=baseline.slice(0,5).map(t=>t.id),semantic={status:'not_requested',reason:''};
 const hint=args.semantic_hint;
 if(hint!==undefined&&(typeof hint!=='string'||!hint.trim()||hint.length>2000))throw Error('Invalid public semantic hint');
 if(hint){
  if(args.confirm_semantic_upload!==true||process.env.NEXUS_SEMANTIC_OUTBOUND!=='1')semantic={status:'fallback',reason:'Semantic inference not authorized'};
  else if(!ranked.length)semantic={status:'fallback',reason:'No lexical candidates'};
  else try{
   const result=await withToolKey('jev_semantic_judge',()=>judge({mode:'tool_selection',query:hint,candidates:ranked.map(({id,text})=>({id,text})),threshold:0.8,confirm_upload:true},addUsage));
   if(!Array.isArray(result.judgments)||result.judgments.length!==ranked.length||new Set(result.judgments.map(j=>j.id)).size!==ranked.length||result.judgments.some(j=>!ranked.some(t=>t.id===j.id)||!Number.isFinite(j.probability)||j.probability<0||j.probability>1))throw Error('Invalid result');
   const recommended=result.judgments.filter(j=>j.probability>=0.8).sort((a,b)=>b.probability-a.probability).slice(0,5).map(j=>j.id);
   if(recommended.length){selected=recommended;semantic={status:'selected',reason:'Supported by semantic judgment'};}else semantic={status:'fallback',reason:'Jev abstained; retaining lexical recommendations'};
  }catch{semantic={status:'fallback',reason:'Semantic service unavailable'};}
 }
 return {selected,baseline,semantic,source:'registered Nexus MCP tool descriptions',executed:false,limitation:'Recommendation only; tool availability and execution permissions still apply.'};
}
