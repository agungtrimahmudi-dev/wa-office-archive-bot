import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';
import {finishDrive} from '../src/pilot-drive.js';

const raw=(id,message,sender='a',at=100)=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message,messageTimestamp:at});
const parent=(id,n=1)=>raw(id,{albumMessage:{expectedImageCount:n,expectedVideoCount:0}});
const child=(id,p)=>raw(id,{imageMessage:{caption:'.SHP',mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}});
const ok=async()=>Readable.from([Buffer.from([255,216,255,0])]);

function setup(t,opts={}){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/queue-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 return {core,root,pilot:new LocalPilot({core,groupId:'g',root,startedAt:99,download:ok,...opts})};
}
const complete=async(pilot,id)=>finishDrive(pilot,async p=>({state:'COMPLETE',count:p.receipts.length,folder:{id:'f-'+p.batchId},files:p.receipts.map((r,i)=>({id:'i'+i}))}),{batchId:id});

test('a completed album frees its capacity slot for a new one',async t=>{
 const {core,pilot}=setup(t,{maxBatches:1});
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 assert.equal(pilot.summary().verified,1);
 await complete(pilot,pilot.queue()[0].batchId);
 assert.equal(pilot.queue()[0].stage,'COMPLETE');
 // Slot is free again: the next album must be accepted, not parked in capacity review.
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 assert.equal(pilot.queue()[1].stage,'LOCAL_VERIFIED');
 assert.equal(pilot.summary().verified,1);
});

test('a failed album frees its capacity slot too',async t=>{
 let calls=0;
 // p1 always fails so the album really ends FAILED; retry now absorbs a single failure.
 const {core,pilot}=setup(t,{maxBatches:1,download:async raw=>{calls++;if(raw.key.id==='p1a')throw Error('nope');return Readable.from([Buffer.from([255,216,255,0])]);}});
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 assert.equal(pilot.queue()[0].stage,'FAILED');
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 assert.equal(pilot.queue()[1].stage,'LOCAL_VERIFIED');
});

test('nextPending surfaces albums that still owe remote work',async t=>{
 const {core,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 assert.equal(pilot.nextPending().batchId,pilot.queue()[0].batchId);
 await complete(pilot,pilot.queue()[0].batchId);
 assert.equal(pilot.nextPending().batchId,pilot.queue()[1].batchId);
 // Park the second album for review; it must still be discoverable for --reconcile.
 pilot.queue()[1].stage='DRIVE_REVIEW_REQUIRED';
 pilot.queue()[1].reason='DRIVE_METADATA_MISMATCH';
 pilot.save();
 assert.equal(pilot.nextPending().batchId,pilot.queue()[1].batchId);
 await complete(pilot,pilot.queue()[1].batchId);
 assert.equal(pilot.nextPending(),null,'nothing pending once every album is complete');
});

test('an explicitly selected album survives save and derive',async t=>{
 const {core,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 const first=pilot.queue()[0].batchId;
 pilot.state.batchId=first;
 pilot.save();
 assert.equal(pilot.state.batchId,first,'selection must not be overwritten by the last entry');
 pilot.state.batchId='stale-id-that-is-gone';
 pilot.save();
 assert.equal(pilot.state.batchId,pilot.queue().at(-1).batchId,'a stale selection falls back to a real album');
});
