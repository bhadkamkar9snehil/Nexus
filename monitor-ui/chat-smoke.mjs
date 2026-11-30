import {chromium} from '../jev-use/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const browser=await chromium.launch({channel:'chrome',headless:true});
const now=Date.now(), peer={name:'Workshop PC',url:'http://192.0.2.2:8770',enabled:true,paired:true,own:true,online:true,allow:{chat:true,mail:true},responder:{}};
const base={box:'in',kind:'chat',read:true,fromAgent:'codex',at:now-60000};
const records=[
 {...base,id:'routine',body:'Routine status update.'},
 {...base,id:'push',kind:'mail',subject:'GitLab push',body:JSON.stringify({kind:'push',project:'ssm/demo',title:'Push to dev'})},
 {...base,id:'pipeline',kind:'mail',subject:'GitLab pipeline',body:JSON.stringify({kind:'pipeline',project:'ssm/demo',title:'Pipeline #42 failed on dev',status:'failed',pipelineId:42,sha:'a'.repeat(40),jobs:[{name:'validate',status:'success'},{name:'package',status:'failed'}]})},
 {...base,id:'assignment',box:'out',task:{id:'test-job',kind:'code',project:'ssm/demo',acceptance:'Run tests and report outcomes.',effort:'high'},body:'Implement the requested UI changes.'},
 {...base,id:'failed-delivery',box:'out',deliveryState:'uncertain',attempts:2,lastError:'Peer did not confirm receipt',body:'Check deployment.'},
 {...base,id:'result',kind:'mail',subject:'Release validation results',result:{id:'test-job',state:'completed',runtime:'codex',model:'gpt-6',executionMs:12500,usage:{inputTokens:1200,outputTokens:400,reportedCostUsd:.01},workspaceEvidence:{head:'b'.repeat(40),branch:'dev',dirty:false}},body:'## Summary\nThe UI changes are ready for review.\n\n> [!IMPORTANT]\n> Verify the installed application before release.\n\n### Checks\n- [x] TypeScript\n- [ ] Native package\n\n| Check | Result |\n| --- | --- |\n| Build | Passed |\n| Package | Pending |\n\n    ## Indented heading\n\n\`\`\`text\n'+Array.from({length:60},(_,i)=>'Line '+(i+1)).join('\n')+'\n\`\`\`'},
 {...base,id:'last',at:now,body:'Final message to locate.'}
];
const errors=[],writes=[];
try{
 const page=await browser.newPage({viewport:{width:1440,height:900},userAgent:'Nexus QA NexusDesktop/1.0',permissions:['clipboard-read','clipboard-write']});
 page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{
  const u=new URL(r.request().url()),p=u.pathname;
  if(p.endsWith('/app.js')||p.endsWith('/app.css'))return r.fulfill({path:fileURLToPath(new URL('./dist/'+p.split('/').pop(),import.meta.url))});
  if(r.request().method()==='POST'){writes.push({path:p,body:r.request().postDataJSON()});return r.fulfill({json:{}});}
  if(p==='/runs')return r.fulfill({json:[]});
  if(p==='/api/peers')return r.fulfill({json:{peers:[peer],responder:{enabled:true,autonomy:'safe'}}});
  if(p==='/api/mail')return r.fulfill({json:u.searchParams.has('summary')?{threads:[{peer:peer.name,unread:0,latest:{at:now,box:'in',preview:'Final message to locate.'}}]}:{messages:records}});
  if(p==='/api/fleet')return r.fulfill({json:{agents:[],self:'Fixture'}});
  if(p==='/api/workflows')return r.fulfill({json:{workflows:[]}});
  if(p==='/api/fleet/jobs')return r.fulfill({json:{jobs:[]}});
  if(p==='/version')return r.fulfill({json:{version:'fixture',ahead:0,source:'source',newer:false}});
  return r.continue();
 });
 await page.goto('http://127.0.0.1:8769/?theme=light#/inbox/'+encodeURIComponent(peer.name));
 const log=page.getByRole('log',{name:'Messages'});await log.getByText('Final message to locate.').waitFor();
 await log.getByText('Release validation results',{exact:true}).waitFor();
 assert.equal(await log.getByText('Failed jobs: package').count(),1);
 assert.equal(await log.getByText('12.50 s',{exact:true}).count(),1);
 assert.equal(await log.locator('.chat-callout.important').count(),1);
 assert.equal(await log.getByRole('heading',{name:'Indented heading'}).count(),1);
 assert.equal(await log.getByRole('checkbox',{name:'Completed task'}).isDisabled(),true);
 const code=log.getByLabel('Code block');assert.equal(await code.getByText('Line 60').count(),0);await log.getByRole('button',{name:'Show all 60 lines'}).click();assert.ok(await code.evaluate(e=>e.scrollHeight>e.clientHeight));
 await page.getByRole('button',{name:'Important 4',exact:true}).click();
 assert.equal(await log.getByText('Routine status update.').count(),0);assert.equal(await log.getByText('Failed jobs: package').count(),1);
 await page.getByRole('button',{name:'All',exact:true}).click();
 const routine=log.locator('article').filter({hasText:'Routine status update.'});
 await routine.getByRole('button',{name:'Save',exact:true}).click();
 await page.getByRole('button',{name:'Saved 1',exact:true}).click();assert.equal(await log.locator('article').count(),1);
 await log.getByRole('button',{name:'Copy',exact:true}).click();await log.getByRole('button',{name:'Copied',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'Routine status update.');
 await page.reload();await page.getByRole('button',{name:'Saved 1',exact:true}).waitFor();
 await page.getByRole('button',{name:'Saved 1',exact:true}).click();assert.equal(await log.locator('article').count(),1);
 await page.getByRole('button',{name:'All',exact:true}).click();
 await page.getByRole('searchbox',{name:'Search messages'}).fill('final message');assert.equal(await log.locator('article').count(),1);
 await page.getByRole('searchbox',{name:'Search messages'}).fill('');
 await log.evaluate(e=>e.scrollTop=e.scrollHeight);await page.waitForTimeout(100);await log.evaluate(e=>e.scrollTop=0);await page.waitForTimeout(150);
 await page.screenshot({path:join(tmpdir(),'nexus-chat-light.png')});
 await page.getByRole('button',{name:'Jump to latest'}).click();await page.waitForTimeout(100);assert.ok(await log.evaluate(e=>e.scrollHeight-e.scrollTop-e.clientHeight<10));
 await page.screenshot({path:join(tmpdir(),'nexus-chat-result.png')});
 await page.getByRole('button',{name:'Switch theme'}).first().click();await page.screenshot({path:join(tmpdir(),'nexus-chat-dark.png')});
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 assert.equal(await page.getByRole('complementary',{name:'Work inspector'}).count(),0);await page.screenshot({path:join(tmpdir(),'nexus-chat-mobile.png')});
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log('PASS task metadata, CI failures, callouts, read-only checklist, bounded code, importance, local bookmarks, clipboard, search, scroll, themes, mobile and no writes');
}finally{await browser.close();}
