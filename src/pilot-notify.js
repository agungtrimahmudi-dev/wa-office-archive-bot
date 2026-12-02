// The reminder for a submission that never carried a code.
//
// PRD 3.6: a photo with no code, an inactive code or an unknown code is held, not discarded,
// and the officer is told once per batch that a reply with a code is expected. The waiting
// time and the wording were explicitly left open by the PRD, so both are inputs here rather
// than constants: `waitMs` and `textFor` come from the caller's configuration, and `enabled`
// is the switch that keeps the feature quiet until someone turns it on.
//
// The reminder quotes the photo it is asking about, because a code only counts when it is a
// reply to that photo (PRD 3.4). A reminder that is not itself a reply would invite an answer
// in the open, where the code is deliberately ignored.
//
// Nothing here knows about WhatsApp. The socket is injected, and the send itself is gated by
// Core's WA_SEND permission, so a deployment without an explicit grant queues the reminder and
// sends nothing.

/**
 * Read the notification block from the workspace config.
 *
 * Every incomplete shape resolves to "off" with a reason, so a half-filled block can never
 * start messaging an office group. Enabling is not approval: the PRD requires a decision with
 * a name and a reference behind it, and those are what produce the grant.
 */
export function notificationConfig(workspace) {
  const n = workspace?.notifications;
  if (!n || typeof n !== 'object' || Array.isArray(n)) return {enabled: false, reason: 'NOT_CONFIGURED'};
  if (n.enabled !== true) return {enabled: false, reason: 'DISABLED'};

  const actor = typeof n.approved_by === 'string' ? n.approved_by.trim() : '';
  const reference = typeof n.approval_reference === 'string' ? n.approval_reference.trim() : '';
  if (!actor || !reference) return {enabled: false, reason: 'APPROVAL_REQUIRED'};

  const text = typeof n.text === 'string' ? n.text.trim() : '';
  if (!text) return {enabled: false, reason: 'INVALID_TEXT'};

  // A fractional or zero wait would either fire instantly or be meaningless. Whole minutes,
  // at least one, keeps the number in config readable and checkable.
  const minutes = n.wait_minutes;
  if (!Number.isSafeInteger(minutes) || minutes < 1) return {enabled: false, reason: 'INVALID_WAIT'};

  return {enabled: true, waitMs: minutes * 60000, text, grant: {actor, reference}};
}

/**
 * Register the approval that lets a reminder leave. Scoped to WA_SEND in one group, so it
 * cannot be read as permission to write to Drive.
 */
export function applyGrant(core, {group, actor, reference}) {
  if (!group || !actor || !reference) throw new TypeError('explicit approval scope required');
  if (core.permitted(group, 'WA_SEND')) return {already: true};
  core.approve({actor, reference, groups: [group], folders: [], operations: ['WA_SEND']});
  return {approved: true};
}

/**
 * Queue one reminder per batch that is waiting for a code.
 *
 * `now` is milliseconds. A batch becomes due `waitMs` after its earliest photo was sent, so a
 * restart does not push the reminder back by another full wait. Every waiting batch is
 * considered, including one left behind by an earlier run: the intake path ignores messages
 * older than the process start, so that batch exists only in the database, and it is exactly
 * the one nobody has been told about. Core's outbox is unique per batch, so a batch is reminded
 * once and never again, no matter how many sweeps follow.
 */
