// Offline projection only. No transport, credentials, grant or worker dependencies.
const fields={root:'schema kind id group sender fromMe sourceAt code hasCaption hasText album albumVerified association quoted receivedAt',album:'expectedImageCount expectedVideoCount',association:'type index parent',key:'id group sender fromMe',quoted:'id group sender fromMe album kind'};
function validate(e){
 if(e.schema===2){
  if(!['rawCaption','rawText'].every(k=>typeof e[k]==='string'))throw new TypeError('invalid raw projection');
  if(e.pushName!==undefined&&typeof e.pushName!=='string')throw new TypeError('invalid raw projection');
  if(e.senderPn!==undefined&&e.senderPn!==null&&typeof e.senderPn!=='string')throw new TypeError('invalid raw projection');
  const {rawCaption,rawText,pushName,senderPn,...base}=e;
  validate({...base,schema:1,code:null});return;
 }
 const shape=(o,f)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>fields[f].split(' ').includes(k));
 const key=e=>['id','group','sender'].every(k=>typeof e[k]==='string'&&e[k]);
 const count=n=>n===null||(Number.isSafeInteger(n)&&n>=0);
 const album=a=>a===null||(shape(a,'album')&&count(a.expectedImageCount)&&count(a.expectedVideoCount));
 const ref=r=>shape(r,'key')&&['id','group','sender'].every(k=>r[k]===null||typeof r[k]==='string')&&(r.fromMe===null||typeof r.fromMe==='boolean');
 if(!shape(e,'root')||e.schema!==1||!key(e)||!['image','album','text'].includes(e.kind)||typeof e.fromMe!=='boolean'||!(e.sourceAt===null||Number.isFinite(e.sourceAt))||!['hasCaption','hasText'].every(k=>typeof e[k]==='boolean')||e.albumVerified!==false||!(e.code===null||/^\.[A-Za-z][A-Za-z0-9_]*$/.test(e.code))||!album(e.album)||!(e.association===null||(shape(e.association,'association')&&count(e.association.type)&&count(e.association.index)&&(e.association.parent===null||ref(e.association.parent))))||!(e.quoted===null||(shape(e.quoted,'quoted')&&ref(Object.fromEntries(Object.entries(e.quoted).filter(([k])=>!['album','kind'].includes(k))))&&album(e.quoted.album)&&[null,'image','album'].includes(e.quoted.kind))))throw new TypeError('invalid metadata projection');
}
const canonical=o=>JSON.stringify(o,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);
const identityCanonical=e=>{const {pushName:_p,senderPn:_pn,...rest}=e;return canonical(rest);};
export class MetadataAdapter {
 constructor(core){
  this.core=core;
  core.db.exec('CREATE TABLE IF NOT EXISTS metadata_stage(source_key TEXT PRIMARY KEY,data TEXT NOT NULL,conflict INTEGER NOT NULL DEFAULT 0)');
  if(!core.db.prepare('PRAGMA table_info(metadata_stage)').all().some(c=>c.name==='revoked'))core.db.exec('ALTER TABLE metadata_stage ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0');
 }
 stage(e){
  validate(e);
  if(!this.core.groups.has(e.group))throw new TypeError('invalid metadata projection group');
  const key=this.core.key(e),data=canonical(e);
  const row=this.core.db.prepare('SELECT data FROM metadata_stage WHERE source_key=?').get(key);
  if(row){
   const sameIdentity=identityCanonical(JSON.parse(row.data))===identityCanonical(e);
   if(!sameIdentity)this.core.db.prepare('UPDATE metadata_stage SET conflict=1 WHERE source_key=?').run(key);
   return {duplicate:sameIdentity};
  }
  this.core.db.prepare('INSERT INTO metadata_stage(source_key,data) VALUES(?,?)').run(key,data);return {stored:true};
 }
 revoke({group,targetId,targetSender=null}){
  if(!group||!targetId)return {revoked:false,count:0};
  const rows=this.core.db.prepare('SELECT source_key,data FROM metadata_stage WHERE revoked=0').all();
  let count=0;
  for(const r of rows){
   const e=JSON.parse(r.data);
   if(e.group===group&&e.id===targetId&&(!targetSender||e.sender===targetSender)){
    this.core.db.prepare('UPDATE metadata_stage SET revoked=1 WHERE source_key=?').run(r.source_key);
    count++;
   }
  }
  return {revoked:count>0,count};
 }
 project(){
  const rows=this.core.db.prepare('SELECT * FROM metadata_stage WHERE revoked=0 ORDER BY rowid').all();
  const events=rows.map(r=>({...JSON.parse(r.data),conflict:!!r.conflict}));
  const pending=[];
  for(const e of events.filter(e=>e.kind==='image'&&!e.association))if(!e.conflict)this.core.ingest({...e,type:'image',caption:e.rawCaption??e.code??''});
  for(const p of events.filter(e=>e.kind==='album')){
   const children=events.filter(e=>e.kind==='image'&&e.group===p.group&&e.sender===p.sender&&e.association?.parent?.id===p.id);
   const n=p.album?.expectedImageCount;
   const uniqueParent=events.filter(e=>e.id===p.id).length===1;
   const valid=uniqueParent&&!p.conflict&&Number.isSafeInteger(n)&&n>0&&p.album.expectedVideoCount===0&&children.length===n&&children.every(e=>!e.conflict&&e.association.type===1&&e.association.parent.group===p.group&&(e.association.parent.sender===null||e.association.parent.sender===p.sender));
   if(!valid){
    pending.push({kind:'album',reason:'UNVERIFIED_OR_INCOMPLETE'});
    for(const b of this.core.batches().filter(b=>b.group===p.group&&b.sender===p.sender&&b.albumId===p.id)){b.ambiguous=true;this.core.evaluate(b);this.core.saveBatch(b);}
    continue;
   }
   this.core.ingest({...p,type:'album',verified:true,expected:n});
   for(const e of children)this.core.ingest({...e,type:'image',caption:e.rawCaption??e.code??'',album:{id:p.id,verified:true,expected:n}});
  }
  for(const e of events.filter(e=>e.kind==='image'&&e.association)){
   if(!this.core.batches().some(b=>b.media.some(m=>this.core.key(m)===this.core.key(e))))pending.push({kind:'image',reason:'ASSOCIATION_PENDING'});
  }
  for(const e of events.filter(e=>e.conflict)){
   for(const b of this.core.batches().filter(b=>b.media.some(m=>this.core.key(m)===this.core.key(e))||b.instructions.some(i=>i.key===this.core.key(e)))){b.ambiguous=true;this.core.evaluate(b);this.core.saveBatch(b);}
  }
  for(const e of events.filter(e=>e.kind==='text'&&e.quoted&&(e.rawText||e.code))){
   const q=e.quoted;
   const target=events.find(t=>t.id===q.id&&t.group===e.group&&t.sender===e.sender);
   if(e.conflict||(q.group!==null&&q.group!==e.group)||q.sender!==e.sender||!target||target.conflict){pending.push({kind:'reply',reason:'TARGET_UNVERIFIED'});continue;}
   // Core indexes media, not album parents. Resolve an observed parent to its own member.
   const batch=this.core.batches().find(b=>b.group===e.group&&b.sender===e.sender&&(target.kind==='album'?b.albumId===target.id:b.media.some(m=>m.id===target.id)));
   if(!batch){pending.push({kind:'reply',reason:'TARGET_PENDING'});continue;}
   this.core.ingest({...e,type:'text',text:e.rawText??e.code,quoted:{id:target.kind==='album'?batch.media[0].id:target.id,group:e.group,sender:e.sender}});
  }
  return {staged:rows.length,pending};
 }
}
