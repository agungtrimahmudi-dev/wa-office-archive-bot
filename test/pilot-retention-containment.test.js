import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';
import {finishDrive} from '../src/pilot-drive.js';
import {planRetention,executeRetention} from '../src/pilot-retention.js';

const raw=(id,message)=>({key:{id,remoteJid:'g',participant:'a',fromMe:false},message,messageTimestamp:100});
const parent=id=>raw(id,{albumMessage:{expectedImageCount:1,expectedVideoCount:0}});
const child=(id,p)=>raw(id,{imageMessage:{caption:'.SHP',mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}});
const ok=async()=>Readable.from([Buffer.from([255,216,255,0])]);

function setup(t){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/contain-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 return {core,root,pilot:new LocalPilot({core,groupId:'g',root,startedAt:99,download:ok})};
}

test('planRetention refuses to run without an explicit pilot root',async t=>{
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1'),child('p1a','p1')]});
 assert.throws(()=>planRetention(pilot,{now:Date.now(),keepAlbums:0,minAgeMs:0}),/pilot root required/);
});

test('a receipt pointing outside the staging root is never moved',async t=>{
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1'),child('p1a','p1')]});
 await finishDrive(pilot,async p=>({state:'COMPLETE',count:1,folder:{id:'f1'},files:[{id:'i1'}]}),{batchId:pilot.queue()[0].batchId});

 // Simulate the copied-database case: the receipt still points at the original location.
 const outside=path.join(root,'..','outside.image');
 fs.writeFileSync(outside,Buffer.from([255,216,255,0]));
 const receipt=pilot.receipts()[0];
 pilot.core.db.prepare('UPDATE media_receipts SET data=? WHERE source_key=?')
  .run(JSON.stringify({...receipt,path:outside}),receipt.sourceKey);

 const plan=planRetention(pilot,{now:Date.now()+86400000*10,keepAlbums:0,minAgeMs:0,root});
 assert.equal(plan.candidates.length,0,'outside file must not be a candidate');
 assert.equal(plan.protected[0].reason,'OUTSIDE_STAGING_ROOT');

 const result=executeRetention(pilot,plan,{quarantine:path.join(root,'quarantine')});
 assert.equal(result.moved,0);
 assert.ok(fs.existsSync(outside),'the outside file is untouched');
 fs.rmSync(outside,{force:true});
});

test('a symlinked staging file is refused even inside the root',async t=>{
 const {core,root,pilot}=setup(t);
 await pilot.receive({type:'notify',messages:[parent('p1'),child('p1a','p1')]});
 await finishDrive(pilot,async p=>({state:'COMPLETE',count:1,folder:{id:'f1'},files:[{id:'i1'}]}),{batchId:pilot.queue()[0].batchId});
 const receipt=pilot.receipts()[0];
 const real=path.join(root,'images','real.image');
 fs.renameSync(receipt.path,real);
 try{fs.symlinkSync(real,receipt.path);}catch{return;} // symlink may need privileges on Windows

 const plan=planRetention(pilot,{now:Date.now()+86400000*10,keepAlbums:0,minAgeMs:0,root});
 assert.equal(plan.candidates.length,0);
 assert.equal(plan.protected[0].reason,'LOCAL_NOT_REGULAR');
});
