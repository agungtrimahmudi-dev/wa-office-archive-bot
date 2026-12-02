/**
 * Resolve the latest WhatsApp Web protocol version for Baileys sockets,
 * falling back cleanly to Baileys' bundled default if live lookups fail.
 */
export async function resolveWaWebVersion({
  fetchWaWeb = null,
  fetchBaileys = null,
  fallback = undefined,
} = {}) {
  for (const fetcher of [fetchWaWeb, fetchBaileys]) {
    if (typeof fetcher !== 'function') continue;
    try {
      const res = await fetcher();
      if (
        res?.isLatest === true &&
        Array.isArray(res.version) &&
        res.version.length === 3 &&
        res.version.every(n => Number.isInteger(n) && n >= 0)
      ) {
        return res.version;
      }
    } catch {}
  }
  return fallback;
}

/**
 * Resolve a live WhatsApp Web version from a Baileys module namespace with bounded timeouts.
 */
export async function resolveBaileysVersion(baileys, { timeoutMs = 10000 } = {}) {
  return resolveWaWebVersion({
    fetchWaWeb: typeof baileys?.fetchLatestWaWebVersion === 'function'
      ? () => baileys.fetchLatestWaWebVersion({ timeout: timeoutMs })
      : null,
    fetchBaileys: typeof baileys?.fetchLatestBaileysVersion === 'function'
      ? () => baileys.fetchLatestBaileysVersion({ timeout: timeoutMs })
      : null,
  });
}
