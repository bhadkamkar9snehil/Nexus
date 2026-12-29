import {test} from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {decodeVisual} from '../visual-intelligence.js';
import {findSensitiveRegions,visualSensitive} from '../visual-sensitive.js';
import { tempFolder } from '../../tests/temp-folder.mjs';

const words=[
 {text:'API',line:0,left:10,top:10,width:30,height:16},
 {text:'key:',line:0,left:46,top:10,width:35,height:16},
 {text:'FAKE-FIXTURE',line:1,left:10,top:34,width:110,height:16},
 {text:'sample@example.invalid',line:2,left:10,top:80,width:180,height:16},
 {text:'Dashboard',line:3,left:10,top:140,width:100,height:16}
];
test('sensitive scan reports only geometry and categories; covers adjacent value',()=>{
 const r=findSensitiveRegions({words},220,180);
 assert.deepEqual(r.findings.map(f=>f.category),['credential_label','adjacent_value','email']);
 assert.equal(r.masks.length,3);
 assert.equal(r.review_required,true);
 assert.ok(!JSON.stringify(r).includes('FAKE-FIXTURE'));
 assert.ok(!JSON.stringify(r).includes('sample@example.invalid'));
 assert.throws(()=>findSensitiveRegions({words:[{...words[0],left:-1}]},220,180));
});
test('local redaction requires consent, refuses truncated OCR and preserves unaffected pixels',async()=>{
 const dir=tempFolder('nexus-sensitive-');
 const old=process.env.NEXUS_WRITE_ROOTS;
 try{
  process.env.NEXUS_WRITE_ROOTS=dir;
  const image=await decodeVisual(await sharp({create:{width:220,height:180,channels:3,background:'white'}}).png().toBuffer());
  const destination=join(dir,'redacted.png');
  const recognize=async()=>({words,truncated:false});
  await assert.rejects(visualSensitive(image,{action:'redact',destination},recognize),/authorization/);
  await assert.rejects(visualSensitive(image,{action:'redact',destination,confirm_redact:true},async()=>({words,truncated:true})),/truncated/);
  const result=await visualSensitive(image,{action:'redact',destination,confirm_redact:true},recognize);
  assert.ok("redacted" in result && result.redacted===true);assert.equal(result.upload_authorized,false);
  const bytes=await sharp(await readFile(destination)).removeAlpha().raw().toBuffer();
  const pixel=(x:number,y:number)=>[...bytes.subarray((y*220+x)*3,(y*220+x)*3+3)];
  assert.deepEqual(pixel(20,20),[0,0,0]);
  assert.deepEqual(pixel(30,40),[0,0,0]);
  assert.deepEqual(pixel(30,90),[0,0,0]);
  assert.deepEqual(pixel(30,150),[255,255,255]);
  await assert.rejects(visualSensitive(image,{action:'redact',destination,confirm_redact:true},recognize));
 }finally{if(old===undefined)delete process.env.NEXUS_WRITE_ROOTS;else process.env.NEXUS_WRITE_ROOTS=old;await rm(dir,{recursive:true,force:true});}
});
test('live local OCR sensitive-region scan (synthetic image only)',{skip:process.env.NEXUS_VISUAL_OCR_LIVE_TEST!=='1'},async()=>{
 const svg=Buffer.from('<svg width="1000" height="320" xmlns="http://www.w3.org/2000/svg"><rect width="1000" height="320" fill="white"/><g font-family="Arial" font-size="42" fill="black"><text x="30" y="70">Password: TEST FIXTURE</text><text x="30" y="150">sample@example.invalid</text><text x="30" y="260">Dashboard</text></g></svg>');
 const image=await decodeVisual(await sharp(svg).png().toBuffer());
 const result=await visualSensitive(image,{action:'scan'});
 console.log(JSON.stringify(result));
 assert.ok(result.findings.some(f=>f.category==='credential_label'));
 assert.ok(result.findings.some(f=>f.category==='email'));
 assert.equal(result.upload_authorized,false);
});
