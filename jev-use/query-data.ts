import {createReadStream} from 'node:fs';
import {extname} from 'node:path';
import {guardPath} from './read-text-file.js';
import {decodeText,markOfFile,readBounded} from './file-io.js';

type Row=Record<string,unknown>;
type Condition={field:string;op:string;value?:unknown};
type Metric={op:string;field?:string};
type Source={rows:AsyncIterable<Row>;columns?:string[];notes:Record<string,unknown>};
export type QueryOptions={path:string;format?:string;sheet?:string;rows_path?:string;where?:Condition[];select?:string[];group_by?:string[];metrics?:Metric[];sort?:string[];limit?:number;offset?:number;allowedRoots?:string[]};
const FORMATS:Record<string,string>={'.json':'json','.jsonl':'jsonl','.ndjson':'jsonl','.csv':'csv','.tsv':'csv','.xlsx':'xlsx'};
const MAX_JSON=256*1024*1024,MAX_XLSX=25*1024*1024,MAX_RECORD=32*1024*1024,MAX_GROUPS=100_000,MAX_OUTPUT=48*1024,MAX_CELL=2000;

const own=(value:unknown,key:string)=>value!==null&&typeof value==='object'&&Object.hasOwn(value,key)?(value as Row)[key]:undefined;
const pick=(row:unknown,field:string)=>own(row,field)??(field.includes('.')?field.split('.').reduce<unknown>(own,row):undefined);
const numeric=(value:unknown)=>typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
const text=(value:unknown)=>typeof value==='string'?value:JSON.stringify(value)??'';
const empty=(value:unknown)=>value==null||value==='';
/** Numbers by size and before text, text by character, nothing last. */
function compare(a:unknown,b:unknown) {
  const none=Number(empty(a))-Number(empty(b));
  if(none||a==null||b==null)return none;
  const x=numeric(a),y=numeric(b),kinds=Number(isNaN(x))-Number(isNaN(y));
  if(kinds)return kinds;
  if(!isNaN(x))return x-y;
  const s=text(a),t=text(b);
  return s<t?-1:s>t?1:0;
}
// Text against text is exact, so "007" is not 7; a number also finds the text of a CSV cell.
const equal=(a:unknown,b:unknown)=>a==null||b==null?a==null&&b==null:typeof b==='number'?numeric(a)===b:text(a)===text(b);
const ordered=(a:unknown,b:unknown,test:(order:number)=>boolean)=>a!=null&&a!==''&&isNaN(numeric(a))===isNaN(numeric(b))&&test(compare(a,b));
const contains=(a:unknown,b:unknown)=>a!=null&&text(a).toLowerCase().includes(text(b).toLowerCase());
const OPS:Record<string,(a:unknown,b:unknown)=>boolean>={
  eq:equal,ne:(a,b)=>!equal(a,b),contains,not_contains:(a,b)=>!contains(a,b),
  gt:(a,b)=>ordered(a,b,o=>o>0),gte:(a,b)=>ordered(a,b,o=>o>=0),lt:(a,b)=>ordered(a,b,o=>o<0),lte:(a,b)=>ordered(a,b,o=>o<=0),
  in:(a,b)=>(b as unknown[]).some(item=>equal(a,item)),exists:(a,b)=>(a!=null&&a!=='')===(b!==false),
};

