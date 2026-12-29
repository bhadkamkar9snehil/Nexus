// The text side of change_files: finds the text to change, says why it does not fit, and shows what changed line by line.

const lineOf=(text:string,at:number)=>{let line=1;for(let i=text.indexOf('\n');i>=0&&i<at;i=text.indexOf('\n',i+1))line++;return line;};
const short=(text:string)=>JSON.stringify(text.length>160?text.slice(0,160)+'...':text);
const flat=(line:string)=>line.trim().replace(/\s+/g,' ');
const linesOf=(text:string)=>text.split(/\r?\n/);

/** Matches across line ends, so text copied from a Windows file as plain lines still fits. Every changed place keeps the line ends the file has there. */
export function replaceText(text:string,from:string,to:string):{text:string;at:number[]} {
  const pattern=from.replaceAll('\r\n','\n').replace(/[\\^$.*+?()[\]{}|]/g,'\\$&').replaceAll('\n','\\r?\\n'),plain=to.replaceAll('\r\n','\n');
  const windows=(text.match(/\r\n/g)?.length??0)*2>(text.match(/\n/g)?.length??0),at:number[]=[];
  const result=text.replace(new RegExp(pattern,'g'),(found,index:number)=>{
    at.push(index);
    const crlf=found.includes('\n')?found.includes('\r\n'):windows;
    return crlf?plain.replaceAll('\n','\r\n'):plain;
  });
  return {text:result,at};
}
export const linesAt=(text:string,at:number[])=>at.slice(0,10).map(index=>lineOf(text,index));

/** The line where most lines of the wanted text stand in the right order, or undefined. */
function bestStart(file:string[],wanted:string[]) {
  const places=new Map<string,number[]>(),votes=new Map<number,number>();
  for(const [index,line] of file.entries()){const list=places.get(line);if(!list)places.set(line,[index]);else if(list.length<50)list.push(index);}
  for(const [offset,line] of wanted.entries())if(line.length>2)for(const place of places.get(line)??[])votes.set(place-offset,(votes.get(place-offset)??0)+1);
  return [...votes].sort((a,b)=>b[1]-a[1]||a[0]-b[0])[0]?.[0];
}
/** For wanted text of which no line is in the file: the line that shares most words with its longest line. */
function likeliest(file:string[],wanted:string[]) {
  const words=(line:string)=>new Set(line.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
  const offset=wanted.reduce((best,line,index)=>line.length>wanted[best]!.length?index:best,0),target=words(wanted[offset]!);
  let best=0.5,start:number|undefined;
  for(const [index,line] of file.entries()){
    const have=words(line),shared=[...have].filter(word=>target.has(word)).length,score=shared/Math.max(1,have.size+target.size-shared);
    if(score>best){best=score;start=index-offset;}
  }
  return start;
}
/** Says what stands in the file where the wanted text was probably meant, so the next call fits. */
export function whyMissing(text:string,from:string,to:string) {
  if(to.trim().length>7&&replaceText(text,to,to).at.length)return `new_text is already there at line ${linesAt(text,replaceText(text,to,to).at)[0]}, so this edit may have been made before`;
  if(text.length>4_000_000)return 'the file is too large to look for a similar place';
  const raw=linesOf(text),file=raw.map(flat),wanted=linesOf(from),lines=wanted.map(flat);
  const start=bestStart(file,lines)??likeliest(file,lines);
  if(start===undefined)return 'nothing similar is in the file';
  const different=lines.findIndex((line,index)=>line!==file[start+index]);
  if(different<0){
    const at=wanted.findIndex((line,index)=>line!==raw[start+index]);
    return at<0?`only the spaces around it differ from the text at line ${start+1}`:`only spaces differ: line ${start+at+1} is ${short(raw[start+at]!)}, old_text has ${short(wanted[at]!)}`;
  }
  return `closest place is line ${Math.max(1,start+1)}; line ${start+different+1} is ${short(raw[start+different]??'(outside the file)')}, old_text has ${short(wanted[different]!)}`;
}

type Block={from:number;to:number;at:number;end:number};
/** Lines that occur once on both sides and in the same order hold the two texts together; what lies between them changed. */
function anchors(a:string[],b:string[],block:Block) {
  const once=(lines:string[],from:number,to:number)=>{
    const seen=new Map<string,number>();
    for(let i=from;i<to;i++)seen.set(lines[i]!,seen.has(lines[i]!)?-1:i);
    return seen;
  };
  const right=once(b,block.at,block.end),pairs:{i:number;j:number;before?:any}[]=[],piles:typeof pairs=[];
  for(const [line,i] of once(a,block.from,block.to)){const j=right.get(line)??-1;if(i>=0&&j>=0)pairs.push({i,j});}
  for(const pair of pairs.sort((x,y)=>x.i-y.i)){
    let low=0,high=piles.length;
    while(low<high){const middle=low+high>>1;if(piles[middle]!.j<pair.j)low=middle+1;else high=middle;}
    pair.before=piles[low-1];piles[low]=pair;
  }
  const chain:{i:number;j:number}[]=[];
  for(let pair:any=piles.at(-1);pair;pair=pair.before)chain.unshift(pair);
  return chain;
}
function changedBlocks(a:string[],b:string[]) {
  const found:Block[]=[],open:Block[]=[{from:0,to:a.length,at:0,end:b.length}];
  while(open.length){
    const block={...open.pop()!};
    while(block.from<block.to&&block.at<block.end&&a[block.from]===b[block.at]){block.from++;block.at++;}
    while(block.from<block.to&&block.at<block.end&&a[block.to-1]===b[block.end-1]){block.to--;block.end--;}
    if(block.from===block.to&&block.at===block.end)continue;
    const chain=anchors(a,b,block);
    if(!chain.length){found.push(block);continue;}
    let {from,at}=block;
    for(const {i,j} of [...chain,{i:block.to,j:block.end}]){open.push({from,to:i,at,end:j});from=i+1;at=j+1;}
  }
  return found.sort((x,y)=>x.from-y.from||x.at-y.at);
}
/** Unified diff with two lines around each change. */
export function difference(path:string,before:string|null,after:string|null) {
  const split=(text:string|null)=>text?text.replace(/\n$/,'').split('\n'):[],a=split(before),b=split(after),blocks=changedBlocks(a,b);
  const added=blocks.reduce((sum,block)=>sum+block.end-block.at,0),removed=blocks.reduce((sum,block)=>sum+block.to-block.from,0);
  const groups:Block[][]=[];
  for(const block of blocks){const last=groups.at(-1);if(last&&block.from-last.at(-1)!.to<=4)last.push(block);else groups.push([block]);}
  const out=[`--- ${before===null?'(new file)':path}`,`+++ ${after===null?'(deleted)':path}`];
  for(const group of groups){
    const first=group[0]!,last=group.at(-1)!,lead=Math.min(2,first.from),tail=Math.min(2,a.length-last.to);
    out.push(`@@ -${first.from-lead+1},${last.to-first.from+lead+tail} +${first.at-lead+1},${last.end-first.at+lead+tail} @@`);
    let from=first.from-lead;
    for(const block of group){
      for(;from<block.from;from++)out.push(' '+a[from]);
      for(;from<block.to;from++)out.push('-'+a[from]);
      for(let i=block.at;i<block.end;i++)out.push('+'+b[i]);
    }
    for(let i=0;i<tail;i++)out.push(' '+a[from+i]);
  }
  return {added,removed,lines:blocks.slice(0,10).map(block=>block.at+1),diff:out.join('\n').replaceAll('\r','')+'\n'};
}
