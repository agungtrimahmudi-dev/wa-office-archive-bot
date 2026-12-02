import {normalizeRaw,normalizeRevoke,unwrapMessage} from './raw-metadata.js';
import {MetadataAdapter} from './metadata-adapter.js';
import {ingestImage} from './local-media.js';
import {albumScope} from './pilot-scope.js';

// ingestImage failures that describe the photo itself rather than the transfer. Retrying these
// would spend the budget without ever changing the outcome.
const PERMANENT_LOCAL_FAILURES=new Set(['SIZE_LIMIT','MIME_MISMATCH','IDENTITY_CONFLICT','UNSUPPORTED_IMAGE','STREAM_REQUIRED','BYTE_STREAM_REQUIRED','IMAGE_REQUIRED','EXPLICIT_STORAGE_IDENTITY_LIMIT_REQUIRED','PATH_ESCAPE']);

// Multi-album intake queue. Each verified album owns its own receipts, downloads and
// drive outcome; one failing album never blocks the albums behind it.
export class LocalPilot {
 constructor({core,groupId,root,download,startedAt,timeoutMs=30000,maxBatches=10,maxBytes=10*1024*1024,maxBatchBytes=100*1024*1024,maxAttempts=3}){
  Object.assign(this,{core,groupId,root,download,startedAt,timeoutMs,maxBatches,maxBytes,maxBatchBytes,maxAttempts});
  this.adapter=new MetadataAdapter(core);this.raw=new Map();this.enabled=true;
  core.db.exec('CREATE TABLE IF NOT EXISTS pilot_state(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS media_receipts(source_key TEXT PRIMARY KEY,data TEXT NOT NULL)');
  if(!core.db.prepare('PRAGMA table_info(media_receipts)').all().some(c=>c.name==='batch_id'))core.db.exec('ALTER TABLE media_receipts ADD COLUMN batch_id TEXT');
  const row=core.db.prepare('SELECT data FROM pilot_state WHERE id=1').get();
  this.state=row?JSON.parse(row.data):{state:'WAITING_ALBUM',queue:[]};
  // Correction requests live beside the queue and must always be an array, even before any
  // request exists, so callers never have to guard for undefined.
  if(!Array.isArray(this.state.corrections))this.state.corrections=[];
  this.migrate();
  // A download cannot survive a process restart, so any stage still claiming to be in flight
  // belongs to a worker that no longer exists. Settling it here stops the queue from hanging
  // on DOWNLOADING forever while status.json reports COLLECTING as if work were happening.
  this.recoverInterrupted();
 }
 queue(){return this.state.queue??[]}

 recoverInterrupted(){
  let changed=false;
  for(const e of this.queue()){
   if(e.stage!=='DOWNLOADING')continue;
   // Marked as a failure rather than a fresh QUEUED: the attempt did happen, and pretending
   // otherwise would let an album that crashes the receiver retry itself without end.
   e.stage='FAILED';e.reason='INTERRUPTED';changed=true;
  }
  if(changed)this.save();
 }

