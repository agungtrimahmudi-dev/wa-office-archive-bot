import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';

const raw=(id,message,sender='a',at=100)=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message,messageTimestamp:at});
const parent=(id,n=2,sender='a',at=100)=>raw(id,{albumMessage:{expectedImageCount:n,expectedVideoCount:0}},sender,at);
const child=(id,p,caption='.SHP uji',sender='a',at=100)=>raw(id,{imageMessage:{caption,mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}},sender,at);

function setup(t,{download}={}){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/multi-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 return {core,root};
}
const okDownload=async()=>Readable.from([Buffer.from([255,216,255,0])]);

test('two complete albums from the same sender are both archived instead of rejected',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 await pilot.receive({type:'notify',messages:[parent('p1',2),child('p1a','p1'),child('p1b','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',2),child('p2a','p2'),child('p2b','p2')]});
 const queue=pilot.state.queue;
 assert.equal(queue.length,2,'both albums must be tracked separately');
 assert.deepEqual(queue.map(q=>q.stage),['LOCAL_VERIFIED','LOCAL_VERIFIED']);
 assert.notEqual(queue[0].batchId,queue[1].batchId,'each album keeps its own batch identity');
 assert.equal(pilot.receipts().length,4);
 assert.equal(pilot.receipts(queue[0].batchId).length,2,'receipts are scoped per batch');
 assert.equal(pilot.receipts(queue[1].batchId).length,2);
 assert.equal(pilot.summary().verified,2);
});

test('drive completion for one album never sends another album receipts',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {finishDrive}=await import('../src/pilot-drive.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 await pilot.receive({type:'notify',messages:[parent('p1',2),child('p1a','p1'),child('p1b','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',2),child('p2a','p2'),child('p2b','p2')]});
 const [first,second]=pilot.state.queue;
 const seen=[];
 const result=await finishDrive(pilot,async payload=>{seen.push(payload);return {state:'COMPLETE',count:2,folder:{id:'child'},files:[{id:'a'},{id:'b'}]};},{batchId:first.batchId});
 assert.equal(seen.length,1);
 assert.equal(seen[0].batchId,first.batchId);
 assert.equal(seen[0].receipts.length,2);
 assert.ok(seen[0].receipts.every(r=>pilot.receipts(first.batchId).some(x=>x.sourceKey===r.sourceKey)));
 assert.ok(!seen[0].receipts.some(r=>pilot.receipts(second.batchId).some(x=>x.sourceKey===r.sourceKey)));
 assert.equal(result.state,'COMPLETE');
 assert.equal(pilot.state.queue[0].stage,'COMPLETE');
 assert.equal(pilot.state.queue[1].stage,'LOCAL_VERIFIED','second album must stay pending');
});

test('reopening keeps the album queue and per-batch receipts',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 await pilot.receive({type:'notify',messages:[parent('p1',2),child('p1a','p1'),child('p1b','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',2),child('p2a','p2'),child('p2b','p2')]});
 const ids=pilot.state.queue.map(q=>q.batchId);
 const reopened=new LocalPilot({core,groupId:'g',root,startedAt:0,download:async()=>{throw Error('no redownload');}});
 assert.deepEqual(reopened.state.queue.map(q=>q.batchId),ids);
 assert.deepEqual(reopened.state.queue.map(q=>q.stage),['LOCAL_VERIFIED','LOCAL_VERIFIED']);
 assert.equal(reopened.receipts(ids[0]).length,2);
 assert.equal(reopened.receipts(ids[1]).length,2);
});

test('a failed album does not block the album after it',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 let calls=0;
 // Fails for this album only, and for every attempt: a single transient failure is retried
 // now, so a test that wants a failed album has to keep it failing.
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,timeoutMs:50,download:async raw=>{calls++;if(raw.key.id==='p1a')throw Error('secret media url');return Readable.from([Buffer.from([255,216,255,0])]);}});
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 assert.equal(pilot.state.queue[0].stage,'FAILED');
 assert.equal(pilot.state.queue[0].reason,'LOCAL_MEDIA_FAILED');
 assert.ok(!JSON.stringify(pilot.summary()).includes('secret'));
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 assert.equal(pilot.state.queue[1].stage,'LOCAL_VERIFIED');
 assert.equal(pilot.receipts(pilot.state.queue[1].batchId).length,1);
});

test('album capacity is bounded and reports review instead of silently dropping',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,maxBatches:1,download:okDownload});
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 assert.equal(pilot.state.queue.length,2);
 assert.equal(pilot.state.queue[0].stage,'LOCAL_VERIFIED');
 assert.equal(pilot.state.queue[1].stage,'CAPACITY_REVIEW');
 assert.equal(pilot.receipts(pilot.state.queue[1].batchId).length,0);
});

