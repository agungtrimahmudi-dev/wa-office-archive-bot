import test from 'node:test';
import assert from 'node:assert/strict';
import {albumScope} from '../src/pilot-scope.js';
import {albumFolderName, albumFilePrefix} from '../src/album-naming.js';

const allowedFolders=new Set(['f-hk','f-shts','f-shpb','f-shp','f-hpb']);
const keyOf=m=>JSON.stringify([m.group,m.sender,m.id]);
const batch=(keyword,folderId,expected=2,media=2,extra={})=>({
 id:'88c758f6-a933-4e0f-8d4c-d7fcebd160bc',method:'ALBUM',status:'READY',expected,
 media:Array.from({length:media},(_,i)=>({id:'m'+i,group:'g',sender:'s',sourceAt:1794960000+i})),
 snapshot:{id:keyword.slice(1).toLowerCase(),keyword,name:keyword.slice(1).toUpperCase(),folderId,active:true},
 ...extra,
});
const ok=b=>albumScope({batch:b,allowedFolders});
const receipts=b=>b.media.map(m=>({sourceKey:keyOf(m),size:1}));
const name=b=>albumFolderName({batch:b,receipts:receipts(b),keyOf});

test('every configured category is archived, not just .SHP',()=>{
 // The five categories already exist in Sheets and Drive. A keyword allowlist meant four of
 // them were queued and then failed PILOT_SCOPE after the album was already downloaded.
 for(const [keyword,folderId] of [['.HK','f-hk'],['.VHTS','f-shts'],['.SHPB','f-shpb'],['.SHP','f-shp'],['.HPB','f-hpb']]){
  assert.equal(ok(batch(keyword,folderId)),null,`${keyword} must be in scope`);
 }
});

test('the folder name is prefixed with the album category, not always SHP',()=>{
 // Every category has its own Drive parent. Labelling a VHTS album "SHP_" would be a lie
 // inside the folder, and the Drive worker validates the prefix against the batch.
 assert.equal(name(batch('.SHP','f-shp')),'SHP_2026-11-18_88c758f6');
 assert.equal(name(batch('.VHTS','f-shts')),'VHTS_2026-11-18_88c758f6');
 assert.equal(name(batch('.HK','f-hk')),'HK_2026-11-18_88c758f6');
 assert.equal(albumFilePrefix({batch:batch('.HPB','f-hpb'),receipts:receipts(batch('.HPB','f-hpb')),keyOf}),'HPB_2026-11-18');
});

test('a category folder that is not configured is refused',()=>{
 // Scope follows the verified category table, never the keyword spelling alone.
 assert.equal(ok(batch('.SHP','f-somewhere-else')),'UNKNOWN_CATEGORY_FOLDER');
 assert.equal(ok(batch('.SHP',undefined)),'UNKNOWN_CATEGORY_FOLDER');
});

test('a batch without a resolved category is refused',()=>{
 assert.equal(ok({...batch('.SHP','f-shp'),snapshot:null}),'UNKNOWN_CATEGORY_FOLDER');
 assert.equal(ok(batch('.SHP','f-shp',2,2,{snapshot:{id:'shp',keyword:'.SHP',name:'SHP',folderId:'f-shp',active:false}})),'DISABLED_CATEGORY');
});

test('a single photo is in scope and an unknown method is not',()=>{
  // A lone photo is its own batch, so it must reach Drive like any album. Only a method the
  // collector never produces is refused.
  assert.equal(ok(batch('.SHP','f-shp',1,1,{method:'SINGLE_IMAGE'})),null,'a standalone photo must be archivable');
  assert.equal(ok(batch('.SHP','f-shp',2,2,{method:'SOMETHING_ELSE'})),'UNKNOWN_BATCH_METHOD');
  assert.equal(ok(batch('.SHP','f-shp',11,11)),'ALBUM_TOO_LARGE');
  assert.equal(ok(batch('.SHP','f-shp',0,0)),'ALBUM_TOO_LARGE');
});

test('an album is refused while it is still incomplete',()=>{
 assert.equal(ok(batch('.SHP','f-shp',3,2)),'ALBUM_INCOMPLETE');
});
