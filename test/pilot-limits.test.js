import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {Core} from '../src/core.js';import {LocalPilot} from '../src/local-pilot.js';
const raw=(id,message,sender='a',at=100)=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message,messageTimestamp:at});
const parent=(id,n=1)=>raw(id,{albumMessage:{expectedImageCount:n,expectedVideoCount:0}});
const child=(id,p='p',caption='.SHP')=>raw(id,{imageMessage:{caption,mimetype:'image/jpeg'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:p,remoteJid:'g'}}}});
function setup(t,download=async()=>{throw Error('secret media URL');}){fs.mkdirSync('test/.scratch',{recursive:true});const root=fs.mkdtempSync('test/.scratch/limits-');const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});t.after(()=>{core.close();fs.rmSync(root,{force:true,recursive:true});});core.configure([{id:'s',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);return {core,p:new LocalPilot({core,root,groupId:'g',download,startedAt:99,timeoutMs:5000,maxAttempts:1})};}
test('two albums completed in the same event are both queued',async t=>{const {p}=setup(t,async()=>{const {Readable}=await import('node:stream');return Readable.from([Buffer.from([255,216,255,0])]);});await p.receive({type:'notify',messages:[parent('p',1),parent('q',1)]});assert.equal(p.summary().queued,0);await p.receive({type:'notify',messages:[child('px','p'),child('qx','q')]});assert.equal(p.summary().queued,2);assert.equal(p.summary().verified,2);});
test('pilot enforces count scope and sanitizes download failure',async t=>{const {p}=setup(t);await p.receive({type:'notify',messages:[parent('p'),child('x')]});assert.equal(p.summary().state,'FAILED');assert.equal(p.summary().reason,'LOCAL_MEDIA_FAILED');assert.ok(!JSON.stringify(p.summary()).includes('secret'));});
test('pilot hard deadline settles a stuck download without indefinite retries',async t=>{const {p}=setup(t,()=>new Promise(()=>{}));await p.receive({type:'notify',messages:[parent('p'),child('x')]});assert.equal(p.summary().state,'FAILED');});
test('pilot rejects stale own and viewonce events before selection',async t=>{const {p}=setup(t);const own=child('o');own.key.fromMe=true;const view=child('v');view.message.imageMessage.viewOnce=true;await p.receive({type:'notify',messages:[raw('old',{albumMessage:{}},'a',1),own,view]});assert.equal(p.summary().selected,false);});
// The deadline bounds the download, not the local write. A healthy download whose file write
// outlives the deadline must still be archived: the timer used to fire inside ingestImage and
// destroy the stream mid-write, which marked a good photo LOCAL_MEDIA_FAILED.
const slowWrite=async()=>{const {Readable}=await import('node:stream');const stream=Readable.from([Buffer.from([255,216,255,0])]);const iterate=stream[Symbol.asyncIterator].bind(stream);stream[Symbol.asyncIterator]=()=>{const inner=iterate();return {next:()=>new Promise(r=>setTimeout(()=>r(inner.next()),60)),return:v=>inner.return?inner.return(v):Promise.resolve({done:true,value:v})};};return stream;};
test('a deadline exceeded during the local write does not discard a healthy download',async t=>{const {p}=setup(t,slowWrite);await p.receive({type:'notify',messages:[parent('p'),child('x')]});assert.equal(p.summary().verified,1,'the photo must survive a slow disk write');assert.equal(p.summary().reason,undefined,'a slow write is not a media failure');});
// A stuck download is now retried, so its cost is bounded by the attempt cap rather than by
// luck. That is the operational budget: 30s deadline x 3 attempts = 90s worst case per photo.
test('a stuck download costs at most one deadline per allowed attempt',async t=>{
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/attempts-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f']});
 t.after(()=>{core.close();fs.rmSync(root,{force:true,recursive:true});});
 core.configure([{id:'s',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 let calls=0;
 // A 30ms deadline keeps the test fast while exercising the same code path as production's
 // 30s; the point is the count of attempts, not how long one attempt waits.
 const p=new LocalPilot({core,root,groupId:'g',startedAt:99,timeoutMs:30,maxAttempts:3,download:async()=>{calls++;return new Promise(()=>{});}});
 await p.receive({type:'notify',messages:[parent('p'),child('x')]});
 assert.equal(calls,3,'a stuck download is tried exactly maxAttempts times');
 assert.equal(p.queue()[0].attempts,3);
 assert.equal(p.queue()[0].stage,'FAILED');
 assert.equal(p.summary().reason,'LOCAL_MEDIA_FAILED');
});
