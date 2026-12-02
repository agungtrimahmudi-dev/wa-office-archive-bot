// No network or socket imports; the credential-bearing boundary is injected.
// One drive call per album: the worker is handed exactly the receipts of that batch.
import {albumScope} from './pilot-scope.js';

export const TRANSIENT_DRIVE_ERRORS = new Set(['DRIVE_TRANSIENT_HTTP']);
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function finishDrive(pilot,invoke,{batchId}={}){
 const entry=batchId?pilot.queue().find(e=>e.batchId===batchId):pilot.nextPending();
 if(!entry)return;
 // A parked album must be explicitly resumed, never silently retried from a plain call.
 if(!['LOCAL_VERIFIED','DRIVE_PENDING','DRIVE_REVIEW_REQUIRED'].includes(entry.stage))return;
 const b=pilot.core.batches().find(b=>b.id===entry.batchId),receipts=pilot.receipts(entry.batchId);
 const reason=b?albumScope({batch:b,allowedFolders:pilot.core.allowedFolders}):'UNKNOWN_CATEGORY_FOLDER';
 if(reason)throw Error('DRIVE_SCOPE');
 if(receipts.length!==b.expected)throw Error('DRIVE_SCOPE');
 const keys=b.media.map(m=>pilot.core.key(m));
 if(new Set(keys).size!==keys.length||receipts.some(r=>!keys.includes(r.sourceKey))||new Set(receipts.map(r=>r.sourceKey)).size!==keys.length)throw Error('DRIVE_RECEIPTS');
 entry.stage='DRIVE_PENDING';pilot.save();
 const result=await invoke({batchId:String(b.id),receipts});
 if(result?.state!=='COMPLETE'||result.count!==b.expected||result.files?.length!==b.expected||!result.folder?.id)throw Error('DRIVE_NOT_VERIFIED');
 entry.drive=result;entry.stage='COMPLETE';
 // Retention age is measured from the moment Drive was verified, not from file mtime.
 entry.drive.completedAt=new Date().toISOString();
 // Mark the Core batch too: leaving it READY would tell every later reader that this album
 // is still waiting to be archived, and a re-evaluation could recategorise it.
 b.status='COMPLETED';
 b.remote={folderId:result.folder.id,files:result.files};
 pilot.core.saveBatch(b);
 pilot.core.record('PILOT_ARCHIVED',{batchId:b.id,folderId:result.folder.id,count:result.count});
 pilot.save();return result;
}

/**
 * Retry Drive upload/reconciliation only on transient transport/HTTP errors.
 * Non-transient failures (conflicts, uncertain POST, auth, quota) stop immediately
 * so the album is parked in DRIVE_REVIEW_REQUIRED for explicit `--reconcile`.
 */
export async function archiveWithRetry(pilot,invoke,{batchId,maxAttempts=3,baseDelayMs=2000,sleep=defaultSleep,jitter=()=>0}={}){
 if(!Number.isInteger(maxAttempts)||maxAttempts<1)throw new TypeError('maxAttempts must be >= 1');
 const entry=batchId?pilot.queue().find(e=>e.batchId===batchId):pilot.nextPending();
 if(!entry)return;
 if(!['LOCAL_VERIFIED','DRIVE_PENDING'].includes(entry.stage))return;
 for(let attempt=1;attempt<=maxAttempts;attempt++){
  entry.driveAttempts=attempt;
  pilot.save();
  try{
   return await finishDrive(pilot,invoke,{batchId:entry.batchId});
  }catch(error){
   const code=error?.message||'DRIVE_FAILED';
   if(!TRANSIENT_DRIVE_ERRORS.has(code)||attempt>=maxAttempts||pilot.enabled===false)throw error;
   pilot.core.record('DRIVE_RETRY_SCHEDULED',{batchId:entry.batchId,attempt,error:code});
   const delay=Math.max(0,baseDelayMs*(2**(attempt-1))+jitter(attempt));
   if(delay>0)await sleep(delay);
   if(pilot.enabled===false)throw error;
  }
 }
}
