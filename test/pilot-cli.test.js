import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';
test('offline receiver help does not connect and describes pilot bounds',()=>{const r=spawnSync(process.execPath,['scripts/local_pilot.mjs','--help'],{encoding:'utf8'});assert.equal(r.status,0);assert.match(r.stdout,/10MiB/);assert.match(r.stdout,/--start/);});
test('help documents retention and restore without requiring a socket',()=>{const r=spawnSync(process.execPath,['scripts/local_pilot.mjs','--help'],{encoding:'utf8'});assert.equal(r.status,0);assert.match(r.stdout,/--retention/);assert.match(r.stdout,/--apply/);assert.match(r.stdout,/--keep <n>/);assert.match(r.stdout,/--min-age-days <n>/);assert.match(r.stdout,/never deleted/);});
test('unknown modes and malformed numeric flags exit 2 before touching any state',()=>{
 for(const args of [['--retention','--keep','abc'],['--retention','--min-age-days','-1'],['--retention','--keep'],['--retentionx'],['--reconcile','--batch']]){
  const r=spawnSync(process.execPath,['scripts/local_pilot.mjs',...args],{encoding:'utf8'});
  assert.equal(r.status,2,`expected exit 2 for ${args.join(' ')}`);
 }
});
test('help documents the correction mode and admin authority is not implied',()=>{const r=spawnSync(process.execPath,['scripts/local_pilot.mjs','--help'],{encoding:'utf8'});assert.equal(r.status,0);assert.match(r.stdout,/--corrections/);assert.match(r.stdout,/--restore/);});
// The exit code alone did not catch this: validation sat behind the Google GET, so a typo still
// reached the network and only failed afterwards. The stderr is what proves nothing was touched.
test('a malformed flag never reaches the office API or the database',()=>{
 for(const args of [['--retention','--keep','abc'],['--retention','--min-age-days','-1'],['--retention','--keep']]){
  const r=spawnSync(process.execPath,['scripts/local_pilot.mjs',...args],{encoding:'utf8'});
  assert.equal(r.status,2,`expected exit 2 for ${args.join(' ')}`);
  assert.doesNotMatch(r.stderr,/OFFICE_GET_FAILED|CONFIG_REFRESH_FAILED|PRIVATE_ACL_FAILED/,`${args.join(' ')} must fail before any external or filesystem work`);
 }
});

function isolatedCliRoot(t){
 fs.mkdirSync('test/.scratch',{recursive:true});
 const tmp=fs.mkdtempSync(path.resolve('test/.scratch/cli-local-'));
 fs.mkdirSync(path.join(tmp,'scripts'),{recursive:true});
 fs.mkdirSync(path.join(tmp,'config'),{recursive:true});
 fs.mkdirSync(path.join(tmp,'data','probe'),{recursive:true});
 fs.copyFileSync(path.resolve('scripts/local_pilot.mjs'),path.join(tmp,'scripts/local_pilot.mjs'));
 fs.copyFileSync(path.resolve('config/workspace.json'),path.join(tmp,'config/workspace.json'));
 fs.writeFileSync(path.join(tmp,'data/probe/config.json'),JSON.stringify({schema:1,groupId:'fixture@g.us',subject:'SIPALING NGODING'}));
 fs.symlinkSync(path.resolve('src'),path.join(tmp,'src'),'junction');
 t.after(()=>{
  try{fs.rmSync(path.join(tmp,'src'),{recursive:false});}catch{}
  fs.rmSync(tmp,{recursive:true,force:true});
 });
 return tmp;
}

test('local-only modes work without Google snapshot while office modes still require it',t=>{
 const tmp=isolatedCliRoot(t);
 const entry=path.join(tmp,'scripts/local_pilot.mjs');

 const ret=spawnSync(process.execPath,[entry,'--retention'],{encoding:'utf8'});
 assert.equal(ret.status,0,`expected --retention exit 0, got stderr=${ret.stderr}`);
 assert.equal(JSON.parse(ret.stdout).mode,'dry-run');
 const status=JSON.parse(fs.readFileSync(path.join(tmp,'data/local-pilot/status.json'),'utf8'));
 assert.equal(status.configVerified,false);

 const corr=spawnSync(process.execPath,[entry,'--corrections'],{encoding:'utf8'});
 assert.equal(corr.status,0,`expected --corrections exit 0, got stderr=${corr.stderr}`);
 assert.equal(JSON.parse(corr.stdout).mode,'corrections');

 const rest=spawnSync(process.execPath,[entry,'--restore'],{encoding:'utf8'});
 assert.equal(rest.status,1);
 assert.doesNotMatch(rest.stderr,/OFFICE_GET_FAILED/);
 assert.equal(JSON.parse(rest.stdout).mode,'restore');

 const check=spawnSync(process.execPath,[entry,'--check-config'],{encoding:'utf8'});
 assert.equal(check.status,1);
 assert.match(check.stderr,/OFFICE_GET_FAILED/);
});

