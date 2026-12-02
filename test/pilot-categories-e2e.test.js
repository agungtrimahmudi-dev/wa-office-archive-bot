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
const child=(id,p,caption,sender='a',at=100)=>raw(id,{imageMessage:{caption,mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}},sender,at);

const CATEGORIES=[
 {id:'kat_001',keyword:'.HK',name:'HK',folderId:'f-hk',active:true},
 {id:'kat_002',keyword:'.VHTS',name:'VHTS',folderId:'f-vhts',active:true},
 {id:'kat_003',keyword:'.SHPB',name:'SHPB',folderId:'f-shpb',active:true},
 {id:'kat_004',keyword:'.SHP',name:'SHP',folderId:'f-shp',active:true},
 {id:'kat_005',keyword:'.HPB',name:'HPB',folderId:'f-hpb',active:true},
];

const setup=t=>{
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/categories-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:CATEGORIES.map(c=>c.folderId)});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure(CATEGORIES);
 const pilot=new LocalPilot({core,groupId:'g',root,startedAt:99,download:async()=>Readable.from([Buffer.from([255,216,255,0])])});
 return {core,pilot,root};
};

const at=1794960000;
const folderName=(pilot,core,batch)=>albumFolderName({batch,receipts:pilot.receipts(batch.id),keyOf:core.key.bind(core)});

test('each category is archived into its own parent folder, not one shared SHP folder',async t=>{
 const {core,pilot}=setup(t);
 // One album per category, all on the same source date and with the same photo count.
 let n=0;
 for(const category of CATEGORIES){
  const p='p'+(++n);
  await pilot.receive({type:'notify',messages:[
   parent(p,2,'s',at),
   child(p+'-0',p,`${category.keyword} dokumen`,'s',at),
   child(p+'-1',p,`${category.keyword} dokumen`,'s',at+1),
  ]});
 }

 assert.equal(pilot.summary().queued,5,'all five categories must queue');
 assert.equal(pilot.summary().verified,5,'all five must download: none may be refused as out of scope');

 // Drive the queue the way scripts/local_pilot.mjs does, and record where each album went.
 const placed=[];
 for(const entry of [...pilot.queue()]){
  const batch=core.batches().find(b=>b.id===entry.batchId);
  const name=folderName(pilot,core,batch);
  assert.match(name,new RegExp('^'+batch.snapshot.keyword.slice(1)+'_\\d{4}-\\d{2}-\\d{2}_[0-9a-f]{8}$'));
  placed.push({keyword:batch.snapshot.keyword,parent:batch.snapshot.folderId,name});
  const result=await finishDrive(pilot,async payload=>({
   state:'COMPLETE',count:batch.expected,folder:{id:'folder-'+batch.id,name},
   files:payload.receipts.map((r,i)=>({id:batch.id+'-'+i})),
  }),{batchId:entry.batchId});
  assert.equal(result.state,'COMPLETE');
 }

 assert.equal(placed.length,5);
 // The prefix and the destination both follow the album's own category.
 assert.deepEqual(placed.map(p=>p.keyword).sort(),['.HK','.HPB','.SHP','.SHPB','.VHTS']);
 for(const p of placed){
  assert.equal(p.parent,CATEGORIES.find(c=>c.keyword===p.keyword).folderId,`${p.keyword} must stay in its own parent`);
  assert.equal(p.name.split('_')[0],p.keyword.slice(1),'the folder name must not claim another category');
 }
 assert.equal(new Set(placed.map(p=>p.name)).size,5,'same-date albums across categories must not collide');
 assert.equal(pilot.queue().every(e=>e.stage==='COMPLETE'),true);
});

test('an album of a disabled category never reaches Drive and never spends a download',async t=>{
 const {core,pilot}=setup(t);
 // A category can be switched off in Sheets while the receiver is running. Its album is
 // held as WAITING_CODE rather than queued: refusing it silently would be worse, because
 // nobody would learn that the category is off.
 core.configure(CATEGORIES.map(c=>({...c,active:c.keyword!=='.HPB'})));
 const downloaded=[];
 pilot.download=async()=>{downloaded.push(1);return Readable.from([Buffer.from([255,216,255,0])]);};
 await pilot.receive({type:'notify',messages:[parent('q1',2,'s',at),child('q1-0','q1','.HPB x','s',at),child('q1-1','q1','.HPB x','s',at+1)]});

 const batch=core.batches()[0];
 assert.equal(batch.status,'WAITING_CODE','a disabled category must wait for a code, not vanish');
 assert.equal(batch.reason,'DISABLED_CODE','the reason must name the real cause');
 assert.equal(pilot.queue().length,0,'nothing is queued for an album that has no approved category');
 assert.equal(downloaded.length,0,'a held album must not spend any download');
});

test('an acknowledgement names the album category and its real photo count',async t=>{
 const {core,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[
  parent('v1',3,'s',at),child('v1-0','v1','.VHTS serah terima','s',at),
  child('v1-1','v1','.VHTS serah terima','s',at+1),child('v1-2','v1','.VHTS serah terima','s',at+2),
 ]});
 const entry=pilot.queue()[0];
 const batch=core.batches().find(b=>b.id===entry.batchId);
 await finishDrive(pilot,async payload=>({
  state:'COMPLETE',count:3,folder:{id:'folder-v',name:'VHTS_x'},files:payload.receipts.map((r,i)=>({id:'f'+i})),
 }),{batchId:entry.batchId});

 const sent=[];
 const socket={async sendMessage(jid,content){sent.push(content);return {key:{id:'s'+sent.length}};}};
 const media=batch.media[0];
 pilot.state.batchId=entry.batchId;
 await acknowledge(pilot,socket,{group:'g',sender:media.sender,id:media.id,fromMe:false,caption:'.VHTS serah terima'});
 assert.equal(sent.length,2);
 assert.equal(sent[1].text,'Berhasil diarsipkan: 3 foto · VHTS.','a three-photo VHTS album must be acknowledged truthfully');
});

test('a standalone photo is archived on its own and acknowledged with its real count',async t=>{
 // The whole path for one lone photo: intake, its own folder, its own file, its own reply.
 // This is the end of the PRD requirement that a single photo is a batch of its own.
 const {core,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[
  raw('solo',{imageMessage:{caption:'.SHP satu foto',mimetype:'image/jpeg'}}, 's', at),
 ]});
 assert.equal(pilot.queue().length,1);
 const entry=pilot.queue()[0];
 const batch=core.batches().find(b=>b.id===entry.batchId);
 assert.equal(batch.method,'SINGLE_IMAGE');

 const name=folderName(pilot,core,batch);
 assert.match(name,new RegExp('^SHP_\\d{4}-\\d{2}-\\d{2}_[0-9a-f]{8}$'),'a lone photo gets a unique folder too');
 const result=await finishDrive(pilot,async payload=>({
  state:'COMPLETE',count:1,folder:{id:'folder-solo',name},
  files:payload.receipts.map((r,i)=>({id:'solo-'+i})),
 }),{batchId:entry.batchId});
 assert.equal(result.count,1);

 const sent=[];
 const socket={async sendMessage(jid,content){sent.push(content);return {key:{id:'s'+sent.length}};}};
 const media=batch.media[0];
 pilot.state.batchId=entry.batchId;
 await acknowledge(pilot,socket,{group:'g',sender:media.sender,id:media.id,fromMe:false,caption:'.SHP satu foto'});
 assert.equal(sent[1].text,'Berhasil diarsipkan: 1 foto · SHP.','the reply must state one photo, not two');
});