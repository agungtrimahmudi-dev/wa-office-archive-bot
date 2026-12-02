import {mkdir,realpath,lstat,open,link,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {resolve,join,dirname} from 'node:path';
import {unwrapMessage} from './raw-metadata.js';
function detect(b){
 if(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
 if(b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(b.length>=16&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'&&['VP8 ','VP8L','VP8X'].includes(b.toString('ascii',12,16)))return 'image/webp';
 throw Error('UNSUPPORTED_IMAGE');
}
async function fingerprint(path,maxBytes){
 const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxBytes)throw Error('IDENTITY_CONFLICT');
 const handle=await open(path,'r');const hash=createHash('sha256');let size=0;
 try{for await(const chunk of handle.createReadStream({autoClose:false})){size+=chunk.length;if(size>maxBytes)throw Error('IDENTITY_CONFLICT');hash.update(chunk);}}finally{await handle.close();}
 return {sha256:hash.digest('hex'),size};
}
// One explicit operation. No DB/protobuf persistence, scheduler or network imports.
export async function ingestImage({root,identity,maxBytes,declaredMime,source}){
 if(typeof root!=='string'||!root||!Number.isSafeInteger(maxBytes)||maxBytes<1||!['group','sender','id'].every(k=>typeof identity?.[k]==='string'&&identity[k]))throw Error('EXPLICIT_STORAGE_IDENTITY_LIMIT_REQUIRED');
 if(!source?.[Symbol.asyncIterator])throw Error('STREAM_REQUIRED');
 await mkdir(root,{recursive:true,mode:0o700});const base=await realpath(root);
 const id=createHash('sha256').update(JSON.stringify([identity.group,identity.sender,identity.id])).digest('hex');
 // Identity is independent of declared MIME; changed types cannot create a second file.
 const path=join(base,`${id}.image`),temporary=join(base,`.${id}.${randomUUID()}.part`);
 if(dirname(resolve(path))!==base)throw Error('PATH_ESCAPE');
 let handle;
 try{
  handle=await open(temporary,'wx',0o600);const hash=createHash('sha256');let size=0,head=Buffer.alloc(0);
  for await(const chunk of source){
   if(!(chunk instanceof Uint8Array))throw Error('BYTE_STREAM_REQUIRED');
   const bytes=Buffer.from(chunk.buffer,chunk.byteOffset,chunk.byteLength);size+=bytes.length;
   if(size>maxBytes)throw Error('SIZE_LIMIT');
   if(head.length<16)head=Buffer.concat([head,bytes.subarray(0,16-head.length)]);
   hash.update(bytes);let offset=0;while(offset<bytes.length){const {bytesWritten}=await handle.write(bytes,offset,bytes.length-offset);if(!bytesWritten)throw Error('WRITE_FAILED');offset+=bytesWritten;}
  }
  const mime=detect(head);if(mime!==declaredMime)throw Error('MIME_MISMATCH');
  const sha256=hash.digest('hex');await handle.sync();await handle.close();handle=null;
  let duplicate=false;
  // Hard link publishes a fully written file atomically without replacing an identity.
  try{await link(temporary,path);}catch(error){
   if(error.code!=='EEXIST')throw error;
   const prior=await fingerprint(path,maxBytes);if(prior.sha256!==sha256||prior.size!==size)throw Error('IDENTITY_CONFLICT');duplicate=true;
  }
  return {path,size,sha256,mime,extension:{'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[mime],duplicate};
 }finally{
  if(handle)await handle.close();await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});
  source.destroy?.();
 }
}
// Installed Baileys 6.7.24 Utils/messages.d.ts: (WAMessage,'stream',options,ctx?).
// Pass imported downloadMediaMessage; nothing runs until this returned function is called.
export function baileysImageDownloader(downloadMediaMessage,options,context){
 if(typeof downloadMediaMessage!=='function'||!options||!Number.isFinite(options.timeoutMs)||options.timeoutMs<=0)throw Error('EXPLICIT_DOWNLOAD_TIMEOUT_REQUIRED');
 return async raw=>{
  if(!unwrapMessage(raw?.message)?.imageMessage)throw Error('IMAGE_REQUIRED');
  return downloadMediaMessage(raw,'stream',options,context);
 };
}
