// Knows where functions, classes, SQL procedures and Markdown sections begin and end, so edits, reads and searches can name them.
// tree-sitter only finds places here. It flags valid PowerShell and C#, so it never decides that a file is wrong (syntax-check.ts does).
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,extname,join} from 'node:path';

/** start and end are offsets in the text; whole lines where nothing else stands on them. Lines count from 1. */
export type Part={name:string;kind:string;start:number;end:number;line:number;last:number};
export type CodeMap={language:string;parts:Part[];broken:boolean};
type Node={type:string;startIndex:number;endIndex:number;text:string;hasError:boolean;parent:Node|null;namedChildren:Node[];childForFieldName(name:string):Node|null};
type Cursor={currentNode:Node;nodeType:string;gotoFirstChild():boolean;gotoNextSibling():boolean;gotoParent():boolean;delete():void};
type Tree={rootNode:Node;walk():Cursor;delete():void};
type Parser={parse(text:string):Tree|null;setLanguage(language:unknown):void};
type Library={Parser:{new():Parser;init(options:object):Promise<void>};Language:{load(bytes:Uint8Array):Promise<unknown>}};

const GRAMMARS:Record<string,string>={'.ts':'typescript','.mts':'typescript','.cts':'typescript','.tsx':'tsx','.jsx':'tsx','.js':'javascript','.mjs':'javascript','.cjs':'javascript','.py':'python','.cs':'c-sharp','.ps1':'powershell','.psm1':'powershell','.sh':'bash','.css':'css','.java':'java','.go':'go','.rs':'rust'};
const MAX_TEXT=2_000_000,IDLE_MS=60_000;
let loaded:Promise<Library>|undefined,idle:NodeJS.Timeout|undefined;
const parsers=new Map<string,Promise<Parser>>(),load=createRequire(import.meta.url);
const folder=()=>join(dirname(load.resolve('@vscode/tree-sitter-wasm/package.json')),'wasm');
async function library() {
  const all=load(join(folder(),'tree-sitter.js')) as Library;
  await all.Parser.init({locateFile:(name:string)=>join(folder(),name)});
  return all;
}
function parserFor(grammar:string) {
  clearTimeout(idle);
  // WebAssembly memory only grows, so an idle server drops the whole library to get it back.
  idle=setTimeout(()=>{parsers.clear();loaded=undefined;delete load.cache[load.resolve(join(folder(),'tree-sitter.js'))];},IDLE_MS).unref();
  let parser=parsers.get(grammar);
  if(!parser){
    parser=(async()=>{const {Parser,Language}=await (loaded??=library()),one=new Parser();one.setLanguage(await Language.load(readFileSync(join(folder(),`tree-sitter-${grammar}.wasm`))));return one;})();
    parsers.set(grammar,parser);
  }
  return parser;
}