async function* lines(path:string,ansi:boolean) {
  const decoder=new TextDecoder((await markOfFile(path)),{fatal:true});
  let rest='';
  for await(const chunk of createReadStream(path,{highWaterMark:1024*1024})){
    const parts=(rest+(ansi?decodeText(chunk).text:decoder.decode(chunk,{stream:true}))).split('\n');
    rest=parts.pop()!;
    if(rest.length>MAX_RECORD)throw new Error('A line exceeds 32 MiB');
    for(const line of parts)yield line.endsWith('\r')?line.slice(0,-1):line;
  }
  if(!ansi)rest+=decoder.decode();
  if(rest)yield rest;
}
/** The cells of one CSV record, or undefined while a quoted cell is still open. */
function cells(record:string,delimiter:string):string[]|undefined {
  if(!record.includes('"'))return record.split(delimiter);
  const out:string[]=[];
  for(let at=0;;){
    if(record[at]!=='"'){
      const end=record.indexOf(delimiter,at);
      if(end<0){out.push(record.slice(at));return out;}
      out.push(record.slice(at,end));at=end+1;continue;
    }
    let end=record.indexOf('"',at+1);
    while(end>=0&&record[end+1]==='"')end=record.indexOf('"',end+2);
    if(end<0)return undefined;
    const next=record.indexOf(delimiter,end);
    out.push(record.slice(at+1,end).replaceAll('""','"')+record.slice(end+1,next<0?undefined:next));
    if(next<0)return out;
    at=next+1;
  }
}
async function* records(path:string,ansi:boolean) {
  let delimiter='',open:string[]=[],size=0;
  for await(const line of lines(path,ansi)){
    delimiter||=[',',';','\t','|'].reduce((best,item)=>line.split(item).length>line.split(best).length?item:best);
    if(open.length){open.push(line);size+=line.length;if(size>MAX_RECORD)throw new Error('A quoted CSV cell never closes');if(!line.includes('"'))continue;}
    else if(!line)continue;
    const row=cells(open.length?open.join('\n'):line,delimiter);
    if(row){open=[];size=0;yield row;}
    else if(!open.length)open=[line];
  }
  if(open.length)throw new Error('A quoted CSV cell never closes');
}
/** The first row names the columns; an empty or repeated name gets its column number. */
function header(names:string[]) {
  const seen=new Set<string>();
  return names.map((name,i)=>{const plain=name.trim(),key=!plain||seen.has(plain)?(plain||'column')+'_'+(i+1):plain;seen.add(key);return key;});
}
const toRow=(columns:string[],values:unknown[])=>Object.fromEntries(columns.map((name,i)=>[name,values[i]??null]));
const asRow=(value:unknown):Row=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Row:{value};

async function csv(path:string,ansi:boolean):Promise<Source> {
  const all=records(path,ansi),first=await all.next(),columns=header(first.done?[]:first.value);
  return {columns,notes:{},rows:(async function*(){for await(const values of all)yield toRow(columns,values);})()};
}
function jsonl(path:string,ansi:boolean):Source {
  const notes={invalid_lines:0};
  return {notes,rows:(async function*(){
    for await(const line of lines(path,ansi)){
      if(!line.trim())continue;
      let value:unknown;
      try{value=JSON.parse(line);}catch{notes.invalid_lines++;continue;}
      yield asRow(value);
    }
  })()};
}
async function json(path:string,rowsPath?:string):Promise<Source> {
  const root:unknown=JSON.parse(decodeText(await readBounded(path,MAX_JSON,'JSON file exceeds 256 MiB')).text);
  const found=rowsPath===undefined?root:pick(root,rowsPath);
  if(found===undefined)throw new Error('rows_path not found; top level holds: '+Object.keys(asRow(root)).slice(0,50).join(', '));
  const arrays=Array.isArray(found)?[]:Object.keys(asRow(found)).filter(key=>Array.isArray(own(found,key))).slice(0,50);
  return {notes:arrays.length?{arrays_for_rows_path:arrays}:{},rows:(async function*(){for(const item of Array.isArray(found)?found:[found])yield asRow(item);})()};
}
function cellValue(value:any):unknown {
  if(value instanceof Date)return isNaN(value.getTime())?null:value.toISOString();
  if(value===null||typeof value!=='object')return value??null;
  if('result' in value)return cellValue(value.result);
  if('richText' in value)return value.richText.map((part:{text:string})=>part.text).join('');
  if('error' in value)return value.error;
  return 'text' in value?cellValue(value.text):null; // A formula without a saved result has no value.
}
async function xlsx(path:string,wanted?:string):Promise<Source> {
  const buffer=await readBounded(path,MAX_XLSX,'File exceeds 25 MiB'),{default:ExcelJS}=await import('exceljs'),workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const names=workbook.worksheets.map(item=>item.name),sheet=wanted===undefined?workbook.worksheets[0]:workbook.getWorksheet(wanted);
  if(!sheet)throw new Error('Sheet not found; available: '+names.join(', '));
  const read=(index:number)=>Array.from({length:sheet.columnCount},(_,c)=>cellValue(sheet.getRow(index).getCell(c+1).value));
  let top=1;
  while(top<sheet.rowCount&&read(top).every(value=>value==null))top++;
  const columns=header(read(top).map(value=>value==null?'':text(value)));
  return {columns,notes:{sheet:sheet.name,sheets:names},rows:(async function*(){
    for(let r=top+1;r<=sheet.rowCount;r++){const values=read(r);if(values.some(value=>value!=null))yield toRow(columns,values);}
  })()};
}

