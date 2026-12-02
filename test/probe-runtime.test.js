import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runProbe } from '../src/probe-runtime.js';
import { WebSocketClient } from '../node_modules/@whiskeysockets/baileys/lib/Socket/Client/websocket.js';
import { makeEventBuffer } from '../node_modules/@whiskeysockets/baileys/lib/Utils/event-buffer.js';
import pino from 'pino';

test('QR rotation failure records safe class and exact stage without payload',async()=>{
 const h=harness();let qrCount=0;
 const p=runProbe({...h.dependencies,saveQR:async()=>{
  if(++qrCount===2) throw new TypeError('private QR auth data');
 }});
 h.socket.ev.emit('connection.update',{qr:'private first QR'});await tick();
 assert.equal(h.statuses.at(-1).state,'QR_READY');
 h.socket.ev.emit('connection.update',{qr:'private rotated QR'});
 assert.equal(await p,1);
 assert.deepEqual(h.statuses.at(-1).diagnostic,{errorClass:'TypeError',stage:'QR_SAVE'});
 assert.equal(JSON.stringify(h.statuses).includes('private'),false);
 assert.equal(h.records.length,0);assert.equal(h.statuses.at(-1).reconnectAttempts,0);
});

test('installed transport contract waits for raw close after Baileys end removes wrapper listeners',async()=>{
 const h=harness();const abort=new AbortController();let made=0;
 const ws=new WebSocketClient(new URL('wss://offline.invalid'),{});
 const raw=new EventEmitter();raw.readyState=1;raw.close=()=>{raw.readyState=2;};
 ws.socket=raw;
 h.socket.ws=ws;h.socket.ev=makeEventBuffer(pino({level:'silent'}));
 h.socket.end=()=>{ws.removeAllListeners('close');void ws.close();};
 const p=runProbe({...h.dependencies,signal:abort.signal,makeSocket:()=>{
  made++;return made===1?h.socket:harness().socket;
 }});
 h.socket.ev.emit('connection.update',{qr:'offline fixture'});await tick();
 h.socket.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:408}}}});
 await tick();
 const madeBeforeClose=made;
 raw.readyState=3;raw.emit('close');await tick();
 abort.abort();await p;
 assert.equal(madeBeforeClose,1,'must not replace socket while raw transport is closing');
 assert.equal(made,2);
});

