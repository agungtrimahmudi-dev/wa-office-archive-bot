import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { acquireLock } from '../src/probe-lock.js';
import { runProbe, diagnostic } from '../src/probe-runtime.js';
import { writeAtomicSync, writeJSONSync } from '../src/atomic-json.js';
import { resolveGroupSubject, resolveSecretDir, resolveWorkspacePath } from '../src/runtime-env.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const data=path.join(root,'data','probe');
let workspace={};
try { workspace=JSON.parse(fs.readFileSync(resolveWorkspacePath(root),'utf8')); } catch {}
const groupSubject=resolveGroupSubject(workspace);
const authDir=path.join(resolveSecretDir(process.env,workspace),'whatsapp-session');
if(process.argv.includes('--help')) {
  process.stdout.write(`Usage: npm run probe:wa -- --start\nPair using private QR PNG, then exact unique ${groupSubject} discovery on the same socket.\nNo socket is created without --start. Stop with Ctrl+C.\n`);
  process.exit(0);
}
if(process.argv.slice(2).length!==1 || process.argv[2]!=='--start') {
  process.stderr.write('Explicit --start required. Use --help for instructions.\n');process.exit(2);
}
// libsignal has direct console calls independent of the Baileys logger. Silence
// them before importing dependencies; only our sanitized fixed messages use stdout.
for(const name of ['log','info','debug','warn','error','trace','dir']) console[name]=()=>{};
let release;
process.on('exit',()=>{try {release?.();} catch {}});
const qrFile=path.join(authDir,'pairing-qr.png');
function writeJSON(file,value) {
  // Retries Windows rename contention; the temp file lives beside the target.
  writeJSONSync(fs,file,value);
}
try {
  fs.mkdirSync(data,{recursive:true,mode:0o700});
  // Lock beside the one dedicated auth directory, not per working directory.
  fs.mkdirSync(path.dirname(authDir),{recursive:true,mode:0o700});
  release=acquireLock(authDir+'.probe.lock');
  fs.mkdirSync(authDir,{recursive:true,mode:0o700});
  const secretFile=path.join(authDir,'probe-hmac.key');
  if(!fs.existsSync(secretFile)) fs.writeFileSync(secretFile,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
  const secret=fs.readFileSync(secretFile,'utf8');
  if(!/^[a-f0-9]{64}$/.test(secret)) throw new Error('INVALID_SECRET');
  const configFile=path.join(data,'config.json');
  let previousGroupId=null;
  if(fs.existsSync(configFile)) {
    const config=JSON.parse(fs.readFileSync(configFile,'utf8'));
    if(config.schema!==1 || config.subject!==groupSubject || !/^[\d-]+@g\.us$/.test(config.groupId)) throw new Error('INVALID_CONFIG');
    previousGroupId=config.groupId;
  }
  // Importing this module does not create a socket. Only runProbe calls makeWASocket.
  const [baileys,{default:pino},{default:QRCode},{resolveBaileysVersion}]=await Promise.all([
    import('@whiskeysockets/baileys'),import('pino'),import('qrcode'),import('../src/wa-version.js')]);
  const {default:makeWASocket,useMultiFileAuthState}=baileys;
  const {state,saveCreds}=await useMultiFileAuthState(authDir);
  const waVersion=await resolveBaileysVersion(baileys);
  const controller=new AbortController();
  process.once('SIGINT',()=>controller.abort());process.once('SIGTERM',()=>controller.abort());
  const statusFile=path.join(data,'status.json');
  const removeQR=()=>fs.rmSync(qrFile,{force:true});
  const code=await runProbe({
    makeSocket:config=>makeWASocket({...config,...(waVersion?{version:waVersion}:{}),logger:pino({level:'silent'})}),
    auth:state,saveCreds,secret,previousGroupId,groupSubject,signal:controller.signal,
    writeConfig:config=>writeJSON(configFile,config),
    writeStatus:status=>writeJSON(statusFile,{...status,qrPngPath:status.state==='QR_READY'?qrFile:null,qrPrivate:true}),
    append:row=>fs.appendFileSync(path.join(data,'metadata.ndjson'),JSON.stringify(row)+'\n',{mode:0o600}),
    saveQR:async qr=>{
      const png=await QRCode.toBuffer(qr,{type:'png',width:640});
      // Baileys rotates the QR at ~60s; overwriting the PNG while a viewer or
      // scanner holds it throws EPERM/EBUSY on Windows. Retry instead of dying.
      writeAtomicSync(fs,qrFile+'.tmp',qrFile,png);
    },removeQR
  });
  process.stdout.write('Probe stopped. Read private data/probe/status.json for sanitized status.\n');
  // Exit before another process can acquire the auth lock if WS close timed out.
  process.exit(code);
} catch(e) {
  // Never print arbitrary dependency exception messages/stacks/auth payloads.
  const known=['LOCK_GUARD_BUSY','LOCK_INVALID','LOCK_OWNER_ACTIVE_OR_UNKNOWN','INVALID_CONFIG','INVALID_SECRET'];
  const state=known.includes(e?.message)?e.message:'LOCAL_START_ERROR';
  // Safe class/code only: dependency messages and stacks may carry paths or auth payloads.
  const diag=state==='LOCAL_START_ERROR'?diagnostic(e,'START'):undefined;
  if(release) {
    try {fs.rmSync(qrFile,{force:true});writeJSON(path.join(data,'status.json'),{schema:1,state,updatedAt:new Date().toISOString(),qrPngPath:null,...(diag?{diagnostic:diag}:{})});} catch {}
  }
  process.stderr.write(`Probe stopped: ${state}.\n`);process.exit(1);
}
