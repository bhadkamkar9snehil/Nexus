// Refuses an edit that breaks a file which could be read before. Each language is parsed by its own parser, never run.
import {spawn} from 'node:child_process';
import {extname} from 'node:path';

export type Changed={path:string;before:string|null;after:string|null};
/** One message or null for each text; undefined when the language is not installed here. */
type Parser=(texts:string[])=>Promise<(string|null)[]|undefined>;

/** Sends the texts to a program as ASCII JSON and gets one message or null for each. Undefined when the program is missing or fails. */
function ask(command:string,args:string[],texts:string[]):Promise<(string|null)[]|undefined> {
  return new Promise(resolve=>{
    const child=spawn(command,args,{windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:15_000});
    let out='';
    child.on('error',()=>resolve(undefined));
    child.stdin.on('error',()=>{});
    child.stdout.on('data',chunk=>{out+=chunk;});
    child.on('close',()=>{
      try{const answer=JSON.parse(out);resolve(Array.isArray(answer)&&answer.length===texts.length?answer:undefined);}catch{resolve(undefined);}
    });
    child.stdin.end(JSON.stringify(texts).replace(/[\u007f-\uffff]/g,char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0')));
  });
}
const NODE="import {stripTypeScriptTypes as parse} from 'node:module';let s='';for await(const c of process.stdin)s+=c;console.log(JSON.stringify(JSON.parse(s).map(t=>{try{parse(t);return null}catch(e){return e.code==='ERR_INVALID_TYPESCRIPT_SYNTAX'?String(e.message).trim().slice(0,300):null}})))";
const PYTHON=`import ast, json, sys
def problem(text):
    try:
        ast.parse(text)
    except SyntaxError as error:
        return 'line %s: %s' % (error.lineno, error.msg)
    except Exception:
        return None
print(json.dumps([problem(text) for text in json.load(sys.stdin)]))`;
const POWERSHELL="$r=@(foreach($t in @([Console]::In.ReadToEnd()|ConvertFrom-Json|ForEach-Object{$_})){$e=$null;$k=$null;[void][Management.Automation.Language.Parser]::ParseInput([string]$t,[ref]$k,[ref]$e);if($e.Count){'line '+$e[0].Extent.StartLineNumber+': '+$e[0].Message}else{$null}});ConvertTo-Json -Compress -InputObject $r";
const program=(command:string,args:string[]):Parser=>texts=>ask(command,args,texts);
const inside=(parse:(text:string)=>string|null):Parser=>async texts=>texts.map(parse);
const json=inside(text=>{try{JSON.parse(text);return null;}catch(error){return (error as Error).message;}});
const yaml:Parser=async texts=>{
  const {parseAllDocuments}=await import('yaml');
  return texts.map(text=>[...parseAllDocuments(text) as Iterable<{errors:Error[]}>].flatMap(doc=>doc.errors)[0]?.message.split('\n')[0]??null);
};
const script=program(process.execPath,['--no-warnings','--input-type=module','-e',NODE]);
const python=program(process.platform==='win32'?'python':'python3',['-I','-W','ignore','-c',PYTHON]);
const powershell=program('powershell.exe',['-NoProfile','-NonInteractive','-Command',POWERSHELL]);
const PARSERS:[string[],Parser][]=[[['.json'],json],[['.yml','.yaml'],yaml],[['.js','.mjs','.cjs','.ts','.mts','.cts'],script],[['.py'],python],...(process.platform==='win32'?[[['.ps1','.psm1'],powershell] as [string[],Parser]]:[])];

/** One line for each file that was fine and would be broken, the files whose language could not be checked here, and those a parser judged.
 * A file that is new must be right too, except JSON, which may hold comments. */
export async function brokenBy(files:Changed[]):Promise<{problems:string[];unchecked:string[];judged:Set<string>}> {
  const unchecked:string[]=[],judged=new Set<string>(),found=await Promise.all(PARSERS.map(async([kinds,parser])=>{
    const mine=files.filter(file=>file.after!==null&&kinds.includes(extname(file.path).toLowerCase())&&(file.before!==null||kinds[0]!=='.json'));
    if(!mine.length)return [];
    const answers=await parser(mine.flatMap(file=>[file.after!,file.before??'']));
    if(!answers){unchecked.push(...mine.map(file=>file.path));return [];}
    for(const file of mine)judged.add(file.path);
    return mine.flatMap((file,index)=>answers[index*2]&&!answers[index*2+1]?[`${file.path}: the result has a syntax error: ${answers[index*2]}`]:[]);
  }));
  return {problems:found.flat(),unchecked,judged};
}
