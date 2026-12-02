// Persist each intent before touching the socket. Unknown results are never retried.
// Success is tracked per album so a second album cannot inherit the first album's ack.
function categoryRegex(keyword){
 return new RegExp('^\\s*'+String(keyword).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![A-Za-z0-9_])','i');
}
/**
 * Read automatic confirmation settings from workspace config.
 * Default-deny: requires enabled === true plus approved_by and approval_reference.
 */
export function successAckConfig(workspace){
 const s=workspace?.success_ack;
 if(!s||typeof s!=='object'||Array.isArray(s))return {enabled:false,reason:'NOT_CONFIGURED'};
 if(s.enabled!==true)return {enabled:false,reason:'DISABLED'};
 const actor=typeof s.approved_by==='string'?s.approved_by.trim():'';
 const reference=typeof s.approval_reference==='string'?s.approval_reference.trim():'';
 if(!actor||!reference)return {enabled:false,reason:'APPROVAL_REQUIRED'};
 return {enabled:true,grant:{actor,reference}};
}
/**
 * Pick the target media in a batch to quote for reaction + reply.
 * Prefers the captioned photo; falls back to the earliest media when the code arrived via reply.
 */
export function resolveAckTarget(core,batch){
 const keyword=batch?.snapshot?.keyword;
 if(!batch||!keyword||!Array.isArray(batch.media)||!batch.media.length)return null;
 const re=categoryRegex(keyword);
 const captionInstr=batch.instructions?.find(i=>i.kind==='CAPTION'&&re.test(i.raw));
 if(captionInstr){
  const media=batch.media.find(m=>core.key(m)===captionInstr.key);
  if(media)return {media,hasCaptionCode:true};
 }
 const replyInstr=batch.instructions?.find(i=>i.kind==='REPLY'&&re.test(i.raw));
 if(replyInstr){
  const media=[...batch.media].sort((a,b)=>(a.sourceAt??0)-(b.sourceAt??0)||String(a.id).localeCompare(String(b.id)))[0];
  if(media)return {media,hasCaptionCode:false};
 }
 return null;
}
function entryOf(pilot){
 const q=typeof pilot.queue==='function'?pilot.queue():null;
 if(!Array.isArray(q))return null;
 return q.find(e=>e.batchId===pilot.state.batchId)??[...q].reverse().find(e=>e.drive)??null;
}
export async function acknowledge(pilot,socket,target){
 const entry=entryOf(pilot),store=entry??pilot.state;
 const stage=entry?entry.stage:pilot.state.state,drive=entry?entry.drive:pilot.state.drive;
 const core=pilot.core;
 // The album is identified from the queue when it exists, and from the stored batchId on
 // the legacy single-album path. Without a batch there is no category to verify against.
 const batchId=entry?.batchId??pilot.state.batchId;
 const batch=core&&batchId?core.batches().find(b=>b.id===batchId):null;
 const keyword=batch?.snapshot?.keyword;
 if(stage!=='COMPLETE'||drive?.state!=='COMPLETE')throw Error('REMOTE_NOT_VERIFIED');
 // The acknowledged count is the album's own count. Pinning it to two rejected every
 // album with any other number of photos even though Drive had archived it correctly.
 if(!Number.isInteger(drive.count)||drive.count<1)throw Error('REMOTE_NOT_VERIFIED');
 if(Number.isInteger(batch?.expected)&&drive.count!==batch.expected)throw Error('REMOTE_NOT_VERIFIED');
 // The quoted photo must carry this album's own category, unless the batch's code arrived
 // via an explicit reply to a captionless album/photo.
 const hasReplyCode=!!batch?.instructions?.some(i=>i.kind==='REPLY'&&categoryRegex(keyword).test(i.raw));
 const captionMatches=!!target?.caption?.match(categoryRegex(keyword));
 if(!keyword||(!captionMatches&&(target?.caption||!hasReplyCode)))throw Error('INVALID_SUCCESS_TARGET');
 if(!target?.group||!target.sender||!target.id)throw Error('INVALID_SUCCESS_TARGET');
 // The quoted photo must belong to this album. Without this check a second album with an
 // empty success store would happily acknowledge the first album's photo.
 if(batch){
  const key=core.key({group:target.group,sender:target.sender,id:target.id});
  if(!batch.media.some(m=>core.key(m)===key))throw Error('SUCCESS_TARGET_NOT_IN_BATCH');
 }
 const key={remoteJid:target.group,participant:target.sender,id:target.id,fromMe:target.fromMe===true};
 const quoted={key,message:{imageMessage:target.caption?{caption:target.caption}:{}}};
 store.success??={target:key};
 if(JSON.stringify(store.success.target)!==JSON.stringify(key))throw Error('SUCCESS_TARGET_CHANGED');
 // The reply names the album's own category. Saying "SHP" for a VHTS album would be a
 // false statement in the group, which is worse than saying less.
 const label=String(keyword).replace(/^\./,'').toUpperCase();
 for(const [kind,content,options] of [['reaction',{react:{text:'✅',key}},undefined],['reply',{text:`Berhasil diarsipkan: ${drive.count} foto · ${label}.`},{quoted,linkPreview:undefined}]]){
  const prior=store.success[kind];if(prior?.status==='SENT')continue;
  if(prior){prior.status='REVIEW';pilot.save();throw Error('SUCCESS_REVIEW_REQUIRED');}
  store.success[kind]={status:'INTENT',at:new Date().toISOString()};pilot.save();
  try{
   const result=await socket.sendMessage(target.group,content,options);
   if(!result?.key?.id)throw Error('NO_SEND_ID');
   store.success[kind]={status:'SENT',id:result.key.id,at:new Date().toISOString()};pilot.save();
  }catch{store.success[kind].status='REVIEW';pilot.save();throw Error('SUCCESS_REVIEW_REQUIRED');}
 }
 return store.success;
}
