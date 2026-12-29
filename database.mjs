// One connection per database and process. Opening costs about sixty times more than a query, and every open and close creates and
// removes helper files that wake the other Nexus processes on this computer.
import {DatabaseSync} from 'node:sqlite';
import {statSync,writeFileSync} from 'node:fs';
const open=new Map();
const identity=file=>statSync(file,{throwIfNoEntry:false})?.ino;
export const signalOf=file=>file.replace(/\.sqlite$/,'.changed');
function close(file){const entry=open.get(file);open.delete(file);try{entry?.db.close()}catch{}}
process.once('exit',()=>{for(const file of [...open.keys()])close(file)});
function connect(file,prepare){
 const known=open.get(file);
 if(known){if(known.ino===identity(file))return known;close(file)} // the file was replaced
 const db=new DatabaseSync(file);
 try{prepare(db)}catch(e){db.close();throw e}
 const entry={db,ino:identity(file),depth:0,changes:db.prepare('SELECT total_changes() AS n'),version:db.prepare('PRAGMA data_version')};
 open.set(file,entry);return entry;
}
/** Runs `fn` with the shared connection. `prepare` sets a new connection up. Whoever watches the folder hears of it only when `fn` changed something. */
export function withDatabase(file,prepare,fn){
 const entry=connect(file,prepare),before=entry.depth?null:entry.told??0;
 entry.depth++;
 try{return fn(entry.db)}
 catch(e){if(entry.depth===1&&String(e.code).startsWith('ERR_SQLITE'))entry.broken=true;throw e}
 finally{
  entry.depth--;
  if(before!==null){
   const now=entry.changes.get().n;
   if(now!==before){entry.told=now;try{writeFileSync(signalOf(file),String(Date.now()))}catch{}}
   if(entry.broken)close(file);
  }
 }
}
/** Differs after every change by this process or another one. Undefined while this process has not opened the database. */
export function databaseVersion(file){
 const entry=open.get(file);if(!entry||entry.ino!==identity(file))return undefined;
 return entry.version.get().data_version+':'+entry.changes.get().n;
}
