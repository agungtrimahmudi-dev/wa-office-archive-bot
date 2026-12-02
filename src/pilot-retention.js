// Retention for the local staging copy of already-archived albums.
// The local file is the last resort copy until Drive is verified, so nothing is ever
// deleted: eligible files are moved into a quarantine directory with a durable manifest
// and can be restored byte for byte. Planning is pure; only executeRetention touches disk.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MANIFEST = 'manifest.ndjson';

function sha256File(file, maxBytes = 32 * 1024 * 1024) {
 const hash = crypto.createHash('sha256');
 const fd = fs.openSync(file, 'r');
 try {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let total = 0;
  for (;;) {
   const read = fs.readSync(fd, buffer, 0, buffer.length, null);
   if (!read) break;
   total += read;
   if (total > maxBytes) return {ok: false, reason: 'LOCAL_TOO_LARGE'};
   hash.update(buffer.subarray(0, read));
  }
  return {ok: true, sha256: hash.digest('hex'), size: total};
 } finally {
  fs.closeSync(fd);
 }
}

/**
 * Decide which staged files may leave the active directory. Pure: no writes, no deletes.
 * An album is only eligible when its Drive copy is COMPLETE with a matching file count,
 * its local bytes still match the receipt hash, and it is past the age floor.
 */
export function planRetention(pilot, {now, keepAlbums = 1, minAgeMs = 0, root} = {}) {
 if (!Number.isFinite(now)) throw new TypeError('explicit clock required');
 if (!Number.isInteger(keepAlbums) || keepAlbums < 0) throw new TypeError('explicit keepAlbums required');
 if (!Number.isFinite(minAgeMs) || minAgeMs < 0) throw new TypeError('explicit minAgeMs required');
 // A receipt stores the absolute path it was created with. Without an explicit root the
 // planner could be pointed at a copied database and happily move someone else's files.
 if (typeof root !== 'string' || !root) throw new TypeError('explicit pilot root required');
 const imagesRoot = path.resolve(root, 'images');

 const queue = typeof pilot.queue === 'function' ? pilot.queue() : [];
 const receipts = pilot.receipts();
 const candidates = [];
 const protectedEntries = [];
 const keep = [];

 // Newest complete albums are the most likely to still be inspected by an operator.
 const completed = queue.filter(e => e.stage === 'COMPLETE' && e.drive?.state === 'COMPLETE')
  .slice()
  .sort((a, b) => String(b.drive?.completedAt ?? b.batchId).localeCompare(String(a.drive?.completedAt ?? a.batchId)));
 const protectedBatch = new Set(completed.slice(0, keepAlbums).map(e => e.batchId));
 for (const entry of completed.slice(0, keepAlbums)) keep.push({batchId: entry.batchId, reason: 'KEEP_NEWEST'});

 for (const entry of queue) {
  const own = receipts.filter(r => r.batchId === entry.batchId);
  if (!own.length) continue;

  const reason = (() => {
   if (entry.stage !== 'COMPLETE') return 'REMOTE_NOT_VERIFIED';
   const drive = entry.drive;
   if (drive?.state !== 'COMPLETE') return 'REMOTE_NOT_VERIFIED';
   if (!drive.folder?.id || drive.count !== own.length) return 'REMOTE_COUNT_MISMATCH';
   if (typeof drive.completedAt !== 'string') return 'REMOTE_COMPLETION_TIME_UNKNOWN';
   if (protectedBatch.has(entry.batchId)) return 'KEEP_NEWEST';
   const completedAt = Date.parse(drive.completedAt);
   if (!Number.isFinite(completedAt)) return 'REMOTE_COMPLETION_TIME_UNKNOWN';
   if (now - completedAt < minAgeMs) return 'TOO_YOUNG';
   return null;
  })();

  for (const receipt of own) {
   if (reason) { protectedEntries.push({batchId: entry.batchId, sourceKey: receipt.sourceKey, reason}); continue; }
   const file = receipt.path;
   let stat;
   // lstatSync inspects the link itself rather than following it, so a dangling symlink still
   // reports LOCAL_NOT_REGULAR instead of looking missing under existsSync.
   try { stat = file ? fs.lstatSync(file) : null; } catch { stat = null; }
   if (!stat) { protectedEntries.push({batchId: entry.batchId, sourceKey: receipt.sourceKey, reason: 'LOCAL_MISSING'}); continue; }
   // Only files that really live under this pilot's staging directory are eligible.
   if (path.dirname(path.resolve(file)) !== imagesRoot) { protectedEntries.push({batchId: entry.batchId, sourceKey: receipt.sourceKey, reason: 'OUTSIDE_STAGING_ROOT'}); continue; }
   if (!stat.isFile() || stat.isSymbolicLink()) { protectedEntries.push({batchId: entry.batchId, sourceKey: receipt.sourceKey, reason: 'LOCAL_NOT_REGULAR'}); continue; }
   const actual = sha256File(file);
   if (!actual.ok || actual.sha256 !== receipt.sha256 || actual.size !== receipt.size) {
    protectedEntries.push({batchId: entry.batchId, sourceKey: receipt.sourceKey, reason: 'LOCAL_INTEGRITY_FAILED'});
    continue;
   }
   candidates.push({batchId: entry.batchId, sourceKey: receipt.sourceKey, path: file, size: receipt.size, sha256: receipt.sha256, completedAt: entry.drive.completedAt});
  }
 }
 return {candidates, protected: protectedEntries, keep, now, keepAlbums, minAgeMs};
}