test('duplicate notify events neither duplicate the queue nor redownload',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 let downloads=0;
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:async()=>{downloads++;return Readable.from([Buffer.from([255,216,255,0])]);}});
 const event={type:'notify',messages:[parent('p1',2),child('p1a','p1'),child('p1b','p1')]};
 await pilot.receive(event);
 await pilot.receive(event);
 assert.equal(pilot.state.queue.length,1);
 assert.equal(downloads,2);
 assert.equal(pilot.receipts().length,2);
});

test('a photo with an unobserved album parent stays pending and still lets the next album through',async t=>{
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 await pilot.receive({type:'notify',messages:[child('orphan','missing-parent')]});
 assert.equal(pilot.summary().selected,false);
 assert.equal(pilot.summary().queued,0);
 assert.equal(pilot.state.state,'WAITING_ALBUM');
 await pilot.receive({type:'notify',messages:[parent('p2',1),child('p2a','p2')]});
 assert.equal(pilot.summary().verified,1);
});

test('a single photo with no album parent becomes its own batch',async t=>{
 // PRD 3.2: a lone photo is a batch of its own. It used to be counted in `rejected` and never
 // reached the adapter, so Core never heard about it and nothing was ever archived.
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 const lone=raw('lone',{imageMessage:{caption:'.SHP sendiri',mimetype:'image/jpeg'}});
 await pilot.receive({type:'notify',messages:[lone]});

 const batches=core.batches();
 assert.equal(batches.length,1,'the photo must open a batch, not be dropped');
 assert.equal(batches[0].method,'SINGLE_IMAGE','a lone photo is never promoted to an album');
 assert.equal(batches[0].expected,1);
 assert.equal(pilot.queue().length,1,'it must reach the queue');
 assert.equal(pilot.queue()[0].stage,'LOCAL_VERIFIED','its bytes must be downloaded and kept');
 assert.equal(pilot.receipts().length,1,'one receipt for one photo');
 // It must not be confused with a photo whose album parent simply has not arrived yet.
 assert.equal(pilot.summary().rejected,undefined,'nothing is discarded any more');

 // The next album still gets through, which is what the old test was protecting.
 await pilot.receive({type:'notify',messages:[parent('p3',1),child('p3a','p3')]});
 assert.equal(pilot.summary().verified,2);
});

test('an incomplete album is never broken up into standalone photos',async t=>{
 // Opening the gate for lone photos means a child of an unverified album must still be held.
 // If this ever passes by archiving the photo, an album would be silently split apart.
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 // The album promises two photos but only one has arrived so far. Its child carries an
 // association, so it waits in staging: no batch, no queue entry, no download spent.
 await pilot.receive({type:'notify',messages:[parent('p4',2),child('p4a','p4')]});
 assert.equal(core.batches().length,0,'an unverified album must not open a batch');
 assert.equal(pilot.queue().length,0,'an incomplete album must not be queued');
 assert.equal(pilot.receipts().length,0,'and it must not spend a download');

 // The second photo completes the album and it is archived as one album of two.
 await pilot.receive({type:'notify',messages:[child('p4b','p4')]});
 const batches=core.batches();
 assert.equal(batches.length,1,'the completed album opens exactly one batch');
 assert.equal(batches[0].method,'ALBUM','it must never be demoted to SINGLE_IMAGE');
 assert.equal(batches[0].media.length,2,'both photos belong to the same album');
 assert.equal(pilot.queue().length,1,'the completed album is queued once');
 assert.equal(pilot.summary().verified,1);
 assert.equal(pilot.receipts().length,2);
});

test('two photos sent separately stay two batches and are never merged',async t=>{
 // PRD 3.5: sending photos one by one means separate batches. Proximity in time is not
 // evidence of an album, so this must not depend on how close together they arrive.
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {core,root}=setup(t);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:okDownload});
 await pilot.receive({type:'notify',messages:[raw('s1',{imageMessage:{caption:'.SHP satu',mimetype:'image/jpeg'}})]});
 await pilot.receive({type:'notify',messages:[raw('s2',{imageMessage:{caption:'.SHP dua',mimetype:'image/jpeg'}})]});
 const batches=core.batches();
 assert.equal(batches.length,2,'two separate photos are two batches');
 assert.ok(batches.every(b=>b.method==='SINGLE_IMAGE'));
 assert.ok(batches.every(b=>b.media.length===1),'no photo may be pulled into the other batch');
 assert.equal(pilot.queue().length,2);
});