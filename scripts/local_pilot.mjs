import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawn,spawnSync} from 'node:child_process';
import {ensurePrivateDir,resolveGroupSubject,resolvePython,resolveSecretDir,resolveWorkspacePath} from '../src/runtime-env.js';

const USAGE=`Usage: node scripts/local_pilot.mjs --check-config | --reconcile [--batch <id>] | --start | --ack-success [--batch <id>] | --retention [--apply] [--keep <n>] [--min-age-days <n>] | --restore | --corrections
Multi-album pilot: every complete album from SIPALING NGODING whose category is active in Sheets is queued, downloaded once and archived to its own Drive folder under that category, named <KATEGORI>_<tanggal>_<awalan batch>.
--start          run the receiver until Ctrl+C or data/local-pilot/STOP; albums are processed as they complete.
--reconcile      resume pending Drive work for one album (--batch) or the oldest verified album.
--ack-success    rename one completed album readably, then send one durable reaction+quoted reply without URL.
--retention      dry run: report which staged files are eligible to leave the active directory.
                 Add --apply to move them into data/local-pilot/quarantine (never deleted, restorable).
                 --keep <n> newest complete albums stay untouched (default 3), --min-age-days <n> (default 14).
--restore        bring quarantined files back, byte for byte.
--corrections    list recorded correction requests and their decisions.
Pilot limits: 10 albums queued, 10 images/album, 10MiB/file, 100MiB/album, 30s/file, serial, no retries. Stop with Ctrl+C or create data/local-pilot/STOP.
`;
if(process.argv.includes('--help')){process.stdout.write(USAGE);process.exit(0);}
const argv=process.argv.slice(2),mode=argv[0];
if(!['--start','--check-config','--reconcile','--ack-success','--retention','--restore','--corrections'].includes(mode))process.exit(2);
const batchFlag=argv.indexOf('--batch'),onlyBatch=batchFlag>=0?argv[batchFlag+1]:null;
if(onlyBatch!==null&&(!onlyBatch||onlyBatch.startsWith('--')))process.exit(2);
const flagValue=name=>{const i=argv.indexOf(name);if(i<0)return null;const v=argv[i+1];return v&&!v.startsWith('--')?v:null;};
const numFlag=(name,fallback)=>{
 const i=argv.indexOf(name);
 if(i<0)return fallback;
 // A flag that is present must carry a value; silently falling back to the default would
 // let "‑‑keep" (no number) read as "keep the default", which is not what the operator typed.
 const value=flagValue(name);
 if(value===null||!/^\d+$/.test(value))process.exit(2);
 return Number(value);
};
if(mode!=='--retention'&&mode!=='--restore'&&mode!=='--corrections'&&argv.length!==(onlyBatch===null?1:3))process.exit(2);
// Numeric flags are validated here, before anything else runs. They used to be parsed deep
// inside the retention branch, so a typo like `--keep abc` reached the Google GET and the
// database first and only then failed. The exit code said 2 but the work had already happened,
// which is exactly what "before touching any state" is supposed to prevent.
const retention={keep:numFlag('--keep',3),minAgeDays:numFlag('--min-age-days',14)};
for(const n of ['log','info','debug','warn','error','trace','dir'])console[n]=()=>{};

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),data=path.join(root,'data','local-pilot');
const WORKSPACE=JSON.parse(fs.readFileSync(resolveWorkspacePath(root),'utf8'));
const expectedSubject=resolveGroupSubject(WORKSPACE);
const authDir=path.join(resolveSecretDir(process.env,WORKSPACE),'whatsapp-session');
const python=resolvePython();
let release,core,interval,pilot,sweeper,officeSync,albumFolderName,albumFilePrefix,albumHierarchySegments,albumFileNames,activeSocket;

// Album naming lives in src/album-naming.js so receiver, acknowledgement and Drive agree.
const calling=inputs=>({...inputs,keyOf:core.key.bind(core)});
const folderName=(p,batch)=>albumFolderName(calling({batch,receipts:p.receipts(batch.id)}));
const hierarchyPath=(p,batch)=>albumHierarchySegments(calling({batch,receipts:p.receipts(batch.id),participants:core.participants,roster:core.roster()}));
const sortedNames=(p,batch)=>albumFileNames(calling({batch,receipts:p.receipts(batch.id)}));
const run=(args,input)=>{
 const p=spawnSync(python,[path.join(root,'scripts','drive_pilot.py'),...args],{...(input?{input:JSON.stringify(input)}:{}),encoding:'utf8',timeout:600000,windowsHide:true});
 const out=(p.stdout??'').trim();
 let parsed=null;try{parsed=out?JSON.parse(out):null;}catch{}
 if(p.status!==0||!parsed||parsed.error)throw Error(parsed?.error??'DRIVE_RECONCILIATION_REQUIRED');
 return parsed;
};

