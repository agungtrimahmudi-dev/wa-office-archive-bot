import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';
import {finishDrive} from '../src/pilot-drive.js';

const raw=(id,message,sender='a',at=100)=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message,messageTimestamp:at});
const parent=(id,n=1,sender='a',at=100)=>raw(id,{albumMessage:{expectedImageCount:n,expectedVideoCount:0}},sender,at);
const child=(id,p,sender='a',at=100)=>raw(id,{imageMessage:{caption:'.SHP',mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g',participant:null}}}},sender,at);
const ok=async()=>Readable.from([Buffer.from([255,216,255,0])]);

function setup(t,{admins=[]}={}){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/correct-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f'],admins});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([
  {id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true},
  {id:'hk',keyword:'.HK',name:'Harian',folderId:'f',active:true},
 ]);
 return {core,root,pilot:null};
}
function localSetup(t,{admins=[]}={}){
 const ctx=setup(t,{admins});
 ctx.pilot=new LocalPilot({core:ctx.core,groupId:'g',root:ctx.root,startedAt:99,download:ok});
 return ctx;
}
async function archived(t,{admins=[]}={}){
 const ctx=setup(t,{admins});
 const pilot=new LocalPilot({core:ctx.core,groupId:'g',root:ctx.root,startedAt:99,download:ok});
 await pilot.receive({type:'notify',messages:[parent('p1',2),child('p1a','p1'),child('p1b','p1')]});
 const entry=pilot.queue()[0];
 await finishDrive(pilot,async p=>({state:'COMPLETE',count:2,folder:{id:'folder-1'},files:[{id:'f1'},{id:'f2'}]}),{batchId:entry.batchId});
 return {...ctx,pilot,entry,batchId:entry.batchId};
}

test('a correction is refused for a completed batch instead of silently recategorising it',async t=>{
 const mod=await import('../src/pilot-correction.js').catch(()=>({}));
 assert.equal(typeof mod.requestCorrection,'function','pilot-correction module must exist');
 const {core,pilot,batchId}=await archived(t);
 const result=mod.requestCorrection(pilot,{batchId,sender:'a',text:'.HK 9.9'});
 assert.equal(result.accepted,false);
 assert.equal(result.reason,'BATCH_ALREADY_COMPLETE');
 const batch=core.batches().find(b=>b.id===batchId);
 assert.equal(batch.snapshot.keyword,'.SHP','the archived batch keeps its category');
 assert.equal(batch.status,'COMPLETED');
});

test('a correction on a READY batch still waiting is applied and recorded as a request only',async t=>{
 const mod=await import('../src/pilot-correction.js');
 const {core,pilot}=localSetup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 const entry=pilot.queue()[0];
 assert.equal(entry.stage,'LOCAL_VERIFIED');
 const result=mod.requestCorrection(pilot,{batchId:entry.batchId,sender:'a',text:'.HK 3.3'});
 assert.equal(result.accepted,true);
 assert.equal(result.applied,false,'a correction never rewrites routing on its own');
 const batch=core.batches().find(b=>b.id===entry.batchId);
 assert.equal(batch.snapshot.keyword,'.SHP','staged batch untouched until an operator decides');
 assert.equal(pilot.state.corrections.length,1);
 assert.equal(pilot.state.corrections[0].requested,'.HK 3.3');
});

test('corrections require a known sender and a non-empty instruction',async t=>{
 const mod=await import('../src/pilot-correction.js');
 const {core,pilot}=localSetup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 const batchId=pilot.queue()[0].batchId;
 for(const bad of [{batchId,sender:'',text:'.HK 1'},{batchId,sender:'a',text:''},{batchId:'nope',sender:'a',text:'.HK 1'},{batchId,sender:'a',text:'   '}]){
  assert.equal(mod.requestCorrection(pilot,bad).accepted,false);
 }
 assert.equal(pilot.state.corrections.length,0);
});

test('only the batch owner or a registered admin may request a correction',async t=>{
 const mod=await import('../src/pilot-correction.js');
 const {core,pilot}=localSetup(t,{admins:['admin-1']});
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 const batchId=pilot.queue()[0].batchId;
 assert.equal(mod.requestCorrection(pilot,{batchId,sender:'stranger',text:'.HK 1'}).reason,'UNAUTHORIZED_CORRECTION');
 assert.equal(pilot.state.corrections.length,0);
 assert.equal(mod.requestCorrection(pilot,{batchId,sender:'admin-1',text:'.HK 1'}).accepted,true);
 const second=pilot.queue()[0].batchId;
 assert.equal(mod.requestCorrection(pilot,{batchId:second,sender:'a',text:'.HK 2'}).accepted,true);
});

test('a correction request is durable across a reopen and does not duplicate',async t=>{
 const mod=await import('../src/pilot-correction.js');
 const {core,root,pilot}=localSetup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 const batchId=pilot.queue()[0].batchId;
 mod.requestCorrection(pilot,{batchId,sender:'a',text:'.HK 7'});
 mod.requestCorrection(pilot,{batchId,sender:'a',text:'.HK 7'});
 const reopened=new LocalPilot({core,groupId:'g',root,startedAt:0,download:async()=>{throw Error('x')}});
 assert.equal(reopened.state.corrections.length,1,'identical request is deduplicated');
 assert.equal(reopened.state.corrections[0].text,'.HK 7');
});

test('an applied correction needs an explicit operator decision and reports review otherwise',async t=>{
 const mod=await import('../src/pilot-correction.js');
 const {core,pilot}=localSetup(t);
 await pilot.receive({type:'notify',messages:[parent('p1',1),child('p1a','p1')]});
 const batchId=pilot.queue()[0].batchId;
 const req=mod.requestCorrection(pilot,{batchId,sender:'a',text:'.HK 4.4'});
 const id=req.id;
 assert.equal(mod.decideCorrection(pilot,{id,decision:'apply',operator:'op-1'}).accepted,false);
 assert.equal(mod.decideCorrection(pilot,{id,decision:'whatever',operator:'op-1'}).accepted,false);
 const rejected=mod.decideCorrection(pilot,{id,decision:'reject',operator:'op-1'});
 assert.equal(rejected.accepted,true);
 assert.equal(pilot.state.corrections[0].status,'REJECTED');
 assert.equal(pilot.state.corrections[0].operator,'op-1');
});