export function planNotifications(pilot, {now, waitMs, textFor, enabled = true} = {}) {
  if (enabled !== true) return {scheduled: [], skipped: 'DISABLED'};
  if (!Number.isFinite(now)) throw new TypeError('explicit clock required');
  if (!Number.isSafeInteger(waitMs) || waitMs < 0) throw new TypeError('explicit wait required');
  if (typeof textFor !== 'function') throw new TypeError('explicit wording required');

  const core = pilot.core;
  const scheduled = [];
  for (const batch of core.batches()) {
    // Only batches belonging to the active pilot group; old waiting batches from a previous
    // test/office group lack a WA_SEND grant here and would otherwise block outbox delivery.
    if (pilot.groupId && batch.group !== pilot.groupId) continue;
    // Only a batch that is actually waiting for a code. A READY batch has its code, and a
    // PENDING_REVIEW batch is a different problem (conflicting codes), so chasing either for a
    // code would be wrong.
    if (batch.status !== 'WAITING_CODE') continue;
    // Measured from the earliest active photo, not from the newest: the reminder is about the
    // submission, and the earliest photo is the one that has been waiting longest.
    const times = batch.media.filter(m => !m.revoked).map(m => m.sourceAt).filter(t => Number.isFinite(t));
    if (!times.length) continue;
    const sentAtMs = Math.min(...times) * 1000;
    const dueAt = sentAtMs + waitMs;
    if (dueAt > now) continue;

    const before = core.outbox().length;
    core.scheduleNotification(batch.id, {dueAt, text: textFor(batch)});
    // Core returns the existing entry for a batch it has already queued, so a repeat sweep
    // reports nothing new instead of claiming it scheduled a second reminder.
    if (core.outbox().length > before) scheduled.push(batch.id);
  }
  return {scheduled};
}

/**
 * The message a reminder answers. The earliest photo of the batch is the one the officer is
 * most likely to think of as "the submission", and it is still the batch's own photo.
 */
function quoteOf(core, batch) {
  const media = batch.media.filter(m => !m.revoked).sort((a, b) => (a.sourceAt ?? 0) - (b.sourceAt ?? 0) || String(a.id).localeCompare(String(b.id)));
  const first = media[0];
  if (!first) return undefined;
  return {
    key: {remoteJid: first.group, participant: first.sender, id: first.id, fromMe: first.fromMe === true},
    message: {imageMessage: {caption: first.caption}},
  };
}

/**
 * Send the reminders that are due. Each one is claimed first, so an interrupted send leaves a
 * RECONCILE_REQUIRED entry rather than a second copy, and the send id is recorded before the
 * next attempt could be made.
 */
export async function deliverNotifications(pilot, socket, {now, onSendError} = {}) {
  if (!Number.isFinite(now)) throw new TypeError('explicit clock required');
  if (typeof socket?.sendMessage !== 'function') throw new TypeError('socket required');

  const core = pilot.core;
  const sent = [];
  let blocked;
  // Core reports a cancelled entry as null, indistinguishable from an idle outbox. Looping on
  // the outbox instead of on the return value keeps one batch resolving itself from silencing
  // the batches queued behind it.
  const due = () => core.outbox().filter(i => i.status === 'PENDING' && i.dueAt <= now);
  // Bounded so a claim that neither claims nor cancels cannot spin forever.
  for (let guard = core.outbox().length + 1; guard > 0 && due().length; guard--) {
    const item = core.claimNotification(now);
    if (!item) continue;
    // Core refuses to claim without the WA_SEND grant. Report it instead of pretending the
    // reminder went out, and leave the entry pending so a grant can still deliver it later.
    if (item.reason) { blocked = item.reason; break; }

    const batch = core.batches().find(b => b.id === item.batchId);
    const quoted = batch ? quoteOf(core, batch) : undefined;
    let result;
    try {
      result = await socket.sendMessage(item.group, {text: item.text}, quoted ? {quoted, linkPreview: undefined} : undefined);
    } catch (e) {
      // The call itself failed, so nothing was handed to the transport. The caller may return
      // the claim to PENDING; without a policy the entry stays claimed, which is the safe side
      // because a second copy in the office group cannot be taken back.
      onSendError?.(item.id, e);
      throw e;
    }
    // A resolved call with no id is a different situation: the message may well have left, and
    // no amount of retrying could tell. It stays claimed and surfaces as reconciliation work.
    if (!result?.key?.id) throw new Error('NO_SEND_ID');
    core.confirmNotification(item.id, result.key.id);
    sent.push({batchId: item.batchId, remoteId: result.key.id});
  }
  return blocked ? {sent, blocked} : {sent};
}