type Tally={n:number;sum:number;min:unknown;max:unknown};
const metricName=(m:Metric)=>m.op==='count'&&!m.field?'count':m.op+'_'+m.field;
function groups(by:string[],metrics:Metric[]) {
  const all=new Map<string,{keys:unknown[];tallies:Tally[]}>();
  if(!by.length)all.set('[]',{keys:[],tallies:metrics.map(()=>({n:0,sum:0,min:null,max:null}))});
  return {
    add(row:Row) {
      const keys=by.map(field=>pick(row,field)??null),id=JSON.stringify(keys);
      let group=all.get(id);
      if(!group){
        if(all.size>=MAX_GROUPS)throw new Error('More than 100000 groups; group by fewer or coarser fields');
        all.set(id,group={keys,tallies:metrics.map(()=>({n:0,sum:0,min:null,max:null}))});
      }
      metrics.forEach((metric,i)=>{
        const tally=group.tallies[i]!,value=metric.field?pick(row,metric.field):1;
        if(value==null||value==='')return;
        if(metric.op==='sum'||metric.op==='avg'){const n=numeric(value);if(isNaN(n))return;tally.sum+=n;}
        if(metric.op==='min'&&(tally.min===null||compare(value,tally.min)<0))tally.min=value;
        if(metric.op==='max'&&(tally.max===null||compare(value,tally.max)>0))tally.max=value;
        tally.n++;
      });
    },
    rows:()=>[...all.values()].map(({keys,tallies})=>Object.fromEntries([...by.map((field,i)=>[field,keys[i]]),
      ...metrics.map((metric,i)=>{const t=tallies[i]!;return [metricName(metric),metric.op==='count'?t.n:!t.n?null:metric.op==='sum'?t.sum:metric.op==='avg'?t.sum/t.n:metric.op==='min'?t.min:t.max];})]) as Row),
  };
}
/** Keeps only the rows the answer can show, so sorting a large file needs little memory. */
function best(keep:number,sort:string[]) {
  const keys=sort.map(item=>item.startsWith('-')?{field:item.slice(1),sign:-1}:{field:item,sign:1});
  let kept:Row[]=[];
  const order=(a:Row,b:Row)=>{for(const {field,sign} of keys){const x=pick(a,field),y=pick(b,field),o=compare(x,y);if(o)return empty(x)||empty(y)?o:o*sign;}return 0;};
  const trim=()=>{kept=kept.sort(order).slice(0,keep);};
  return {
    add(row:Row){if(keys.length){kept.push(row);if(kept.length>keep*2+1000)trim();}else if(kept.length<keep)kept.push(row);},
    rows(){if(keys.length)trim();return kept;},
  };
}
function page(rows:Row[],offset:number,matched:number,select?:string[]) {
  const out:Row[]=[];
  let size=0,clipped=false;
  for(const row of rows.slice(offset)){
    const shown=Object.fromEntries((select??Object.keys(row)).map(field=>{
      const value=pick(row,field)??null,full=text(value);
      if(full.length<=MAX_CELL)return [field,value];
      clipped=true;return [field,full.slice(0,MAX_CELL)+'...'];
    }));
    size+=Buffer.byteLength(JSON.stringify(shown));
    if(size>MAX_OUTPUT&&out.length)break;
    out.push(shown);
  }
  const next=offset+out.length;
  return {rows:out,next_offset:out.length&&next<matched?next:null,values_clipped:clipped};
}
function check(o:QueryOptions) {
  const list=(value:unknown,name:string)=>{if(value!==undefined&&(!Array.isArray(value)||value.length>50||value.some(item=>typeof item!=='string'||!item)))throw new Error('Invalid '+name);};
  list(o.select,'select');list(o.group_by,'group_by');list(o.sort,'sort');
  for(const [name,value] of [['where',o.where],['metrics',o.metrics]] as const)if(value!==undefined&&(!Array.isArray(value)||value.length>50))throw new Error('Invalid '+name);
  for(const item of o.where??[]){
    if(typeof item?.field!=='string'||!Object.hasOwn(OPS,item.op))throw new Error('where needs field and op, one of '+Object.keys(OPS).join(', '));
    if(item.op==='in'&&!Array.isArray(item.value))throw new Error('op in needs a list as value');
    if(item.op!=='exists'&&item.value===undefined)throw new Error('where on '+item.field+' needs value');
  }
  for(const item of o.metrics??[])if(!['count','sum','avg','min','max'].includes(item?.op)||item.op!=='count'&&typeof item.field!=='string')throw new Error('metrics need op count, sum, avg, min or max, and a field');
  const limit=o.limit??50,offset=o.offset??0;
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw new Error('Invalid limit');
  if(!Number.isSafeInteger(offset)||offset<0||offset>1_000_000)throw new Error('Invalid offset');
  return {limit,offset};
}
function checkColumns(o:QueryOptions,columns:string[]|undefined,grouped:boolean) {
  if(!columns)return;
  const used=[...(o.where??[]).map(item=>item.field),...(o.group_by??[]),...(o.metrics??[]).flatMap(item=>item.field??[]),...(grouped?[]:[...(o.select??[]),...(o.sort??[]).map(item=>item.replace(/^-/,''))])];
  const unknown=used.find(field=>!columns.includes(field));
  if(unknown!==undefined)throw new Error('No column '+JSON.stringify(unknown)+'; columns: '+columns.slice(0,100).join(', '));
}