function ensureDir(dir) {
 if (!fs.existsSync(dir)) fs.mkdirSync(dir, {recursive: true, mode: 0o700});
 return fs.realpathSync(dir);
}

function appendManifest(quarantine, record) {
 const line = JSON.stringify(record) + '\n';
 const fd = fs.openSync(path.join(quarantine, MANIFEST), 'a');
 try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function readManifest(quarantine) {
 const file = path.join(quarantine, MANIFEST);
 if (!fs.existsSync(file)) return [];
 return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
  try { return JSON.parse(line); } catch { return null; }
 }).filter(Boolean);
}

/**
 * Move planned candidates into quarantine. Never deletes, never overwrites. The manifest
 * entry is fsynced before the rename so a crash leaves a recoverable record rather than an
 * unexplained missing file.
 */
export function executeRetention(pilot, plan, {quarantine} = {}) {
 if (typeof quarantine !== 'string' || !quarantine) throw new TypeError('explicit quarantine directory required');
 if (!plan || !Array.isArray(plan.candidates)) throw new TypeError('planRetention result required');
 const dir = ensureDir(quarantine);
 const moved = [];
 const failed = [];

 for (const candidate of plan.candidates) {
  const name = path.basename(candidate.path);
  const destination = path.join(dir, name);
  if (path.dirname(path.resolve(destination)) !== dir) { failed.push({...candidate, reason: 'PATH_ESCAPE'}); continue; }
  if (fs.existsSync(destination)) { failed.push({...candidate, reason: 'QUARANTINE_EXISTS'}); continue; }
  if (!fs.existsSync(candidate.path)) { failed.push({...candidate, reason: 'LOCAL_MISSING'}); continue; }

  const record = {
   at: new Date().toISOString(),
   batchId: candidate.batchId,
   sourceKey: candidate.sourceKey,
   from: candidate.path,
   to: destination,
   size: candidate.size,
   sha256: candidate.sha256,
  };
  try {
   appendManifest(dir, {...record, state: 'INTENT'});
   fs.renameSync(candidate.path, destination);
  } catch (error) {
   failed.push({...candidate, reason: error?.code === 'EXDEV' ? 'CROSS_DEVICE' : 'MOVE_FAILED'});
   continue;
  }
  const after = sha256File(destination);
  if (!after.ok || after.sha256 !== candidate.sha256) {
   // Bytes changed under us: put it back rather than keep a corrupt quarantine entry.
   try { fs.renameSync(destination, candidate.path); } catch {}
   failed.push({...candidate, reason: 'LOCAL_INTEGRITY_FAILED'});
   continue;
  }
  appendManifest(dir, {...record, state: 'MOVED'});
  moved.push({...candidate, quarantine: destination});
 }
 return {moved: moved.length, failed, entries: moved};
}

/**
 * Restore quarantined files that are still recorded as MOVED. Never overwrites a file that
 * reappeared at the original path; those are reported and left alone.
 */
export async function restoreQuarantine(pilot, {quarantine} = {}) {
 if (typeof quarantine !== 'string' || !quarantine) throw new TypeError('explicit quarantine directory required');
 const dir = path.resolve(quarantine);
 const manifest = readManifest(dir);
 const last = new Map();
 for (const record of manifest) last.set(record.sourceKey + '|' + record.to, record);
 const restored = [];
 const skipped = [];

 for (const record of last.values()) {
  if (record.state !== 'MOVED') {
   // Already restored or still only an intent: report it instead of silently doing nothing.
   skipped.push({sourceKey: record.sourceKey, reason: record.state === 'RESTORED' ? 'ALREADY_RESTORED' : 'NOT_MOVED'});
   continue;
  }
  if (!fs.existsSync(record.to)) { skipped.push({sourceKey: record.sourceKey, reason: 'QUARANTINE_MISSING'}); continue; }
  if (fs.existsSync(record.from)) { skipped.push({sourceKey: record.sourceKey, reason: 'DESTINATION_OCCUPIED'}); continue; }
  const actual = sha256File(record.to);
  if (!actual.ok || actual.sha256 !== record.sha256 || actual.size !== record.size) {
   skipped.push({sourceKey: record.sourceKey, reason: 'LOCAL_INTEGRITY_FAILED'});
   continue;
  }
  fs.mkdirSync(path.dirname(record.from), {recursive: true});
  try { fs.linkSync(record.to, record.from); } catch (error) {
   skipped.push({sourceKey: record.sourceKey, reason: error?.code === 'EEXIST' ? 'DESTINATION_OCCUPIED' : 'RESTORE_FAILED'});
   continue;
  }
  appendManifest(dir, {...record, state: 'RESTORED', restoredAt: new Date().toISOString()});
  // The quarantine copy is retained on purpose: restoring is not a delete either.
  restored.push({sourceKey: record.sourceKey, path: record.from});
 }
 return {restored: restored.length, skipped, entries: restored};
}

export function quarantineStatus({quarantine} = {}) {
 if (typeof quarantine !== 'string' || !quarantine) throw new TypeError('explicit quarantine directory required');
 const dir = path.resolve(quarantine);
 const manifest = readManifest(dir);
 const counts = {};
 let bytes = 0;
 for (const record of manifest) counts[record.state] = (counts[record.state] ?? 0) + 1;
 if (fs.existsSync(dir)) for (const entry of fs.readdirSync(dir)) {
  if (entry === MANIFEST) continue;
  try { const stat = fs.lstatSync(path.join(dir, entry)); if (stat.isFile()) bytes += stat.size; } catch {}
 }
 return {manifest: manifest.length, states: counts, bytes, directory: dir};
}