function harness(id='6281234567890:1@s.whatsapp.net',groups={a:{id:'fixture@g.us',subject:'SIPALING NGODING'}}) {
 const ev=new EventEmitter(); const ws=new EventEmitter(); ws.isClosed=false; ws.isClosing=false;
 const records=[],statuses=[],configs=[]; let ended=0,queries=0;
 const socket={ev,ws,user:{id},groupFetchAllParticipating:async()=>{queries++;return groups;},end:()=>{ended++;ws.isClosed=true;ws.emit('close');}};
 const dependencies={makeSocket:()=>socket,auth:{creds:{},keys:{}},saveCreds:async()=>{},secret:'test-secret',writeStatus:s=>statuses.push(s),writeConfig:c=>configs.push(c),append:r=>records.push(r),saveQR:async()=>{},removeQR:()=>{},wait:async()=>{}};
 return {socket,dependencies,records,statuses,configs,get ended(){return ended;},get queries(){return queries;}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const event={type:'notify',messages:[{key:{id:'id',remoteJid:'fixture@g.us',participant:'sender@s.whatsapp.net'},message:{imageMessage:{caption:'.HK sensitive'}}}]};
test('runtime rejects wrong account before group query and exits sanitized',async()=>{
 const h=harness('999@s.whatsapp.net');const p=runProbe(h.dependencies);
 h.socket.ev.emit('connection.update',{connection:'open'}); assert.equal(await p,1);
 assert.equal(h.queries,0);assert.equal(h.records.length,0);assert.equal(h.statuses.at(-1).state,'WRONG_ACCOUNT');assert.equal(h.ended,1);
});
test('runtime unique discovery on same socket gates notify only and clean shutdown',async()=>{
 const h=harness();const abort=new AbortController();const p=runProbe({...h.dependencies,signal:abort.signal});
 h.socket.ev.emit('messages.upsert',event);assert.equal(h.records.length,0);
 h.socket.ev.emit('connection.update',{connection:'open'});await tick();
 assert.equal(h.queries,1); assert.equal(h.configs[0].groupId,'fixture@g.us');
 h.socket.ev.emit('messages.upsert',{...event,type:'append'});h.socket.ev.emit('messages.upsert',event);
 assert.equal(h.records.length,1);
 h.socket.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:401}}}});
 h.socket.ev.emit('messages.upsert',event);assert.equal(h.records.length,1);
 assert.equal(await p,1);assert.equal(h.ended,1);
});
test('abort shuts down without logout',async()=>{
 const h=harness();const controller=new AbortController();const p=runProbe({...h.dependencies,signal:controller.signal});
 controller.abort();assert.equal(await p,0);assert.equal(h.ended,1);assert.equal(h.statuses.at(-1).state,'STOPPED');
});
test('bounded reconnect waits for WS close and does not overlap sockets',async()=>{
 const h=harness();let made=0;let active=0;let maxActive=0;
 const original=h.dependencies.makeSocket;
 const p=runProbe({...h.dependencies,makeSocket:config=>{
  made++;active++;maxActive=Math.max(maxActive,active);
  const s=original(config);s.ws.isClosed=false;
  s.end=()=>{s.ws.isClosing=true;setImmediate(()=>{active--;s.ws.isClosed=true;s.ws.isClosing=false;s.ws.emit('close');});};
  return s;
 }});
 for(let i=0;i<4;i++) {
  h.socket.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:515}}}});
  await tick();await tick();
 }
 assert.equal(await p,1);assert.equal(made,4);assert.equal(maxActive,1);
});
test('onNotify failure records safe class and ON_NOTIFY stage without payload',async()=>{
 const h=harness();
 const p=runProbe({...h.dependencies,onNotify:async()=>{
  throw new TypeError('private notify payload');
 }});
 h.socket.ev.emit('connection.update',{connection:'open'});await tick();
 h.socket.ev.emit('messages.upsert',event);
 assert.equal(await p,1);
 assert.equal(h.statuses.at(-1).state,'LOCAL_RECEIVE_ERROR');
 assert.deepEqual(h.statuses.at(-1).diagnostic,{errorClass:'TypeError',stage:'ON_NOTIFY'});
 assert.equal(JSON.stringify(h.statuses).includes('private'),false);
});

test('ambiguous group stops without records/config',async()=>{
 const h=harness(undefined,{a:{id:'a@g.us',subject:'SIPALING NGODING'},b:{id:'b@g.us',subject:'SIPALING NGODING'}});const p=runProbe(h.dependencies);
 h.socket.ev.emit('connection.update',{connection:'open'});assert.equal(await p,1);assert.equal(h.configs.length,0);assert.equal(h.statuses.at(-1).state,'GROUP_AMBIGUOUS');
});

test('socket allows Baileys Signal retry receipts for undecrypted group messages',async()=>{
 const h=harness();
 const abort=new AbortController();
 let seenConfig;
 const p=runProbe({
  ...h.dependencies,
  signal:abort.signal,
  makeSocket:config=>{seenConfig=config;return h.socket;},
 });
 h.socket.ev.emit('connection.update',{connection:'open'});await tick();
 abort.abort();assert.equal(await p,0);
 assert.ok(Number.isInteger(seenConfig?.maxMsgRetryCount)&&seenConfig.maxMsgRetryCount>=5,`expected maxMsgRetryCount>=5, got ${seenConfig?.maxMsgRetryCount}`);
});