/**
 * Release a claim that never reached the wire.
 *
 * A send can fail before the message leaves — most often because the connection closed between
 * the claim and the call. Core marks such an entry IN_FLIGHT, which is correct: it cannot know
 * whether bytes left. But this process does know it threw before any transport work, so returning
 * the entry to PENDING lets the reminder go out when the connection returns. Without this, one
 * dropped socket would burn the reminder permanently into RECONCILE_REQUIRED.
 */
export function releaseClaim(core, id) {
  return core.transaction(() => {
    const item = core.outbox().find(i => i.id === id);
    // Only an untouched claim is released. A SENT or an already-reconciled entry is left alone.
    if (!item || item.status !== 'IN_FLIGHT' || item.remoteId) return {released: false};
    item.status = 'PENDING';
    core.saveItem('outbox', item);
    core.record('NOTIFICATION_RELEASED', {id});
    return {released: true};
  });
}

/**
 * One pass of the reminder cycle: queue what is due, then send what was queued.
 *
 * Planning is local and needs no connection, so it happens even when there is no socket: a
 * reminder that is due is queued durably, and goes out as soon as a connection exists. Only the
 * sending is skipped. `socket` may therefore be null.
 */
export async function sweepNotifications(pilot, socket, {now, waitMs, text, enabled = true} = {}) {
  const planned = planNotifications(pilot, {now, waitMs, enabled, textFor: () => text});
  // An interrupted send is never resent, because the transport outcome is unknown and a second
  // copy in the office group is worse than a missing reminder. It is reported instead, so a
  // stuck entry is visible rather than quietly forgotten.
  const reconcile = pilot.core.outbox().filter(i => i.status === 'RECONCILE_REQUIRED').length;
  if (typeof socket?.sendMessage !== 'function') return {sent: [], planned: planned.scheduled.length, reconcile, skipped: 'SOCKET_UNAVAILABLE'};
  const delivered = await deliverNotifications(pilot, socket, {now, onSendError: id => releaseClaim(pilot.core, id)});
  return {...delivered, planned: planned.scheduled.length, reconcile};
}

/**
 * The production timer: a sweep every `intervalMs`, plus one immediately at start.
 *
 * The socket is read at each sweep, not captured, because the receiver reconnects by creating a
 * new one. A timer that kept the first socket would keep sending into a dead transport for the
 * rest of the process, and no message would ever arrive — a silence that looks exactly like
 * "nothing needs chasing". A detached sweeper still queues what is due, so nothing is lost while
 * the connection is down.
 */
export function startNotificationSweeper({pilot, text, waitMs, intervalMs = 60000, now = () => Date.now(), onResult = () => {}, setInterval: set = setInterval, clearInterval: clear = clearInterval}) {
  let socket = null;
  let running = false;
  let stopped = false;
  let timer = null;

  const sweep = async () => {
    // Reported rather than returned as null: "no socket" and "nothing to send" are different
    // states, and a caller that cannot tell them apart cannot say why nothing happened.
    if (running) return {sent: [], planned: 0, reconcile: 0, skipped: 'SWEEP_IN_PROGRESS'};
    if (stopped) return {sent: [], planned: 0, reconcile: 0, skipped: 'STOPPED'};
    if (!pilot?.enabled) return {sent: [], planned: 0, reconcile: 0, skipped: 'DISABLED'};
    running = true;
    try {
      const result = await sweepNotifications(pilot, socket, {now: now(), waitMs, text});
      onResult(result);
      return result;
    } catch (e) {
      // A thrown send is reported, not retried in a tight loop: the entry is already
      // IN_FLIGHT, and Core settles it on the next open rather than guessing twice.
      const failed = {sent: [], planned: 0, reconcile: 0, error: e?.message ?? 'NOTIFICATION_FAILED'};
      onResult(failed);
      return failed;
    } finally {
      running = false;
    }
  };

  return {
    sweep,
    attach(next) { socket = next; },
    detach() { socket = null; },
    start() {
      if (timer || stopped) return;
      timer = set(sweep, intervalMs);
      // Immediately, so a batch that is already overdue is chased at startup rather than
      // after the first full interval.
      void sweep();
    },
    stop() { stopped = true; clear(timer); timer = null; socket = null; },
    get socket() { return socket; },
  };
}