const DEFINES=/^(?:(?:generator_)?function_(?:declaration|definition|item)|function_statement|(?:abstract_)?class_(?:declaration|definition|statement|method_definition)|method_(?:definition|declaration)|(?:interface|enum|struct|record|constructor|property|type_alias|namespace|type|local_function)_(?:declaration|statement)|(?:struct|enum|trait|impl|mod)_item|enum_statement|internal_module|variable_declarator|rule_set)$/;
const WRAPS=/^(?:export_statement|decorated_definition|lexical_declaration|variable_declaration)$/;
const FUNCTION_VALUE=/^(?:arrow_function|function_expression|function|generator_function|class)$/;
function nameOf(node:Node):string|undefined {
  const spec=node.namedChildren.find(child=>child.type==='type_spec');
  if(spec)return nameOf(spec); // Go
  const own=node.childForFieldName('name')??node.childForFieldName('type')??node.namedChildren.find(child=>/^(?:function_name|simple_name|type_identifier|identifier|selectors)$/.test(child.type));
  return own?.text.split('\n')[0]!.replace(/^(?:script|global|local|private):/i,'').trim();
}
/** A variable counts when it holds a function or class, or stands at the top of the file. */
function countsAsPart(node:Node) {
  if(node.type!=='variable_declarator')return true;
  const list=node.parent,above=list?.parent;
  if(!list||!/^(?:lexical|variable)_declaration$/.test(list.type)||list.namedChildren.length!==1)return false;
  return FUNCTION_VALUE.test(node.childForFieldName('value')?.type??'')||above?.type==='program'||above?.type==='export_statement'&&above.parent?.type==='program';
}
function outer(node:Node) {
  while(node.parent&&WRAPS.test(node.parent.type)&&node.parent.type!=='program')node=node.parent;
  return node;
}
function linesOf(text:string) {
  const starts=[0];
  for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))starts.push(i+1);
  return (index:number)=>{let low=0,high=starts.length-1;while(low<high){const middle=low+high+1>>1;if(starts[middle]!<=index)low=middle;else high=middle-1;}return {line:low+1,start:starts[low]!};};
}
function part(text:string,at:ReturnType<typeof linesOf>,name:string,kind:string,from:number,end:number):Part {
  const {line,start}=at(from);
  while(end>from&&/[\r\n]/.test(text[end-1]!))end--; // Python ends a part behind the line end.
  return {name,kind,start:text.slice(start,from).trim()?from:start,end,line,last:at(Math.max(from,end-1)).line};
}
function fromTree(text:string,tree:Tree):Part[] {
  const parts:Part[]=[],at=linesOf(text),cursor=tree.walk(),scopes:{name:string;depth:number}[]=[];
  let depth=0;
  const visit=()=>{
    if(!DEFINES.test(cursor.nodeType))return;
    const node=cursor.currentNode,own=nameOf(node);
    if(!own||own.length>200||!countsAsPart(node))return;
    const whole=outer(node),name=[...scopes.map(scope=>scope.name),(node.type==='impl_item'?'impl ':'')+own].join('.');
    parts.push(part(text,at,name,node.type.replace(/_(?:declaration|definition|statement|item|declarator)$/,'').replace('class_method','method'),whole.startIndex,whole.endIndex));
    scopes.push({name:own,depth});
  };
  for(;;){
    visit();
    if(cursor.gotoFirstChild()){depth++;continue;}
    for(;;){
      if(scopes.at(-1)?.depth===depth)scopes.pop();
      if(cursor.gotoNextSibling())break;
      if(!cursor.gotoParent()){cursor.delete();return parts;}
      depth--;
    }
  }
}
/** Each batch between GO lines that creates or alters something is one part. */
function fromSql(text:string):Part[] {
  const at=linesOf(text),ends=[...text.matchAll(/^[ \t]*GO[ \t]*;?[ \t]*\r?$/gim)].map(match=>match.index);
  return [...text.matchAll(/^[ \t]*(?:CREATE(?:[ \t]+OR[ \t]+ALTER)?|ALTER)\s+(PROC(?:EDURE)?|FUNCTION|VIEW|TRIGGER)\s+([\w.[\]$" ]+?)(?=\s*(?:\(|@|\bAS\b|\bON\b|\bWITH\b|\r?\n))/gim)].map((match,index,all)=>{
    const next=Math.min(ends.find(end=>end>match.index)??text.length,all[index+1]?.index??text.length),body=text.slice(match.index,next).trimEnd();
    return part(text,at,match[2]!.replace(/[[\]"]/g,'').trim(),match[1]!.toLowerCase().replace(/^proc$/,'procedure'),match.index,match.index+body.length);
  });
}
/** A heading with everything up to the next heading of its level. */
function fromMarkdown(text:string):Part[] {
  const at=linesOf(text),heads:{level:number;name:string;index:number}[]=[];
  let fence='',index=0;
  for(const line of text.split('\n')){
    const mark=/^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1],head=/^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if(mark&&(!fence||mark.startsWith(fence)))fence=fence?'':mark;
    else if(head&&!fence)heads.push({level:head[1]!.length,name:head[2]!,index});
    index+=line.length+1;
  }
  return heads.map((head,i)=>{
    const end=heads.slice(i+1).find(next=>next.level<=head.level)?.index??text.length;
    return part(text,at,head.name,'section',head.index,head.index+text.slice(head.index,end).trimEnd().length);
  });
}
export const knows=(path:string)=>/\.(?:sql|md)$/i.test(path)||!!GRAMMARS[extname(path).toLowerCase()];
/** The named parts of a file, or undefined for a kind of file it does not know. */
export async function codeMap(path:string,text:string):Promise<CodeMap|undefined> {
  const kind=extname(path).toLowerCase(),grammar=GRAMMARS[kind];
  if(text.length>MAX_TEXT)return undefined;
  if(kind==='.sql')return {language:'sql',parts:fromSql(text),broken:false};
  if(kind==='.md')return {language:'markdown',parts:fromMarkdown(text),broken:false};
  if(!grammar)return undefined;
  const tree=(await parserFor(grammar)).parse(text);
  if(!tree)return undefined;
  try{return {language:grammar,parts:fromTree(text,tree),broken:tree.rootNode.hasError};}finally{tree.delete();}
}
/** Whether a text begins with a comment of its language. */
export const isComment=(text:string,language:string)=>(/^(?:python|powershell|bash)$/.test(language)?/^(?:#(?!!)|<#)/:language==='sql'?/^(?:--|\/\*)/:language==='markdown'?/^<!--/:/^(?:\/\/|\/\*)/).test(text);
/** Where the comment directly above a part begins; the part itself when there is none. */
function withComment(text:string,start:number,language:string) {
  let top=start;
  while(top&&text[top-1]==='\n'){
    const above=text.lastIndexOf('\n',top-2)+1,line=text.slice(above,top).trim(),opener=line.endsWith('*/')?'/*':line.endsWith('#>')?'<#':'';
    const from=opener?text.lastIndexOf('\n',text.lastIndexOf(opener,top))+1:above;
    if(from>=top||!isComment(text.slice(from,top).trimStart(),language))break;
    top=from;
  }
  return top;
}
const plain=(name:string)=>name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
export type Located=Part&{top:number;language:string};
function candidates(map:CodeMap,wanted:string):Part[] {
  const lower=wanted.toLowerCase(),line=Number(/@(\d+)$/.exec(wanted)?.[1]);
  if(line)return candidates(map,wanted.replace(/@\d+$/,'')).filter(one=>one.line===line);
  const exact=map.parts.filter(one=>one.name===wanted),ends=map.parts.filter(one=>one.name.endsWith('.'+wanted)),loose=map.parts.filter(one=>one.name.toLowerCase()===lower||one.name.toLowerCase().endsWith('.'+lower));
  return [exact,ends,loose].find(list=>list.length)??[];
}
/** Finds one part by its name (parse, Reader.parse, dbo.usp_Name, a heading, parse@40 for the one at line 40). Two that fit are an error that names both.
 * top is where the comment above it begins. */
export async function findPart(path:string,text:string,name:string):Promise<Located> {
  if(typeof name!=='string'||!name.trim())throw new Error('symbol must be a name');
  const map=await codeMap(path,text);
  if(!map)throw new Error('symbol is not possible in this kind of file; use old_text');
  const given=name.trim(),asGiven=candidates(map,given),wanted=asGiven.length?given:given.replace(/::|#(?=\w)/g,'.').replace(/\(\)$/,'').replace(/^#+\s+/,''),found=asGiven.length?asGiven:candidates(map,wanted);
  if(found.length===1)return {...found[0]!,top:withComment(text,found[0]!.start,map.language),language:map.language};
  if(found.length)throw new Error(`symbol found ${found.length} times, expected 1: ${found.slice(0,10).map(one=>`${one.name} (line ${one.line})`).join(', ')}; give a longer name or add the line, such as ${wanted.replace(/@\d+$/,'')}@${found[0]!.line}`);
  const key=plain(wanted),near=map.parts.filter(one=>plain(one.name).includes(key)||key.includes(plain(one.name.split('.').at(-1)!))).slice(0,8);
  throw new Error(`symbol found 0 times: ${wanted}${near.length?'; similar: '+near.map(one=>`${one.name} (line ${one.line})`).join(', '):`; the file has ${map.parts.slice(0,15).map(one=>one.name).join(', ')||'no named parts'}`}`);
}
/** The smallest part around a line. */
export const partAt=(map:CodeMap,line:number)=>map.parts.filter(one=>one.line<=line&&one.last>=line).sort((a,b)=>(a.last-a.line)-(b.last-b.line))[0];
