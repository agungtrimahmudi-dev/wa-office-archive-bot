import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';
import {finishDrive} from '../src/pilot-drive.js';
import {acknowledge} from '../src/pilot-success.js';
import {albumFolderName} from '../src/album-naming.js';

const raw=(id,message,sender='a',at=100)=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message,messageTimestamp:at});
const parent=(id,n,sender='a',at=100)=>raw(id,{albumMessage:{expectedImageCount:n,expectedVideoCount:0}},sender,at);
const child=(id,p,sender='a',at=100)=>raw(id,{imageMessage:{caption:'.SHP laporan',mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}},sender,at);

const folderName=(pilot,core,batch)=>
 albumFolderName({batch,receipts:pilot.receipts(batch.id),keyOf:core.key.bind(core)});

test('three albums are archived unattended, each with its own folder name and its own acknowledgement',async t=>{
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/e2e-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);

 const day=(d)=>1794973200+d*86400;
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:day(-1),download:async()=>Readable.from([Buffer.from([255,216,255,0])])});

 // Three separate albums from two different senders across three days.
 const albums=[
  {p:'a1',sender:'s1',at:day(0),n:2},
  {p:'a2',sender:'s1',at:day(1),n:3},
  {p:'a3',sender:'s2',at:day(2),n:1},
 ];
 for(const album of albums){
  const messages=[parent(album.p,album.n,album.sender,album.at)];
  for(let i=0;i<album.n;i++)messages.push(child(album.p+'-'+i,album.p,album.sender,album.at+i));
  await pilot.receive({type:'notify',messages});
 }

 assert.equal(pilot.summary().queued,3,'all three albums must be queued');
 assert.equal(pilot.summary().verified,3,'all three must finish downloading');
 assert.equal(pilot.receipts().length,6,'receipts sum to the album sizes');
 assert.equal(new Set(pilot.queue().map(e=>e.batchId)).size,3,'each album keeps a distinct batch');

 // Drive the queue exactly as scripts/local_pilot.mjs does.
 const uploaded=[];
 let n=0;
 for(const entry of [...pilot.queue()]){
  const batch=core.batches().find(b=>b.id===entry.batchId);
  const name=folderName(pilot,core,batch);
  assert.match(name,/^SHP_\d{4}-\d{2}-\d{2}_[0-9a-f]{8}$/,'folder name carries the source date plus a per-album discriminator');
  const result=await finishDrive(pilot,async payload=>{
   assert.equal(payload.batchId,entry.batchId);
   assert.equal(payload.receipts.length,batch.expected,'payload carries only this album receipts');
   uploaded.push({name,count:payload.receipts.length});
   return {state:'COMPLETE',count:batch.expected,folder:{id:'folder-'+batch.id,name},files:payload.receipts.map((r,i)=>({id:'file-'+batch.id+'-'+i}))};
  },{batchId:entry.batchId});
  assert.equal(result.state,'COMPLETE');
  n++;
 }
 assert.equal(n,3);
 assert.deepEqual(uploaded.map(u=>u.count),[2,3,1]);

 const names=uploaded.map(u=>u.name);
 assert.equal(new Set(names).size,3,'three different days produce three different folder names');

 // Every album is complete and independently acknowledgeable.
 assert.equal(pilot.state.state,'COMPLETE');
 assert.ok(pilot.queue().every(e=>e.stage==='COMPLETE'&&e.drive?.state==='COMPLETE'));

 // A second drive call for an already complete album must not re-upload.
 const calls=uploaded.length;
 await finishDrive(pilot,async()=>{uploaded.push({name:'X',count:0});return {state:'COMPLETE',count:0,folder:{id:'x'},files:[]};},{batchId:pilot.queue()[0].batchId});
 assert.equal(uploaded.length,calls,'completed album is never re-sent to Drive');
});

test('two albums from the same day each get their own folder instead of one deadlocking',async t=>{
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/same-day-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);

 // Both albums land on the same Asia/Makassar date; only the sender and hour differ.
 const at=1794960000;
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:at-10,download:async()=>Readable.from([Buffer.from([255,216,255,0])])});
 const msgs=[parent('p1',2,'s1',at),child('p1a','p1','s1',at),child('p1b','p1','s1',at+1),
             parent('p2',2,'s2',at+3600),child('p2a','p2','s2',at+3600),child('p2b','p2','s2',at+3601)];
 await pilot.receive({type:'notify',messages:msgs});

 assert.equal(pilot.summary().verified,2,'both same-day albums must download');

 // The old date-only name made the Drive worker reject the second album with
 // FOLDER_NAME_TAKEN, and --reconcile could never resolve it. Names must differ now.
 const names=[];
 for(const entry of [...pilot.queue()]){
  const batch=core.batches().find(b=>b.id===entry.batchId);
  const name=folderName(pilot,core,batch);
  names.push(name);
  await finishDrive(pilot,async payload=>({state:'COMPLETE',count:batch.expected,folder:{id:'f-'+batch.id,name},files:payload.receipts.map((r,i)=>({id:'x'+i}))}),{batchId:entry.batchId});
 }
 assert.equal(new Set(names).size,2,'same-day albums must not share a folder name');
 assert.equal(pilot.queue().every(e=>e.stage==='COMPLETE'),true,'both albums must reach COMPLETE, not DRIVE_REVIEW_REQUIRED');
});

test('acknowledgement stays bound to one album and never leaks to the next',async t=>{
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/ack-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:async()=>Readable.from([Buffer.from([255,216,255,0])])});
 await pilot.receive({type:'notify',messages:[parent('p1',2),child('p1a','p1'),child('p1b','p1')]});
 await pilot.receive({type:'notify',messages:[parent('p2',2),child('p2a','p2'),child('p2b','p2')]});
 for(const entry of pilot.queue())await finishDrive(pilot,async p=>({state:'COMPLETE',count:2,folder:{id:'f-'+p.batchId},files:[{id:'1'},{id:'2'}]}),{batchId:entry.batchId});

 const sent=[];
 const socket={async sendMessage(jid,content){sent.push({jid,content});return {key:{id:'send-'+sent.length}};}};
 const [first,second]=pilot.queue();
 const batch1=core.batches().find(b=>b.id===first.batchId);
 const media1=batch1.media[0];
 const target1={group:'g',sender:media1.sender,id:media1.id,fromMe:false,caption:'.SHP satu'};

 pilot.state.batchId=first.batchId;
 await acknowledge(pilot,socket,target1);
 assert.equal(sent.length,2,'one reaction plus one reply');
 assert.equal(first.success.reaction.status,'SENT');
 assert.equal(first.success.reply.status,'SENT');
 assert.equal(second.success,undefined,'the second album must not inherit an acknowledgement');

 // Re-running the same album is a no-op; the second album needs its own target.
 await acknowledge(pilot,socket,target1);
 assert.equal(sent.length,2,'sent work is not repeated');
 pilot.state.batchId=second.batchId;
 // A photo from album one must be refused for album two, not silently acknowledged.
 await assert.rejects(acknowledge(pilot,socket,target1),/SUCCESS_TARGET_NOT_IN_BATCH|SUCCESS_TARGET_CHANGED/);
});