async function run(o:QueryOptions,path:string,format:string,ansi:boolean) {
  const {limit,offset}=check(o),grouped=!!(o.group_by?.length||o.metrics?.length);
  const source=format==='csv'?await csv(path,ansi):format==='jsonl'?jsonl(path,ansi):format==='json'?await json(path,o.rows_path):await xlsx(path,o.sheet);
  checkColumns(o,source.columns,grouped);
  const tally=grouped?groups(o.group_by??[],o.metrics?.length?o.metrics:[{op:'count'}]):undefined;
  const top=best(offset+limit,o.sort??[]),tests=(o.where??[]).map(item=>({...item,test:OPS[item.op]!}));
  let scanned=0,matched=0;
  for await(const row of source.rows){
    scanned++;
    if(!tests.every(item=>item.test(pick(row,item.field),item.value)))continue;
    matched++;
    (tally??top).add(row);
  }
  const grouping=tally?.rows();
  grouping?.forEach(row=>top.add(row));
  return {status:'done',path,format,...source.notes,columns:source.columns?.slice(0,200),rows_scanned:scanned,rows_matched:matched,groups:grouping?.length,
    ...page(top.rows(),offset,grouping?.length??matched,o.select),decisions:0};
}
/** Filters, sorts, counts and groups the rows of a data file. CSV and JSONL are streamed. */
export async function queryData(o:QueryOptions) {
  check(o);
  const path=await guardPath(o.path,o.allowedRoots,'NEXUS_READ_ROOTS'),format=o.format??FORMATS[extname(path).toLowerCase()];
  if(!format||!Object.values(FORMATS).includes(format))throw new Error('Give format: json, jsonl, csv or xlsx');
  try{return await run(o,path,format,false);}
  catch(error){
    // An ANSI file, as Excel saves CSV on Windows: read it again as windows-1252.
    if((error as NodeJS.ErrnoException).code!=='ERR_ENCODING_INVALID_ENCODED_DATA')throw error;
    return run(o,path,format,true);
  }
}
