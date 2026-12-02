// Process supervisor logic for local_pilot.mjs --start.
// Pure exit classification and bounded restart loop with safe sanitized alerts.
// Never spawns sockets, reads credentials, or touches Google/WA directly.

export const FATAL_STDERR_CODES = new Set([
 'PRIVATE_ACL_FAILED',
 'OFFICE_GET_FAILED',
 'CONFIG_REFRESH_FAILED',
 'PAIRING_REQUIRED',
 'INVALID_GROUP_CONFIG',
 'LOCK_GUARD_BUSY',
 'LOCK_INVALID',
 'LOCK_OWNER_ACTIVE_OR_UNKNOWN',
 'NO_SUCH_ALBUM',
 'ALBUM_NOT_READY',
 'NO_COMPLETE_PILOT',
 'ALBUM_NOT_COMPLETE',
 'SOURCE_DATE_CONFLICT',
 'DRIVE_AUTH_ERROR',
 'DRIVE_QUOTA_OR_PERMISSION',
]);

export const FATAL_STATUS_STATES = new Set([
 'WRONG_ACCOUNT',
 'LOGGED_OUT',
 'GROUP_AMBIGUOUS',
 'GROUP_NOT_FOUND',
 'GROUP_CHANGED',
 'AUTH_WRITE_ERROR',
 'RECEIVE_REVIEW_REQUIRED',
]);

const CODE_TOKEN = /^[A-Z][A-Z0-9_]{2,63}$/;

function safeCode(raw) {
 const first = String(raw ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
 return CODE_TOKEN.test(first) ? first : '';
}

/**
 * Decide whether the supervisor should stop cleanly, stop with an alert, or restart.
 * Only fixed uppercase code tokens are surfaced so arbitrary dependency text cannot leak.
 */
export function classifyExit({exitCode, stderr = '', status = null, stoppedByUser = false}) {
 if (stoppedByUser || exitCode === 0) {
  return {action: 'stop', severity: 'info', reason: 'CLEAN_STOP'};
 }
 if (exitCode === 2) {
  return {action: 'stop', severity: 'error', reason: 'INVALID_USAGE'};
 }
 const stderrCode = safeCode(stderr);
 if (FATAL_STDERR_CODES.has(stderrCode)) {
  return {action: 'stop', severity: 'fatal', reason: stderrCode};
 }
 const stateCode = safeCode(status?.state);
 if (FATAL_STATUS_STATES.has(stateCode)) {
  return {action: 'stop', severity: 'fatal', reason: stateCode};
 }
 return {
  action: 'restart',
  severity: 'warn',
  reason: stateCode || stderrCode || 'PROCESS_EXITED',
 };
}

/** Determine whether a periodic retention sweep is due without touching the clock implicitly. */
export function shouldRunRetention({lastRunAt, now, intervalMs}) {
 if (!Number.isFinite(intervalMs) || intervalMs <= 0) return false;
 if (lastRunAt === null || lastRunAt === undefined) return true;
 return now - lastRunAt >= intervalMs;
}

/**
 * Supervise receiver executions until a clean stop, fatal error, or restart cap.
 * Runs retention sweeps when due via the injected callback without letting retention
 * failures crash the receiver loop.
 */
export async function runSupervisor({
 spawnReceiver,
 runRetention = null,
 readStatus = () => null,
 writeAlert = () => {},
 onEvent = () => {},
 stopRequested = () => false,
 sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
 now = () => Date.now(),
 maxQuickRestarts = 5,
 healthyRunMs = 60000,
 baseDelayMs = 2000,
 maxDelayMs = 60000,
 retentionIntervalMs = 6 * 3600000,
 keepAlbums = 3,
 minAgeDays = 14,
}) {
 if (typeof spawnReceiver !== 'function') throw new TypeError('spawnReceiver required');
 if (!Number.isInteger(maxQuickRestarts) || maxQuickRestarts < 1) throw new TypeError('maxQuickRestarts must be >= 1');

 let quickRestarts = 0;
 let totalRestarts = 0;
 let lastRetentionAt = null;

 while (!stopRequested()) {
  if (runRetention && shouldRunRetention({lastRunAt: lastRetentionAt, now: now(), intervalMs: retentionIntervalMs})) {
   lastRetentionAt = now();
   try {
    await runRetention({keepAlbums, minAgeDays});
    onEvent({type: 'retention_done', at: new Date(now()).toISOString(), keepAlbums, minAgeDays});
   } catch {
    onEvent({type: 'retention_error', at: new Date(now()).toISOString()});
   }
  }
  if (stopRequested()) break;

  const startedAt = now();
  const result = await spawnReceiver();
  const elapsed = Math.max(0, now() - startedAt);
  const status = readStatus();
  const decision = classifyExit({
   exitCode: result?.exitCode ?? 1,
   stderr: result?.stderr ?? '',
   status,
   stoppedByUser: stopRequested(),
  });

  if (decision.action === 'stop') {
   if (decision.severity !== 'info') {
    const alert = {
     schema: 1,
     at: new Date(now()).toISOString(),
     severity: decision.severity,
     reason: decision.reason,
     exitCode: result?.exitCode ?? 1,
     restarts: totalRestarts,
     actionRequired: true,
    };
    writeAlert(alert);
    onEvent({type: 'alert', ...alert});
    return {state: 'ALERT_STOPPED', reason: decision.reason, restarts: totalRestarts};
   }
   return {state: 'STOPPED', reason: decision.reason, restarts: totalRestarts};
  }

  quickRestarts = elapsed >= healthyRunMs ? 0 : quickRestarts + 1;
  if (quickRestarts >= maxQuickRestarts) {
   const alert = {
    schema: 1,
    at: new Date(now()).toISOString(),
    severity: 'fatal',
    reason: 'RESTART_LIMIT_EXCEEDED',
    lastReason: decision.reason,
    exitCode: result?.exitCode ?? 1,
    restarts: totalRestarts,
    actionRequired: true,
   };
   writeAlert(alert);
   onEvent({type: 'alert', ...alert});
   return {state: 'ALERT_STOPPED', reason: 'RESTART_LIMIT_EXCEEDED', restarts: totalRestarts};
  }

  totalRestarts++;
  const delayMs = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.max(0, quickRestarts - 1)));
  onEvent({type: 'restart', at: new Date(now()).toISOString(), reason: decision.reason, delayMs, restarts: totalRestarts});
  if (delayMs > 0) await sleep(delayMs);
 }

 return {state: 'STOPPED', reason: 'CLEAN_STOP', restarts: totalRestarts};
}
