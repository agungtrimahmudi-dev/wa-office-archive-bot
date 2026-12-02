import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBaileysVersion, resolveWaWebVersion } from '../src/wa-version.js';

test('resolveWaWebVersion prefers live WA Web version when isLatest is true', async () => {
  const version = await resolveWaWebVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 1056616254], isLatest: true }),
    fetchBaileys: async () => ({ version: [2, 3000, 1043857760], isLatest: true }),
  });
  assert.deepEqual(version, [2, 3000, 1056616254]);
});

test('resolveWaWebVersion falls back to fetchBaileys when fetchWaWeb fails or isLatest is false', async () => {
  const fromFail = await resolveWaWebVersion({
    fetchWaWeb: async () => { throw new Error('network'); },
    fetchBaileys: async () => ({ version: [2, 3000, 1056610000], isLatest: true }),
  });
  assert.deepEqual(fromFail, [2, 3000, 1056610000]);

  const fromStale = await resolveWaWebVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 1043857760], isLatest: false }),
    fetchBaileys: async () => ({ version: [2, 3000, 1056610001], isLatest: true }),
  });
  assert.deepEqual(fromStale, [2, 3000, 1056610001]);
});

test('resolveWaWebVersion returns fallback when all fetchers fail or return malformed tuples', async () => {
  const version = await resolveWaWebVersion({
    fetchWaWeb: async () => ({ version: [2, 3000], isLatest: true }),
    fetchBaileys: async () => { throw new Error('offline'); },
    fallback: undefined,
  });
  assert.equal(version, undefined);
});

test('resolveBaileysVersion passes timeout and prefers fetchLatestWaWebVersion over stale fetchLatestBaileysVersion', async () => {
  let seenTimeout;
  const version = await resolveBaileysVersion({
    fetchLatestWaWebVersion: async opts => {
      seenTimeout = opts?.timeout;
      return { version: [2, 3000, 1056616254], isLatest: true };
    },
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1043857760], isLatest: true }),
  }, { timeoutMs: 5000 });
  assert.equal(seenTimeout, 5000);
  assert.deepEqual(version, [2, 3000, 1056616254]);
});
