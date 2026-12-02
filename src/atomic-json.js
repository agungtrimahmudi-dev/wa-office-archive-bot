// Atomic JSON write with bounded retry for Windows rename contention
// (EPERM/EBUSY/EACCES when antivirus or an indexer holds the target open).
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST']);
const ATTEMPTS = 5;

function pause() {
  // Synchronous backoff; Atomics.wait is the only portable sync sleep in Node.
  try {Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);} catch {}
}

export function writeAtomicSync(fs, tempFile, file, contents, options={mode:0o600}) {
  fs.writeFileSync(tempFile, contents, options);
  let last;
  for (let attempt=1; attempt<=ATTEMPTS; attempt++) {
    try {fs.renameSync(tempFile, file); return;}
    catch (error) {
      last = error;
      if (!RETRYABLE.has(error?.code) || attempt===ATTEMPTS) break;
      pause();
    }
  }
  try {fs.rmSync(tempFile, {force:true});} catch {}
  throw last;
}

export function writeJSONSync(fs, file, value, options={mode:0o600}) {
  writeAtomicSync(fs, `${file}.tmp`, file, `${JSON.stringify(value, null, 2)}\n`, options);
}
