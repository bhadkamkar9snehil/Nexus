import {infer,loadVisual,authorizeVisualUpload,boxToPixels,type Question,type Sender} from './visual-intelligence.js';
import {IMAGE,LIMITS,THRESHOLDS} from './jev-policy.js';
import {visualProject} from './visual-assets.js';

const record=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const prob=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;
const id=(v:string)=>/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(v)&&!v.startsWith('nexus_presence_')&&v!=='constructor';
function structured(v:unknown,depth=0):boolean{
 if(depth>10)return false;
 if(v===null||typeof v==='boolean'||typeof v==='string')return true;
 if(typeof v==='number')return Number.isFinite(v);
 if(Array.isArray(v))return v.length<=255&&v.every(x=>structured(x,depth+1));
 return record(v)&&Object.keys(v).length<=255&&Object.entries(v).every(([k,x])=>k.length<=128&&structured(x,depth+1));
}
function criteria(q:Question){
 const c=q.criteria;
 switch(q.type){
 case 'choice': return record(c)&&Object.keys(c).length>=2&&Object.keys(c).length<=64&&Object.keys(c).every(id);
 case 'score': return Array.isArray(c)&&c.length>=2&&c.length<=10;
 case 'noul': return c===undefined||(record(c)&&Object.keys(c).length===2&&Object.hasOwn(c,'true')&&Object.hasOwn(c,'false'));
 case 'box': return c===undefined;
 }
}
const CRITERIA={choice:'A choice needs criteria as an object of 2 to 64 option ids, each with its description.',score:'A score needs criteria as an array of 2 to 10 level descriptions, from lowest to highest.',
 noul:'A noul takes no criteria, or an object with a description for "true" and one for "false".',box:'A box takes no criteria.'};
