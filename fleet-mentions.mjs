// Plain-text mentions target one local, enabled profile on an authenticated owner peer.
export function mentionNames(text){
 if(typeof text!=='string'||text.length>60000)return [];
 const clean=text.replace(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*(?:\r?\n[\s\S]*?^[ \t]*(?:`{3,}|~{3,})[^\r\n]*|[\s\S]*$)/gm,' ').replace(/`+[^`\r\n]*`+/g,' ');
 const names=new Set();
 for(const m of clean.matchAll(/(?:^|[\s(\[{])@([a-z0-9][a-z0-9_.-]{0,39})(?=$|[\s,;:!?)}\]]|\.(?=$|\s))/gi)){
   // A final sentence period is punctuation, not part of the agent ID.
   const name=m[1].toLowerCase().replace(/\.$/,'');
   if(name)names.add(name);
   if(names.size>=16)break;
 }
 return [...names];
}
export function resolveMention(text,profiles){
 const names=mentionNames(text);
 if(!names.length)return {status:'none'};
 const ids=names.map(name=>profiles.filter(p=>p.id===name||(p.aliases??[]).includes(name)));
 if(ids.some(matches=>matches.length!==1))return {status:'unresolved'};
 const selected=[...new Set(ids.flat().map(p=>p.id))];
 if(selected.length!==1)return {status:'ambiguous'};
 const p=profiles.find(p=>p.id===selected[0]);
 return p?.enabled?{status:'resolved',agent:p.id}:{status:'disabled'};
}
