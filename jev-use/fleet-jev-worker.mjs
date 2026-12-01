// One bounded process; reuse the existing Jev client and key routing. No MCP server or Hermes child.
import './node_modules/tsx/dist/loader.mjs';
import {readFile} from 'node:fs/promises';
import {readSavedKey} from './credential.mjs';
try{
 if(process.env.NEXUS_SEMANTIC_OUTBOUND!=='1')throw Error('Semantic inference disabled');
 const key=process.env.TYPESAFE_API_KEY||readSavedKey();
 if(key)process.env.TYPESAFE_API_KEY=key;
 process.env.TYPESAFE_LOG_LEVEL='off';
 const args=JSON.parse(await readFile(process.argv[2],'utf8'));
 const {semanticJudge}=await import('./semantic-intelligence.ts');
 const {withToolKey,requireJevKey}=await import('./key-routing.ts');
 withToolKey('jev_semantic_judge',()=>requireJevKey());
 const result=await withToolKey('jev_semantic_judge',()=>semanticJudge(args,()=>{}));
 process.stdout.write(JSON.stringify(result)+'\n');
}catch{process.stderr.write('Semantic routing unavailable\n');process.exitCode=1}
