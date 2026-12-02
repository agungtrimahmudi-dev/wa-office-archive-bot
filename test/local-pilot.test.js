import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
// The timestamp is pinned once: staging includes sourceAt in the message identity, so a helper
// that read the clock on every call made the duplicate-event assertion flaky whenever two
// calls straddled a second boundary. A duplicate message must carry the timestamp it had.
const at=Math.floor(Date.now()/1000);
const raw=(id,message)=>({key:{id,remoteJid:'g',participant:'a',fromMe:false},message,messageTimestamp:at});
const child=(id,parent='p')=>raw(id,{imageMessage:{caption:'.SHP description',mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:parent,remoteJid:'g',participant:null}}}});
test('one new complete album streams locally with durable receipts, Core caption and no archive grant',async t=>{
 const mod=await import('../src/local-pilot.js').catch(()=>({}));assert.equal(typeof mod.LocalPilot,'function');
 fs.mkdirSync('test/.scratch',{recursive:true});const root=fs.mkdtempSync('test/.scratch/pilot-');const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 let downloads=0;const pilot=new mod.LocalPilot({core,groupId:'g',root,startedAt:at-1,download:async()=>{downloads++;return Readable.from([Buffer.from([255,216,255,0])]);}});
 await pilot.receive({type:'append',messages:[child('history')]});await pilot.receive({type:'notify',messages:[child('x')]});assert.equal(downloads,0);
 await pilot.receive({type:'notify',messages:[raw('p',{albumMessage:{expectedImageCount:2,expectedVideoCount:0}})]});assert.equal(downloads,0);
 await pilot.receive({type:'notify',messages:[child('y')]});assert.equal(downloads,2);assert.equal(pilot.summary().state,'LOCAL_VERIFIED');assert.equal(pilot.receipts().length,2);assert.equal(core.batches()[0].description,'description');assert.equal(core.jobs().length,0);assert.equal(core.outbox().length,0);
 await pilot.receive({type:'notify',messages:[child('y')]});assert.equal(downloads,2);
 const {finishDrive}=await import('../src/pilot-drive.js');
 let boundaryCalls=0;await finishDrive(pilot,async payload=>{boundaryCalls++;assert.equal(payload.receipts.length,2);return {state:'COMPLETE',count:2,folder:{id:'approved-child'},files:[{id:'one'},{id:'two'}]};});
 assert.equal(pilot.state.state,'COMPLETE');await finishDrive(pilot,async()=>{boundaryCalls++;});assert.equal(boundaryCalls,1);
 const reopened=new mod.LocalPilot({core,groupId:'g',root,startedAt:0,download:async()=>{throw Error('no retry');}});assert.equal(reopened.receipts().length,2);
});
