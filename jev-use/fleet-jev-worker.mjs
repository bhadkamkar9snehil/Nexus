// One bounded process; reuse the existing Jev client and key routing. No MCP server or Hermes child.
import './node_modules/tsx/dist/loader.mjs';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
try{
 if(process.env.NEXUS_SEMANTIC_OUTBOUND!=='1')throw Error('Semantic inference disabled');
 if(!process.env.TYPESAFE_API_KEY&&existsSync(join(import.meta.dirname,'..','secrets','computeruse_1.xml'))){
  process.env.TYPESAFE_API_KEY=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(import.meta.dirname,'Read-ComputerUseKey.ps1')],{windowsHide:true,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();
 }
 process.env.TYPESAFE_LOG_LEVEL='off';
 const args=JSON.parse(await readFile(process.argv[2],'utf8'));
 const {semanticJudge}=await import('./semantic-intelligence.ts');
 const {withToolKey,requireJevKey}=await import('./key-routing.ts');
 withToolKey('jev_semantic_judge',()=>requireJevKey());
 const result=await withToolKey('jev_semantic_judge',()=>semanticJudge(args,()=>{}));
 process.stdout.write(JSON.stringify(result)+'\n');
}catch{process.stderr.write('Semantic routing unavailable\n');process.exitCode=1}