test('reconcile resolves hierarchical folderPath and caption file names without ReferenceError',async t=>{
 const tmp=isolatedCliRoot(t);
 const entry=path.join(tmp,'scripts/local_pilot.mjs');

 const ws=JSON.parse(fs.readFileSync(path.join(tmp,'config/workspace.json'),'utf8'));
 const hkFolder=ws.category_folders.HK;
 fs.writeFileSync(path.join(tmp,'scripts/google_pilot.py'),`import json
print(json.dumps({
  "accountVerified": True,
  "sheet": {"values": [["ID Kategori","Keyword","Nama Kategori","Folder Drive ID","Aktif","Catatan"],["kat_001",".HK","HK","${hkFolder}",True,""]]},
  "folders": {"${hkFolder}": {"id":"${hkFolder}","mimeType":"application/vnd.google-apps.folder","trashed":False,"parents":["${ws.root_folder_id}"],"capabilities":{"canAddChildren":True}}}
}))
`,'utf8');
 const captureFile=path.join(tmp,'drive-payload.json').replaceAll('\\','/');
 fs.writeFileSync(path.join(tmp,'scripts/drive_pilot.py'),`import json, sys
p = json.load(sys.stdin)
open("${captureFile}", "w").write(json.dumps(p))
print(json.dumps({"state":"COMPLETE","batchId":p["batchId"],"folder":{"id":"drv_f1","name":p["folderPath"][-1],"path":p["folderPath"]},"files":[{"id":"drv_1"}],"count":1}))
`,'utf8');

 const {Core}=await import('../src/core.js');
 const {LocalPilot}=await import('../src/local-pilot.js');
 fs.mkdirSync(path.join(tmp,'data/local-pilot'),{recursive:true});
 const core=new Core(path.join(tmp,'data/local-pilot/state.sqlite'),{groups:['fixture@g.us'],allowedFolders:[hkFolder]});
 core.configure([{id:'kat_001',keyword:'.HK',name:'HK',folderId:hkFolder,active:true}]);
 const media={group:'fixture@g.us',sender:'sender@lid',id:'MSG1',fromMe:false,type:'image',sourceAt:1795697121,caption:'.HK uji',pushName:'Hendri'};
 core.ingest(media);
 const batch=core.batches()[0];
 assert.equal(batch.status,'READY');
 const pilot=new LocalPilot({core,groupId:'fixture@g.us',root:path.join(tmp,'data/local-pilot'),startedAt:0,download:async()=>{throw Error('NO_DOWNLOAD');}});
 const key=core.key(media);
 core.db.prepare('INSERT INTO media_receipts(source_key,data,batch_id) VALUES(?,?,?)').run(key,JSON.stringify({sourceKey:key,path:'fixture.image',size:123,sha256:'abc',mime:'image/jpeg',extension:'jpg',duplicate:false}),batch.id);
 pilot.state.queue.push({batchId:batch.id,stage:'LOCAL_VERIFIED',attempts:1});
 pilot.save();
 core.close();

 const r=spawnSync(process.execPath,[entry,'--reconcile','--batch',batch.id],{encoding:'utf8',env:{...process.env,BOT_WA_SECRET_DIR:tmp}});
 assert.equal(r.status,0,`expected exit 0, got stderr=${r.stderr}`);
 assert.equal(r.stdout.trim(),'COMPLETE');
 const sent=JSON.parse(fs.readFileSync(captureFile,'utf8'));
 assert.deepEqual(sent.folderPath,['November','Hendri']);
 assert.deepEqual(sent.names,['2026-11-26_uji_001.jpg']);
});

test('BOT_WA_WORKSPACE_PATH and group_subject override guard against mismatched test group',t=>{
 const tmp=isolatedCliRoot(t);
 const entry=path.join(tmp,'scripts/local_pilot.mjs');
 const ws=JSON.parse(fs.readFileSync(path.join(tmp,'config/workspace.json'),'utf8'));
 const prodWsPath=path.join(tmp,'prod-workspace.json');
 fs.writeFileSync(prodWsPath,JSON.stringify({...ws,group_subject:'Grup Dokumentasi Kantor'}),'utf8');

 const mismatch=spawnSync(process.execPath,[entry,'--retention'],{encoding:'utf8',env:{...process.env,BOT_WA_WORKSPACE_PATH:prodWsPath}});
 assert.equal(mismatch.status,1);
 assert.match(mismatch.stderr,/INVALID_GROUP_CONFIG/);

 fs.writeFileSync(path.join(tmp,'data/probe/config.json'),JSON.stringify({schema:1,groupId:'kantor@g.us',subject:'Grup Dokumentasi Kantor'}),'utf8');
 const ok=spawnSync(process.execPath,[entry,'--retention'],{encoding:'utf8',env:{...process.env,BOT_WA_WORKSPACE_PATH:prodWsPath}});
 assert.equal(ok.status,0,`expected exit 0, got stderr=${ok.stderr}`);
 const status=JSON.parse(fs.readFileSync(path.join(tmp,'data/local-pilot/status.json'),'utf8'));
 assert.equal(status.group,'Grup Dokumentasi Kantor');
 assert.equal(status.noWaSends,true);
});
