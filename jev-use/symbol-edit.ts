// Edits that name a function, class, SQL procedure or Markdown section instead of repeating its old text.
import {findPart,isComment,type Located} from './code-map.js';
import {mostlyWindows} from './change-text.js';

export type PartEdit={symbol:string;new_text:string;place?:'replace'|'before'|'after'};
const indentOf=(line:string)=>/^[ \t]*/.exec(line)![0];
/** Whether only the first line lacks its indentation, as when text is copied from the name onwards. */
function onlyFirstIsBare(rest:string[],base:string) {
  const last=rest.at(-1);
  if(last===undefined)return false;
  return /^\s*[}\])]/.test(last)?indentOf(last)===base:rest.every(line=>line.startsWith(base)&&indentOf(line).length>base.length);
}
/** Gives new text the indentation that the place has. */
export function fit(fresh:string,base:string) {
  const [first,...rest]=fresh.split('\n'),mine=indentOf(first!);
  if(mine===base)return fresh;
  if(!mine&&onlyFirstIsBare(rest.filter(line=>line.trim()),base))return base+fresh;
  return [first!,...rest].map(line=>!line.trim()?'':line.startsWith(mine)?base+line.slice(mine.length):line).join('\n');
}
/** In a file with mixed line ends, a line that stays keeps the end it has. */
function withEnds(fresh:string,old:string,end:(value:string)=>string) {
  if(!/\r\n/.test(old)||!/(?:^|[^\r])\n/.test(old))return end(fresh);
  const ends=new Map([...old.matchAll(/([^\r\n]*)(\r?\n)/g)].map(([,line,mark])=>[line!,mark!])),lines=fresh.split('\n');
  return lines.map((line,index)=>index===lines.length-1?line:line+(ends.get(line)??end('\n'))).join('');
}
type Place=Located&{alone:boolean;tail:string;next:number;clear:boolean};
/** What stands around a part: alone is false when code precedes it on its line, clear is false when code follows it. */
function around(text:string,part:Located):Place {
  const end=text.indexOf('\n',part.end),next=end<0?text.length:end+1,tail=text.slice(part.end,next);
  return {...part,alone:!part.start||text[part.start-1]==='\n',tail,next,clear:/^[ \t]*[;,]?[ \t]*(?:(?:\/\/|#|--|\/\*)[^\r\n]*)?\r?\n?$/.test(tail)};
}
const blankAbove=(text:string,at:number)=>/\n[ \t]*\r?\n$/.test(text.slice(Math.max(0,at-300),at));
const blankBelow=(text:string,at:number)=>/^[ \t]*\r?\n/.test(text.slice(at,at+300));

function removed(text:string,part:Place) {
  if(!part.alone||!part.clear)return text.slice(0,part.start)+text.slice(part.end);
  let next=part.next;
  if((!part.top||blankAbove(text,part.top))&&blankBelow(text,next))next=text.indexOf('\n',next)+1;
  return text.slice(0,part.top)+text.slice(next);
}
function replaced(text:string,part:Place,fresh:string,end:(value:string)=>string) {
  // New text that brings its own comment replaces the old comment too.
  const start=part.alone&&isComment(fresh.trimStart(),part.language)?part.top:part.start;
  const mark=/[,;]$/.exec(fresh)?.[0],body=mark&&part.tail.trimStart().startsWith(mark)?fresh.slice(0,-1):fresh;
  const placed=part.alone?fit(body,indentOf(text.slice(part.start,part.end))):body.trimStart();
  return text.slice(0,start)+withEnds(placed,text.slice(start,part.end),end)+text.slice(part.end);
}
function inserted(text:string,part:Place,fresh:string,before:boolean,end:(value:string)=>string) {
  if(before?!part.alone:!part.clear)throw new Error('symbol shares its line with other code; use old_text');
  const sql=part.language==='sql',gap=sql?'GO\n':blankAbove(text,part.top)||blankBelow(text,part.next)?'\n':'';
  const body=fit(fresh,part.alone?indentOf(text.slice(part.start,part.end)):'');
  if(before)return text.slice(0,part.top)+end(body+'\n'+gap)+text.slice(part.top);
  const open=!part.tail.endsWith('\n'); // The part ends the file, without a line end.
  return text.slice(0,part.next)+end((open?'\n':'')+gap+body+(open?'':'\n'))+text.slice(part.next);
}
/** Replaces a part, removes it (new_text ""), or puts new text before or after it. Spacing and line ends follow the file. */
export async function editPart(path:string,text:string,{symbol,new_text,place='replace'}:PartEdit) {
  const part=around(text,await findPart(path,text,symbol)),windows=mostlyWindows(text);
  const end=(value:string)=>windows?value.replaceAll('\n','\r\n'):value;
  let fresh=new_text.replaceAll('\r\n','\n').replace(/^(?:[ \t]*\n)+/,'').trimEnd();
  if(part.language==='sql')fresh=fresh.replace(/\n[ \t]*GO[ \t]*;?$/i,'').trimEnd();
  if(fresh)return place==='replace'?replaced(text,part,fresh,end):inserted(text,part,fresh,place==='before',end);
  if(place!=='replace')throw new Error('new_text must hold what to put there');
  return removed(text,part);
}
