import test from 'node:test';
import assert from 'node:assert/strict';
import {Core} from '../src/core.js';
import {MetadataAdapter} from '../src/metadata-adapter.js';
const raw=(id,body,sender='a')=>({key:{id,remoteJid:'g',participant:sender,fromMe:false},message:body});
test('raw projection preserves caption and reply description without media secrets, actual actor album correlation',async t=>{
 const mod=await import('../src/raw-metadata.js').catch(()=>({}));assert.equal(typeof mod.normalizeRaw,'function');
 const c=new Core(':memory:',{groups:['g'],allowedFolders:['f']});t.after(()=>c.close());c.configure([{id:'new',keyword:'.NEW',name:'New',folderId:'f',active:true}]);const a=new MetadataAdapter(c);
 const caption='  .new zoom 1.1';
 const e=mod.normalizeRaw(raw('x',{imageMessage:{caption,mediaKey:'SECRET',url:'SECRET'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:'P',remoteJid:'g',participant:null,fromMe:true}}}}));
 assert.equal(e.rawCaption,caption);assert.ok(!JSON.stringify(e).includes('SECRET'));a.stage(e);
 a.stage(mod.normalizeRaw(raw('P',{albumMessage:{expectedImageCount:1,expectedVideoCount:0}})));a.project();
 assert.equal(c.batches()[0].description,'zoom 1.1');assert.equal(c.batches()[0].media[0].caption,caption);
 a.stage(mod.normalizeRaw(raw('s',{imageMessage:{}})));a.stage(mod.normalizeRaw(raw('r',{extendedTextMessage:{text:'.NEW free description',contextInfo:{stanzaId:'s',remoteJid:'g',participant:'a',quotedMessage:{imageMessage:{}}}}})));a.project();
 assert.equal(c.batches()[1].description,'free description');
 a.stage(mod.normalizeRaw(raw('badP',{albumMessage:{expectedImageCount:1,expectedVideoCount:0}})));
 a.stage(mod.normalizeRaw(raw('badChild',{imageMessage:{caption:'.NEW'},messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{id:'badP',remoteJid:'g',participant:'different'}}}})));a.project();
 assert.equal(c.batches().some(b=>b.albumId==='badP'),false);
 assert.equal(mod.normalizeRaw(raw('v',{viewOnceMessage:{message:{imageMessage:{}}}})),null);
});

test('ephemeralMessage-wrapped photos, albums, and replies are unwrapped while viewOnce remains rejected', async t => {
 const mod = await import('../src/raw-metadata.js');
 const { LocalPilot } = await import('../src/local-pilot.js');
 const { Readable } = await import('node:stream');
 const fs = await import('node:fs');
 const path = await import('node:path');
 const os = await import('node:os');

 const eImg = mod.normalizeRaw(raw('ep1', {
  ephemeralMessage: { message: { imageMessage: { caption: '.NEW dari timer', mimetype: 'image/jpeg' } } },
 }, 'senderB'));
 assert.equal(eImg?.kind, 'image');
 assert.equal(eImg?.rawCaption, '.NEW dari timer');

 const eQuoted = mod.normalizeRaw(raw('epReply', {
  ephemeralMessage: {
   message: {
    extendedTextMessage: {
     text: '.NEW susulan',
     contextInfo: { stanzaId: 'epPhoto', remoteJid: 'g', participant: 'senderB', quotedMessage: { ephemeralMessage: { message: { imageMessage: {} } } } },
    },
   },
  },
 }, 'senderB'));
 assert.equal(eQuoted?.kind, 'text');
 assert.equal(eQuoted?.quoted?.kind, 'image');

 assert.equal(mod.normalizeRaw(raw('epViewOnce', {
  ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { caption: '.NEW' } } } } },
 })), null);
 assert.equal(mod.normalizeRaw(raw('epViewOnceFlag', {
  ephemeralMessage: { message: { imageMessage: { caption: '.NEW', viewOnce: true } } },
 })), null);

 const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ephem-pilot-'));
 const core = new Core(path.join(tmp, 'state.sqlite'), { groups: ['g'], allowedFolders: ['f'] });
 t.after(() => { try { core.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); });
 core.configure([{ id: 'new', keyword: '.NEW', name: 'New', folderId: 'f', active: true }]);
 const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
 const pilot = new LocalPilot({
  core,
  groupId: 'g',
  root: tmp,
  startedAt: 100,
  download: async () => Readable.from([jpg]),
 });
 await pilot.receive({
  type: 'notify',
  messages: [{
   key: { id: 'epDl1', remoteJid: 'g', participant: 'senderB', fromMe: false },
   messageTimestamp: 200,
   message: { ephemeralMessage: { message: { imageMessage: { caption: '.NEW ok', mimetype: 'image/jpeg' } } } },
  }],
 });
 assert.equal(pilot.queue()[0]?.stage, 'LOCAL_VERIFIED');
});

