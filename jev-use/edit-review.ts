// Looks at the result of an edit before it is written: what must not be written, and what the agent should know.
import {codeMap,knows,type CodeMap} from './code-map.js';
import {lost,type Compared} from './lost-names.js';
import {brokenBy,type Changed} from './syntax-check.js';

const MAX_TOTAL=32*1024*1024;
const COMMENT=/^\s*(?:\/\/+|#+|\/\*+|<!--|--+|\{\/\*|\*)\s*(.+)/,LEFT_OUT=/\b(?:rest of|remaining|remains?|unchanged|existing|previous|omitted|same as (?:before|above)|as before)\b/i;
const DOTS=/^[([<]?\s*(?:\.{3}|\u2026)/,SPOKEN=/^(?:the )?(?:rest of|remaining|existing|unchanged|previous)\b.{0,60}\b(?:code|file|functions?|methods?|class|content|logic|lines|imports|implementation|unchanged)\b.{0,20}(?:\.{3}|\u2026)\W*$/i;
const MARKUP=/\.(?:html?|vue|svelte|xaml|xml|cpp|h|php|rb)$/i;
function standsIn(line:string) {
  const said=line.length<200?COMMENT.exec(line)?.[1]:undefined;
  return !!said&&(DOTS.test(said)&&LEFT_OUT.test(said)||SPOKEN.test(said));
}
/** Models shorten long files with "... rest of the code unchanged ...". Written to disk, that is lost code. */
function placeholder({path,before,after}:Changed) {
  if(after===null||/\.md$/i.test(path)||!knows(path)&&!MARKUP.test(path))return undefined;
  const lines=after.split(/\r?\n/);
  if(!lines.some(standsIn))return undefined;
  const known=new Set((before??'').split(/\r?\n/).map(line=>line.trim())),at=lines.findIndex(line=>standsIn(line)&&!known.has(line.trim()));
  return at<0?undefined:`line ${at+1} stands for code that was left out: ${lines[at]!.trim()}`;
}
const CALLED=/^(?:function|class|variable)$/;
function count(map:CodeMap,kinds?:RegExp) {
  const names=new Map<string,number>();
  for(const part of map.parts)if(!kinds||kinds.test(part.kind))names.set(part.name,(names.get(part.name)??0)+1);
  return names;
}
/** Overloads are normal in C# and Java; elsewhere a second definition silently replaces the first. */
function doubled(was:CodeMap,is:CodeMap) {
  if(/^(?:c-sharp|java)$/.test(is.language))return [];
  const before=count(was,CALLED);
  return [...count(is,CALLED)].filter(([name,times])=>times>1&&times>(before.get(name)??0)).map(([name])=>name).slice(0,10);
}
/** Languages without a parser of their own here only get a warning, because tree-sitter does not know every valid program. */
async function compare({path,before,after}:Changed,judged:boolean):Promise<Compared> {
  const result:Compared={path,gone:[],added:new Set(),warnings:[]},[was,is]=await Promise.all([before,after].map(async text=>text===null?undefined:codeMap(path,text)));
  const old=was?count(was):new Map<string,number>(),now=is?count(is):new Map<string,number>();
  for(const name of now.keys())if(!old.has(name))result.added.add(name);
  if(!was||!is)return result;
  if(!judged&&is.broken&&!was.broken)result.warnings.push(`${path}: the result may have a syntax error; the file read cleanly before`);
  if(is.language==='css'||is.language==='markdown')return result;
  const gone=[...old.keys()].filter(name=>!now.has(name)),twice=doubled(was,is);
  result.gone=gone.filter(name=>!gone.some(other=>name.startsWith(other+'.')));
  if(twice.length)result.warnings.push(`${path}: now defines ${twice.join(', ')} more than once`);
  return result;
}
/** names=false leaves out lost names, for a change that renames on purpose. */
export async function review(files:Changed[],names=true):Promise<{problems:string[];warnings:string[];unchecked:string[]}> {
  if(files.reduce((sum,file)=>sum+(file.before?.length??0)+(file.after?.length??0),0)>MAX_TOTAL)return {problems:[],warnings:[],unchecked:files.map(file=>file.path)};
  const {problems,unchecked,judged}=await brokenBy(files),all:Compared[]=[];
  for(const file of files){
    const left=placeholder(file);
    if(left)problems.push(`${file.path}: ${left}`);
    const compared=await compare(file,judged.has(file.path)).catch(()=>undefined); // A warning less never stops an edit.
    if(compared)all.push(compared);
  }
  const gone=names&&!problems.length?await lost(all,files).catch(()=>[]):[];
  return {problems,warnings:[...all.flatMap(one=>one.warnings),...gone].slice(0,20),unchecked};
}
/** For the tools that write whole results: throws when a file must not be written, and returns what to add to the answer. */
export async function reviewed(files:Changed[],allowBroken?:boolean) {
  const {problems,warnings,unchecked}=await review(files);
  if(problems.length&&!allowBroken)throw new Error(problems.slice(0,20).join('\n')+'\nallow_broken=true writes it anyway. No file was touched: nothing changed.');
  return notes([...problems,...warnings],unchecked);
}
export const notes=(warnings:string[],unchecked:string[])=>({...(warnings.length?{warnings}:{}),...(unchecked.length?{syntax_not_checked:unchecked.slice(0,20)}:{})});
