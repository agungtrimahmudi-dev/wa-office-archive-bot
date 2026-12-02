import { accountMatches, chooseGroup, normalizeNotify, reconnectAllowed } from './probe.js';

// Safe classification: class name, stage and (when present) syscall code only.
// Never message, stack, cause chain or any payload that may carry auth data.
export function diagnostic(error, stage) {
  const name = error?.constructor?.name;
  const errorClass = typeof name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(name) ? name : 'Unknown';
  const code = error?.code;
  return {errorClass, stage, ...(typeof code === 'string' && /^[A-Z][A-Z_]{2,15}$/.test(code) ? {code} : {})};
}

export async function runProbe({makeSocket, auth, saveCreds, secret, writeStatus, writeConfig, append, saveQR, removeQR, signal, onNotify=null, onReady=null, onGateClosed=null, previousGroupId=null, groupSubject='SIPALING NGODING', wait=ms=>new Promise(r=>setTimeout(r,ms))}) {
  let sock, ready=false, groupId=null, stopping=false, attempts=0, received=0, stage=null;
  let queue=Promise.resolve(), credentials=Promise.resolve();
  let resolveDone;
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const status=(state,diag)=>writeStatus({schema:1,state,accountVerified:ready,groupSelected:!!groupId,received,reconnectAttempts:attempts,updatedAt:new Date().toISOString(),...(diag?{diagnostic:diag}:{})});
  const detach=s=>{
    s.ev.removeAllListeners('connection.update');s.ev.removeAllListeners('messages.upsert');s.ev.removeAllListeners('creds.update');
  };
  async function close(s) {
    if(!s || !s.ws) return true;
    const transport=s.ws, raw=transport.socket;
    // isClosed means "no socket object"; Baileys nulls it inside end() while the
    // raw transport is only closing. Only the raw CLOSED state proves closure.
    if(raw ? raw.readyState===3 : transport.isClosed) return true;
    return new Promise(resolve=>{
      let settled=false;
      function done(value) {if(settled) return;settled=true;clearTimeout(timer);transport.removeListener('close',closed);raw?.removeListener('close',closed);resolve(value);}
      function closed() {done(true);}
      const timer=setTimeout(()=>done(false),5000);
      // end() removes wrapper 'close' listeners, so listen on the raw socket too.
      transport.once('close',closed);raw?.once('close',closed);
      try {s.end(new Error('probe stop'));} catch {done(false);}
    });
  }
  async function stop(state,code,diag) {
    if(stopping) return;
    stopping=true;ready=false;onGateClosed?.();
    if(sock) detach(sock);
    try {await close(sock);await credentials;removeQR();status(state,diag);} catch {code=1;}
    signal?.removeEventListener('abort',abort);
    resolveDone(code);
  }
  function abort() {queue=queue.then(()=>stop('STOPPED',0)).catch(()=>stop('LOCAL_ERROR',1,diagnostic(null,'ABORT')));}
  function start() {
    stage=null;
    sock=makeSocket({auth,printQRInTerminal:false,markOnlineOnConnect:false,emitOwnEvents:false,fireInitQueries:false,syncFullHistory:false,shouldSyncHistoryMessage:()=>false,maxMsgRetryCount:5,
      shouldIgnoreJid:jid=>!ready || jid!==groupId,getMessage:async()=>undefined});
    const current=sock;
    sock.ev.on('creds.update',()=>{
      credentials=credentials.then(saveCreds).catch(()=>{void stop('AUTH_WRITE_ERROR',1,diagnostic(null,'AUTH_WRITE'));});
    });
    sock.ev.on('messages.upsert',event=>{
      if(stopping || current!==sock) return;
      try {
        for(const row of normalizeNotify(event,{groupId,secret,ready})) {append({...row,receivedAt:new Date().toISOString()});received++;}
        if(ready && onNotify){queue=queue.then(async()=>{if(ready&&!stopping&&current===sock)await onNotify(event);}).catch(e=>stop('LOCAL_RECEIVE_ERROR',1,diagnostic(e,'ON_NOTIFY')));}
        if(ready) status('OBSERVING');
      } catch {void stop('LOCAL_WRITE_ERROR',1,{errorClass:'NormalizeOrAppendFailed',stage:'APPEND'});}
    });
    sock.ev.on('connection.update',update=>{
      if(update.connection==='close' && current===sock) {ready=false;onGateClosed?.();}
      queue=queue.then(async()=>{
        if(stopping || current!==sock) return;
        // stage is safe here: the queue serializes handler bodies.
        stage='QR_SAVE';if(update.qr) {await saveQR(update.qr);stage='STATUS_WRITE';status('QR_READY');}
        if(update.connection==='open') {
          stage='ACCOUNT_CHECK';if(!accountMatches(current.user?.id)) return stop('WRONG_ACCOUNT',1);
          removeQR();
          let chosen, participants = [];
          stage='GROUP_QUERY';
          try {const allGroups = await current.groupFetchAllParticipating(); chosen=chooseGroup(allGroups, groupSubject); participants = allGroups?.[chosen]?.participants ?? [];}
          catch(e) {return stop(['GROUP_AMBIGUOUS','GROUP_NOT_FOUND'].includes(e.message)?e.message:'GROUP_QUERY_ERROR',1,e.message==='GROUP_QUERY_ERROR'?diagnostic(e,'GROUP_QUERY'):undefined);}
          stage='GROUP_GUARD';if(previousGroupId && chosen!==previousGroupId) return stop('GROUP_CHANGED',1);
          if(stopping || current!==sock || current.ws.isClosed || current.ws.isClosing) return;
          stage='CONFIG_WRITE';writeConfig({schema:1,groupId:chosen,subject:groupSubject});
          stage='STATUS_WRITE';groupId=chosen;ready=true;await onReady?.({groupId,socket:current,participants});status('OBSERVING');
        }
        if(update.connection==='close') {
          ready=false;groupId=null;removeQR();
          const code=update.lastDisconnect?.error?.output?.statusCode;
          stage='RECONNECT_DECISION';
          if(!reconnectAllowed(code,attempts)) return stop(code===401?'LOGGED_OUT':'DISCONNECTED_STOPPED',1);
          detach(current);
          stage='SOCKET_CLOSE';if(!await close(current)) return stop('SOCKET_CLOSE_TIMEOUT',1);
          stage='CREDENTIALS_FLUSH';await credentials;
          attempts++;stage='RECONNECT_WAIT';status('RECONNECTING');await wait(1000*attempts);
          if(!stopping && !signal?.aborted) start();else await stop('STOPPED',0);
        }
      }).catch(e=>stop('LOCAL_ERROR',1,diagnostic(e,stage??'CONNECTION_UPDATE')));
    });
    status('CONNECTING');
  }
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted) await stop('STOPPED',0);else {
    try {start();} catch(e) {await stop('START_ERROR',1,diagnostic(e,'MAKE_SOCKET'));}
  }
  return done;
}
