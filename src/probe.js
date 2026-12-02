import { createHmac } from 'node:crypto';

export function accountMatches(id) {
  return typeof id === 'string' && /^6281234567890(?::\d+)?@s\.whatsapp\.net$/.test(id);
}
export function chooseGroup(groups, expectedSubject = 'SIPALING NGODING') {
  const matches=Object.values(groups).filter(g=>g.subject===expectedSubject && typeof g.id==='string' && g.id.endsWith('@g.us'));
  if(matches.length!==1) throw new Error(matches.length?'GROUP_AMBIGUOUS':'GROUP_NOT_FOUND');
  return matches[0].id;
}
export function reconnectAllowed(code, attempts) {
  return attempts < 3 && [408,428,515].includes(code);
}

// Strict projection: no raw payload, caption, quoted body, name, JID or media secrets.
export function normalizeNotify(event, {groupId, secret, ready}) {
  if (!ready || !groupId || !secret || event?.type !== 'notify') return [];
  const hash = (domain, value) => typeof value === 'string' && value ? createHmac('sha256',secret).update(`${domain}:${value}`).digest('hex') : null;
  const sender = value => hash('sender',value?.replace(/:\d+@/,'@'));
  const key = value => value ? {id:hash('message',value.id),group:hash('group',value.remoteJid),sender:sender(value.participant),fromMe:typeof value.fromMe === 'boolean' ? value.fromMe : null} : null;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const album = a => a ? {expectedImageCount:count(a.expectedImageCount),expectedVideoCount:count(a.expectedVideoCount)} : null;
  return (event.messages ?? []).flatMap(m => {
    if (m.key?.remoteJid !== groupId || !m.key.id || !m.message) return [];
    let body=m.message;
    // Only ephemeral wrapper is supported; unknown wrappers fail closed.
    for(let i=0;i<5 && body?.ephemeralMessage;i++) body=body.ephemeralMessage.message;
    if (!body || body.viewOnceMessage || body.viewOnceMessageV2 || body.viewOnceMessageV2Extension) return [];
    const image=body.imageMessage, a=body.albumMessage, text=body.extendedTextMessage;
    if (image?.viewOnce || body.videoMessage?.viewOnce) return [];
    const kind=image?'image':a?'album':(text || typeof body.conversation === 'string')?'text':null;
    if(!kind) return [];
    const context=(image ?? a ?? text)?.contextInfo;
    const association=body.messageContextInfo?.messageAssociation;
    const raw=image?.caption ?? text?.text ?? body.conversation;
    const code=typeof raw==='string' ? raw.trim().match(/^\.(HK|VHTS|SHPB|SHP|HPB)(?=\s|$)/i)?.[0].toUpperCase() ?? null : null;
    return [{schema:1,kind,id:hash('message',m.key.id),group:hash('group',groupId),sender:sender(m.key.participant),fromMe:!!m.key.fromMe,
      sourceAt:Number.isFinite(Number(m.messageTimestamp))?Number(m.messageTimestamp):null,
      code,hasCaption:!!image?.caption,hasText:typeof raw==='string' && !!raw,
      album:album(a),albumVerified:false,
      association:association?{type:count(association.associationType),index:count(association.messageIndex),parent:key(association.parentMessageKey)}:null,
      quoted:context?.stanzaId?{...key({id:context.stanzaId,remoteJid:context.remoteJid ?? groupId,participant:context.participant}),album:album(context.quotedMessage?.albumMessage),kind:context.quotedMessage?.imageMessage?'image':context.quotedMessage?.albumMessage?'album':null}:null}];
  });
}
