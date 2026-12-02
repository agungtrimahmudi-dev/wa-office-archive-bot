import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';
import {finishDrive,archiveWithRetry} from '../src/pilot-drive.js';
test('worker refuses nonmatching durable receipts before boundary',async()=>{let called=false;const pilot={state:{state:'LOCAL_VERIFIED',batchId:'b'},receipts:()=>[{sourceKey:'wrong'}],core:{batches:()=>[{id:'b',status:'READY',method:'ALBUM',expected:1,media:[{}],snapshot:{keyword:'.SHP'}}],key:()=> 'right'}};await assert.rejects(()=>finishDrive(pilot,async()=>{called=true;}));assert.equal(called,false);});

async function makeVerifiedPilot(t){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/drive-retry-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:async()=>Readable.from([Buffer.from([255,216,255,0])])});
 await pilot.receive({type:'notify',messages:[{key:{id:'m1',remoteJid:'g',participant:'s',fromMe:false},message:{imageMessage:{caption:'.SHP uji',mimetype:'image/jpeg'}},messageTimestamp:100}]});
 return {core,pilot};
}

test('transient Drive failure retries boundedly and completes without manual reconcile',async t=>{
 const {pilot}=await makeVerifiedPilot(t);
 const entry=pilot.queue()[0];
 const delays=[];
 let calls=0;
 const result=await archiveWithRetry(pilot,async payload=>{
  calls++;
  if(calls<3)throw Error('DRIVE_TRANSIENT_HTTP');
  return {state:'COMPLETE',count:1,folder:{id:'f1',name:'SHP_x'},files:payload.receipts.map(()=>({id:'i1'}))};
 },{batchId:entry.batchId,maxAttempts:3,baseDelayMs:10,sleep:async ms=>{delays.push(ms);}});
 assert.equal(calls,3);
 assert.deepEqual(delays,[10,20]);
 assert.equal(result.state,'COMPLETE');
 assert.equal(entry.stage,'COMPLETE');
 assert.equal(entry.driveAttempts,3);
});

test('non-transient Drive failure stops after one attempt without burning retry budget',async t=>{
 for(const code of ['DRIVE_QUOTA_OR_PERMISSION','DRIVE_AUTH_ERROR','UNCERTAIN_POST_REVIEW_REQUIRED','DRIVE_CONFLICT']){
  const {pilot}=await makeVerifiedPilot(t);
  const entry=pilot.queue()[0];
  let calls=0;
  await assert.rejects(archiveWithRetry(pilot,async()=>{calls++;throw Error(code);},{batchId:entry.batchId,maxAttempts:3,baseDelayMs:10,sleep:async()=>{}}),new RegExp(code));
  assert.equal(calls,1,`${code} must never retry`);
  assert.equal(entry.stage,'DRIVE_PENDING');
 }
});

test('archiveWithRetry refuses to touch an album already parked in DRIVE_REVIEW_REQUIRED',async t=>{
 const {pilot}=await makeVerifiedPilot(t);
 const entry=pilot.queue()[0];
 entry.stage='DRIVE_REVIEW_REQUIRED';
 entry.reason='DRIVE_TRANSIENT_HTTP';
 pilot.save();
 let calls=0;
 await archiveWithRetry(pilot,async()=>{calls++;return {};},{batchId:entry.batchId,maxAttempts:3,sleep:async()=>{}});
 assert.equal(calls,0,'DRIVE_REVIEW_REQUIRED must require explicit --reconcile');
});

test('exhausted transient retries stop at maxAttempts and leave audit trail',async t=>{
 const {core,pilot}=await makeVerifiedPilot(t);
 const entry=pilot.queue()[0];
 let calls=0;
 await assert.rejects(
  archiveWithRetry(pilot,async()=>{calls++;throw Error('DRIVE_TRANSIENT_HTTP');},{batchId:entry.batchId,maxAttempts:3,baseDelayMs:1,sleep:async()=>{}}),
  /DRIVE_TRANSIENT_HTTP/,
 );
 assert.equal(calls,3);
 assert.equal(entry.driveAttempts,3);
 assert.equal(core.audit().filter(a=>a.reason==='DRIVE_RETRY_SCHEDULED').length,2);
});
