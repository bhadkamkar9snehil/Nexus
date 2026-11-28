import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {acquireWorkspace,finishWorkspace,reconcileWorkspace,listWorkspaces,workspaceOverlap} from '../../fleet-workspaces.mjs';
const git=(cwd:string,args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
async function fixture(t:any){
 const dir=await mkdtemp(join(tmpdir(),'nexus-workspace-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
 const root=join(dir,'nexus'),repo=join(dir,'repo');await mkdir(root);await mkdir(repo);
 git(repo,['init']);git(repo,['config','user.name','Nexus test']);git(repo,['config','user.email','nexus-test@example.invalid']);
 await writeFile(join(repo,'source.txt'),'original');git(repo,['add','source.txt']);git(repo,['commit','-m','fixture']);
 return {root,repo,dir};
}
test('exclusive lease prevents overlapping work and holds uncertain state until explicit reconciliation',async t=>{
 const {root,repo}=await fixture(t);const child=join(repo,'src');await mkdir(child);
 const a=await acquireWorkspace(root,{id:'a',workspace:repo});
 assert.equal(workspaceOverlap(repo,child),true);
 await assert.rejects(acquireWorkspace(root,{id:'b',workspace:child}),/reserved/);
 await assert.rejects(reconcileWorkspace(root,a.id,{confirm:true,evidence:'not safe'}),/inactive/);
 await finishWorkspace(root,a.id,{uncertain:true});
 await assert.rejects(acquireWorkspace(root,{id:'b',workspace:child}),/reserved/);
 await assert.rejects(reconcileWorkspace(root,a.id,{confirm:true,evidence:''}),/evidence/);
 await reconcileWorkspace(root,a.id,{confirm:true,evidence:'Verified stopped process'});
 const b=await acquireWorkspace(root,{id:'b',workspace:child});await finishWorkspace(root,b.id);
 assert.equal((await listWorkspaces(root))[0].state,'released');
});
test('two isolated worktrees retain distinct branches and do not modify base checkout',async t=>{
 const {root,repo}=await fixture(t);
 const head=git(repo,['rev-parse','HEAD']);
 const a=await acquireWorkspace(root,{id:'a',workspace:repo,workspaceMode:'worktree'},'job-a');
 const b=await acquireWorkspace(root,{id:'b',workspace:repo,workspaceMode:'worktree'},'job-b');
 assert.notEqual(a.workspace,b.workspace);assert.notEqual(a.branch,b.branch);assert.equal(a.baseCommit,head);assert.equal(b.baseCommit,head);
 await writeFile(join(a.workspace,'source.txt'),'agent a');await writeFile(join(b.workspace,'source.txt'),'agent b');
 assert.equal(await readFile(join(repo,'source.txt'),'utf8'),'original');
 assert.equal(await readFile(join(a.workspace,'source.txt'),'utf8'),'agent a');
 await finishWorkspace(root,a.id);await finishWorkspace(root,b.id);
 const rows=await listWorkspaces(root);assert.ok(rows.every((x:any)=>x.state==='retained'));assert.equal(git(repo,['rev-parse','HEAD']),head);
});
test('dirty checkout refuses isolated execution and does not clean or overwrite user changes',async t=>{
 const {root,repo}=await fixture(t);await writeFile(join(repo,'source.txt'),'dirty user work');
 await assert.rejects(acquireWorkspace(root,{id:'a',workspace:repo,workspaceMode:'worktree'}),/preparation failed/);
 assert.equal(await readFile(join(repo,'source.txt'),'utf8'),'dirty user work');
 const [r]=await listWorkspaces(root);assert.equal(r.state,'attention');
 await reconcileWorkspace(root,r.id,{confirm:true,evidence:'Verified no worktree created'});
 assert.equal((await listWorkspaces(root))[0].state,'retained');
});
