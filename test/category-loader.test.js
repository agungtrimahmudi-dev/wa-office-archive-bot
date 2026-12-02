import test from 'node:test';
import assert from 'node:assert/strict';
import {Core} from '../src/core.js';
const header=['ID Kategori','Keyword','Nama Kategori','Folder Drive ID','Aktif','Catatan'];
test('Sheets GET snapshot validates folder boundary and reuses persistent Core cache',async t=>{
 const mod=await import('../src/category-loader.js').catch(()=>({}));assert.equal(typeof mod.refreshCategories,'function');
 const c=new Core(':memory:',{groups:['g'],allowedFolders:['f']});t.after(()=>c.close());
 const workspace={root_folder_id:'root',spreadsheet_id:'sheet',category_folders:{Any:'f'}};
 const requests=[];const http=async url=>{requests.push(url);return {ok:true,json:async()=>({values:[header,['kat_new','.NEW','New','f','TRUE','notes']]})};};
 const folder=async id=>({id,mimeType:'application/vnd.google-apps.folder',trashed:false,parents:['root'],capabilities:{canAddChildren:true}});
 const run=(extra={})=>mod.refreshCategories({core:c,workspace,http,validateFolder:folder,...extra});
 assert.equal((await run()).accepted,true);assert.equal(c.configuration().categories[0].keyword,'.NEW');
 assert.match(requests[0],/Kategori!A%3AF/);const hash=c.configuration().hash;
 assert.equal((await run({http:async()=>{throw Error('secret');}})).accepted,false);assert.equal(c.configuration().hash,hash);
 assert.equal((await run({validateFolder:async()=>({})})).accepted,false);assert.equal(c.configuration().hash,hash);
 const valid=['kat_new','.NEW','New','f','TRUE',''];
 const invalid=[[],[header],[[...header].reverse(),valid],[header,valid,[...valid]],[header,valid,['KAT_NEW','.OTHER','Other','f',true]],[header,valid,['other','.new','Other','f',false]],[header,[...valid.slice(0,4),'yes']],[header,['new','NEW','New','f',true]],[header,['new','.NEW extra','New','f',true]],[header,['new','.NEW','New','outside',true]]];
 for(const values of invalid){assert.equal((await run({http:async()=>({ok:true,json:async()=>({values})})})).accepted,false);assert.equal(c.configuration().hash,hash);}
 const reader=mod.googleFolderReader(async(url,opts)=>{assert.match(url,/drive\/v3\/files\/f/);assert.equal(opts.method,'GET');return {ok:true,json:async()=>folder('f')};});assert.equal((await reader('f')).id,'f');
 assert.ok(!JSON.stringify(c.audit()).includes('secret'));
});

test('allow_dynamic_folders permits verified child folders of root_folder_id while still rejecting outsiders',async t=>{
 const {refreshCategories}=await import('../src/category-loader.js');
 const c=new Core(':memory:',{groups:['g'],allowedFolders:['f']});t.after(()=>c.close());
 const workspace={root_folder_id:'root',spreadsheet_id:'sheet',allow_dynamic_folders:true,category_folders:{Any:'f'}};
 const folder=async id=>id==='f-evil'
  ? {id,mimeType:'application/vnd.google-apps.folder',trashed:false,parents:['other-root'],capabilities:{canAddChildren:true}}
  : {id,mimeType:'application/vnd.google-apps.folder',trashed:false,parents:['root'],capabilities:{canAddChildren:true}};
 const res=await refreshCategories({
  core:c,workspace,validateFolder:folder,
  http:async()=>({ok:true,json:async()=>({values:[header,['kat_1','.NEW','New','f',true,''],['kat_2','.PKL','PKL','f-dyn','TRUE','']]})}),
 });
 assert.equal(res.accepted,true);
 assert.equal(c.allowedFolders.has('f-dyn'),true);
 assert.equal(c.configuration().categories.map(x=>x.keyword).join(','),'.NEW,.PKL');

 const bad=await refreshCategories({
  core:c,workspace,validateFolder:folder,
  http:async()=>({ok:true,json:async()=>({values:[header,['kat_bad','.EVIL','Evil','f-evil',true,'']]})}),
 });
 assert.equal(bad.accepted,false);
 assert.equal(bad.reason,'CONFIG_REFRESH_FAILED');
});

test('optional Anggota rosterSheet updates Core roster without breaking when absent',async t=>{
 const {refreshCategories,parseRosterSheet}=await import('../src/category-loader.js');
 const c=new Core(':memory:',{groups:['g'],allowedFolders:['f']});t.after(()=>c.close());
 const workspace={root_folder_id:'root',spreadsheet_id:'sheet',category_folders:{Any:'f'}};
 const folder=async id=>({id,mimeType:'application/vnd.google-apps.folder',trashed:false,parents:['root'],capabilities:{canAddChildren:true}});
 const http=async()=>({ok:true,json:async()=>({values:[header,['kat_1','.SHPB','SHPB','f',true,'']]})});

 // Without rosterSheet: succeeds with empty roster
 const res1=await refreshCategories({core:c,workspace,http,validateFolder:folder});
 assert.equal(res1.accepted,true);
 assert.deepEqual(c.roster(),[]);

 // With valid Anggota rosterSheet: populates Core roster
 const rosterSheet={values:[
  ['Nomor WA','Nama Folder','LID','Aktif'],
  ['0823-4969-9393','Pak Hendri','',true],
  ['','Mustakim','190941445025867@lid','TRUE'],
  ['0811111111','Nonaktif','',false],
 ]};
 assert.equal(parseRosterSheet(rosterSheet).length,3);
 const res2=await refreshCategories({core:c,workspace,http,validateFolder:folder,rosterSheet});
 assert.equal(res2.accepted,true);
 assert.equal(c.roster()[0].name,'Pak Hendri');
 assert.equal(c.roster()[1].lid,'190941445025867@lid');
});
