import {readFileSync,writeFileSync,mkdirSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Core} from '../src/core.js';
import {MetadataAdapter} from '../src/metadata-adapter.js';
// One fixed read: never follow the running probe or read its config/auth.
const input=readFileSync('data/probe/metadata.ndjson');
const events=input.toString('utf8').trim().split(/\r?\n/).map(JSON.parse);
mkdirSync('test/.scratch',{recursive:true});mkdirSync('.hermes/reports',{recursive:true});
const dir=mkdtempSync('test/.scratch/metadata-replay-'),db=join(dir,'state.sqlite');
writeFileSync(join(dir,'snapshot.ndjson'),input);
const groups=[...new Set(events.map(e=>e.group))];
const options={groups,allowedFolders:['offline-fixture']};
let core=new Core(db,options);
try{
 core.configure(['HK','VHTS','SHPB','SHP','HPB'].map(id=>({id,keyword:'.'+id,name:id,folderId:'offline-fixture',active:true})));
 let a=new MetadataAdapter(core);events.forEach(e=>a.stage(e));const result=a.project();
 const unique=[...new Map(events.map(e=>[core.key(e),e])).values()];
 const parents=unique.filter(e=>e.kind==='album'),images=unique.filter(e=>e.kind==='image'),singles=images.filter(e=>!e.association),replies=unique.filter(e=>e.kind==='text'&&e.quoted&&e.code);
 assert.equal(result.pending.length,0);
 assert.equal(core.batches().length,parents.length+singles.length);
 for(const p of parents){
  const children=images.filter(e=>e.group===p.group&&e.sender===p.sender&&e.association?.parent?.id===p.id);
  assert.equal(children.length,p.album.expectedImageCount);
  const b=core.batches().find(b=>b.albumId===p.id&&b.group===p.group&&b.sender===p.sender);assert.ok(b);
  assert.deepEqual(b.media.map(m=>m.id).sort(),children.map(e=>e.id).sort());
 }
 for(const e of singles)assert.equal(core.batches().filter(b=>b.media.length===1&&b.media[0].id===e.id).length,1);
 assert.equal(core.instructions().length,replies.length);assert.ok(core.instructions().every(i=>i.status==='APPLIED'));
 for(const b of core.batches()){
  const codes=b.instructions.map(i=>i.raw);assert.equal(new Set(codes).size,1);assert.equal(b.snapshot.keyword,codes[0]);assert.equal(b.status,'READY');
 }
 assert.equal(core.batches().flatMap(b=>b.media).length,images.length);
 const before=core.batches(),instructions=core.instructions();core.close();core=new Core(db,options);a=new MetadataAdapter(core);
 events.forEach(e=>a.stage(e));assert.equal(a.project().pending.length,0);
 assert.deepEqual(core.batches(),before);assert.deepEqual(core.instructions(),instructions);
 assert.equal(core.jobs().length,0);assert.equal(core.outbox().length,0);
 const summary={input:{sha256:createHash('sha256').update(input).digest('hex'),records:events.length,uniqueEvents:unique.length,albums:parents.length,albumImageCounts:parents.map(p=>p.album.expectedImageCount),images:images.length,singles:singles.length,replies:replies.length},batches:core.batches().map((b,i)=>({label:`batch-${i+1}`,method:b.method,images:b.media.length,category:b.snapshot?.id,status:b.status,reason:b.reason,instructionKinds:b.instructions.map(i=>i.kind)})),instructions:core.instructions().map(i=>i.status),replayAfterReopen:'IDENTICAL',pending:result.pending.length,jobs:core.jobs().length,outbox:core.outbox().length,scratchDatabase:db,limitations:['Projection tidak dapat merekonstruksi deskripsi/lokasi/media bytes.','Kategori memakai konfigurasi fixture offline; READY bukan terarsip atau bukti akses Google.','Bukan adapter protobuf/raw produksi; probe aktif tidak diubah.']};
 writeFileSync('.hermes/reports/metadata-replay.json',JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify(summary,null,2));
}finally{core.close();}
