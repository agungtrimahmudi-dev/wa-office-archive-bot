// Whitelisted projection: never persist a protobuf, URL, thumbnail or media key.
const VIEW_ONCE_WRAPPERS=['viewOnceMessage','viewOnceMessageV2','viewOnceMessageV2Extension'];
const KNOWN_TYPES=['imageMessage','albumMessage','extendedTextMessage','conversation'];

export function unwrapMessage(message){
 let cur=message;
 for(let i=0;i<5&&cur?.ephemeralMessage;i++)cur=cur.ephemeralMessage.message;
 return cur??null;
}

function firstMessageKey(body){
 if(!body||typeof body!=='object')return 'null';
 const keys=Object.keys(body).filter(k=>k!=='messageContextInfo'&&/^[A-Za-z0-9_]{1,40}$/.test(k));
 return KNOWN_TYPES.find(t=>keys.includes(t))??VIEW_ONCE_WRAPPERS.find(t=>keys.includes(t))??keys[0]??'unknown';
}

export function normalizeRaw(raw,{upsertType='notify'}={}){
 const k=raw?.key,m=raw?.message;
 if(upsertType!=='notify'||!k||!m||![k.id,k.remoteJid,k.participant].every(v=>typeof v==='string'&&v)||k.fromMe!==false)return null;
 const body=unwrapMessage(m);
 if(!body||VIEW_ONCE_WRAPPERS.some(w=>body[w]))return null;
 const image=body.imageMessage,album=body.albumMessage,text=body.extendedTextMessage;
 if(image?.viewOnce)return null;
 if(!image&&!album&&!text&&!body.conversation)return null;
 const kind=image?'image':album?'album':'text',ctx=(image??text)?.contextInfo;
 const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
 const counts=a=>a?{expectedImageCount:count(a.expectedImageCount),expectedVideoCount:count(a.expectedVideoCount)}:null;
 const assoc=(body.messageContextInfo??m.messageContextInfo)?.messageAssociation,p=assoc?.parentMessageKey;
 const qm=unwrapMessage(ctx?.quotedMessage);
 const pushName=typeof raw.pushName==='string'?raw.pushName.trim().slice(0,120):'';
 const senderPn=typeof k.participantPn==='string'&&k.participantPn?k.participantPn:(typeof k.senderPn==='string'&&k.senderPn?k.senderPn:null);
 return {schema:2,kind,id:k.id,group:k.remoteJid,sender:k.participant,fromMe:false,sourceAt:Number.isFinite(Number(raw.messageTimestamp))?Number(raw.messageTimestamp):null,code:null,hasCaption:typeof image?.caption==='string',hasText:kind==='text',album:counts(album),albumVerified:false,
 rawCaption:image?.caption??'',rawText:text?.text??body.conversation??'',pushName,senderPn,
 association:assoc?{type:count(assoc.associationType),index:count(assoc.messageIndex),parent:p?{id:p.id??null,group:p.remoteJid??null,sender:p.participant??null,fromMe:p.fromMe??null}:null}:null,
 quoted:ctx?.stanzaId?{id:ctx.stanzaId,group:ctx.remoteJid??null,sender:ctx.participant??null,fromMe:null,kind:qm?.imageMessage?'image':qm?.albumMessage?'album':null,album:counts(qm?.albumMessage)}:null};
}

export function normalizeRevoke(raw,{upsertType='notify'}={}){
 const k=raw?.key,m=raw?.message;
 if(upsertType!=='notify'||!k||!m||![k.id,k.remoteJid,k.participant].every(v=>typeof v==='string'&&v)||k.fromMe!==false)return null;
 const body=unwrapMessage(m),pm=body?.protocolMessage;
 if(!pm||(pm.type!==0&&pm.type!=='REVOKE')||typeof pm.key?.id!=='string'||!pm.key.id||pm.key.fromMe===true)return null;
 const targetGroup=typeof pm.key.remoteJid==='string'&&pm.key.remoteJid?pm.key.remoteJid:k.remoteJid;
 if(targetGroup!==k.remoteJid)return null;
 return {schema:2,kind:'revoke',id:k.id,group:k.remoteJid,sender:k.participant,sourceAt:Number.isFinite(Number(raw.messageTimestamp))?Number(raw.messageTimestamp):null,targetId:pm.key.id,targetSender:typeof pm.key.participant==='string'&&pm.key.participant?pm.key.participant:null};
}

/**
 * Return a sanitized non-content skip reason when LocalPilot.receive would ignore an upsert item.
 */
export function diagnoseRawSkip(raw,{groupId=null,startedAt=0,upsertType='notify'}={}){
 if(upsertType!=='notify')return {reason:'NON_NOTIFY',msgType:String(upsertType??'unknown')};
 const k=raw?.key,m=raw?.message,body=unwrapMessage(m);
 if(!k)return {reason:'MISSING_KEY',msgType:'unknown'};
 if(k.fromMe!==false)return {reason:'FROM_ME',msgType:firstMessageKey(body??m)};
 if(groupId&&k.remoteJid!==groupId)return {reason:'WRONG_GROUP',msgType:firstMessageKey(body??m)};
 if(![k.id,k.remoteJid,k.participant].every(v=>typeof v==='string'&&v))return {reason:'MISSING_KEY_FIELDS',msgType:firstMessageKey(body??m)};
 if(!m)return {reason:'EMPTY_MESSAGE',msgType:Number.isSafeInteger(raw?.messageStubType)?`stub:${raw.messageStubType}`:'null'};
 if(!body||VIEW_ONCE_WRAPPERS.some(w=>body[w])||body.imageMessage?.viewOnce){
  return {reason:'VIEW_ONCE',msgType:firstMessageKey(body??m)};
 }
 const rev=normalizeRevoke(raw,{upsertType});
 if(rev){
  if(rev.sourceAt===null)return {reason:'MISSING_TIMESTAMP',msgType:firstMessageKey(body)};
  if(Number.isFinite(startedAt)&&rev.sourceAt<startedAt)return {reason:'STALE_TIMESTAMP',msgType:firstMessageKey(body)};
  return null;
 }
 const e=normalizeRaw(raw,{upsertType});
 if(!e)return {reason:'UNSUPPORTED_TYPE',msgType:firstMessageKey(body)};
 if(e.sourceAt===null)return {reason:'MISSING_TIMESTAMP',msgType:firstMessageKey(body)};
 if(Number.isFinite(startedAt)&&e.sourceAt<startedAt)return {reason:'STALE_TIMESTAMP',msgType:firstMessageKey(body)};
 if(e.kind==='text'&&!e.quoted)return {reason:'PLAIN_TEXT_NO_QUOTE',msgType:firstMessageKey(body)};
 return null;
}
