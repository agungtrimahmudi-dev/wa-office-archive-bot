import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';
import {finishDrive} from '../src/pilot-drive.js';

const raw=(id,message,sender='a',at=100)=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message,messageTimestamp:at});
const parent=(id,n=1,at=100)=>raw(id,{albumMessage:{expectedImageCount:n,expectedVideoCount:0}},'a',at);
const child=(id,p,at=100)=>raw(id,{imageMessage:{caption:'.SHP',mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}},'a',at);
const ok=async()=>Readable.from([Buffer.from([255,216,255,0])]);

function setup(t){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/ret-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 return {core,root,pilot:new LocalPilot({core,groupId:'g',root,startedAt:99,download:ok})};
}
const complete=async(pilot,id)=>finishDrive(pilot,async p=>({state:'COMPLETE',count:p.receipts.length,folder:{id:'f-'+p.batchId},files:p.receipts.map((r,i)=>({id:'i'+i}))}),{batchId:id});
const day=86400000;

test('retention refuses to prune an album whose remote copy is unverified',async t=>{
 const mod=await import('../src/pilot-retention.js').catch(()=>({}));
 assert.equal(typeof mod.planRetention,'function','pilot-retention module must exist');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 assert.equal(pilot.receipts().length,1);
 const plan=mod.planRetention(pilot,{now:Date.now()+30*day,keepAlbums:0,minAgeMs:0,root});
 assert.equal(plan.candidates.length,0,'LOCAL_VERIFIED album is not remote-verified yet');
 assert.equal(plan.protected[0].reason,'REMOTE_NOT_VERIFIED');
 assert.ok(fs.existsSync(pilot.receipts()[0].path),'file must stay on disk');
});

test('retention prunes only albums that are remote complete and older than the age floor',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 const receipt=pilot.receipts()[0];

 const tooYoung=mod.planRetention(pilot,{now:Date.now(),keepAlbums:0,minAgeMs:day,root});
 assert.equal(tooYoung.candidates.length,0,'fresh files must not be pruned');
 assert.equal(tooYoung.protected[0].reason,'TOO_YOUNG');

 const ready=mod.planRetention(pilot,{now:Date.now()+2*day,keepAlbums:0,minAgeMs:day,root});
 assert.equal(ready.candidates.length,1);
 assert.equal(ready.candidates[0].sourceKey,receipt.sourceKey);
 assert.equal(ready.candidates[0].size,receipt.size);
});

test('retention keeps the newest N complete albums untouched',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 await complete(pilot,pilot.queue()[1].batchId);
 assert.equal(pilot.receipts().length,2);

 const plan=mod.planRetention(pilot,{now:Date.now()+10*day,keepAlbums:1,minAgeMs:0,root});
 assert.equal(plan.candidates.length,1,'only the older album is eligible');
 assert.equal(plan.candidates[0].batchId,pilot.queue()[0].batchId);
 assert.equal(plan.keep[0].batchId,pilot.queue()[1].batchId);
 assert.equal(plan.keep[0].reason,'KEEP_NEWEST');
});

test('retention detects a tampered local file and refuses to move it',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 fs.writeFileSync(pilot.receipts()[0].path,Buffer.from([1,2,3]));
 const plan=mod.planRetention(pilot,{now:Date.now()+10*day,keepAlbums:0,minAgeMs:0,root});
 assert.equal(plan.candidates.length,0,'a changed file is not a valid candidate');
 assert.equal(plan.protected[0].reason,'LOCAL_INTEGRITY_FAILED');
});

test('execute moves candidates into quarantine and can restore them byte for byte',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 const receipt=pilot.receipts()[0];
 const original=fs.readFileSync(receipt.path);
 const quarantine=path.join(root,'quarantine');

 const plan=mod.planRetention(pilot,{now:Date.now()+10*day,keepAlbums:0,minAgeMs:0,root});
 const result=mod.executeRetention(pilot,plan,{quarantine});
 assert.equal(result.moved,1);
 assert.equal(result.failed.length,0);
 assert.ok(!fs.existsSync(receipt.path),'source file leaves the staging directory');
 const moved=path.join(quarantine,path.basename(receipt.path));
 assert.ok(fs.existsSync(moved));
 assert.deepEqual(fs.readFileSync(moved),original,'bytes must be identical');

 // Restore puts the exact same bytes back and never overwrites an existing file.
 const rest=await mod.restoreQuarantine(pilot,{quarantine});
 assert.equal(rest.restored,1);
 assert.deepEqual(fs.readFileSync(receipt.path),original);
 assert.equal(rest.skipped.length,0);
 const again=await mod.restoreQuarantine(pilot,{quarantine});
 assert.equal(again.restored,0);
 assert.equal(again.skipped[0].reason,'ALREADY_RESTORED','a repeat restore is reported, not silent');
});

test('execute never overwrites an existing quarantine file',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 const receipt=pilot.receipts()[0];
 const quarantine=path.join(root,'quarantine');
 fs.mkdirSync(quarantine,{recursive:true});
 const clash=path.join(quarantine,path.basename(receipt.path));
 fs.writeFileSync(clash,Buffer.from('already here'));

 const plan=mod.planRetention(pilot,{now:Date.now()+10*day,keepAlbums:0,minAgeMs:0,root});
 const result=mod.executeRetention(pilot,plan,{quarantine});
 assert.equal(result.moved,0);
 assert.equal(result.failed[0].reason,'QUARANTINE_EXISTS');
 assert.ok(fs.existsSync(receipt.path),'source is preserved when the destination is occupied');
 assert.deepEqual(fs.readFileSync(clash),Buffer.from('already here'),'existing file is untouched');
});

test('a dry run reports the plan without touching any file',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 const receipt=pilot.receipts()[0];
 const plan=mod.planRetention(pilot,{now:Date.now()+10*day,keepAlbums:0,minAgeMs:0,root});
 assert.equal(plan.candidates.length,1);
 assert.ok(fs.existsSync(receipt.path),'planning alone must never move or delete');
 assert.equal(fs.existsSync(path.join(root,'quarantine')),false,'planning creates no directory');
});

test('retention ignores receipts whose file already vanished instead of crashing',async t=>{
 const mod=await import('../src/pilot-retention.js');
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await complete(pilot,pilot.queue()[0].batchId);
 fs.unlinkSync(pilot.receipts()[0].path);
 const plan=mod.planRetention(pilot,{now:Date.now()+10*day,keepAlbums:0,minAgeMs:0,root});
 assert.equal(plan.candidates.length,0);
 assert.equal(plan.protected[0].reason,'LOCAL_MISSING');
});
