import {localOcr} from './visual-evidence.js';
import {redactVisual,exportVisual,type VisualImage} from './visual-assets.js';

type Mask={left:number;top:number;width:number;height:number};
type Word=Mask&{text:string;line?:number};
type Finding={category:string;mask:Mask};
const rules:[string,RegExp][]=[
 ['credential_label',/\b(?:password|passwd|passphrase|api[ _-]?key|access[ _-]?token|secret[ _-]?key|client[ _-]?secret|private[ _-]?key|authorization|bearer|otp|one[ -]time[ -](?:password|code)|recovery[ -]code)\b/i],
 ['email',/[a-z0-9._%+\-]+\s*@\s*[a-z0-9.\-]+\s*\.\s*[a-z]{2,}/i],
 ['payment_or_identifier',/\b(?:\d[ -]?){12,19}\b/],
 ['phone_or_identifier',/\b(?:\+?\d[ ()-]?){10,11}\b/],
 ['key_material',/\b(?:sk-[a-z0-9_-]{12,}|glpat-[a-z0-9_-]{10,}|gh[pousr]_[a-z0-9]{15,}|AKIA[A-Z0-9]{16}|eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]+\.[a-z0-9_-]+)\b/i],
 ['sensitive_label',/\b(?:aadhaar|aadhar|pan number|passport|account number|card number|cvv|medical record|patient id|date of birth)\b/i]
];
const safeWord=(w:Word)=>typeof w.text==='string'&&w.text.length<=2000&&[w.left,w.top,w.width,w.height].every(Number.isFinite)&&w.width>0&&w.height>0;
function maskWords(words:Word[],width:number,height:number):Mask{
 const left=Math.max(0,Math.floor(Math.min(...words.map(w=>w.left))-4));
 const top=Math.max(0,Math.floor(Math.min(...words.map(w=>w.top))-4));
 const right=Math.min(width,Math.ceil(Math.max(...words.map(w=>w.left+w.width))+4));
 const bottom=Math.min(height,Math.ceil(Math.max(...words.map(w=>w.top+w.height))+4));
 if(right<=left||bottom<=top)throw new Error('OCR region outside image');
 return {left,top,width:right-left,height:bottom-top};
}
export function findSensitiveRegions(ocr:{words:Word[];truncated?:boolean},width:number,height:number){
 if(!Array.isArray(ocr.words)||ocr.words.length>500||!ocr.words.every(w=>safeWord(w)&&w.left>=0&&w.top>=0&&w.left+w.width<=width+1&&w.top+w.height<=height+1))throw new Error('Invalid OCR word geometry');
 const lines=new Map<number,Word[]>();
 for(const w of ocr.words){
  // Native OCR supplies line indices. Fallback groups words by approximate vertical position.
  const k=Number.isSafeInteger(w.line)?w.line!:Math.round((w.top+w.height/2)/Math.max(1,w.height));
  const line=lines.get(k)??[];line.push(w);lines.set(k,line);
 }
 const sorted=[...lines.values()].sort((a,b)=>Math.min(...a.map(w=>w.top))-Math.min(...b.map(w=>w.top)));
 const findings:Finding[]=[];
 for(let i=0;i<sorted.length;i++){
  const line=sorted[i].sort((a,b)=>a.left-b.left),value=line.map(w=>w.text).join(' ');
  for(const [category,pattern] of rules){
   if(!pattern.test(value))continue;
   // Deliberately redact the whole line, not just the matching word.
   findings.push({category,mask:maskWords(line,width,height)});
   if((category==='credential_label'||category==='sensitive_label')&&sorted[i+1]){
    const next=sorted[i+1];
    const gap=Math.min(...next.map(w=>w.top))-Math.max(...line.map(w=>w.top+w.height));
    if(gap>=-2&&gap<=Math.max(...line.map(w=>w.height))*2)findings.push({category:'adjacent_value',mask:maskWords(next,width,height)});
   }
  }
 }
 const masks=[...new Map(findings.map(f=>[JSON.stringify(f.mask),f.mask])).values()];
 return {findings,masks,ocr_words:ocr.words.length,truncated:ocr.truncated===true,coverage:'heuristic_only',review_required:true};
}
export async function visualSensitive(image:VisualImage,args:Record<string,any>,recognize=localOcr){
 if(args.action!=='scan'&&args.action!=='redact')throw new Error('Invalid sensitive review action');
 if(args.action==='redact'&&args.confirm_redact!==true)throw new Error('Explicit redaction authorization required');
 const ocr=await recognize(image);
 const result=findSensitiveRegions(ocr,image.width,image.height);
 const common={status:'done',source_hash:image.sha256,...result,local:true,decisions:0,upload_authorized:false,limitation:'OCR and pattern matching can miss sensitive content, masked fields, faces, QR codes and non-text regions. Human review remains required.'};
 if(args.action==='scan')return common;
 if(result.truncated)throw new Error('OCR truncated; review the image manually before redaction');
 if(result.masks.length===0)return {...common,redacted:false};
 if(result.masks.length>100)throw new Error('Too many sensitive regions; use smaller images and manual review');
 const redacted=await redactVisual(image,result.masks);
 return {...common,...await exportVisual(redacted,args.destination),redacted:true};
}
