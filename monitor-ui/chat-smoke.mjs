import {chromium} from '../jev-use/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const browser=await chromium.launch({channel:process.env.NEXUS_SMOKE_CHANNEL??'chrome',headless:true});
const now=Date.now(), peer={name:'Workshop PC',url:'http://192.0.2.2:8770',enabled:true,paired:true,own:true,online:true,allow:{chat:true,mail:true},responder:{}};
const base={box:'in',kind:'chat',read:true,fromAgent:'codex',at:now-60000};
const records=[
 {...base,id:'routine',body:'Routine status update.'},
 {...base,id:'push',kind:'mail',subject:'GitLab push',body:JSON.stringify({kind:'push',project:'ssm/demo',title:'Push to dev'})},
 {...base,id:'pipeline',kind:'mail',subject:'GitLab pipeline',body:JSON.stringify({kind:'pipeline',project:'ssm/demo',title:'Pipeline #42 failed on dev',status:'failed',pipelineId:42,sha:'a'.repeat(40),jobs:[{name:'validate',status:'success'},{name:'package',status:'failed'}]})},
 {...base,id:'assignment',box:'out',fromAgent:undefined,task:{id:'test-job',kind:'code',project:'ssm/demo',acceptance:'Run tests and report outcomes.',effort:'high'},body:'Implement the requested UI changes.'},
 {...base,id:'auto',box:'out',hop:1,fromAgent:undefined,senderProfile:'antigravity',body:'Local automated acknowledgment.'},
 {...base,id:'diagram',body:'## Message delivery\n\n**Nexus** routes the reply to the paired device.\n\n```mermaid\nflowchart LR\n  A[You] --> B[Paired agent]\n  B --> C[Reply]\n```'},
 {...base,id:'invalid-diagram',body:'```mermaid\ninvalid diagram syntax\n```'},
 {...base,id:'failed-delivery',box:'out',deliveryState:'uncertain',attempts:2,lastError:'Peer did not confirm receipt',body:'Check deployment.'},
 {...base,id:'result',kind:'mail',subject:'Release validation results',result:{id:'test-job',state:'completed',runtime:'codex',model:'gpt-6',executionMs:12500,usage:{inputTokens:1200,outputTokens:400,reportedCostUsd:.01},workspaceEvidence:{head:'b'.repeat(40),branch:'dev',dirty:false}},body:'## Summary\nThe UI changes are ready for review.\n\n> [!IMPORTANT]\n> Verify the installed application before release.\n\n### Checks\n- [x] TypeScript\n- [ ] Native package\n\n| Check | Result |\n| --- | --- |\n| Build | Passed |\n| Package | Pending |\n\n    ## Indented heading\n\n\`\`\`text\n'+Array.from({length:60},(_,i)=>'Line '+(i+1)).join('\n')+'\n\`\`\`'},
 {...base,id:'last',at:now,body:'Final message to locate.'}
];
const errors=[],writes=[];
const workflow={id:'fixture-flow',title:'Factory workflow',state:'active',revision:1,deadline:new Date(now+3600000).toISOString(),maxParallel:1,usage:{reported:0,unknown:0},steps:[
 {id:'verify',kind:'test',state:'pending',goal:'Check the factory build',acceptance:'Record the build outcome',dependsOn:[],resources:[],priority:50}
]};
try{
 const page=await browser.newPage({viewport:{width:1440,height:900},userAgent:'Nexus QA NexusDesktop/1.0',permissions:['clipboard-read','clipboard-write']});
 page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{
  const u=new URL(r.request().url()),p=u.pathname;
  if(p==='/')return r.fulfill({path:fileURLToPath(new URL('../desktop.html',import.meta.url))});
  if(/\/monitor-ui\/dist\/(?:app\.(?:js|css)|mermaid\.js|geist(?:-mono)?\.woff2)$/.test(p))return r.fulfill({path:fileURLToPath(new URL('./dist/'+p.split('/').pop(),import.meta.url))});
  if(r.request().method()==='POST'){writes.push({path:p,body:r.request().postDataJSON()});return r.fulfill({json:{}});}
  if(p==='/runs')return r.fulfill({json:[]});
  if(p==='/api/peers')return r.fulfill({json:{self:{name:'Fixture',tailscale:false,addresses:[]},peers:[peer],responder:{enabled:true,autonomy:'safe'}}});
  if(p==='/api/mail')return r.fulfill({json:u.searchParams.has('summary')?{threads:[{peer:peer.name,unread:0,latest:{at:now,box:'in',preview:'Final message to locate.'}}]}:{messages:records}});
  if(p==='/api/fleet')return r.fulfill({json:{agents:[],peers:[],runtimes:[],self:'Fixture',config:{schema:1,revision:1,profiles:[],defaultAgent:null,autoRoute:false}}});
  if(p==='/api/workflows')return r.fulfill({json:{workflows:[workflow]}});
  if(p==='/api/fleet/jobs')return r.fulfill({json:{jobs:[]}});
  if(p==='/version')return r.fulfill({json:{version:'fixture',ahead:0,source:'source',newer:false}});
  if(p==='/runtime')return r.fulfill({json:{checkedAt:now,checks:[],agents:[]}});
  if(p==='/tasks')return r.fulfill({json:{tasks:[]}});
  if(p==='/tools')return r.fulfill({json:{tools:[]}});
  if(p==='/webhook-events')return r.fulfill({json:{events:[]}});
  return r.fulfill({status:404,body:'Fixture endpoint unavailable'});
 });
 const conversationStart=performance.now();
 await page.goto('http://127.0.0.1:8769/?theme=light#/inbox/'+encodeURIComponent(peer.name));
 await page.getByRole('heading',{name:'Workshop PC'}).waitFor();
 const conversationReady=performance.now();
 const log=page.getByRole('log',{name:'Messages'});await log.getByText('Final message to locate.').waitFor();
 console.log(`Conversations fixture: heading ${Math.round(conversationReady-conversationStart)} ms, latest message ${Math.round(performance.now()-conversationStart)} ms`);
 const conversation=page.locator('.nw-conversation-identity');
 await conversation.getByRole('heading',{name:'Workshop PC'}).waitFor();
 await conversation.getByText('codex',{exact:true}).waitFor();
 const incoming=log.locator('article').filter({hasText:'Routine status update.'});
 const outgoing=log.locator('article').filter({hasText:'Implement the requested UI changes.'});
 const automated=log.locator('article').filter({hasText:'Local automated acknowledgment.'});
 await outgoing.getByText('You',{exact:true}).waitFor();
 await incoming.getByText('codex',{exact:true}).waitFor();
 await incoming.getByText('Workshop PC',{exact:true}).waitFor();
 await automated.getByText('antigravity',{exact:true}).waitFor();
 assert.notEqual(await incoming.locator('.nw-profile svg').getAttribute('style'),await automated.locator('.nw-profile svg').getAttribute('style'));
 assert.ok((await outgoing.boundingBox()).x>(await incoming.boundingBox()).x);
 const diagram=log.getByRole('img',{name:'Mermaid diagram'});
 await diagram.waitFor();
 assert.ok(await diagram.evaluate(e=>e.complete&&e.naturalWidth>0));
 await log.getByText('This Mermaid diagram could not be rendered.').waitFor();
 await log.getByText('Diagram source',{exact:true}).first().click();
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 assert.equal(await page.getByRole('combobox',{name:'Message type'}).count(),0);
 await page.getByRole('textbox',{name:'Subject',exact:true}).waitFor();
 await draft.fill('**Draft only**');
 await page.getByRole('button',{name:'Preview Markdown'}).press('Enter');
 assert.equal(await page.getByRole('region',{name:'Message preview'}).locator('strong').textContent(),'Draft only');
 await page.getByRole('button',{name:'Edit message'}).press('Enter');
 assert.equal(await draft.inputValue(),'**Draft only**');
 await draft.clear();
 await diagram.scrollIntoViewIfNeeded();
 await page.screenshot({path:join(tmpdir(),'nexus-chat-mermaid.png')});
 assert.equal(await log.getByText('flowchart LR',{exact:false}).filter({visible:true}).count(),1);
 await log.getByText('Diagram source',{exact:true}).first().click();
 await log.getByText('Release validation results',{exact:true}).waitFor();
 assert.equal(await log.getByText('Failed jobs: package').count(),1);
 assert.equal(await log.getByText('12.50 s',{exact:true}).count(),1);
 assert.equal(await log.locator('.chat-callout.important').count(),1);
 assert.equal(await log.getByRole('heading',{name:'Indented heading'}).count(),1);
 assert.equal(await log.getByRole('checkbox',{name:'Completed task'}).isDisabled(),true);
 const code=log.getByLabel('Code block').filter({hasText:'Line 1'});assert.equal(await code.getByText('Line 60').count(),0);await log.getByRole('button',{name:'Show all 60 lines'}).click();assert.ok(await code.evaluate(e=>e.scrollHeight>e.clientHeight));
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
 const screens=[
  ['overview','Command centre'],['tasks','Tasks'],['fleet','Agent fleet'],['workflows','Workflows'],
  ['inbox/'+encodeURIComponent(peer.name),peer.name],['workboard','Workboard'],['tools','Agents & tools'],
  ['peers','Devices'],['updates','Updates'],['settings','Settings']
 ];
 await page.addInitScript(()=>localStorage.setItem('l1.theme',new URLSearchParams(location.search).get('theme')||'light'));
 for(const [width,height] of [[1440,900],[390,844]]){
  await page.setViewportSize({width,height});
  for(const [route,title] of screens){
   await page.goto('http://127.0.0.1:8769/?theme='+(width===1440?'light':'dark')+'&screen='+route.split('/')[0]+'#/'+route);
   await page.getByRole('heading',{name:title,exact:true}).first().waitFor().catch(error=>{
    throw new Error(route+' '+width+' '+errors.join(' | '),{cause:error});
   });
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,route+' overflows '+width);
   await page.screenshot({path:join(tmpdir(),'nexus-'+route.split('/')[0]+'-'+width+'.png')});
  }
 }
 await page.goto('http://127.0.0.1:8769/#/workflows');
 await page.getByRole('link',{name:'Open in Workboard'}).click();
 assert.equal(new URL(page.url()).hash,'#/workboard/fixture-flow%2Fverify');
 await page.getByText('Record the build outcome',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 await page.setViewportSize({width:1440,height:900});
 await page.goto('http://127.0.0.1:8769/?theme=light#/inbox/'+encodeURIComponent(peer.name));
 await page.getByRole('listbox',{name:'Conversation threads'}).waitFor();
 await page.getByRole('button',{name:'New thread',exact:true}).click();
 await page.getByRole('textbox',{name:'New thread name'}).fill('Auth Thread');
 await page.getByRole('textbox',{name:'Project name (optional)'}).fill('ssm/nexus');
 await page.getByRole('button',{name:'Create',exact:true}).click();
 await page.getByRole('button',{name:'Bold',exact:true}).click();
 const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const workbookBytes=Buffer.from('workbook fixture');
 await page.getByLabel('Choose image or media files').setInputFiles([
  {name:'pixel.png',mimeType:'image/png',buffer:pngBytes},
  {name:'report.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:workbookBytes},
 ]);
 await page.getByRole('button',{name:'Remove pixel.png'}).waitFor();
 await page.getByRole('button',{name:'Remove report.xlsx'}).waitFor();
 await page.getByRole('button',{name:'Send',exact:true}).click();
 await page.waitForTimeout(100);
 const sent=writes.find(w=>w.path==='/api/mail/send');
 assert.ok(sent,'Expected POST /api/mail/send');
 assert.equal(sent.body.thread,'Auth Thread');
 assert.equal(sent.body.project,'ssm/nexus');
 assert.ok(sent.body.body.includes('**bold text**')&&sent.body.body.includes('![pixel.png](data:image/png;base64,'));
 assert.ok(sent.body.body.includes('](data:application/octet-stream;base64,'+workbookBytes.toString('base64')+')'));
 assert.deepEqual(errors,[]);
 console.log('PASS rich chat, project threads, rich-text media composer, and all 10 primary screens at desktop and narrow widths');
}finally{await browser.close();}
