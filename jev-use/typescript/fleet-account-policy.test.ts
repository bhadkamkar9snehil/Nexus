import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadFleet,saveFleet,publicFleet,acquireFleetRun,routeFleet} from '../../fleet.mjs';
import {accountSnapshot,summarizeAccounts,accountExclusions} from '../../fleet-accounts.mjs';
import {evaluatePolicy,validatePolicy,outcomeReport} from '../../fleet-policy.mjs';
import {previewFleetJob} from '../../fleet-jobs.mjs';
import {cleanRemoteProfiles} from '../../fleet-wire.mjs';

async function fixture(t:any){
 const root=await mkdtemp(join(tmpdir(),'nexus-accounts-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const executable=join(root,'claude.exe');await writeFile(executable,'fixture; never run');
 const config=await saveFleet(root,{...await loadFleet(root),accounts:[{id:'shared',runtime:'claude',maxConcurrent:1,maxTurnsPerHour:2,maxTokensPerHour:100}],profiles:['a','b'].map(id=>({id,runtime:'claude',executable,enabled:true,accountBucket:'shared'}))});
 return {root,config};
}
test('shared account admission is serialized and token budget counts each profile once',async t=>{
 const {root,config}=await fixture(t);
 const [a,b]=config.profiles;
 const attempts=await Promise.allSettled([acquireFleetRun(root,a,{promptChars:12}),acquireFleetRun(root,b,{promptChars:12})]);
 assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(attempts.filter(x=>x.status==='rejected').length,1);
 const first=attempts.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<any>;
 await assert.rejects(saveFleet(root,{...config}),/active execution/);
 await first.value.finish('completed',{status:'reported',inputTokens:40,outputTokens:20});
 await first.value.finish('completed',{status:'reported',inputTokens:40,outputTokens:20});
 const inventory=await publicFleet(root);
 assert.equal(inventory[0].account.reportedTokens,60);
 assert.equal(inventory[1].account.reportedTokens,60);
 const aggregate=summarizeAccounts(inventory.map(p=>({...p,peer:'pc'})),[]);
 assert.equal(aggregate[0].observedTokens,60);
 await assert.rejects(acquireFleetRun(root,b,{promptChars:150}),/token budget/);
 const second=await acquireFleetRun(root,b,{promptChars:9});
 await second.finish('blocked',null,'quota');
 await assert.rejects(acquireFleetRun(root,a,{promptChars:9}),/cooldown/);
});
test('peer contributions deduplicate by device and mark stale or conflicting observations partial',()=>{
 const now=Date.now(),bucket={id:'shared',runtime:'claude',maxConcurrent:1,maxTokensPerHour:null,maxTurnsPerHour:null};
 const snapshot=accountSnapshot(bucket,[],[],{now});
 const a={runtime:'claude',peer:'pc1',account:{...snapshot,reportedTokens:10}},b={runtime:'claude',peer:'pc2',account:{...snapshot,reportedTokens:20}};
 let r=summarizeAccounts([a,a,b],[{peer:'pc2',status:'online'}],{now});
 assert.equal(r[0].observedTokens,30);assert.equal(r[0].contributions.length,2);
 r=summarizeAccounts([a,{...b,account:{...b.account,observedAt:now-180000}}],[{peer:'offline',status:'unreachable'}],{now});
 assert.equal(r[0].observedTokens,10);assert.equal(r[0].coverage,'partial');
 r=summarizeAccounts([a,{...a,account:{...a.account,reportedTokens:999}},b],[],{now});
 assert.equal(r[0].observedTokens,20);assert.equal(r[0].coverage,'partial');
 assert.equal(r[0].providerQuota.status,'unknown');
 assert.deepEqual(accountExclusions({...snapshot,unfinished:1},0,now),['unconfirmed account execution']);
 const [remote]=cleanRemoteProfiles([{id:'a',runtime:'claude',model:null,account:{...snapshot,runtime:'codex'}}],'remote');
 assert.equal(remote.accountInvalid,true);
});
test('typed routing rules intersect permissions and enforce strategy precedence',()=>{
 const policy=validatePolicy({rules:[
 {allowedRuntimes:['claude','codex'],denyFull:true,strategy:'priority'},
 {kind:'review',strategy:'fastest'},
 {project:'nexus',allowedRuntimes:['claude'],allowedPeers:['pc']},
 {project:'nexus',kind:'review',strategy:'lowest_tokens',requireKnownQuota:true}
 ]});
 const p=evaluatePolicy(policy,{kind:'review',project:'nexus',strategy:'priority'},4);
 assert.equal(p.strategy,'lowest_tokens');assert.equal(p.denyFull,true);assert.equal(p.requireKnownQuota,true);assert.deepEqual(p.allowedRuntimes,['claude']);
 const c={address:'pc/a',peer:'pc',runtime:'claude',model:null,enabled:true,available:true,adapter:'supported',allowFull:true,capabilities:['review'],busy:false,recentTurns:0,maxTurnsPerHour:2,maxPromptChars:500,maxDurationMs:30000,quota:{status:'unknown'}};
 const r=routeFleet([c,{...c,address:'other/b',peer:'other',runtime:'codex'}],{kind:'review',full:true,requireKnownQuota:p.requireKnownQuota,strategy:p.strategy,policy:p});
 assert.equal(r.chosen,null);assert.equal(r.policyDecision.revision,4);assert.ok(r.candidates[0].reasons.includes('coordinator policy disallows Full'));
 assert.throws(()=>validatePolicy({rules:[{kind:'review'},{kind:'review'}]}),/Duplicate/);
});
test('preview uses persisted policy revision and rejects stale submission',async t=>{
 const {root,config}=await fixture(t);
 const next=await saveFleet(root,{...config,routingPolicy:{rules:[{kind:'review',allowedRuntimes:['codex']}]}});
 const req={goal:'Review test fixture',acceptance:'Return evidence',kind:'review'};
 const result=await previewFleetJob(root,req,{localOnly:true});
 assert.equal(result.decision.chosen,null);assert.equal(result.decision.policyDecision.revision,next.revision);
 await assert.rejects(previewFleetJob(root,{...req,expectedPolicyRevision:config.revision},{localOnly:true}),/revision changed/);
});
test('outcome recommendations require independent reviews and adequate comparative samples',()=>{
 const step=(target:string,state='accepted',reviewEvidence='Verified evidence')=>({kind:'review',targetUsed:target,state,reviewEvidence,result:{runtime:'claude',model:'test-model',executionMs:50,usage:{status:'reported',inputTokens:10,outputTokens:2}}});
 const empty=outcomeReport([{steps:[step('a','accepted','')]}]);assert.equal(empty.rows.length,0);
 const report=outcomeReport([{steps:[...Array.from({length:5},()=>step('a')),...Array.from({length:4},()=>step('b')),step('b','rejected')]}]);
 assert.equal(report.rows.length,2);assert.equal(report.recommendations.find(r=>r.kind==='review').recommendation,'a');
 assert.equal(report.recommendations.find(r=>r.kind==='implement').status,'insufficient evidence');
});
