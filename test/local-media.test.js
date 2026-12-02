import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,readdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const jpeg=Buffer.from([255,216,255,224,0,1,2,255,217]);
const stream=async function*(b){yield b.subarray(0,2);yield b.subarray(2);};
test('bounded private files atomic dedup checksum and conflicts; explicit Baileys stream adapter',async t=>{
 const m=await import('../src/local-media.js').catch(()=>({}));assert.equal(typeof m.ingestImage,'function');
 await mkdir('test/.scratch',{recursive:true});const root=await mkdtemp(resolve('test/.scratch/media-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const identity={group:'../../g',sender:'a',id:'../photo'};const args={root,identity,maxBytes:30,declaredMime:'image/jpeg',source:stream(jpeg)};
 const saved=await m.ingestImage(args);assert.match(saved.sha256,/^[a-f0-9]{64}$/);assert.equal(saved.size,jpeg.length);assert.deepEqual(await readFile(saved.path),jpeg);assert.ok(saved.path.startsWith(root));assert.equal(saved.mime,'image/jpeg');
 assert.equal((await m.ingestImage({...args,source:stream(jpeg)})).duplicate,true);
 await assert.rejects(m.ingestImage({...args,source:stream(Buffer.concat([jpeg,Buffer.from('changed')]))}),/IDENTITY_CONFLICT/);
 await assert.rejects(m.ingestImage({...args,maxBytes:3,source:stream(jpeg)}),/SIZE_LIMIT/);
 await assert.rejects(m.ingestImage({...args,declaredMime:'image/png',source:stream(jpeg)}),/MIME_MISMATCH/);
 await assert.rejects(m.ingestImage({...args,source:stream(Buffer.from('garbage'))}),/UNSUPPORTED_IMAGE/);
 assert.equal((await readdir(root)).length,1);
 for(const [id,mime,bytes] of [['png','image/png',Buffer.from([137,80,78,71,13,10,26,10])],['webp','image/webp',Buffer.from('RIFF0000WEBPVP8 ')]] ){
  const result=await m.ingestImage({...args,identity:{...identity,id},declaredMime:mime,source:stream(bytes)});assert.equal(result.mime,mime);
 }
 const broken=async function*(){yield jpeg;throw Error('external failure');};
 await assert.rejects(m.ingestImage({...args,identity:{...identity,id:'broken'},source:broken()}),/external failure/);
 assert.equal((await readdir(root)).filter(n=>n.endsWith('.part')).length,0);
 const simultaneous=await Promise.all([1,2].map(()=>m.ingestImage({...args,identity:{...identity,id:'concurrent'},source:stream(jpeg)})));assert.equal(simultaneous.filter(r=>r.duplicate).length,1);
 let calls=0;const download=m.baileysImageDownloader(async(raw,type,options)=>{calls++;assert.equal(type,'stream');assert.deepEqual(options,{timeoutMs:100});return stream(jpeg);},{timeoutMs:100});
 assert.equal(calls,0);await download({message:{imageMessage:{}}});assert.equal(calls,1);
});
