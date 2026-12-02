import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNotify, chooseGroup, accountMatches, reconnectAllowed } from '../src/probe.js';
import { acquireLock } from '../src/probe-lock.js';
import fs from 'node:fs';
import path from 'node:path';
test('exact unique discovery and account guard fail closed',()=>{
 assert.equal(chooseGroup({a:{id:'a@g.us',subject:'SIPALING NGODING'}}),'a@g.us');
 assert.equal(chooseGroup({a:{id:'a@g.us',subject:'SIPALING NGODING'},b:{id:'b@g.us',subject:'Grup Kantor'}},'Grup Kantor'),'b@g.us');
 assert.throws(()=>chooseGroup({a:{id:'a@g.us',subject:'SIPALING NGODING'}},'Grup Kantor'),/GROUP_NOT_FOUND/);
 assert.throws(()=>chooseGroup({a:{id:'a@g.us',subject:'SIPALING NGODING'},b:{id:'b@g.us',subject:'SIPALING NGODING'}}),/GROUP_AMBIGUOUS/);
 assert.throws(()=>chooseGroup({a:{id:'a@g.us',subject:'Sipaling ngoding'}}),/GROUP_NOT_FOUND/);
 assert.equal(accountMatches('6281234567890:4@s.whatsapp.net'),true);
 for(const id of ['6285139276882@s.whatsapp.net','6281234567890@lid',undefined]) assert.equal(accountMatches(id),false);
 assert.equal(reconnectAllowed(515,0),true);
 for(const code of [401,440,403,500,undefined]) assert.equal(reconnectAllowed(code,0),false);
 assert.equal(reconnectAllowed(515,3),false);
});
test('lock excludes live/unknown owner and only reclaims proven dead owner',()=>{
 fs.mkdirSync('test/.scratch',{recursive:true}); const dir=fs.mkdtempSync('test/.scratch/probe-'); const file=path.resolve(dir,'lock');
 try {
 const release=acquireLock(file); assert.throws(()=>acquireLock(file),/LOCK/); release(); assert.equal(fs.existsSync(file),false);
 fs.writeFileSync(file,JSON.stringify({pid:123,token:'old'}));
 assert.throws(()=>acquireLock(file,()=>{throw Object.assign(new Error(),{code:'EPERM'});}),/LOCK/);
 const done=acquireLock(file,()=>{throw Object.assign(new Error(),{code:'ESRCH'});}); done();
 fs.writeFileSync(file,'broken'); assert.throws(()=>acquireLock(file),/LOCK/);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('history, other chats, unready and all view-once wrappers are excluded',()=>{
 for(const type of ['append','history',undefined]) assert.deepEqual(normalizeNotify({type,messages:[message]},opts),[]);
 assert.deepEqual(normalizeNotify({type:'notify',messages:[message]},{...opts,ready:false}),[]);
 assert.deepEqual(normalizeNotify({type:'notify',messages:[message]},{...opts,groupId:'other@g.us'}),[]);
 for(const wrapper of ['viewOnceMessage','viewOnceMessageV2','viewOnceMessageV2Extension']) {
  const m={...message,message:{ephemeralMessage:{message:{[wrapper]:{message:message.message}}}}};
  assert.deepEqual(normalizeNotify({type:'notify',messages:[m]},opts),[]);
 }
 const once=structuredClone(message);once.message.imageMessage.viewOnce=true;
 assert.deepEqual(normalizeNotify({type:'notify',messages:[once]},opts),[]);
 const first=normalizeNotify({type:'notify',messages:[message]},opts)[0];
 assert.deepEqual(normalizeNotify({type:'notify',messages:[message]},opts)[0],first);
 const other=structuredClone(message);other.key.participant='456@s.whatsapp.net';
 assert.notEqual(normalizeNotify({type:'notify',messages:[other]},opts)[0].sender,first.sender);
});
const group='fixture@g.us';
const opts={groupId:group,secret:'fixture-only-secret',ready:true};
const message={key:{id:'photo',remoteJid:group,participant:'123@s.whatsapp.net'},messageTimestamp:100,message:{imageMessage:{caption:'.HK Alice 123 secret',url:'https://secret',mediaKey:Buffer.from('secret'),contextInfo:{stanzaId:'parent',participant:'123@s.whatsapp.net',quotedMessage:{albumMessage:{expectedImageCount:2}}}},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:'parent',remoteJid:group,participant:'123@s.whatsapp.net'},messageIndex:0},messageSecret:Buffer.from('secret')}}};
test('notify metadata allowlist redacts identity/content and preserves parent correlation',()=>{
 const row=normalizeNotify({type:'notify',messages:[message]},opts)[0];
 assert.equal(row.kind,'image'); assert.equal(row.code,'.HK');
 assert.equal(row.association.parent.id,row.quoted.id);
 assert.equal(row.association.parent.sender,row.sender);
 assert.equal(row.quoted.album.expectedImageCount,2);
 assert.equal(row.albumVerified,false);
 for(const secret of ['123@s.whatsapp.net','https://secret','Alice','mediaKey','messageSecret','photo',':"parent"']) assert.equal(JSON.stringify(row).includes(secret),false,secret);
});

test('normalizeNotify extracts .SHPB category code case-insensitively',()=>{
 const shpbMsg=structuredClone(message);
 shpbMsg.message.imageMessage.caption='.shpb kegiatan';
 const row=normalizeNotify({type:'notify',messages:[shpbMsg]},opts)[0];
 assert.equal(row.code,'.SHPB');
});
