import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {runProbe} from '../src/probe-runtime.js';
test('optional scoped receive hook gated by verified socket and disabled synchronously at close',async()=>{
 const ev=new EventEmitter(),ws=new EventEmitter();ws.isClosed=false;let count=0,gated=true;const signal=new AbortController();const sock={ev,ws,user:{id:'6281234567890@s.whatsapp.net'},groupFetchAllParticipating:async()=>({a:{id:'g@g.us',subject:'SIPALING NGODING'}}),end(){ws.isClosed=true;ws.emit('close');}};
 const done=runProbe({makeSocket:()=>sock,auth:{},saveCreds:async()=>{},secret:'x',writeStatus:()=>{},writeConfig:()=>{},append:()=>{},saveQR:()=>{},removeQR:()=>{},signal:signal.signal,onNotify:async()=>{count++;},onReady:()=>{gated=false;},onGateClosed:()=>{gated=true;}});
 ev.emit('messages.upsert',{type:'notify',messages:[]});await new Promise(setImmediate);assert.equal(count,0);
 ev.emit('connection.update',{connection:'open'});await new Promise(setImmediate);assert.equal(gated,false);
 ev.emit('messages.upsert',{type:'notify',messages:[]});await new Promise(setImmediate);assert.equal(count,1);
 ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:401}}}});assert.equal(gated,true);await done;
});
