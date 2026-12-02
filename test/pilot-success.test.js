import {generateWAMessageFromContent,proto} from '@whiskeysockets/baileys';
import test from 'node:test';import assert from 'node:assert/strict';import * as success from '../src/pilot-success.js';
test('durable send once, exact quote without media secrets; ambiguous blocks retry',async()=>{
 assert.equal(typeof success.acknowledge,'function');
 const batch={id:'b',snapshot:{keyword:'.SHP'},media:[{group:'test@g.us',sender:'123@s.whatsapp.net',id:'photo'}]};
 const core={batches:()=>[batch],key:e=>JSON.stringify([e.group,e.sender,e.id])};
 const pilot={core,state:{state:'COMPLETE',batchId:'b',drive:{state:'COMPLETE',count:2}},save(){this.saved=structuredClone(this.state);}};
 const target={group:'test@g.us',sender:'123@s.whatsapp.net',id:'photo',fromMe:false,caption:'.SHP uji'};let calls=[];
 const socket={async sendMessage(...args){assert.equal(pilot.saved.success[calls.length?'reply':'reaction'].status,'INTENT');calls.push(args);return {key:{id:'send'+calls.length}};}};
 await success.acknowledge(pilot,socket,target);await success.acknowledge(pilot,socket,target);
 const generated=generateWAMessageFromContent(target.group,proto.Message.fromObject({extendedTextMessage:{text:calls[1][1].text}}),{...calls[1][2],userJid:'456@s.whatsapp.net'});assert.equal(generated.message.extendedTextMessage.contextInfo.stanzaId,'photo');assert.equal(generated.message.extendedTextMessage.contextInfo.participant,target.sender);
 assert.equal(calls.length,2);assert.equal(calls[1][1].text,'Berhasil diarsipkan: 2 foto · SHP.');assert.deepEqual(calls[1][2].quoted.message,{imageMessage:{caption:'.SHP uji'}});assert.equal(pilot.state.success.reply.status,'SENT');
 const p={core,state:{state:'COMPLETE',batchId:'b',drive:{state:'COMPLETE',count:2}},save(){}};let n=0;const bad={async sendMessage(){n++;throw Error('uncertain');}};
 await assert.rejects(success.acknowledge(p,bad,target));await assert.rejects(success.acknowledge(p,bad,target));assert.equal(n,1);assert.equal(p.state.success.reaction.status,'REVIEW');
});
test('a non-SHP album is acknowledged with its own category name',async()=>{
 // A hardcoded `.SHP` match and a hardcoded "SHP" reply meant an HK or VHTS album could
 // never be acknowledged, and would have been labelled wrongly if it had been.
 const batch={id:'b',snapshot:{keyword:'.VHTS'},media:[{group:'g@g.us',sender:'a@s.whatsapp.net',id:'p'}]};
 const core={batches:()=>[batch],key:e=>JSON.stringify([e.group,e.sender,e.id])};
 const pilot={core,state:{state:'COMPLETE',batchId:'b',drive:{state:'COMPLETE',count:3}},save(){}};
 const sent=[];
 const socket={async sendMessage(jid,content){sent.push(content);return {key:{id:'s'+sent.length}};}};
 const target={group:'g@g.us',sender:'a@s.whatsapp.net',id:'p',fromMe:false,caption:'.VHTS serah terima'};
 await success.acknowledge(pilot,socket,target);
 assert.equal(sent[1].text,'Berhasil diarsipkan: 3 foto · VHTS.');
 // The old code pinned the count to two, so a three-photo album was refused outright.
 assert.equal(pilot.state.success.reply.status,'SENT');
});
test('a caption from a different category is refused',async()=>{
 const batch={id:'b',snapshot:{keyword:'.VHTS'},media:[{group:'g@g.us',sender:'a@s.whatsapp.net',id:'p'}]};
 const core={batches:()=>[batch],key:e=>JSON.stringify([e.group,e.sender,e.id])};
 const pilot={core,state:{state:'COMPLETE',batchId:'b',drive:{state:'COMPLETE',count:2}},save(){}};
 const socket={async sendMessage(){throw Error('must not send');}};
 const target={group:'g@g.us',sender:'a@s.whatsapp.net',id:'p',fromMe:false,caption:'.SHP salah kategori'};
 await assert.rejects(success.acknowledge(pilot,socket,target),/INVALID_SUCCESS_TARGET/);
});

test('successAckConfig stays off without approval and turns on with actor and reference',()=>{
 assert.deepEqual(success.successAckConfig({}),{enabled:false,reason:'NOT_CONFIGURED'});
 assert.deepEqual(success.successAckConfig({success_ack:{enabled:false}}),{enabled:false,reason:'DISABLED'});
 assert.deepEqual(success.successAckConfig({success_ack:{enabled:true,approved_by:'Agung',approval_reference:''}}),{enabled:false,reason:'APPROVAL_REQUIRED'});
 assert.deepEqual(success.successAckConfig({success_ack:{enabled:true,approved_by:'Agung',approval_reference:'ACC-VPS-1'}}),{enabled:true,grant:{actor:'Agung',reference:'ACC-VPS-1'}});
});

test('reply-tagged album without caption can be resolved and acknowledged safely',async()=>{
 const media={group:'g@g.us',sender:'a@s.whatsapp.net',id:'p1',fromMe:false,caption:'',sourceAt:100};
 const batch={id:'b-reply',snapshot:{keyword:'.HK'},media:[media],instructions:[{kind:'REPLY',raw:'.HK kegiatan',key:'["g@g.us","a@s.whatsapp.net","r1"]'}]};
 const core={batches:()=>[batch],key:e=>JSON.stringify([e.group,e.sender,e.id])};
 const pilot={core,state:{state:'COMPLETE',batchId:'b-reply',drive:{state:'COMPLETE',count:1}},save(){}};
 const picked=success.resolveAckTarget(core,batch);
 assert.equal(picked?.media.id,'p1');
 assert.equal(picked?.hasCaptionCode,false);
 const sent=[];
 const socket={async sendMessage(jid,content,opts){sent.push({jid,content,opts});return {key:{id:'s'+sent.length}};}};
 await success.acknowledge(pilot,socket,{group:picked.media.group,sender:picked.media.sender,id:picked.media.id,fromMe:false,caption:picked.media.caption});
 assert.equal(sent.length,2);
 assert.equal(sent[1].content.text,'Berhasil diarsipkan: 1 foto · HK.');
 assert.equal(pilot.state.success.reply.status,'SENT');
});
