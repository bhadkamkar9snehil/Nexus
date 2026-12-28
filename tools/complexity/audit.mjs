// Development-only AST audit. No source is executed; no package installation or network calls.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, posix, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const args=process.argv.slice(2);
const option=(key,fallback)=>args.includes(key)?args[args.indexOf(key)+1]:fallback;
const root=resolve(option('--root',join(here,'../..')));
const run=(exe,argv,input)=>execFileSync(exe,argv,{cwd:root,input,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024,timeout:90000});
const git=(...argv)=>run('git',argv).trim();
const typescript=process.env.NEXUS_AUDIT_TYPESCRIPT||join(root,'jev-use/node_modules/typescript');
const ts=await import(pathToFileURL(join(typescript,'dist/ast/index.js')).href);
const {API}=await import(pathToFileURL(join(typescript,'dist/api/sync/api.js')).href);
const K=ts.SyntaxKind;
// PowerShell 5.1 and the C# project need Windows. Elsewhere those languages are reported as not analysed.
const windows=process.platform==='win32';
const decisions=new Set([K.IfStatement,K.ForStatement,K.ForInStatement,K.ForOfStatement,K.WhileStatement,K.DoStatement,K.CaseClause,K.CatchClause,K.ConditionalExpression]);
const ops=new Set([K.AmpersandAmpersandToken,K.BarBarToken,K.QuestionQuestionToken,K.AmpersandAmpersandEqualsToken,K.BarBarEqualsToken,K.QuestionQuestionEqualsToken]);
const include=f=>/\.(mjs|js|ts|tsx|ps1|cs)$/.test(f)&&!/(^|\/)(dist|bundled|node_modules|upstream|bin|obj)\//i.test(f)&&!(f.endsWith('.ps1')&&f.includes('/fixtures/'))&&!/(^tests\/|^tools\/complexity\/|\.test\.|\.spec\.|\.d\.ts$|Tests\.ps1$)/i.test(f);
const language=f=>f.endsWith('.ps1')?'PowerShell':f.endsWith('.cs')?'C#':'JS/TS';
function sources(rev){
  const paths=rev==='worktree'?git('ls-files','-z','-c','-o','--exclude-standard'):git('ls-tree','-r','-z','--name-only',rev);
  const files=[...new Set(paths.split('\0').filter(include))].sort();
  if(rev==='worktree')return Object.fromEntries(files.filter(f=>existsSync(join(root,f))).map(f=>[f,readFileSync(join(root,f),'utf8')]));
  const buf=execFileSync('git',['cat-file','--batch'],{cwd:root,input:files.map(f=>rev+':'+f).join('\n')+'\n',maxBuffer:32*1024*1024,windowsHide:true,timeout:30000});
  let p=0;const result={};
  for(const f of files){const e=buf.indexOf(10,p),len=Number(buf.subarray(p,e).toString().split(' ').at(-1));if(!Number.isFinite(len))throw Error('Missing source: '+f);result[f]=buf.subarray(e+1,e+1+len).toString('utf8');p=e+len+2;}
  return result;
}
function jsMetrics(files){
  const scopes=[],graph={},errors=[],api=new API({});
  for(const [f,s] of Object.entries(files)){
    const lease=api.createSourceFile(join(root,f),s),sf=lease.sourceFile;
    if(api.transpileModule(s,{fileName:join(root,f),reportDiagnostics:true}).diagnostics?.length)errors.push(f);
    graph[f]=[];
    const line=n=>sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1;
    const metric=(body)=>{
      let cc=1,depth=0;
      function visit(n,d){
        if(n!==body&&ts.isFunctionLike(n)&&n.body)return;
        const branch=decisions.has(n.kind);
        if(branch||ts.isBinaryExpression(n)&&ops.has(n.operatorToken.kind))cc++;
        if(branch)d++;
        depth=Math.max(depth,d);n.forEachChild(c=>visit(c,d));
      }
      visit(body,0);return {cc,depth};
    };
    function walk(n){
      if(ts.isFunctionLike(n)&&n.body){
        const name=n.name?.getText(sf)||n.parent?.name?.getText(sf)||(ts.isCallExpression(n.parent)?n.parent.expression.getText(sf).slice(0,70)+' callback':'anonymous');
        scopes.push({file:f,name,line:line(n),loc:sf.getLineAndCharacterOfPosition(n.end).line-line(n)+2,...metric(n.body)});
      }
      if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)){
        const p=n.moduleSpecifier?.text;
        if(p?.startsWith('.')){
          const q=posix.normalize(posix.join(posix.dirname(f),p));
          const target=[q,q.replace(/\.js$/,'.ts'),q.replace(/\.js$/,'.tsx'),q+'.ts',q+'.tsx',q+'.mjs'].find(x=>Object.hasOwn(files,x));
          if(target)graph[f].push(target);
        }
      }
      n.forEachChild(walk);
    }
    walk(sf);const top=metric(sf);if(top.cc>1)scopes.push({file:f,name:'<module>',line:1,loc:s.split(/\r?\n/).length,...top});
    lease.dispose();
  }
  api.close();
  // Strongly connected components: report static cycles, including type imports.
  const seen=new Set(),order=[];
  function finish(f){if(seen.has(f))return;seen.add(f);for(const g of graph[f])finish(g);order.push(f);}
  for(const f of Object.keys(graph))finish(f);
  const reverse=Object.fromEntries(Object.keys(graph).map(f=>[f,[]]));
  for(const [f,edges] of Object.entries(graph))for(const g of edges)reverse[g].push(f);
  seen.clear();const cycles=[];
  function collect(f,a){if(seen.has(f))return;seen.add(f);a.push(f);for(const g of reverse[f])collect(g,a);}
  for(const f of order.reverse()){if(seen.has(f))continue;const a=[];collect(f,a);if(a.length>1||graph[f].includes(f))cycles.push(a.sort());}
  return {scopes,cycles,errors};
}
function audit(rev){
  const files=sources(rev), groups={};
  for(const [f,s] of Object.entries(files))(groups[language(f)]??={})[f]=s;
  const js=jsMetrics(groups['JS/TS']||{});
  const ps=!windows?{errors:[],scopes:[]}:JSON.parse(run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(here,'powershell.ps1')],JSON.stringify(groups.PowerShell||{})));
  const cs=!windows?{errors:[],scopes:[]}:JSON.parse(run('dotnet',['run','--project',join(here,'Roslyn.csproj'),'--no-build','--no-launch-profile','--verbosity','quiet'],JSON.stringify(groups['C#']||{})).trim().split(/\r?\n/).at(-1));
  const report={rev,cycles:js.cycles,errors:[...js.errors,...ps.errors,...cs.errors],languages:{}};
  for(const [lang,scopes] of [['JS/TS',js.scopes],['PowerShell',ps.scopes],['C#',cs.scopes]]){
    const source=groups[lang]||{},occurrences={};
    for(const s of scopes){const key=s.file+'::'+s.name;s.key=key+'#'+(occurrences[key]=(occurrences[key]||0)+1);}
    report.languages[lang]={files:Object.keys(source).length,loc:Object.values(source).reduce((a,s)=>a+s.split(/\r?\n/).length,0),scopes:scopes.length,totalCC:scopes.reduce((a,s)=>a+s.cc,0),maxCC:Math.max(0,...scopes.map(s=>s.cc)),above10:scopes.filter(s=>s.cc>10).length,above20:scopes.filter(s=>s.cc>20).length,above50:scopes.filter(s=>s.cc>50).length,rows:scopes};
  }
  return report;
}
if(windows)run('dotnet',['build',join(here,'Roslyn.csproj'),'--verbosity','quiet','--nologo']);
const current=audit(option('--ref','worktree'));
const base=audit(args.includes('--base')?option('--base'):git('merge-base','HEAD','refs/remotes/origin/main'));
const regressions=[];
for(const [lang,metrics] of Object.entries(current.languages)){
  const prev=new Map(base.languages[lang].rows.map(r=>[r.key,r]));
  for(const r of metrics.rows){
    const old=prev.get(r.key);
    if((!old&&r.cc>30)||(old&&r.cc>20&&r.cc>old.cc))regressions.push({language:lang,...r,previous:old?.cc??null});
  }
}
const newCycles=current.cycles.filter(a=>!base.cycles.some(b=>a.every(x=>b.includes(x))));
const failed=current.errors.length||base.errors.length||regressions.length||newCycles.length;
const result={current,base,regressions,newCycles,passed:!failed};
if(args.includes('--json'))console.log(JSON.stringify(result));
else{
  console.log('Nexus complexity audit: '+current.rev+' vs '+base.rev);
  for(const [lang,m] of Object.entries(current.languages)){
    if(!windows&&lang!=='JS/TS')continue;
    const b=base.languages[lang];console.log(lang+': '+m.files+' files, '+m.loc+' lines, '+m.scopes+' scopes, total CC '+m.totalCC+' (delta '+(m.totalCC-b.totalCC)+'), max '+m.maxCC+', above 10/20/50: '+[m.above10,m.above20,m.above50].join('/'));
    for(const r of [...m.rows].sort((a,b)=>b.cc-a.cc).slice(0,5))console.log('  '+r.cc+' '+r.file+':'+r.line+' '+r.name);
  }
  if(!windows)console.log('NOT ANALYSED HERE: PowerShell and C# need Windows; branch CI runs the full gate.');
  console.log('Static cyclic groups: '+current.cycles.length+'; new: '+newCycles.length);
  for(const c of current.cycles)console.log('  '+c.join(' <-> '));
  console.log('New/worsened high-CC scopes: '+regressions.length);
  for(const r of regressions)console.log('  '+r.language+' '+r.file+':'+r.line+' '+r.name+' '+(r.previous??'new')+' -> '+r.cc);
  if(current.errors.length||base.errors.length)console.error('Parse errors: '+[...current.errors,...base.errors].join(', '));
  console.log(failed?'REVIEW REQUIRED':'PASS (existing debt is not waived)');
}
if(failed&&args.includes('--gate'))process.exitCode=1;
