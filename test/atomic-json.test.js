import test from 'node:test';
import assert from 'node:assert/strict';
import { writeAtomicSync } from '../src/atomic-json.js';

function fakeFs(failures) {
 const calls=[];let renames=0;
 const error=code=>Object.assign(new Error('private path and payload'),{code});
 return {
  calls,
  get renames(){return renames;},
  writeFileSync:(file,data,options)=>{calls.push(['write',file]);},
  renameSync:(from,to)=>{renames++;calls.push(['rename',from,to]);if(renames<=failures) throw error('EPERM');},
  rmSync:(file,options)=>{calls.push(['rm',file]);}
 };
}

test('transient windows rename contention is retried and succeeds',()=>{
 const fs=fakeFs(2);
 writeAtomicSync(fs,'C:/tmp/status.json.tmp','C:/tmp/status.json','{}');
 assert.equal(fs.renames,3);
 assert.deepEqual(fs.calls.filter(c=>c[0]==='rename').at(-1),['rename','C:/tmp/status.json.tmp','C:/tmp/status.json']);
});

test('non-retryable rename error is rethrown immediately with its code',()=>{
 const fs={writeFileSync:()=>{},renameSync:()=>{throw Object.assign(new Error('secret'),{code:'ENOSPC'});},rmSync:()=>{}};
 assert.throws(()=>writeAtomicSync(fs,'a.tmp','a','{}'),e=>e.code==='ENOSPC');
});

test('exhausted retries surface the last error after cleanup',()=>{
 const fs=fakeFs(99);
 assert.throws(()=>writeAtomicSync(fs,'a.tmp','a','{}'),e=>e.code==='EPERM');
 assert.equal(fs.renames,5);
 assert.deepEqual(fs.calls.at(-1),['rm','a.tmp']);
});