 // Legacy single-album pilot state is upgraded in place so an existing pilot DB keeps working.
 migrate(){
  if(Array.isArray(this.state.queue))return;
  const {state,batchId,drive,success,reason}=this.state,q=[];
  if(batchId)q.push({batchId,stage:state,...(reason?{reason}:{}),...(drive?{drive}:{}),...(success?{success}:{})});
  // The legacy `rejected` counter is dropped: a lone photo is a batch of its own now, so the
  // number can only ever be stale. Legacy queues are still upgraded in place.
  this.state={queue:q};
  this.derive();this.persist();
  if(batchId)this.core.db.prepare('UPDATE media_receipts SET batch_id=? WHERE batch_id IS NULL').run(batchId);
 }
 persist(){this.core.db.prepare('INSERT INTO pilot_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(this.state));}
 save(){this.derive();this.persist();}
 derive(){
  const q=this.queue(),has=s=>q.some(e=>e.stage===s);
  this.state.state=!q.length?'WAITING_ALBUM'
   :q.every(e=>e.stage==='COMPLETE')?'COMPLETE'
   :has('DRIVE_REVIEW_REQUIRED')?'DRIVE_REVIEW_REQUIRED'
   :has('DRIVE_PENDING')?'DRIVE_PENDING'
   :has('LOCAL_VERIFIED')?'LOCAL_VERIFIED'
   :has('QUEUED')||has('DOWNLOADING')?'COLLECTING'
   :has('FAILED')?'FAILED'
   :has('CAPACITY_REVIEW')?'CAPACITY_REVIEW'
   :'COLLECTING';
  const cur=q[q.length-1];
  // An explicitly selected album must survive save(); only fall back when unset or stale.
  if(cur?.batchId&&!q.some(e=>e.batchId===this.state.batchId))this.state.batchId=cur.batchId;
  const withDrive=[...q].reverse().find(e=>e.drive),withSuccess=[...q].reverse().find(e=>e.success);
  if(withDrive)this.state.drive=withDrive.drive;else delete this.state.drive;
  if(withSuccess)this.state.success=withSuccess.success;else delete this.state.success;
  const failed=q.find(e=>e.stage==='FAILED');
  if(failed?.reason)this.state.reason=failed.reason;else delete this.state.reason;
 }
 receipts(batchId){
  const rows=this.core.db.prepare('SELECT batch_id,data FROM media_receipts ORDER BY rowid').all().map(r=>({batchId:r.batch_id,...JSON.parse(r.data)}));
  return batchId?rows.filter(r=>r.batchId===batchId):rows;
 }
 summary(){const q=this.queue();return {state:this.state.state,receipts:this.receipts().length,selected:q.length>0,queued:q.length,
  verified:q.filter(e=>e.stage==='LOCAL_VERIFIED').length,complete:q.filter(e=>e.stage==='COMPLETE').length,
  failed:q.filter(e=>e.stage==='FAILED').length,deadLetter:q.filter(e=>e.terminal===true).length,...(this.state.reason?{reason:this.state.reason}:{})};}
 nextVerified(){return this.queue().find(e=>e.stage==='LOCAL_VERIFIED')??null;}
 // Anything still owing remote work, including albums parked for review.
 nextPending(){return this.queue().find(e=>['LOCAL_VERIFIED','DRIVE_PENDING','DRIVE_REVIEW_REQUIRED'].includes(e.stage))??null;}
 driveAvailable(){
  const q=this.queue();
  return q.length>0&&!q.some(e=>['DRIVE_PENDING','DRIVE_REVIEW_REQUIRED'].includes(e.stage))&&!q.some(e=>e.drive);
 }
 async receive(event){
  if(!this.enabled||event?.type!=='notify')return;
  for(const raw of event.messages??[]){
   const rev=normalizeRevoke(raw);
   if(rev){
    if(rev.group===this.groupId&&rev.sourceAt!==null&&rev.sourceAt>=this.startedAt){
     this.adapter.revoke(rev);
     const res=this.core.revokeMedia(rev);
     if(res?.sender)this.raw.delete(this.core.key({group:rev.group,sender:res.sender,id:rev.targetId}));
    }
    continue;
   }
   const e=normalizeRaw(raw);
   const body=unwrapMessage(raw?.message);
   if(!e||e.group!==this.groupId||e.sourceAt===null||e.sourceAt<this.startedAt||body?.imageMessage?.viewOnce)continue;
   if(e.kind==='text'&&!e.quoted)continue;
   // A photo with no album parent is a batch of its own, which the PRD requires: it must
   // reach the adapter so Core can open a SINGLE_IMAGE batch for it. It used to be counted
   // and skipped here, which meant Core never heard about it and the photo was lost.
   // A photo whose album parent has not been observed yet still carries an association,
   // so it keeps waiting in staging rather than being archived as a lone photo.
   this.adapter.stage(e);
   if(e.kind==='image')this.raw.set(this.core.key(e),raw);
  }
  this.adapter.project();
  await this.syncQueue();
 }
 async syncQueue(){
  for(const b of this.core.batches()){
   const existing=this.queue().find(e=>e.batchId===b.id);
   if(existing){
    // A failed album is revived by the remedy an office worker will actually reach for:
    // sending the photos again. This covers both an exhausted retry budget and a download
    // interrupted by a restart, and it needs every photo of the album so a partial resend
    // cannot archive half an album. A permanent failure is never revived: the photo itself
    // is the problem, so another attempt would only repeat it.
    if(existing.stage==='FAILED'&&existing.permanent!==true&&b.media.every(m=>this.raw.has(this.core.key(m)))){
     existing.stage='QUEUED';existing.attempts=0;delete existing.reason;delete existing.terminal;
    }
    continue;
   }
   // COMPLETED is accepted so a batch archived in an earlier run is still recognised
   // as already handled instead of looking like a fresh candidate.
   if(!['READY','COMPLETED'].includes(b.status)||!['ALBUM','SINGLE_IMAGE'].includes(b.method)||b.media.length!==b.expected)continue;
   const active=this.queue().filter(e=>['QUEUED','DOWNLOADING','LOCAL_VERIFIED','DRIVE_PENDING','DRIVE_REVIEW_REQUIRED'].includes(e.stage)).length;
   if(active>=this.maxBatches){this.queue().push({batchId:b.id,stage:'CAPACITY_REVIEW',reason:'CAPACITY_REVIEW'});continue;}
   // Scope is decided before the first byte is downloaded, so an out-of-scope album costs
   // nothing but one queue entry.
   const reason=albumScope({batch:b,allowedFolders:this.core.allowedFolders});
   this.queue().push(reason?{batchId:b.id,stage:'FAILED',reason}:{batchId:b.id,stage:'QUEUED'});
  }
  this.save();
  for(const entry of [...this.queue()])if(entry.stage==='QUEUED')await this.process(entry);
  this.save();
 }
 async process(entry){
  const b=this.core.batches().find(x=>x.id===entry.batchId);
  // Re-checked here because a batch can be re-evaluated between queueing and processing
  // (a config refresh can disable a category while the album waits).
  const reason=b?albumScope({batch:b,allowedFolders:this.core.allowedFolders}):'UNKNOWN_CATEGORY_FOLDER';
  if(reason){
   entry.stage='FAILED';entry.reason=reason==='ALBUM_TOO_LARGE'||reason==='ALBUM_INCOMPLETE'?'PILOT_SCOPE':reason;this.save();return;
  }
  entry.stage='DOWNLOADING';this.save();
  const attempts=new Map();
  try{
   for(const media of b.media){
    if(!this.enabled)throw Error();
    const key=this.core.key(media);
    if(this.receipts(entry.batchId).some(r=>r.sourceKey===key))continue;
    const raw=this.raw.get(key);if(!raw)throw Error();
    const result=await this.downloadOnce(media,raw,key,attempts);
    if(this.receipts(entry.batchId).reduce((s,r)=>s+r.size,0)+result.size>this.maxBatchBytes)throw Error();
    this.core.db.prepare('INSERT INTO media_receipts(source_key,data,batch_id) VALUES(?,?,?)').run(key,JSON.stringify({sourceKey:key,...result}),entry.batchId);
   }
   entry.stage='LOCAL_VERIFIED';
  }catch(error){
   entry.stage='FAILED';entry.reason='LOCAL_MEDIA_FAILED';
   // A permanent failure describes the photo, not the transfer. Nothing about a resend
   // changes it, so it is final at once rather than after spending the retry budget.
   if(PERMANENT_LOCAL_FAILURES.has(error?.message))entry.permanent=true;
  }
  // The worst photo decides the reported count, so one flaky file does not make a healthy
  // album look as though it retried once per photo.
  if(attempts.size)entry.attempts=Math.max(...attempts.values());
  // A failure after the last attempt is final: it is still reported, but the retry pass must
  // not keep offering an album whose budget is spent. A resend can still revive it.
  if(entry.stage==='FAILED'&&((entry.attempts??0)>=this.maxAttempts||entry.permanent===true))entry.terminal=true;
  for(const m of b.media)this.raw.delete(this.core.key(m));
  this.save();
 }

 /**
  * Retry one photo while its media envelope is still in memory. This is the only moment a
  * retry is possible: the envelope is never persisted, so once process() returns the bytes can
  * only come back if someone sends the photo again.
  */
 async downloadOnce(media,raw,key,attempts){
  for(;;){
   const made=(attempts.get(key)??0)+1;attempts.set(key,made);
   try{return await this.attemptDownload(media,raw);}
   catch(error){
    // A permanent failure describes the photo, not the transfer, and a shutdown cannot be
    // waited out. Retrying either would spend the budget without changing the outcome.
    if(PERMANENT_LOCAL_FAILURES.has(error?.message)||made>=this.maxAttempts||!this.enabled)throw error;
   }
  }
 }

 async attemptDownload(media,raw){
  const controller=new AbortController();let source;let timer;
  let expired=false;
  // The deadline belongs to the download alone. Clearing it the moment the stream is in
  // hand keeps a slow disk write from being reported as a failed download: before this,
  // the timer could fire inside ingestImage and destroy a stream that was already fine.
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;controller.abort();source?.destroy?.();reject(Error());},this.timeoutMs);});
  let result;
  try{
   const declaredMime=unwrapMessage(raw?.message)?.imageMessage?.mimetype;
   result=await Promise.race([(async()=>{source=await this.download(raw,controller.signal);if(controller.signal.aborted){source.destroy?.();throw Error();}clearTimeout(timer);return ingestImage({root:this.root+'/images',identity:media,maxBytes:this.maxBytes,declaredMime,source});})(),timeout]);
  }catch(error){clearTimeout(timer);throw error;}
  if(expired)throw Error();
  return result;
 }
}