process.on('exit',()=>{try{officeSync?.stop();}catch{}try{sweeper?.stop();}catch{}try{release?.();}catch{}});
try{
 ensurePrivateDir(data);

 const {Core}=await import('../src/core.js');
 ({albumFolderName,albumFilePrefix,albumHierarchySegments,albumFileNames}=await import('../src/album-naming.js'));
 const {refreshCategories}=await import('../src/category-loader.js');
 const {startOfficeSync}=await import('../src/office-sync.js');
 const {LocalPilot}=await import('../src/local-pilot.js');
 const {diagnoseRawSkip}=await import('../src/raw-metadata.js');
 const {finishDrive,archiveWithRetry}=await import('../src/pilot-drive.js');
 const {runProbe}=await import('../src/probe-runtime.js');
 const {acquireLock}=await import('../src/probe-lock.js');
 const {writeJSONSync}=await import('../src/atomic-json.js');

 const previous=JSON.parse(fs.readFileSync(path.join(root,'data','probe','config.json'),'utf8'));
 if(previous.subject!==expectedSubject||!previous.groupId)throw Error('INVALID_GROUP_CONFIG');
 core=new Core(path.join(data,'state.sqlite'),{groups:[previous.groupId],allowedFolders:Object.values(WORKSPACE.category_folders),admins:Array.isArray(WORKSPACE.admins)?WORKSPACE.admins:[]});
 const applySnapshot=async snapshot=>{
  if(!snapshot?.accountVerified)throw Error('OFFICE_GET_FAILED');
  const refreshed=await refreshCategories({core,workspace:WORKSPACE,http:async()=>({ok:true,json:async()=>snapshot.sheet}),validateFolder:async id=>snapshot.folders[id],rosterSheet:snapshot.rosterSheet??null});
  if(!refreshed.accepted)throw Error('CONFIG_REFRESH_FAILED');
  return refreshed;
 };
 const fetchOfficeAsync=()=>new Promise((resolve,reject)=>{
  const child=spawn(python,[path.join(root,'scripts','google_pilot.py')],{stdio:['ignore','pipe','ignore'],windowsHide:true});
  let out='',done=false;
  const timer=setTimeout(()=>{try{child.kill();}catch{}if(!done){done=true;reject(Error('OFFICE_GET_FAILED'));}},180000);
  child.stdout.on('data',c=>{out+=String(c);});
  child.on('error',()=>{clearTimeout(timer);if(!done){done=true;reject(Error('OFFICE_GET_FAILED'));}});
  child.on('exit',code=>{clearTimeout(timer);if(done)return;done=true;if(code!==0)return reject(Error('OFFICE_GET_FAILED'));try{resolve(JSON.parse(out));}catch{reject(Error('OFFICE_GET_FAILED'));}});
 });
 let lastConfigHash=null;
 const needsOffice=!['--retention','--restore','--corrections'].includes(mode);
 if(needsOffice){
  const fetched=spawnSync(python,[path.join(root,'scripts','google_pilot.py')],{encoding:'utf8',timeout:180000,windowsHide:true});
  if(fetched.status!==0)throw Error('OFFICE_GET_FAILED');
  const refreshed=await applySnapshot(JSON.parse(fetched.stdout));
  lastConfigHash=refreshed.hash;
 }

 // The reminder for a photo that arrived without a code and optional auto-ack after upload.
 const {notificationConfig,applyGrant,startNotificationSweeper}=await import('../src/pilot-notify.js');
 const {successAckConfig,resolveAckTarget,acknowledge}=await import('../src/pilot-success.js');
 const notify=notificationConfig(WORKSPACE);
 const successAck=successAckConfig(WORKSPACE);

 const notificationStatus={enabled:notify.enabled,...(notify.enabled?{}:{reason:notify.reason}),sent:0};
 const successAckStatus={enabled:successAck.enabled,...(successAck.enabled?{}:{reason:successAck.reason})};
 const googleAccount=WORKSPACE.auth_mode==='service_account'?(WORKSPACE.service_account_email||'service_account'):'arsip.bot@example.org';
 const base={schema:2,configVerified:needsOffice,aclVerified:true,googleAccount,group:expectedSubject,driveWorker:'MULTI_ALBUM_ENABLED',noWaSends:!notify.enabled&&!successAck.enabled,notifications:notificationStatus,successAck:successAckStatus,pid:process.pid};
 const write=s=>writeJSONSync(fs,path.join(data,'status.json'),{...base,...s,updatedAt:new Date().toISOString()});
 const describe=p=>({state:p.state.state,receive:p.summary(),
  albums:p.queue().map(e=>({batchId:e.batchId,stage:e.stage,...(e.reason?{reason:e.reason}:{}),...(e.drive?{folder:e.drive.folder?.path?e.drive.folder.path.join('/'):(e.drive.folder?.name??null),count:e.drive.count}:{})}))});
 // One reporter for both the intake path and the reminder timer, so a sweep cannot publish a
 // status that drops the album list the intake path just wrote.
 const report=()=>({state:['COMPLETE','FAILED','CAPACITY_REVIEW','DRIVE_REVIEW_REQUIRED'].includes(pilot.state.state)?pilot.state.state:'RECEIVING',accountVerified:true,groupSelected:true,albums:describe(pilot).albums});

 if(mode==='--check-config'){
  // Never erase recorded album evidence: reuse the existing queue summary when present.
  let albums=[];try{const prior=new LocalPilot({core,groupId:previous.groupId,root:data,startedAt:0,download:async()=>{throw Error('NO_DOWNLOAD');}});albums=describe(prior).albums;}catch{}
  write({state:'CONFIG_VERIFIED',accountVerified:false,groupSelected:false,albums});
  core.close();process.stdout.write('CONFIG_VERIFIED: office GET, persisted cache, private Windows ACL.\n');process.exit(0);
 }

 // Retention and restore touch only the local staging directory, so they must not take the
 // WA auth lock that guards a live socket.
 if(mode==='--retention'||mode==='--restore'||mode==='--corrections'){
  pilot=new LocalPilot({core,groupId:previous.groupId,root:data,startedAt:0,download:async()=>{throw Error('NO_DOWNLOAD');}});
  const {planRetention,executeRetention,restoreQuarantine,quarantineStatus}=await import('../src/pilot-retention.js');
  const {corrections,requestCorrection,decideCorrection}=await import('../src/pilot-correction.js');
  const quarantine=path.join(data,'quarantine');
  if(mode==='--corrections'){
   const payload={mode:'corrections',pending:corrections(pilot).filter(c=>c.status==='PENDING').length,requests:corrections(pilot)};
   write({state:'CORRECTIONS_LISTED',corrections:payload,albums:describe(pilot).albums});
   core.close();process.stdout.write(JSON.stringify(payload)+'\n');process.exit(0);
  }
  if(mode==='--restore'){
   const result=await restoreQuarantine(pilot,{quarantine});
   const status=quarantineStatus({quarantine});
   const payload={mode:'restore',restored:result.restored,skipped:result.skipped,quarantine:status};
   write({state:'RETENTION_RESTORED',restore:payload,albums:describe(pilot).albums});
   core.close();process.stdout.write(JSON.stringify(payload)+'\n');process.exit(result.restored?0:1);
  }
  const keepAlbums=retention.keep,minAgeDays=retention.minAgeDays;
  const plan=planRetention(pilot,{now:Date.now(),keepAlbums,minAgeMs:minAgeDays*86400000,root:data});
  const apply=argv.includes('--apply');
  const executed=apply?executeRetention(pilot,plan,{quarantine}):null;
  const payload={mode:apply?'apply':'dry-run',keepAlbums,minAgeDays,eligible:plan.candidates.length,protected:plan.protected.length,keep:plan.keep,
   candidates:plan.candidates.map(c=>({batchId:c.batchId,sourceKey:c.sourceKey,size:c.size})),
   protectedReasons:plan.protected.reduce((acc,p)=>{acc[p.reason]=(acc[p.reason]??0)+1;return acc;},{}),
   ...(executed?{moved:executed.moved,failed:executed.failed.length}:{}),quarantine:quarantineStatus({quarantine})};
  write({state:apply?'RETENTION_APPLIED':'RETENTION_DRY_RUN',retention:payload,albums:describe(pilot).albums});
  core.close();process.stdout.write(JSON.stringify(payload)+'\n');process.exit(apply&&executed.failed.length?1:0);
 }

 release=acquireLock(authDir+'.probe.lock');

 if(mode==='--reconcile'){
  pilot=new LocalPilot({core,groupId:previous.groupId,root:data,startedAt:Math.floor(Date.now()/1000),download:async()=>{throw Error('NO_DOWNLOAD');}});
  const target=onlyBatch?pilot.queue().find(e=>e.batchId===onlyBatch):pilot.nextPending();
  if(!target)throw Error('NO_SUCH_ALBUM');
  if(['DRIVE_REVIEW_REQUIRED','DRIVE_PENDING'].includes(target.stage)){target.stage='LOCAL_VERIFIED';delete target.reason;pilot.save();}
  if(target.stage!=='LOCAL_VERIFIED')throw Error('ALBUM_NOT_READY');
  const batch=core.batches().find(b=>b.id===target.batchId);
  const pathSegments=hierarchyPath(pilot,batch);
  if(!pathSegments)throw Error('SOURCE_DATE_CONFLICT');
  const byKey=new Map(sortedNames(pilot,batch).map(r=>[r.sourceKey,r.name]));
  await finishDrive(pilot,payload=>run(['--upload'],{...payload,folderPath:pathSegments,names:payload.receipts.map(r=>byKey.get(r.sourceKey))}),{batchId:target.batchId});
  write({state:pilot.state.state,receive:pilot.summary(),albums:describe(pilot).albums});
  core.close();process.stdout.write(pilot.state.state+'\n');process.exit(0);
 }

 const ackOnly=mode==='--ack-success';
 if(ackOnly){
  pilot=new LocalPilot({core,groupId:previous.groupId,root:data,startedAt:Math.floor(Date.now()/1000),download:async()=>{throw Error('NO_DOWNLOAD');}});
  const target=onlyBatch?pilot.queue().find(e=>e.batchId===onlyBatch):[...pilot.queue()].reverse().find(e=>e.stage==='COMPLETE');
  if(!target)throw Error('NO_COMPLETE_PILOT');
  if(target.stage!=='COMPLETE')throw Error('ALBUM_NOT_COMPLETE');
  const batch=core.batches().find(b=>b.id===target.batchId);
  if(!target.drive?.folder?.path){
   const receipts=sortedNames(pilot,batch);
   const renamed=run(['--rename-batch'],{batchId:target.batchId,names:receipts.map(r=>r.name)});
   target.drive=renamed;pilot.save();
  }
 }

 const [baileys,{default:pino},{resolveBaileysVersion}]=await Promise.all([import('@whiskeysockets/baileys'),import('pino'),import('../src/wa-version.js')]);
 const {default:makeWASocket,useMultiFileAuthState,downloadMediaMessage}=baileys;
 const {state,saveCreds}=await useMultiFileAuthState(authDir);
 const {hasLoginIdentity}=await import('../src/pilot-auth.js');
 if(!hasLoginIdentity(state))throw Error('PAIRING_REQUIRED');
 const waVersion=await resolveBaileysVersion(baileys);

 const controller=new AbortController();
 process.once('SIGINT',()=>controller.abort());process.once('SIGTERM',()=>controller.abort());
 let connectTimer=setTimeout(()=>controller.abort(),60000);
 interval=setInterval(()=>{if(fs.existsSync(path.join(data,'STOP')))controller.abort();},500);

 let archiving=null;
 const archiveReady=()=>{
  if(archiving)return archiving;
  archiving=(async()=>{
   let progressed=true;
   while(progressed&&pilot?.enabled){
    progressed=false;
    for(const entry of [...pilot.queue()]){
     if(!pilot.enabled)break;
     if(!['LOCAL_VERIFIED','DRIVE_PENDING'].includes(entry.stage)||entry.drive)continue;
     const batch=core.batches().find(b=>b.id===entry.batchId);
     if(!batch)continue;
     const pathSegments=hierarchyPath(pilot,batch);
     if(!pathSegments){entry.stage='DRIVE_REVIEW_REQUIRED';entry.reason='SOURCE_DATE_CONFLICT';pilot.save();continue;}
     try{
      const sorted=sortedNames(pilot,batch);
      const byKey=new Map(sorted.map(r=>[r.sourceKey,r.name]));
      await archiveWithRetry(pilot,payload=>{
       const ordered=entry.stage==='DRIVE_PENDING'?payload.receipts:sorted.map(({name:_n,...r})=>r);
       return run(['--upload'],{...payload,receipts:ordered,folderPath:pathSegments,names:ordered.map(r=>byKey.get(r.sourceKey))});
      },{batchId:entry.batchId});
      if(!ackOnly&&successAck.enabled&&activeSocket&&pilot.enabled&&entry.stage==='COMPLETE'&&!entry.success&&core.permitted(previous.groupId,'WA_SEND')){
       try{
        const picked=resolveAckTarget(core,batch);
        if(picked){
         pilot.state.batchId=entry.batchId;
         await acknowledge(pilot,activeSocket,{group:picked.media.group,sender:picked.media.sender,id:picked.media.id,fromMe:picked.media.fromMe,caption:picked.media.caption});
        }
       }catch{}
      }
     }catch(e){
      if(!pilot.enabled&&e?.message==='DRIVE_TRANSIENT_HTTP'){pilot.save();break;}
      entry.stage='DRIVE_REVIEW_REQUIRED';entry.reason=e.message==='DRIVE_RECONCILIATION_REQUIRED'?'DRIVE_RECONCILIATION_REQUIRED':(e.message||'DRIVE_FAILED');pilot.save();
     }
     progressed=true;
    }
   }
  })().finally(()=>{archiving=null;});
  return archiving;
 };

 const code=await runProbe({
  makeSocket:c=>makeWASocket({...c,...(waVersion?{version:waVersion}:{}),logger:pino({level:'silent'})}),auth:state,saveCreds,secret:'unused-redaction-no-metadata-output',
  previousGroupId:previous.groupId,groupSubject:expectedSubject,signal:controller.signal,
  writeConfig:()=>{},append:()=>{},saveQR:()=>{throw Error('PAIRING_REQUIRED');},removeQR:()=>{},
  onReady:async({groupId,socket,participants=[]})=>{
   clearTimeout(connectTimer);
   activeSocket=socket;
   core.setParticipants(participants);
   if(!pilot){pilot=new LocalPilot({core,groupId,root:data,startedAt:Math.floor(Date.now()/1000),download:(raw,signal)=>downloadMediaMessage(raw,'stream',{timeoutMs:30000,signal})});}
   else if(pilot.groupId!==groupId){pilot.groupId=groupId;}
   pilot.enabled=!ackOnly;
   if((notify.enabled||successAck.enabled)&&!ackOnly){
    const grant=notify.enabled?notify.grant:successAck.grant;
    applyGrant(core,{group:previous.groupId,actor:grant.actor,reference:grant.reference});
   }
   // A reminder is the only thing here that fires on a clock rather than on a message, so it
   // needs its own timer. The socket is attached on every ready event, including reconnects, so
   // the timer always writes to the connection that is actually up.
   if(notify.enabled&&!ackOnly){
    if(!sweeper){
     sweeper=startNotificationSweeper({pilot,text:notify.text,waitMs:notify.waitMs,onResult:result=>{
      let changed=false;
      if(result.sent.length){
       notificationStatus.sent+=result.sent.length;
       process.stdout.write('NOTIFICATION_SENT '+result.sent.length+'\n');changed=true;
      }
      // A refusal is reported once, never retried in a loop: the grant is the decision, and
      // asking again every minute would only repeat the same answer.
      if(result.blocked&&notificationStatus.blocked!==result.blocked){notificationStatus.blocked=result.blocked;changed=true;}
      // A reminder stuck awaiting reconciliation is surfaced in status, never resent.
      if(result.reconcile&&notificationStatus.reconcile!==result.reconcile){notificationStatus.reconcile=result.reconcile;changed=true;}
      if(result.error&&notificationStatus.error!==result.error){notificationStatus.error=result.error;changed=true;}
      if(changed)write(report());
     }});
     // Attached before the first sweep, so the immediate pass already has a socket to use.
     sweeper.attach(socket);
     sweeper.start();
    } else sweeper.attach(socket);
   }
   const refreshMinutes=Number.isInteger(WORKSPACE.sheet_refresh_minutes)&&WORKSPACE.sheet_refresh_minutes>=0?WORKSPACE.sheet_refresh_minutes:5;
   if(!ackOnly&&!officeSync&&refreshMinutes>0){
    officeSync=startOfficeSync({
     intervalMs:refreshMinutes*60000,
     runSync:async()=>applySnapshot(await fetchOfficeAsync()),
     onUpdate:async ev=>{
      if(ev.ok&&ev.hash&&ev.hash!==lastConfigHash&&pilot?.enabled){
       lastConfigHash=ev.hash;
       try{await pilot.syncQueue();await archiveReady();write(report());}catch{}
      }
     },
    });
    officeSync.start();
   }
   if(!ackOnly)void archiveReady().then(()=>write(report())).catch(()=>{});
   if(ackOnly){
    try{
     const entry=pilot.queue().find(e=>e.batchId===(onlyBatch??pilot.queue().at(-1)?.batchId));
     const batch=entry&&core.batches().find(b=>b.id===entry.batchId);
     const picked=resolveAckTarget(core,batch);
     const media=picked?.media;
     if(!media||media.group!==groupId||media.sender!==batch.sender)throw Error('SUCCESS_TARGET_MISSING');
     pilot.state.batchId=entry.batchId;
     await acknowledge(pilot,socket,{group:media.group,sender:media.sender,id:media.id,fromMe:media.fromMe,caption:media.caption});
     write({state:'SUCCESS_SENT',noWaSends:false,albums:describe(pilot).albums});
     process.stdout.write('SUCCESS_SENT\n');
    }catch(e){write({state:'SUCCESS_REVIEW_REQUIRED',noWaSends:false,albums:describe(pilot).albums});process.stdout.write('SUCCESS_REVIEW_REQUIRED: '+(e.message||'')+'\n');}
    controller.abort();
   }
  },
  onGateClosed:()=>{activeSocket=null;if(pilot)pilot.enabled=false;try{sweeper?.detach();}catch{}},
  onNotify:async event=>{
   if(pilot?.enabled&&event?.type==='notify'){
    for(const raw of event.messages??[]){
     const skip=diagnoseRawSkip(raw,{groupId:pilot.groupId,startedAt:pilot.startedAt,upsertType:event.type});
     if(skip&&skip.reason!=='WRONG_GROUP')process.stdout.write(`SKIPPED_MSG reason=${skip.reason} type=${skip.msgType}\n`);
    }
   }
   try{await pilot.receive(event);}catch{pilot.enabled=false;write({state:'RECEIVE_REVIEW_REQUIRED',albums:describe(pilot).albums});return;}
   await archiveReady();
   write(report());
  },
  writeStatus:s=>{
   write({...s,noWaSends:!ackOnly&&!notify.enabled&&!successAck.enabled,albums:pilot?describe(pilot).albums:[]});
   if(s.state==='OBSERVING'&&!ackOnly)process.stdout.write('LOCAL_PILOT_READY\n');
  }
 });
 clearTimeout(connectTimer);clearInterval(interval);try{officeSync?.stop();}catch{}try{sweeper?.stop();}catch{}core.close();process.exit(code);
}catch(e){
 clearInterval(interval);try{officeSync?.stop();}catch{}try{sweeper?.stop();}catch{}try{core?.close();}catch{}
 const allowed=['PRIVATE_ACL_FAILED','OFFICE_GET_FAILED','CONFIG_REFRESH_FAILED','PAIRING_REQUIRED','INVALID_GROUP_CONFIG','LOCK_GUARD_BUSY','LOCK_INVALID','LOCK_OWNER_ACTIVE_OR_UNKNOWN','NO_SUCH_ALBUM','ALBUM_NOT_READY','NO_COMPLETE_PILOT','ALBUM_NOT_COMPLETE','SOURCE_DATE_CONFLICT','DRIVE_TRANSIENT_HTTP','DRIVE_AUTH_ERROR','DRIVE_QUOTA_OR_PERMISSION','DRIVE_HTTP_FAILED'];
 process.stderr.write((allowed.includes(e.message)?e.message:'LOCAL_PILOT_START_FAILED')+'\n');process.exit(1);
}
