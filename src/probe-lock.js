import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

// Guard serializes stale-owner check/removal/create. An abandoned guard fails closed.
export function acquireLock(file, alive = pid => process.kill(pid,0)) {
  const guard=file+'.guard';
  try { fs.mkdirSync(guard); } catch { throw new Error('LOCK_GUARD_BUSY'); }
  const token=randomUUID();
  try {
    if(fs.existsSync(file)) {
      let old;
      try { old=JSON.parse(fs.readFileSync(file,'utf8')); } catch {throw new Error('LOCK_INVALID');}
      if(!Number.isSafeInteger(old.pid) || old.pid<=0 || typeof old.token!=='string') throw new Error('LOCK_INVALID');
      let dead=false;
      try { alive(old.pid); } catch(e) {if(e.code==='ESRCH') dead=true;}
      if(!dead) throw new Error('LOCK_OWNER_ACTIVE_OR_UNKNOWN');
      fs.unlinkSync(file);
    }
    fs.writeFileSync(file,JSON.stringify({pid:process.pid,token}),{flag:'wx',mode:0o600});
  } finally {fs.rmdirSync(guard);}
  return () => {
    try {fs.mkdirSync(guard);} catch {return;}
    try {
      if(JSON.parse(fs.readFileSync(file,'utf8')).token===token) fs.unlinkSync(file);
    } catch { /* Never remove an unknown owner's lock. */ }
    finally {fs.rmdirSync(guard);}
  };
}
