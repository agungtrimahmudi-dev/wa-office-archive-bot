import test from 'node:test';
import assert from 'node:assert/strict';
import {albumFolderName, albumFilePrefix, albumHierarchySegments, albumFileNames} from '../src/album-naming.js';

const keyOf=m=>JSON.stringify([m.group,m.sender,m.id]);
// 18 Nov 2026 08:00 WITA / 00:00 UTC, fixed so the suite never depends on the clock.
const AT=1794960000;
const batch=(id,at,ids,keyword='.SHP')=>({id,snapshot:{id:'cat',keyword,folderId:'f',active:true},media:ids.map((mid,i)=>({group:'g',sender:'s',id:mid,sourceAt:at+i}))});
const receipts=(b)=>b.media.map(m=>({sourceKey:keyOf(m),size:1}));

test('two albums on the same source date never share a folder name',()=>{
 const a=batch('88c758f6-a933-4e0f-8d4c-d7fcebd160bc',AT,['a1','a2']);
 const b=batch('1f2e3d4c-5b6a-4978-8c9d-0e1f2a3b4c5d',AT,['b1','b2']);
 const nameA=albumFolderName({batch:a,receipts:receipts(a),keyOf});
 const nameB=albumFolderName({batch:b,receipts:receipts(b),keyOf});
 assert.notEqual(nameA,nameB,'same-date albums must not collide: the Drive worker refuses a taken name');
 assert.match(nameA,/^SHP_\d{4}-\d{2}-\d{2}_[0-9a-f]{8}$/);
 assert.match(nameB,/^SHP_\d{4}-\d{2}-\d{2}_[0-9a-f]{8}$/);
});

test('the same album always derives the same folder name',()=>{
 const a=batch('88c758f6-a933-4e0f-8d4c-d7fcebd160bc',AT,['a1','a2']);
 const first=albumFolderName({batch:a,receipts:receipts(a),keyOf});
 const again=albumFolderName({batch:a,receipts:receipts(a),keyOf});
 assert.equal(first,again,'naming must be idempotent so a replay reconciles instead of creating a second folder');
});

test('file names keep the approved date-and-sequence shape',()=>{
 const a=batch('88c758f6-a933-4e0f-8d4c-d7fcebd160bc',AT,['a1','a2']);
 const prefix=albumFilePrefix({batch:a,receipts:receipts(a),keyOf});
 // The Drive rename path validates <PREFIX>_<date>_<3 digits>.<ext>, so the batch
 // discriminator must not leak into file names.
 assert.equal(prefix,'SHP_2026-11-18');
 assert.match(prefix+'_001.jpg',/^SHP_\d{4}-\d{2}-\d{2}_\d{3}\.jpg$/);
});

test('a source date derived from the album, not the machine clock',()=>{
 // 23:30 UTC on 17 Nov is already 18 Nov in Asia/Makassar (UTC+8).
 const a=batch('88c758f6-a933-4e0f-8d4c-d7fcebd160bc',1794967800,['a1']);
 assert.equal(albumFilePrefix({batch:a,receipts:receipts(a),keyOf}),'SHP_2026-11-18');
});

test('an album spanning two source dates is refused instead of guessed',()=>{
 const a=batch('88c758f6-a933-4e0f-8d4c-d7fcebd160bc',AT,['a1']);
 a.media.push({group:'g',sender:'s',id:'a2',sourceAt:AT+86400});
 assert.equal(albumFolderName({batch:a,receipts:receipts(a),keyOf}),null);
 assert.equal(albumFilePrefix({batch:a,receipts:receipts(a),keyOf}),null);
});

test('albumHierarchySegments resolves month from caption or sourceAt and account folder',()=>{
 const b={
  ...batch('6f2052fb-5600-4b27-b1b0-ea07f1df7a93',1796182200,['a1','a2'],'.SHP'),
  description:'pengawasan Desember mustakim tatro',
  pushName:'Mustakim',
 };
 assert.deepEqual(
  albumHierarchySegments({batch:b,receipts:receipts(b),keyOf}),
  ['Desember','Mustakim'],
 );

 const crossMonth={
  ...batch('d87c8330-f3c0-44e1-aa21-1b3ddd1c5ea0',1796182200,['b1'],'.SHPB'),
  description:'dokumentasi november rapat',
  pushName:'Hendri',
 };
 assert.deepEqual(
  albumHierarchySegments({batch:crossMonth,receipts:receipts(crossMonth),keyOf}),
  ['November','Hendri'],
 );
});

test('albumFileNames formats dated caption files, empty-caption fallback, and avoids collisions',()=>{
 const b={
  ...batch('6f2052fb-5600-4b27-b1b0-ea07f1df7a93',1796182200,['a1','a2'],'.SHP'),
  description:'pengawasan Desember mustakim tatro',
 };
 const recs=receipts(b).map(r=>({...r,extension:'jpg'}));
 assert.deepEqual(
  albumFileNames({batch:b,receipts:recs,keyOf}).map(x=>x.name),
  [
   '2026-12-02_pengawasan Desember mustakim tatro_001.jpg',
   '2026-12-02_pengawasan Desember mustakim tatro_002.jpg',
  ],
 );

 const empty={...batch('d87c8330-f3c0-44e1-aa21-1b3ddd1c5ea0',1796182200,['x1'],'.SHPB'),description:''};
 const emptyRecs=receipts(empty).map(r=>({...r,extension:'jpg'}));
 assert.deepEqual(
  albumFileNames({batch:empty,receipts:emptyRecs,keyOf}).map(x=>x.name),
  ['SHPB_2026-12-02_d87c8330_001.jpg'],
 );

 assert.deepEqual(
  albumFileNames({
   batch:b,
   receipts:recs,
   keyOf,
   existingNames:['2026-12-02_pengawasan Desember mustakim tatro_001.jpg'],
  }).map(x=>x.name),
  [
   '2026-12-02_pengawasan Desember mustakim tatro_6f2052fb_001.jpg',
   '2026-12-02_pengawasan Desember mustakim tatro_6f2052fb_002.jpg',
  ],
 );
});
