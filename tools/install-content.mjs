import {createHash} from 'node:crypto';
import {readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';

const root=resolve(process.argv[2]);
const entries=[];
for(const file of readdirSync(root,{recursive:true,withFileTypes:true})){
 if(!file.isFile())continue;
 const path=join(file.parentPath,file.name),name=relative(root,path).replaceAll('/','\\').toLowerCase();
 if(/^(desktop|installer|secrets|\.git[^\\]*)\\/.test(name)||name==='.install-content.sha256')continue;
 entries.push(name+'='+createHash('sha256').update(readFileSync(path)).digest('hex'));
}
writeFileSync(join(root,'.install-content.sha256'),'\ufeff'+entries.sort().join('\r\n')+'\r\n');
console.log('Installer content manifest: '+entries.length+' files');