type BoxTarget={image:number;presence:string};
function compile(args:{state?:unknown;questions?:unknown},imageCount:number){
 const state=args.state??{},questions:Record<string,Question>={},boxes:Record<string,BoxTarget>={};
 if(!record(state)||!structured(state)||!record(args.questions)||!structured(args.questions))throw Error('Supply bounded structured state and questions');
 const entries=Object.entries(args.questions);
 if(!entries.length)throw Error('Supply at least one question');
 for(const [key,q] of entries){
  if(!id(key)||!record(q)||!['choice','score','noul','box'].includes(q.type))throw Error('Invalid question ID or type');
  if(!(typeof q.instructions==='string'?q.instructions.trim():record(q.instructions)||Array.isArray(q.instructions)))throw Error('Instructions required');
  const question:Question={type:q.type,instructions:q.instructions,...(q.criteria===undefined?{}:{criteria:q.criteria})};
  if(!criteria(question))throw Error(`Invalid question criteria: ${key}. `+CRITERIA[question.type]);
  if(Object.keys(q).some(k=>!['type','instructions','criteria','image_index'].includes(k)))throw Error('Unknown question field');
  if(q.type==='box'){
   const index=q.image_index,field='image_'+index,presence='nexus_presence_'+key;
   if(!Number.isInteger(index)||index<0||index>=imageCount||state[field]!=='[[image:'+index+']]')throw Error('Box requires image_index and matching state.image_N reference');
   if(typeof q.instructions!=='string')throw Error('Box target description must be text');
   question.instructions=IMAGE.locate(q.instructions,field);
   questions[presence]={type:'noul',instructions:IMAGE.visibleOnce(q.instructions,field)};
   boxes[key]={image:index,presence};
  }else if(q.image_index!==undefined)throw Error('image_index is only for Box');
  questions[key]=question;
 }
 const stateBytes=Buffer.byteLength(JSON.stringify(state)),largest=Math.max(...Object.values(questions).map(q=>Buffer.byteLength(JSON.stringify(q))));
 if(stateBytes+largest>LIMITS.stateAndQuestionBytes||Buffer.byteLength(JSON.stringify([state,questions]))>LIMITS.requestBytes)throw Error('Request too large for Jev: shorten the state or ask fewer questions');
 return {state,questions,boxes};
}
function distribution(value:unknown,keys:string[]){
 if(!record(value)||Object.keys(value).length!==keys.length||!keys.every(k=>Object.hasOwn(value,k)&&prob(value[k])))throw Error('Invalid probability distribution');
 if(Math.abs(keys.reduce((s,k)=>s+value[k],0)-1)>0.02)throw Error('Invalid probability sum');
 return Object.fromEntries(keys.map(k=>[k,value[k]]));
}
function answer(q:Question,a:any,t:number){
 if(q.type==='noul'){
  if(!prob(a.noul))throw Error('Invalid Noul answer');
  return {type:q.type,probability:a.noul,verdict:a.noul>=t?'yes':a.noul<=1-t?'no':'uncertain'};
 }
 if(!prob(a.confidence))throw Error('Invalid answer confidence');
 if(q.type==='choice'){
  const probabilities=distribution(a.probabilities,Object.keys(q.criteria as object));
  if(typeof a.choice!=='string'||!Object.hasOwn(probabilities,a.choice))throw Error('Invalid Choice selection');
  const p=probabilities[a.choice];
  return {type:q.type,selected:p>=t?a.choice:null,probability:p,confidence:a.confidence,probabilities};
 }
 const levels=q.criteria as unknown[],probabilities=distribution(a.probabilities,levels.map((_,i)=>String(i)));
 if(!Number.isFinite(a.score)||a.score<0||a.score>levels.length-1)throw Error('Invalid Score');
 return {type:q.type,score:a.score,confidence:a.confidence,probabilities,verdict:a.confidence>=t?'rated':'uncertain'};
}
function boxAnswer(a:any,p:any,target:BoxTarget,t:number,images:Awaited<ReturnType<typeof loadVisual>>[],prepared:Awaited<ReturnType<typeof infer>>['prepared']){
 if(!prob(p.noul)||!prob(a.confidence))throw Error('Invalid Box confidence');
 const visible=p.noul>=t&&a.confidence>=t;
 return {type:'box',image_index:target.image,asset_sha256:images[target.image].sha256,probability:p.noul,confidence:a.confidence,
  verdict:visible?'found':p.noul<=1-t?'not_found':'uncertain',
  box:visible?boxToPixels(a.box,prepared[target.image],images[target.image]):null};
}
/** The questions about images that are already read, without the checks for files an agent names. */
export async function askJevImages(images:Awaited<ReturnType<typeof loadVisual>>[],state:Record<string,unknown>,asked:Record<string,unknown>,addUsage:(u:unknown)=>void,t:number=THRESHOLDS.asked,sender?:Sender){
 return answerAll(compile({state,questions:asked},images.length),images,addUsage,t,sender);
}
async function answerAll({state,questions,boxes}:ReturnType<typeof compile>,images:Awaited<ReturnType<typeof loadVisual>>[],addUsage:(u:unknown)=>void,t:number,sender?:Sender){
 const {reply,prepared}=await infer(images,questions,addUsage,sender,state);
 const answers=Object.fromEntries(Object.entries(questions).filter(([k])=>!k.startsWith('nexus_presence_')).map(([k,q])=>{
  const a=reply.answers[k],target=Object.hasOwn(boxes,k)?boxes[k]:undefined;
  return [k,target?boxAnswer(a,reply.answers[target.presence],target,t,images,prepared):answer(q,a,t)];
 }));
 return {model:reply.model,answers};
}
export async function askJev(args:Record<string,any>,addUsage:(u:unknown)=>void,sender?:Sender){
 if(process.env.NEXUS_SEMANTIC_OUTBOUND!=='1'||args.confirm_upload!==true)throw Error('Jev questions require operator opt-in and explicit task authorization');
 const paths=args.image_paths??[];
 if(!Array.isArray(paths)||paths.length>LIMITS.images||paths.some(p=>typeof p!=='string'||p.length>2000))throw Error('Supply up to four image paths');
 const managed=process.env.NEXUS_FLEET_PROJECT||undefined,project=visualProject(args.project??managed);
 if(managed&&project!==managed)throw Error('Project differs from managed assignment');
 if(paths.length)authorizeVisualUpload(project,args.confirm_upload);
 const t=args.threshold??THRESHOLDS.asked;
 if(!prob(t)||t<=0.5)throw Error('Threshold must exceed 0.5');
 const compiled=compile(args,paths.length);
 const images=await Promise.all(paths.map(p=>loadVisual(p,true)));
 const started=Date.now(),{model,answers}=await answerAll(compiled,images,addUsage,t,sender);
 return {status:'done',model,answers,asset_hashes:images.map(i=>i.sha256),decisions:1,elapsed_ms:Date.now()-started,executed:false,limitation:'Independent judgments of supplied evidence; no action, authorization, or free-form text extraction.'};
}
