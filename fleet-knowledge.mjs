// Local project blackboard. SQLite is bundled with Node; no external database or agent runtime.
import {peersFolder} from './data-folder.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {validProject} from './fleet-policy.mjs';
const dir=root=>peersFolder(root);
const kinds=['fact','constraint','decision','blocker','assumption','lesson','evidence'];
const states=['verified','proposal','uncertain'];
const str=(v,max,label)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('Invalid '+label);return v.trim()};
const projectId=v=>{if(!validProject(v))throw Error('Valid project ID required');return v};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const peer=/^[a-zA-Z0-9_.-]{1,80}$/;
const secret=/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\b(?:api[_ -]?key|password|passwd|access[_ -]?token|secret|authorization)\s*[:=]\s*["']?[^\s,;]{6,})|\b(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{15,}|glpat-[a-zA-Z0-9_-]{12,}|AKIA[A-Z0-9]{16})\b|https?:\/\/[^\s/@]+:[^\s/@]+@/i;
export const containsContextSecret=s=>secret.test(String(s??''))||/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:xox[baprs]-|github_pat_|AIza)[A-Za-z0-9_-]{12,}/i.test(String(s??''));
const restrictedRecord=r=>containsContextSecret([r.title,r.body,r.source,r.author,r.task].join('\n'));
function checked(v,max,label){const s=str(v,max,label);if(containsContextSecret(s))throw Error('Do not store credentials in project knowledge');return s}
function use(root,fn){
 mkdirSync(dir(root),{recursive:true});
 const db=new DatabaseSync(join(dir(root),'fleet-knowledge.sqlite'));
 try{
  db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, context_chars INTEGER NOT NULL, peers TEXT NOT NULL); CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), created INTEGER NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL, author TEXT NOT NULL, task TEXT, supersedes TEXT REFERENCES records(id)); CREATE INDEX IF NOT EXISTS records_project_created ON records(project,created DESC,id); CREATE UNIQUE INDEX IF NOT EXISTS records_supersedes ON records(supersedes) WHERE supersedes IS NOT NULL;");
  if(!db.prepare('PRAGMA table_info(projects)').all().some(c=>c.name==='folder'))db.exec('ALTER TABLE projects ADD COLUMN folder TEXT');
  return fn(db);
 }finally{db.close()}
}
const parse=p=>p?{id:p.id,revision:p.revision,contextChars:p.context_chars,sharePeers:JSON.parse(p.peers),folder:p.folder??null,folderExists:p.folder?existsSync(p.folder):null}:null;
const folderOf=v=>{if(v==null||v==='')return null;if(typeof v!=='string'||v.length>260||/[\x00-\x1f]/.test(v)||!/^(?:[A-Za-z]:[\\/]|\/)/.test(v))throw Error('Project folder must be an absolute path on this device');return v};
const getProject=(db,id)=>parse(db.prepare('SELECT * FROM projects WHERE id=?').get(id));
export function projectPolicy(root,project){projectId(project);return existsSync(join(dir(root),'fleet-knowledge.sqlite'))?use(root,db=>getProject(db,project)):null}
export function listProjects(root){if(!existsSync(join(dir(root),'fleet-knowledge.sqlite')))return [];return use(root,db=>db.prepare('SELECT * FROM projects ORDER BY id').all().map(parse))}
export function configureProject(root,raw){
 const id=projectId(raw.id),contextChars=raw.contextChars??4000,sharePeers=raw.sharePeers??[],folder=folderOf(raw.folder);
 if(!Number.isInteger(contextChars)||contextChars<500||contextChars>10000||!Array.isArray(sharePeers)||sharePeers.length>24||sharePeers.some(p=>typeof p!=='string'||!peer.test(p)))throw Error('Invalid project context policy');
 return use(root,db=>{db.exec('BEGIN IMMEDIATE');try{
  const old=getProject(db,id),revision=old?.revision??0;
  if(raw.revision!==revision)throw Error('Project policy changed; refresh');
  const next=revision+1;
  db.prepare('INSERT INTO projects(id,revision,context_chars,peers,folder) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,context_chars=excluded.context_chars,peers=excluded.peers,folder=excluded.folder').run(id,next,contextChars,JSON.stringify([...new Set(sharePeers)].sort()),folder);
  db.exec('COMMIT');return getProject(db,id);
 }catch(e){db.exec('ROLLBACK');throw e}});
}
export function appendKnowledge(root,raw,{operator=false}={}){
 const project=projectId(raw.project),kind=raw.kind,state=raw.state??'proposal';
 if(!kinds.includes(kind)||!states.includes(state)||(!operator&&state==='verified'))throw Error('Only operator can mark a record verified');
 const title=checked(raw.title,180,'title'),body=checked(raw.body,3000,'record'),source=checked(raw.source,500,'source'),author=checked(raw.author??(operator?'operator':'local-agent'),80,'author'),task=raw.task==null?null:checked(raw.task,120,'task ID');
 const supersedes=raw.supersedes??null;
 if(supersedes!==null&&!uuid.test(supersedes))throw Error('Invalid superseded record ID');
 return use(root,db=>{db.exec('BEGIN IMMEDIATE');try{
  if(!getProject(db,project))throw Error('Configure project context before adding records');
  if(db.prepare('SELECT count(*) AS n FROM records WHERE project=?').get(project).n>=10000)throw Error('Project record limit reached');
  if(supersedes){const previous=db.prepare('SELECT project,state FROM records WHERE id=?').get(supersedes);if(!previous||previous.project!==project)throw Error('Superseded record must belong to this project');if(previous.state==='verified'&&state!=='verified')throw Error('Only verified replacement can supersede verified record')}
  const record={id:randomUUID(),project,created:Date.now(),kind,state,title,body,source,author,task,supersedes};
  db.prepare('INSERT INTO records(id,project,created,kind,state,title,body,source,author,task,supersedes) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(record));
  db.exec('COMMIT');return record;
 }catch(e){db.exec('ROLLBACK');throw e}});
}
const terms=s=>new Set(String(s??'').toLowerCase().match(/[a-z0-9_]{3,}/g)??[]);
function score(r,query){const q=terms(query),rterms=terms(r.title+' '+r.body+' '+r.source);let n=0;for(const t of q)if(rterms.has(t))n++;return n}
function rows(db,project,history){
 return db.prepare('SELECT r.*, EXISTS(SELECT 1 FROM records n WHERE n.supersedes=r.id) AS superseded FROM records r WHERE r.project=? '+(history?'':'AND NOT EXISTS(SELECT 1 FROM records n WHERE n.supersedes=r.id) ')+'ORDER BY r.created DESC,r.id DESC LIMIT 10000').all(project)
}
export function searchKnowledge(root,{project,query='',limit=30,history=false}){
 projectId(project);if(typeof query!=='string'||query.length>4000||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid knowledge search');
 return use(root,db=>{if(!getProject(db,project))throw Error('Unknown project');return rows(db,project,history).filter(r=>!restrictedRecord(r)).map(r=>({...r,relevance:score(r,query)})).filter(r=>!query.trim()||r.relevance>0).sort((a,b)=>b.relevance-a.relevance||b.created-a.created||a.id.localeCompare(b.id)).slice(0,limit)})
}
export function exportKnowledge(root,project,recordId){
 projectId(project);if(recordId!=null&&!uuid.test(recordId))throw Error('Invalid record ID');
 const records=recordId?use(root,db=>{if(!getProject(db,project))throw Error('Unknown project');const row=db.prepare('SELECT r.*, EXISTS(SELECT 1 FROM records n WHERE n.supersedes=r.id) AS superseded FROM records r WHERE r.project=? AND r.id=?').get(project,recordId);if(!row)throw Error('Record not found in project');if(restrictedRecord(row))throw Error('Record contains restricted data');return [row]}):searchKnowledge(root,{project,history:true,limit:100});
 const markdown=records.map(r=>'## '+r.title+'\n'+r.kind+' / '+r.state+(r.superseded?' / superseded':'')+'\n'+r.body+'\nSource: '+r.source+'\nAuthor: '+r.author+'\nRecorded: '+new Date(r.created).toISOString()+'\nTask: '+(r.task??'Not linked')+'\nRecord: '+r.id).join('\n\n');
 const row=recordId?records[0]:null;
 return {project,limit:recordId?1:100,markdown,...(row&&row.state==='verified'&&!row.superseded?{agent_gbrain_payload:{slug:'nexus/projects/'+project+'/'+row.id,content:markdown,content_origin:'tool_output',reason:'Verified Nexus project decision/evidence; preserve provenance'},gbrain_written:false}:{}),limitation:'Explicit export only. Review authorized agent GBrain destination before publishing; no automatic GBrain write.'};
}
// Mandatory records are complete; optional history can become a source reference.
function compactRecords(ranked,budget,mandatory,checkpoint){
 const selected=[],lines=[],seen=new Set();let chars=0,duplicates=0,excluded=0,pointers=0;
 const add=line=>{const need=line.length+(lines.length?2:0);if(chars+need>budget)return false;lines.push(line);chars+=need;return true};
 const full=r=>'['+r.kind+' / '+r.state+' / '+r.id+'] '+r.title+'\n'+r.body+'\nSource: '+r.source+' | '+r.author+' | '+new Date(r.created).toISOString();
 const key=r=>digest([r.kind,r.state,r.title,r.body,r.source,r.author,r.task]);
 const pending=[];
 for(const r of ranked.filter(mandatory)){
  if(restrictedRecord(r))throw Error('Verified constraint contains restricted data; replace it before dispatch');
  if(seen.has(key(r))){duplicates++;continue}
  if(!add(full(r)))throw Error('Context budget cannot fit all verified project constraints/blockers');
  selected.push(r.id);seen.add(key(r));
 }
 if(checkpoint&&containsContextSecret(checkpoint))throw Error('Checkpoint contains restricted data');
 if(checkpoint&&!add('[Recorded task checkpoint; not independent acceptance]\n'+checkpoint))throw Error('Context budget cannot fit authorized task checkpoint');
 for(const r of ranked.filter(r=>!mandatory(r))){
  const line=full(r);
  if(restrictedRecord(r)){excluded++;continue}
  if(seen.has(key(r))){duplicates++;continue}
  if(add(line)){selected.push(r.id);seen.add(key(r));continue}
  pending.push(r);
 }
 for(const r of pending){
  if(seen.has(key(r)))continue;
  if(add('[Reference only / '+r.kind+' / '+r.state+' / '+r.id+'] '+r.title+' | Source: '+r.source)){pointers++;selected.push(r.id);seen.add(key(r))}
 }
 return {selected,text:lines.join('\n\n'),chars,duplicates,excluded,pointers};
}
// Deterministic compact pack. No arbitrary file reads, no external inference or cross-project queries.
export function buildContext(root,{project,goal,acceptance,maxChars,taskIds=[],checkpoint=null}){
 projectId(project);if(!Number.isInteger(maxChars)||maxChars<0||maxChars>10000)throw Error('Invalid context budget');
 return use(root,db=>{
  const policy=getProject(db,project);if(!policy)throw Error('Unknown project');
  const budget=Math.min(policy.contextChars,maxChars),query=String(goal??'')+' '+String(acceptance??'');
  const taskSet=new Set(taskIds),mandatory=r=>r.state==='verified'&&['constraint','blocker'].includes(r.kind);
  const history=rows(db,project,true), scoped=history.filter(r=>r.state==='verified'||!r.task||taskSet.has(r.task));
  const active=scoped.filter(r=>!r.superseded);
  const ranked=active.map(r=>({...r,relevance:score(r,query),taskMatch:taskSet.has(r.task)}))
    .filter(r=>mandatory(r)||r.taskMatch||r.relevance>0||r.state==='verified'&&r.kind==='decision')
    .sort((a,b)=>Number(mandatory(b))-Number(mandatory(a))||Number(b.taskMatch)-Number(a.taskMatch)||Number(b.state==='verified')-Number(a.state==='verified')||b.relevance-a.relevance||b.created-a.created||a.id.localeCompare(b.id));
  const {selected,text,chars,duplicates,excluded,pointers}=compactRecords(ranked,budget,mandatory,checkpoint);
  const version=digest([project,policy.revision,selected,text]);
  return {project,policyRevision:policy.revision,version,text,recordIds:selected,chars,omitted:ranked.length-selected.length,budget,
    compaction:{superseded:scoped.length-active.length,duplicates,excluded,pointers,taskLinked:active.filter(r=>taskSet.has(r.task)).length}};
 });
}
