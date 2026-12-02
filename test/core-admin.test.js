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
// A reply message: text carrying a quoted image reference.
const reply=(id,quotedId,sender,text='.HK 1.1',at=100)=>raw(id,{extendedTextMessage:{text,contextInfo:{stanzaId:quotedId,remoteJid:'g',participant:quotedId===null?null:quotedId.sender}}},sender,at);
const ok=async()=>Readable.from([Buffer.from([255,216,255,0])]);

function setupCore(t,{admins=[]}={}){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const root=fs.mkdtempSync('test/.scratch/admin-');
 const core=new Core(root+'/state.sqlite',{groups:['g'],allowedFolders:['f'],admins});
 t.after(()=>{core.close();fs.rmSync(root,{recursive:true,force:true});});
 core.configure([{id:'hk',keyword:'.HK',name:'Harian',folderId:'f',active:true},{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f',active:true}]);
 return {core,root};
}

test('cross-sender reply is refused when the sender is not a registered admin',async t=>{
 const {core}=setupCore(t,{admins:['admin-1']});
 core.ingest({id:'photo-1',group:'g',sender:'owner-1',type:'image',caption:'.SHP',mime:'image/jpeg',sourceAt:100});
 core.ingest({id:'reply-1',group:'g',sender:'stranger-1',type:'text',text:'.HK 1.1',quoted:{id:'photo-1',group:'g',sender:'owner-1'}});
 const instruction=core.instructions().find(i=>i.text==='.HK 1.1');
 assert.equal(instruction.status,'UNAUTHORIZED_INSTRUCTION');
});

test('a registered admin may instruct another sender batch in the same group',async t=>{
 const {core}=setupCore(t,{admins:['admin-1']});
 core.ingest({id:'photo-2',group:'g',sender:'owner-1',type:'image',caption:'.SHP',mime:'image/jpeg',sourceAt:100});
 assert.equal(core.batches()[0].status,'READY');
 core.ingest({id:'reply-2',group:'g',sender:'admin-1',type:'text',text:'.HK koreksi',quoted:{id:'photo-2',group:'g',sender:'owner-1'}});
 const instruction=core.instructions().find(i=>i.text==='.HK koreksi');
 assert.equal(instruction.status,'APPLIED');
 assert.equal(instruction.batchId,core.batches()[0].id);
 // The applied instruction is attributed to the admin, not to the photo owner.
 const applied=core.batches()[0].instructions.find(i=>i.raw==='.HK koreksi');
 assert.equal(applied.key,core.key({group:'g',sender:'admin-1',id:'reply-2'}));
});

test('an admin from another group is still refused',async t=>{
 const {core}=setupCore(t,{admins:['admin-1']});
 core.ingest({id:'photo-3',group:'g',sender:'owner-1',type:'image',caption:'.SHP',mime:'image/jpeg',sourceAt:100});
 core.ingest({id:'reply-3',group:'g',sender:'admin-1',type:'text',text:'.HK x',quoted:{id:'photo-3',group:'other-group',sender:'owner-1'}});
 const instruction=core.instructions().find(i=>i.text==='.HK x');
 assert.equal(instruction.status,'UNAUTHORIZED_INSTRUCTION','stale group reference must not authorise');
});

test('admin list is explicit and never inferred from the group membership',async t=>{
 const {core}=setupCore(t,{admins:[]});
 core.ingest({id:'photo-4',group:'g',sender:'owner-1',type:'image',caption:'.SHP',mime:'image/jpeg',sourceAt:100});
 core.ingest({id:'reply-4',group:'g',sender:'owner-1',type:'text',text:'.HK own',quoted:{id:'photo-4',group:'g',sender:'owner-1'}});
 assert.equal(core.instructions().find(i=>i.text==='.HK own').status,'APPLIED','own reply still works without admins');
 assert.equal(core.isAdmin('owner-1'),false);
});
