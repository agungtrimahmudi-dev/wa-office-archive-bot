import test from 'node:test';
import assert from 'node:assert/strict';
import {Core} from '../src/core.js';
import * as adapter from '../src/metadata-adapter.js';
const event=(kind,id,extra={})=>({schema:1,kind,id,group:'g',sender:'a',fromMe:false,sourceAt:1,code:null,hasCaption:false,hasText:false,album:null,albumVerified:false,association:null,quoted:null,...extra});
function fixture(t){const c=new Core(':memory:',{groups:['g','h'],allowedFolders:['offline']});t.after(()=>c.close());c.configure(['HK','HPB'].map(id=>({id,keyword:'.'+id,name:id,folderId:'offline',active:true})));return {c,a:new adapter.MetadataAdapter(c)};}
const parent=(id,n=2)=>event('album',id,{album:{expectedImageCount:n,expectedVideoCount:0}});
const child=(id,p,extra={})=>event('image',id,{association:{type:1,index:null,parent:{id:p,group:'g',sender:null,fromMe:true}},...extra});
const single=(id,code=null)=>event('image',id,{code});
test('album lengkap parent asli, pending out-of-order dan dua album kode sama terpisah',t=>{
 const {c,a}=fixture(t);
 a.stage(child('x','P',{code:'.HK'}));a.project();assert.equal(c.batches().length,0);
 a.stage(parent('P'));a.project();assert.equal(c.batches().length,0);
 a.stage(child('y','P'));a.stage(parent('Q'));a.stage(child('u','Q',{code:'.HK'}));a.stage(child('v','Q'));a.project();
 assert.deepEqual(c.batches().map(b=>[b.albumId,b.media.map(m=>m.id),b.status]),[['P',['x','y'],'READY'],['Q',['u','v'],'READY']]);
 a.project();assert.equal(c.batches().flatMap(b=>b.media).length,4);
});
const reply=(id,target,kind='album')=>event('text',id,{code:'.HPB',quoted:{id:target,group:'g',sender:'a',fromMe:null,kind,album:null}});
test('reply parent aktual dan single, pending sebelum target',t=>{
 const {c,a}=fixture(t);a.stage(reply('r','P'));a.stage(reply('rs','s','image'));a.project();
 a.stage(parent('P'));a.stage(child('x','P'));a.stage(child('y','P'));a.stage(single('s'));a.project();
 assert.deepEqual(c.batches().map(b=>[b.snapshot?.id,b.status]),[['HPB','READY'],['HPB','READY']]);
 assert.deepEqual(c.instructions().map(i=>i.status),['APPLIED','APPLIED']);
});
test('invalid association, ambiguous identity, conflicting replay fail closed termasuk sesudah project',t=>{
 for(const mutate of [
  es=>{es[1].association.type=2;},
  es=>{es[1].association.parent.group='h';},
  es=>{es[1].sender='b';},
  es=>{es[1].group='h';},
  es=>{es[0].album.expectedVideoCount=1;},
  es=>{es.push({...parent('P'),sender:'b'});},
  es=>{es.push({...child('x','P'),code:'.HPB'});}
 ]){
  const {c,a}=fixture(t),es=[parent('P'),child('x','P',{code:'.HK'}),child('y','P')];mutate(es);es.forEach(e=>a.stage(e));
  const result=a.project();assert.equal(c.batches().length,0);assert.ok(result.pending.length>0);
 }
 const {c,a}=fixture(t);[parent('P'),child('x','P',{code:'.HK'}),child('y','P')].forEach(e=>a.stage(e));a.project();
 a.stage({...parent('P'),album:{expectedImageCount:3,expectedVideoCount:0}});a.project();
 assert.equal(c.batches()[0].status,'PENDING_REVIEW');assert.equal(c.batches()[0].reason,'AMBIGUOUS_GROUPING');
});
test('parent manquant et reply lintas actor/group tidak diterapkan',t=>{
 const {c,a}=fixture(t);a.stage(child('orphan','missing'));a.stage(single('s'));
 a.stage({...reply('bad','s','image'),sender:'b'});a.stage({...reply('badg','s','image'),group:'h'});
 const r=a.project();assert.ok(r.pending.length>=3);assert.equal(c.batches()[0].status,'WAITING_CODE');assert.equal(c.instructions().length,0);
});
test('reply dalam grup sama dengan quoted.group null diterapkan sementara beda grup ditolak',t=>{
 const {c,a}=fixture(t);
 a.stage(parent('P'));a.stage(child('x','P'));a.stage(child('y','P'));
 a.stage(event('text','r-null',{code:'.HPB',quoted:{id:'P',group:null,sender:'a',fromMe:null,kind:'album',album:null}}));
 const cross=a.stage(event('text','r-cross',{code:'.HK',quoted:{id:'P',group:'h',sender:'a',fromMe:null,kind:'album',album:null}}));
 assert.equal(cross.stored,true);
 a.project();
 assert.equal(c.batches()[0].status,'READY');
 assert.equal(c.batches()[0].snapshot?.id,'HPB');
 assert.deepEqual(c.instructions().map(i=>i.status),['APPLIED']);
});
test('schema fail closed dan data di luar allowlist tidak disimpan',t=>{
 const {a}=fixture(t);assert.throws(()=>a.stage({...single('s'),caption:'private'}),/projection/);
 assert.throws(()=>a.stage({...single('s'),schema:2}),/projection/);
 assert.throws(()=>a.stage({...single('s'),sender:null}),/projection/);
});
test('single tetap terpisah, tanpa kode menunggu, replay dedup',t=>{
 const {c,a}=fixture(t);const events=[{...single('one','.HPB'),receivedAt:'2026-11-18T00:00:00.000Z'},single('two')];
 for(const e of events)a.stage(e);a.project();
 assert.deepEqual(c.batches().map(b=>[b.media.length,b.status]),[[1,'READY'],[1,'WAITING_CODE']]);
 for(const e of events)a.stage(e);a.project();assert.equal(c.batches().length,2);assert.equal(c.jobs().length,0);assert.equal(c.outbox().length,0);
});

test('metadata adapter accepts .SHPB and dynamic dotted category keywords',t=>{
 const {c,a}=fixture(t);
 c.configure([{id:'kat_003',keyword:'.SHPB',name:'SHPB',folderId:'offline',active:true}]);
 a.stage(single('s1','.SHPB'));
 a.project();
 assert.equal(c.batches()[0].status,'READY');
 assert.equal(c.batches()[0].snapshot.keyword,'.SHPB');
});
