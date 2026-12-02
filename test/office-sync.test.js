import test from 'node:test';
import assert from 'node:assert/strict';
import {startOfficeSync} from '../src/office-sync.js';

test('startOfficeSync refreshes categories periodically, skips overlaps, and keeps cache on errors', async () => {
  const events = [];
  let calls = 0;
  let releaseSlow;
  let mode = 'slow';
  const fetchSnapshot = () => {
    calls++;
    if (mode === 'slow') {
      return new Promise(resolve => { releaseSlow = resolve; });
    }
    if (mode === 'throw') {
      return Promise.reject(new Error('OFFICE_GET_FAILED'));
    }
    return Promise.resolve({accepted: true, hash: 'h' + calls});
  };

  const timers = [];
  const syncer = startOfficeSync({
    intervalMs: 300000,
    runSync: fetchSnapshot,
    onUpdate: ev => events.push(ev),
    setInterval: (fn, ms) => { timers.push({fn, ms}); return timers.length; },
    clearInterval: () => {},
  });

  syncer.start();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 300000);

  // Overlapping tick while first sync is still in flight must be skipped safely.
  const first = syncer.sync();
  const overlapped = await syncer.sync();
  assert.equal(overlapped.skipped, 'SYNC_IN_PROGRESS');
  assert.equal(calls, 1);
  releaseSlow({accepted: true, hash: 'h1'});
  assert.deepEqual(await first, {ok: true, accepted: true, hash: 'h1'});

  // Transient error must not throw or crash periodic timer.
  mode = 'throw';
  const failed = await timers[0].fn();
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'OFFICE_GET_FAILED');

  // Subsequent recovery succeeds and triggers onUpdate.
  mode = 'ok';
  const recovered = await timers[0].fn();
  assert.equal(recovered.ok, true);
  assert.equal(events.filter(e => e.ok).length, 2);

  syncer.stop();
  const afterStop = await syncer.sync();
  assert.equal(afterStop.skipped, 'STOPPED');
});