test('diagnoseRawSkip reports safe non-content skip reasons and returns null for accepted events', async () => {
 const mod = await import('../src/raw-metadata.js');
 assert.equal(typeof mod.diagnoseRawSkip, 'function');
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '1', remoteJid: 'g', participant: 's', fromMe: true }, messageTimestamp: 200, message: { imageMessage: { caption: 'secret' } } }, { groupId: 'g', startedAt: 100 }), { reason: 'FROM_ME', msgType: 'imageMessage' });
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '2', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, message: { documentMessage: {} } }, { groupId: 'g', startedAt: 100 }), { reason: 'UNSUPPORTED_TYPE', msgType: 'documentMessage' });
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '3', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, messageStubType: 2 }, { groupId: 'g', startedAt: 100 }), { reason: 'EMPTY_MESSAGE', msgType: 'stub:2' });
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '4', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: {} } } } } } }, { groupId: 'g', startedAt: 100 }), { reason: 'VIEW_ONCE', msgType: 'viewOnceMessageV2' });
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '5', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 50, message: { imageMessage: {} } }, { groupId: 'g', startedAt: 100 }), { reason: 'STALE_TIMESTAMP', msgType: 'imageMessage' });
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '6', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, message: { conversation: 'halo' } }, { groupId: 'g', startedAt: 100 }), { reason: 'PLAIN_TEXT_NO_QUOTE', msgType: 'conversation' });
 assert.equal(mod.diagnoseRawSkip({ key: { id: '7', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, message: { ephemeralMessage: { message: { imageMessage: { caption: '.SHP' } } } } }, { groupId: 'g', startedAt: 100 }), null);
 assert.equal(mod.diagnoseRawSkip({ key: { id: '8', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, message: { protocolMessage: { type: 0, key: { id: 'target-1', remoteJid: 'g', participant: 's', fromMe: false } } } }, { groupId: 'g', startedAt: 100 }), null);
 assert.deepEqual(mod.diagnoseRawSkip({ key: { id: '9', remoteJid: 'g', participant: 's', fromMe: false }, messageTimestamp: 200, message: { protocolMessage: { type: 3 } } }, { groupId: 'g', startedAt: 100 }), { reason: 'UNSUPPORTED_TYPE', msgType: 'protocolMessage' });
});

test('raw projection preserves pushName and participantPn without false conflict on replay', async t => {
 const mod = await import('../src/raw-metadata.js');
 const c = new Core(':memory:', { groups: ['g'], allowedFolders: ['f'] });
 t.after(() => c.close());
 c.configure([{ id: 'kat_003', keyword: '.SHPB', name: 'SHPB', folderId: 'f', active: true }]);
 const a = new MetadataAdapter(c);

 const msg = {
  key: { id: 'img1', remoteJid: 'g', participant: '190941445025867@lid', participantPn: '6282349699393@s.whatsapp.net', fromMe: false },
  pushName: 'Hendri',
  messageTimestamp: 1796182200,
  message: { imageMessage: { caption: '.shpb dokumentasi november', mimetype: 'image/jpeg' } },
 };
 const e1 = mod.normalizeRaw(msg);
 assert.equal(e1.pushName, 'Hendri');
 assert.equal(e1.senderPn, '6282349699393@s.whatsapp.net');
 a.stage(e1);
 // Re-delivery with changed pushName must not mark conflict=1
 a.stage(mod.normalizeRaw({ ...msg, pushName: 'Pak Hendri' }));
 a.project();
 const b = c.batches()[0];
 assert.equal(b.status, 'READY');
 assert.equal(b.accountFolder, 'Hendri');
});
