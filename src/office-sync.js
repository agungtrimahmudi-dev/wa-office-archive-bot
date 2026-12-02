/**
 * Non-overlapping periodic Sheets/Drive configuration sync for live --start mode.
 * Errors never crash the receiver: the cached Core configuration remains active.
 */
export function startOfficeSync({
  intervalMs = 300000,
  runSync,
  onUpdate = () => {},
  setInterval: set = setInterval,
  clearInterval: clear = clearInterval,
}) {
  let running = false;
  let stopped = false;
  let timer = null;

  const sync = async () => {
    if (running) return {skipped: 'SYNC_IN_PROGRESS'};
    if (stopped) return {skipped: 'STOPPED'};
    running = true;
    try {
      const result = await runSync();
      const payload = {ok: true, ...result};
      onUpdate(payload);
      return payload;
    } catch (error) {
      const payload = {ok: false, reason: error?.message || 'CONFIG_REFRESH_FAILED'};
      onUpdate(payload);
      return payload;
    } finally {
      running = false;
    }
  };

  return {
    sync,
    start() {
      if (timer || stopped || intervalMs <= 0) return;
      timer = set(sync, intervalMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer !== null) {
        clear(timer);
        timer = null;
      }
    },
  };
}
