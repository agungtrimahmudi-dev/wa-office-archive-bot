import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { parseInstruction } from './parser.js';
import { resolveAccountFolderName } from './account-naming.js';
const encode=JSON.stringify;
export class Core {
 constructor(path,{groups=[],allowedFolders=[],admins=[]}={}) {
  this.groups=new Set(groups);this.allowedFolders=new Set(allowedFolders);
  this.participants=[];
  // Admin authority is an explicit list. It is never inferred from group membership,
  // message content, or "whoever replied first".
  this.admins=new Set(admins.filter(a=>typeof a==='string'&&a));
  this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS config(hash TEXT PRIMARY KEY, data TEXT NOT NULL, current INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS roster(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, grouping_key TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS messages(source_key TEXT PRIMARY KEY, batch_id TEXT REFERENCES batches(id), data TEXT NOT NULL);`);
  this.db.exec(`CREATE TABLE IF NOT EXISTS instructions(source_key TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, batch_id TEXT UNIQUE REFERENCES batches(id), data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, batch_id TEXT UNIQUE REFERENCES batches(id), data TEXT NOT NULL);`);
  for(const table of ['jobs','outbox'])for(const item of this.readItems(table))if(item.status==='IN_FLIGHT'){item.status='RECONCILE_REQUIRED';this.saveItem(table,item);this.record('RECOVERY_RECONCILE',{id:item.id});}
 }
 readItems(table){if(!['jobs','outbox'].includes(table))throw new Error('invalid table');return this.db.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all().map(r=>JSON.parse(r.data));}
 saveItem(table,item){if(!['jobs','outbox'].includes(table))throw new Error('invalid table');this.db.prepare(`UPDATE ${table} SET data=? WHERE id=?`).run(encode(item),item.id);}
 jobs(){return this.readItems('jobs');}
 outbox(){return this.readItems('outbox');}
 approve(grant){
  if(!grant?.actor||!grant.reference||!['groups','folders','operations'].every(k=>Array.isArray(grant[k])))throw new TypeError('explicit approval scope required');
  this.grant=structuredClone(grant);this.record('APPROVAL_SET',{actor:grant.actor,reference:grant.reference});
 }
 permitted(group,operation,folder){return !!this.grant&&this.groups.has(group)&&this.grant.groups.includes(group)&&this.grant.operations.includes(operation)&&(!folder||(this.allowedFolders.has(folder)&&this.grant.folders.includes(folder)));}
 enqueue(id){return this.transaction(()=>{
  const b=this.batches().find(b=>b.id===id);if(!b)throw new Error('unknown batch');
  if(!this.permitted(b.group,'ARCHIVE',b.snapshot?.folderId)){this.record('WRITE_NOT_APPROVED',{batchId:id});return {reason:'WRITE_NOT_APPROVED'};}
  if(this.jobs().some(j=>j.batchId===id))return {duplicate:true};
  if(b.status!=='READY')return {reason:b.reason??'NOT_READY'};
  const job={id:randomUUID(),batchId:id,group:b.group,snapshot:b.snapshot,mediaKeys:b.media.map(m=>this.key(m)),status:'PENDING'};
  this.db.prepare('INSERT INTO jobs VALUES(?,?,?)').run(job.id,id,encode(job));b.locked=true;b.status='QUEUED';this.saveBatch(b);this.record('JOB_ENQUEUED',{batchId:id});return {accepted:true,jobId:job.id};
 });}
 failJob(id,reason){return this.transaction(()=>{
  const j=this.jobs().find(j=>j.id===id);if(!j||j.status!=='IN_FLIGHT')throw new Error('job not in flight');
  j.status='RECONCILE_REQUIRED';j.reason=['DRIVE_UPLOAD_ERROR','DRIVE_AUTH_ERROR','DOWNLOAD_ERROR','MISSING_MEDIA'].includes(reason)?reason:'DRIVE_UPLOAD_ERROR';this.saveItem('jobs',j);this.record(j.reason,{jobId:id});return j;
 });}
 retryJob(id,{remoteAbsent,maxAttempts,notBefore}){return this.transaction(()=>{
  if(remoteAbsent!==true||!Number.isInteger(maxAttempts)||maxAttempts<1||!Number.isFinite(notBefore))throw new Error('explicit reconciliation, limit and schedule required');
  const j=this.jobs().find(j=>j.id===id);if(!j||j.status!=='RECONCILE_REQUIRED')throw new Error('reconciliation required');
  if(!this.permitted(j.group,'ARCHIVE',j.snapshot.folderId))throw new Error('WRITE_NOT_APPROVED');
  j.status=j.attempts>=maxAttempts?'FAILED_FINAL':'PENDING';j.notBefore=notBefore;this.saveItem('jobs',j);this.record('RETRY_DECISION',{jobId:id,status:j.status});return j;
 });}
 claimJob(now){return this.transaction(()=>{
  const j=this.jobs().find(j=>['PENDING','RECONCILE_REQUIRED'].includes(j.status)&&(j.notBefore===undefined||(Number.isFinite(now)&&j.notBefore<=now)));if(!j)return null;
  if(!this.permitted(j.group,'ARCHIVE',j.snapshot.folderId))return {reason:'WRITE_NOT_APPROVED'};
  const b=this.batches().find(b=>b.id===j.batchId);if(b.status==='PENDING_REVIEW')return {reason:b.reason};
  if(j.status==='RECONCILE_REQUIRED')return {reason:'RECONCILE_REQUIRED',jobId:j.id};
  j.status='IN_FLIGHT';j.attempts=(j.attempts??0)+1;this.saveItem('jobs',j);this.record('JOB_CLAIMED',{jobId:j.id});return j;
 });}
 confirmJob(id,{folderId,files}){return this.transaction(()=>{
  const j=this.jobs().find(j=>j.id===id);if(!j)throw new Error('unknown job');
  if(!this.permitted(j.group,'ARCHIVE',j.snapshot.folderId))throw new Error('WRITE_NOT_APPROVED');
  if(this.batches().find(b=>b.id===j.batchId).status==='PENDING_REVIEW')throw new Error('batch requires review');
  if(!['IN_FLIGHT','RECONCILE_REQUIRED'].includes(j.status))throw new Error('job not awaiting confirmation');
  if(!folderId||!Array.isArray(files)||files.length!==j.mediaKeys.length||new Set(files.map(f=>f.sourceKey)).size!==files.length||!j.mediaKeys.every(k=>files.some(f=>f.sourceKey===k&&typeof f.fileId==='string'&&f.fileId)))throw new Error('all media must have confirmed remote IDs');
  j.status='COMPLETED';j.remote={folderId,files};this.saveItem('jobs',j);
  const b=this.batches().find(b=>b.id===j.batchId);b.status='COMPLETED';b.remote=j.remote;this.saveBatch(b);this.record('COMPLETED',{batchId:b.id});return j;
 });}
 scheduleNotification(batchId,{dueAt,text}){
  if(!Number.isFinite(dueAt)||typeof text!=='string'||!text)throw new TypeError('explicit dueAt and text required');
  return this.transaction(()=>{
   const b=this.batches().find(b=>b.id===batchId);if(!b)throw new Error('unknown batch');
   const item={id:randomUUID(),batchId,group:b.group,dueAt,text,status:'PENDING'};
   this.db.prepare('INSERT OR IGNORE INTO outbox VALUES(?,?,?)').run(item.id,batchId,encode(item));return this.outbox().find(i=>i.batchId===batchId);
  });
 }
 claimNotification(now){return this.transaction(()=>{
  if(!Number.isFinite(now))throw new TypeError('explicit clock required');
  const i=this.outbox().find(i=>i.status==='PENDING'&&i.dueAt<=now);if(!i)return null;
  if(!this.permitted(i.group,'WA_SEND'))return {reason:'WRITE_NOT_APPROVED'};
  const b=this.batches().find(b=>b.id===i.batchId);if(b.status!=='WAITING_CODE'){i.status='CANCELLED';this.saveItem('outbox',i);return null;}
  i.status='IN_FLIGHT';this.saveItem('outbox',i);return i;
 });}
 confirmNotification(id,remoteId){return this.transaction(()=>{
  const i=this.outbox().find(i=>i.id===id);if(!i||!['IN_FLIGHT','RECONCILE_REQUIRED'].includes(i.status)||!remoteId)throw new Error('confirmation required');
  if(!this.permitted(i.group,'WA_SEND'))throw new Error('WRITE_NOT_APPROVED');
  i.status='SENT';i.remoteId=remoteId;this.saveItem('outbox',i);this.record('NOTIFICATION_CONFIRMED',{id});
 });}
 key(e){return encode([e.group,e.sender,e.id]);}
 isAdmin(sender){return this.admins.has(sender);}
 batches(){return this.db.prepare('SELECT data FROM batches ORDER BY rowid').all().map(r=>JSON.parse(r.data));}
 saveBatch(b){this.db.prepare('UPDATE batches SET data=? WHERE id=?').run(encode(b),b.id);}
 instructions(){return this.db.prepare('SELECT data FROM instructions ORDER BY rowid').all().map(r=>JSON.parse(r.data));}
 resolveReplies(){
  for(const i of this.instructions().filter(i=>i.status==='UNRESOLVED_REPLY')){
   // Same group is mandatory. Cross-sender authority requires the sender to be an explicit
   // admin; the baseline (any sender instructing their own batch) stays unchanged.
   const crossSender=i.sender!==i.quoted.sender;
   if(i.group!==i.quoted.group||(crossSender&&!this.isAdmin(i.sender))){i.status='UNAUTHORIZED_INSTRUCTION';}
   else {
    const target=this.db.prepare('SELECT batch_id FROM messages WHERE source_key=?').get(this.key(i.quoted));
    if(!target?.batch_id)continue;
    const b=this.batches().find(b=>b.id===target.batch_id);
    if(b.locked){i.status='BATCH_LOCKED';}
    else {b.instructions.push({raw:i.text,key:this.key(i),kind:'REPLY'});this.evaluate(b);this.saveBatch(b);i.status='APPLIED';i.batchId=b.id;}
   }
   this.db.prepare('UPDATE instructions SET data=? WHERE source_key=?').run(encode(i),this.key(i));this.record(i.status,{instructionKey:this.key(i)});
  }
 }
 ingest(e){
  if(!this.groups.has(e.group)||e.history||e.viewOnce||!['image','text','album'].includes(e.type))return {ignored:true};
  if(![e.id,e.sender,e.group].every(v=>typeof v==='string'&&v))throw new TypeError('source key required');
  if(e.type==='text'&&e.quoted&&![e.quoted.id,e.quoted.group,e.quoted.sender].every(v=>typeof v==='string'&&v))throw new TypeError('quoted source key required');
  if(e.album?.verified&&(!e.album.id||typeof e.album.id!=='string'))throw new TypeError('album id required');
  if(e.type==='album'){
   if(e.verified!==true)return {ignored:true};
   return this.transaction(()=>{
    const key=this.key(e);if(this.db.prepare('SELECT 1 FROM messages WHERE source_key=?').get(key))return {duplicate:true};
    this.db.prepare('INSERT INTO messages VALUES(?,NULL,?)').run(key,encode(e));
    for(const b of this.batches().filter(b=>b.group===e.group&&b.sender===e.sender&&b.albumId===e.id)){
     if(b.expected!==undefined&&b.expected!==e.expected)b.ambiguous=true;
     b.expected=e.expected;this.evaluate(b);this.saveBatch(b);
    }
    return {stored:true};
   });
  }
  if(e.type==='text'){
   if(!e.quoted)return {ignored:true};
   return this.transaction(()=>{
    const key=this.key(e);
    if(this.db.prepare('SELECT 1 FROM instructions WHERE source_key=?').get(key))return {duplicate:true};
    this.db.prepare('INSERT INTO instructions VALUES(?,?)').run(key,encode({...e,status:'UNRESOLVED_REPLY'}));
    this.resolveReplies();return {stored:true};
   });
  }
  if(![e.id,e.sender,e.group].every(v=>typeof v==='string'&&v))throw new TypeError('source key required');
  return this.transaction(()=>{
   const key=this.key(e);
   if(this.db.prepare('SELECT 1 FROM messages WHERE source_key=?').get(key))return {duplicate:true};
   const verified=e.album?.verified===true;
   const grouping=encode([e.group,e.sender,verified?'album':'single',verified?e.album.id:e.id]);
   const row=this.db.prepare('SELECT data FROM batches WHERE grouping_key=?').get(grouping);
   const b=row?JSON.parse(row.data):{id:randomUUID(),group:e.group,sender:e.sender,albumId:verified?e.album.id:null,method:verified?'ALBUM':'SINGLE_IMAGE',expected:verified?e.album.expected:1,ambiguous:!!e.album&&!verified,media:[],instructions:[],status:'COLLECTING',reason:null};
   if(!row)this.db.prepare('INSERT INTO batches VALUES(?,?,?)').run(b.id,grouping,encode(b));
   if(verified){
    const parent=this.db.prepare('SELECT data FROM messages WHERE source_key=?').get(this.key({group:e.group,sender:e.sender,id:e.album.id}));
    const expected=e.album.expected??(parent?JSON.parse(parent.data).expected:undefined);
    if(b.locked||(b.expected!==undefined&&expected!==undefined&&b.expected!==expected))b.ambiguous=true;
    b.expected??=expected;
   }
   if(e.pushName&&!b.pushName)b.pushName=e.pushName;
   if(e.senderPn&&!b.senderPn)b.senderPn=e.senderPn;
   b.media.push({...e,receivedAt:new Date().toISOString()});
   this.db.prepare('INSERT INTO messages VALUES(?,?,?)').run(key,b.id,encode(e));
   if(e.caption)b.instructions.push({raw:e.caption,key,kind:'CAPTION'});
   this.evaluate(b);this.saveBatch(b);this.resolveReplies();this.record('MESSAGE_STORED',{batchId:b.id});
   return {batchId:b.id};
  });
 }
 revokeMedia({group,targetId,targetSender=null}){
  if(!group||!targetId)return {revoked:false,count:0,sender:null,batches:[]};
  return this.transaction(()=>{
   let count=0,sender=null;
   const affected=[];
   for(const b of this.batches()){
    if(b.group!==group||b.locked||b.status==='COMPLETED')continue;
    let hit=false;
    if(b.albumId&&b.albumId===targetId&&(!targetSender||b.sender===targetSender)){
     for(const m of b.media){if(!m.revoked){m.revoked=true;count++;sender=m.sender;hit=true;}}
    }else{
     for(const m of b.media){
      if(m.id===targetId&&(!targetSender||m.sender===targetSender)&&!m.revoked){
       m.revoked=true;count++;sender=m.sender;hit=true;
      }
     }
    }
    if(hit){
     this.evaluate(b);this.saveBatch(b);affected.push(b);
     if(b.status!=='WAITING_CODE'){
      for(const item of this.outbox().filter(i=>i.batchId===b.id&&i.status==='PENDING')){
       item.status='CANCELLED';this.saveItem('outbox',item);
      }
     }
    }
   }
   if(count)this.record('MEDIA_REVOKED',{group,targetId,batches:affected.map(b=>b.id)});
   return {revoked:count>0,count,sender,batches:affected.map(b=>({id:b.id,status:b.status}))};
  });
 }
 evaluate(b){
  const activeMedia=b.media.filter(m=>!m.revoked);
  if(b.revoked||!activeMedia.length){b.reason='REVOKED';b.status='REVOKED';return;}
  const config=this.configuration();
  const parsed=b.instructions.map(i=>parseInstruction(i.raw,config?.categories??[]));
  const good=parsed.filter(p=>!p.reason);
  let reason=b.ambiguous?'AMBIGUOUS_GROUPING':b.method==='ALBUM'&&(!Number.isInteger(b.expected)||b.expected<1||activeMedia.length!==b.expected)?'INCOMPLETE_ALBUM':!config?'CONFIG_INVALID':!good.length?(parsed[0]?.reason??'NO_CODE'):null;
  if(new Set(good.map(p=>p.category.id)).size>1)reason='CAPTION_CONFLICT';
  if(new Set(good.map(p=>p.description).filter(Boolean)).size>1)reason='DESCRIPTION_CONFLICT';
  b.reason=reason;b.status=reason?(reason==='NO_CODE'||reason==='UNKNOWN_CODE'||reason==='DISABLED_CODE'?'WAITING_CODE':'PENDING_REVIEW'):'READY';
  if(!reason){
   b.snapshot={hash:config.hash,...good[0].category};
   b.description=good.find(p=>p.description)?.description??'';
   if(!b.locked){
    b.accountFolder=resolveAccountFolderName({
     sender:b.sender,
     senderPn:b.senderPn,
     pushName:b.pushName,
     participants:this.participants,
     roster:this.roster(),
    });
   }
  }
 }
 setParticipants(list){this.participants=Array.isArray(list)?list:[];}
 roster(){const r=this.db.prepare('SELECT data FROM roster WHERE id=1').get();return r?JSON.parse(r.data):[];}
 setRoster(rows){
  const list=Array.isArray(rows)?rows:[];
  this.transaction(()=>{
   this.db.prepare('INSERT INTO roster VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(encode(list));
   for(const b of this.batches().filter(b=>!b.locked&&b.status==='READY')){this.evaluate(b);this.saveBatch(b);}
  });
 }
 close(){if(this.db){this.db.close();this.db=null;}}
 record(reason,details={}){this.db.prepare('INSERT INTO audit(data) VALUES (?)').run(encode({at:new Date().toISOString(),reason,...details}));}
 audit(){return this.db.prepare('SELECT data FROM audit ORDER BY id').all().map(r=>JSON.parse(r.data));}
 transaction(fn){this.db.exec('BEGIN IMMEDIATE');try{const value=fn();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 configuration(){const r=this.db.prepare('SELECT hash,data FROM config WHERE current=1').get();return r?{hash:r.hash,categories:JSON.parse(r.data)}:null;}
 configure(rows){
  const ids=new Set(),keywords=new Set();
  const valid=Array.isArray(rows)&&rows.length>0&&rows.every(r=>{
   if(!r||!['id','keyword','name','folderId'].every(k=>typeof r[k]==='string'&&r[k].trim()===r[k]&&r[k].length)||!/^\.[A-Za-z][A-Za-z0-9_]*$/.test(r.keyword)||typeof r.active!=='boolean'||!this.allowedFolders.has(r.folderId)||ids.has(r.id)||keywords.has(r.keyword.toUpperCase()))return false;
   ids.add(r.id);keywords.add(r.keyword.toUpperCase());return true;
  });
  if(!valid){this.record('CONFIG_INVALID');return {accepted:false,reason:'CONFIG_INVALID'};}
  const data=encode(rows),hash=createHash('sha256').update(data).digest('hex');
  return this.transaction(()=>{this.db.exec('UPDATE config SET current=0');this.db.prepare('INSERT INTO config VALUES(?,?,1) ON CONFLICT(hash) DO UPDATE SET current=1').run(hash,data);for(const b of this.batches().filter(b=>!b.locked)){this.evaluate(b);this.saveBatch(b);}this.record('CONFIG_ACCEPTED',{hash});return {accepted:true,hash};});
 }
}
