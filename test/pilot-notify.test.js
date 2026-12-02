import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';

const raw = (id, message, sender = 'a', at = 100) => ({key: {id, remoteJid: 'g', participant: sender, fromMe: false}, message, messageTimestamp: at});
const child = (id, caption, sender = 'a', at = 100) => raw(id, {imageMessage: {caption, mimetype: 'image/jpeg'}}, sender, at);
const CATEGORIES = [{id: 'kat_004', keyword: '.SHP', name: 'SHP', folderId: 'f-shp', active: true}];

const setup = (t, extra = {}) => {
 fs.mkdirSync('test/.scratch', {recursive: true});
 const root = fs.mkdtempSync('test/.scratch/notify-');
 const core = new Core(root + '/state.sqlite', {groups: ['g'], allowedFolders: ['f-shp'], admins: []});
 t.after(() => { core.close(); fs.rmSync(root, {recursive: true, force: true}); });
 assert.equal(core.configure(CATEGORIES).accepted, true);
 const pilot = new LocalPilot({core, groupId: 'g', root, startedAt: 0, download: async () => Readable.from([Buffer.from([255, 216, 255, 0])]), ...extra});
 return {core, pilot, root};
};

// A photo with no code stops at WAITING_CODE. Before this, nobody was told anything: the photo
// sat there and the officer had no way to know a code was expected.
test('a photo with no code produces exactly one notification after the wait', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications} = await import('../src/pilot-notify.js');

 await pilot.receive({type: 'notify', messages: [child('n1', 'foto tanpa kode')]});
 const batch = core.batches()[0];
 assert.equal(batch.status, 'WAITING_CODE', 'the premise: no code means waiting');

 // Five minutes defaults. The message is due at the moment the photo was sent, plus the wait,
 // so a restart does not restart the clock.
 const waitMs = 5 * 60 * 1000;
 const before = planNotifications(pilot, {now: 100 * 1000, waitMs, textFor: () => 'Balas dengan kode.'});
 assert.equal(before.scheduled.length, 0, 'nothing is due before the wait elapses');
 assert.equal(core.outbox().length, 0);

 const due = planNotifications(pilot, {now: 100 * 1000 + waitMs, waitMs, textFor: () => 'Balas dengan kode.'});
 assert.equal(due.scheduled.length, 1);
 assert.equal(core.outbox().length, 1);
 assert.equal(core.outbox()[0].batchId, batch.id);
 assert.equal(core.outbox()[0].text, 'Balas dengan kode.');

 // One notification per batch, not per photo and not per sweep.
 planNotifications(pilot, {now: 100 * 1000 + waitMs * 2, waitMs, textFor: () => 'Balas dengan kode.'});
 assert.equal(core.outbox().length, 1, 'a second sweep must not schedule a duplicate');
});

// A batch that already has its code must never be chased for one.
test('a coded photo is never asked for a code', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('c1', '.SHP sudah ada kodenya')]});
 assert.equal(core.batches()[0].status, 'READY');
 const result = planNotifications(pilot, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, textFor: () => 'Balas dengan kode.'});
 assert.equal(result.scheduled.length, 0);
 assert.equal(core.outbox().length, 0);
});

// A photo whose code is merely inactive is also waiting, so it must be chased too. The reason
// differs from a missing code but the remedy is identical.
test('an unknown or inactive code is chased as well', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('u1', '.TIDAKADA sesuatu')]});
 const batch = core.batches()[0];
 assert.equal(batch.status, 'WAITING_CODE');
 assert.equal(batch.reason, 'UNKNOWN_CODE');
 const result = planNotifications(pilot, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, textFor: () => 'Balas dengan kode.'});
 assert.equal(result.scheduled.length, 1, 'the remedy is the same: reply with a valid code');
});

// Sending is the part that needs approval. Without an explicit WA_SEND grant the plan is made
// but nothing leaves: a notification must never bypass the permission gate.
test('without a WA_SEND grant nothing is claimed or sent', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications, deliverNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('g1', 'tanpa kode')]});
 planNotifications(pilot, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, textFor: () => 'Balas dengan kode.'});

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push({jid, content}); return {key: {id: 'x'}}; }};
 const result = await deliverNotifications(pilot, socket, {now: 100 * 1000 + 5 * 60 * 1000});
 assert.equal(result.sent.length, 0);
 assert.equal(sent.length, 0, 'no message may leave without an explicit grant');
 assert.equal(core.outbox()[0].status, 'PENDING', 'and it stays pending, not lost');
 assert.equal(result.blocked, 'WRITE_NOT_APPROVED');
});

test('with a WA_SEND grant the notification is sent once and confirmed', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications, deliverNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('s1', 'tanpa kode')]});
 core.approve({actor: 'operator', reference: 'notify-test-approval', groups: ['g'], folders: [], operations: ['WA_SEND']});
 const now = 100 * 1000 + 5 * 60 * 1000;
 planNotifications(pilot, {now, waitMs: 5 * 60 * 1000, textFor: () => 'Balas dengan kode.'});

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push({jid, content}); return {key: {id: 'wa-1'}}; }};
 const result = await deliverNotifications(pilot, socket, {now});
 assert.equal(result.sent.length, 1);
 assert.equal(sent.length, 1);
 assert.equal(sent[0].jid, 'g', 'it is sent to the batch group, not to a stored phone number');
 assert.equal(core.outbox()[0].status, 'SENT');
 assert.equal(core.outbox()[0].remoteId, 'wa-1');

 // A second pass must not send it again.
 const again = await deliverNotifications(pilot, socket, {now: now + 60000});
 assert.equal(again.sent.length, 0);
 assert.equal(sent.length, 1);
});

// A photo that gets its code before the wait elapses must not be chased afterwards.
test('a code arriving before the wait cancels the notification', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications, deliverNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('t1', 'tanpa kode')]});
 core.approve({actor: 'operator', reference: 'notify-test-approval', groups: ['g'], folders: [], operations: ['WA_SEND']});
 planNotifications(pilot, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, textFor: () => 'Balas dengan kode.'});
 assert.equal(core.outbox().length, 1);

 // The officer replies with the code before the sweep runs.
 await pilot.receive({type: 'notify', messages: [raw('r1', {extendedTextMessage: {text: '.SHP sudah dilengkapi', contextInfo: {stanzaId: 't1', remoteJid: 'g', participant: 'a'}}})]});
 assert.equal(core.batches()[0].status, 'READY', 'the reply fixed it');

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push(content); return {key: {id: 'y'}}; }};
 const result = await deliverNotifications(pilot, socket, {now: 100 * 1000 + 5 * 60 * 1000});
 assert.equal(result.sent.length, 0, 'a resolved batch must not be chased');
 assert.equal(sent.length, 0);
 assert.equal(core.outbox()[0].status, 'CANCELLED', 'and the queued notice is cancelled, not left dangling');
});

// The clock is the photo's own arrival time, so a restart does not postpone the reminder by
// another five minutes.
test('the wait is measured from when the photo was sent, not from when the sweep runs', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications} = await import('../src/pilot-notify.js');
 // The photo was sent at t=0; the process starts much later.
 pilot.startedAt = 0;
 await pilot.receive({type: 'notify', messages: [child('w1', 'tanpa kode', 'a', 0)]});
 const waitMs = 5 * 60 * 1000;
 // A sweep six minutes after the photo was sent must act immediately.
 const result = planNotifications(pilot, {now: 6 * 60 * 1000, waitMs, textFor: () => 'Balas dengan kode.'});
 assert.equal(result.scheduled.length, 1, 'an overdue photo is notified at once, not five minutes later');
 assert.equal(core.outbox()[0].dueAt, waitMs, 'the deadline is the photo time plus the wait');
});

// The switch: off by default, and nothing happens at all when off.
test('notifications stay off unless explicitly enabled', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('d1', 'tanpa kode')]});
 const result = planNotifications(pilot, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, enabled: false, textFor: () => 'Balas dengan kode.'});
 assert.equal(result.scheduled.length, 0);
 assert.equal(core.outbox().length, 0, 'a disabled feature must not even queue anything');
});

// A code only counts as a reply to the photo (PRD 3.4). A reminder that is not itself a reply
// would invite the officer to answer in the open, where the code is deliberately ignored.
test('the reminder quotes the photo it is asking about', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications, deliverNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('q1', 'foto tanpa kode')]});
 core.approve({actor: 'operator', reference: 'notify-test-approval', groups: ['g'], folders: [], operations: ['WA_SEND']});
 const now = 100 * 1000 + 5 * 60 * 1000;
 planNotifications(pilot, {now, waitMs: 5 * 60 * 1000, textFor: () => 'Balas foto ini dengan kode.'});

 const calls = [];
 const socket = {async sendMessage(...args) { calls.push(args); return {key: {id: 'wa-q'}}; }};
 await deliverNotifications(pilot, socket, {now});
 assert.equal(calls.length, 1);
 const [, content, options] = calls[0];
 assert.equal(content.text, 'Balas foto ini dengan kode.');
 assert.equal(options.quoted.key.id, 'q1', 'the quoted message is the photo itself');
 assert.equal(options.quoted.key.remoteJid, 'g');
 assert.equal(options.quoted.key.participant, 'a', 'quoted in the sender name so the reply lands on their photo');
 assert.equal(core.outbox()[0].status, 'SENT');
});

// Nothing about the config is assumed: an absent block, a disabled block, a missing approval
// and a nonsense wait all resolve to "off", never to a guess.
test('the config turns notifications on only when it is complete', async () => {
 const {notificationConfig} = await import('../src/pilot-notify.js');
 assert.deepEqual(notificationConfig({}), {enabled: false, reason: 'NOT_CONFIGURED'});
 assert.deepEqual(notificationConfig({notifications: {enabled: false}}), {enabled: false, reason: 'DISABLED'});

 const base = {enabled: true, wait_minutes: 5, text: 'Balas foto ini dengan kode.', approved_by: 'Kepala Office', approval_reference: 'PRD-3.6'};
 const ready = notificationConfig({notifications: base});
 assert.equal(ready.enabled, true);
 assert.equal(ready.waitMs, 5 * 60 * 1000);
 assert.equal(ready.text, 'Balas foto ini dengan kode.');
 assert.deepEqual(ready.grant, {actor: 'Kepala Office', reference: 'PRD-3.6'});

 // Enabling alone is not approval: the PRD requires an actual decision, with a name on it.
 assert.equal(notificationConfig({notifications: {...base, approved_by: ''}}).reason, 'APPROVAL_REQUIRED');
 assert.equal(notificationConfig({notifications: {...base, approval_reference: '  '}}).reason, 'APPROVAL_REQUIRED');
 assert.equal(notificationConfig({notifications: {...base, text: '   '}}).reason, 'INVALID_TEXT');
 assert.equal(notificationConfig({notifications: {...base, wait_minutes: 0}}).reason, 'INVALID_WAIT');
 assert.equal(notificationConfig({notifications: {...base, wait_minutes: 'lima'}}).reason, 'INVALID_WAIT');
});

// One batch resolving itself must not silence the other batches queued in the same pass. Core
// reports a cancelled entry as null, exactly like an idle outbox, so a naive loop stops early
// and the remaining reminders wait for the next sweep.
test('a cancelled reminder does not stop the others in the same pass', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications, deliverNotifications} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('m1', 'tanpa kode', 'a', 100)]});
 await pilot.receive({type: 'notify', messages: [child('m2', 'tanpa kode', 'b', 100)]});
 assert.equal(core.batches().length, 2);

 core.approve({actor: 'operator', reference: 'notify-test-approval', groups: ['g'], folders: [], operations: ['WA_SEND']});
 const now = 100 * 1000 + 5 * 60 * 1000;
 planNotifications(pilot, {now, waitMs: 5 * 60 * 1000, textFor: () => 'Balas foto ini dengan kode.'});
 assert.equal(core.outbox().length, 2);

 // The first sender fixes their own submission before the sweep delivers anything.
 await pilot.receive({type: 'notify', messages: [raw('m1fix', {extendedTextMessage: {text: '.SHP sudah dilengkapi', contextInfo: {stanzaId: 'm1', remoteJid: 'g', participant: 'a'}}})]});

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push(content.text); return {key: {id: 'z' + sent.length}}; }};
 const result = await deliverNotifications(pilot, socket, {now});
 assert.equal(sent.length, 1, 'the batch still waiting for a code is still chased');
 assert.equal(result.sent.length, 1);
 assert.equal(core.outbox().find(i => i.batchId === core.batches().find(b => b.sender === 'a').id).status, 'CANCELLED');
 assert.equal(core.outbox().find(i => i.batchId === core.batches().find(b => b.sender === 'b').id).status, 'SENT');
});

// A batch that was already waiting when the receiver restarted must still be chased. The intake
// path deliberately ignores messages older than the process start, so this batch exists only in
// the database — and it is precisely the case where nobody has been told anything yet.
test('a batch left waiting by an earlier run is still chased after a restart', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications} = await import('../src/pilot-notify.js');
 const waitMs = 5 * 60 * 1000;
 const sent = 100;
 await pilot.receive({type: 'notify', messages: [child('b1', 'tanpa kode', 'a', sent)]});
 const batch = core.batches()[0];
 assert.equal(batch.status, 'WAITING_CODE');

 // A second process on the same database, started well after the photo arrived.
 const restarted = new LocalPilot({core, groupId: 'g', root: pilot.root, startedAt: sent + 3600, download: async () => { throw new Error('NO_DOWNLOAD'); }});
 const result = planNotifications(restarted, {now: (sent + 3600) * 1000, waitMs, textFor: () => 'Balas foto ini dengan kode.'});
 assert.equal(result.scheduled.length, 1, 'the waiting batch is still chased');
 assert.equal(core.outbox()[0].batchId, batch.id);
 assert.equal(core.outbox()[0].dueAt, sent * 1000 + waitMs, 'and it is already overdue, not postponed');

 // Chasing it again on a later sweep adds nothing: one reminder per batch, forever.
 planNotifications(restarted, {now: (sent + 7200) * 1000, waitMs, textFor: () => 'Balas foto ini dengan kode.'});
 assert.equal(core.outbox().filter(i => i.batchId === batch.id).length, 1);
});

// A reminder interrupted mid-send becomes RECONCILE_REQUIRED, which is deliberately not resent:
// the transport outcome is unknown, so sending again could duplicate it. It must not vanish,
// though — an operator has to see that one reminder is stuck awaiting reconciliation.
test('an interrupted reminder is reported, never silently resent', async t => {
 const {core, pilot, root} = setup(t);
 const {planNotifications, sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('i1', 'tanpa kode')]});
 applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});
 const now = 100 * 1000 + 5 * 60 * 1000;
 planNotifications(pilot, {now, waitMs: 5 * 60 * 1000, textFor: () => 'Balas foto ini dengan kode.'});
 // Claim it, then die mid-send: the entry is IN_FLIGHT and nothing confirmed it.
 assert.equal(core.claimNotification(now).status, 'IN_FLIGHT');
 core.close();

 // The next run opens the same database. Core settles the claim as unreconciled.
 const reopened = new Core(root + '/state.sqlite', {groups: ['g'], allowedFolders: ['f-shp'], admins: []});
 const restarted = new LocalPilot({core: reopened, groupId: 'g', root, startedAt: 0, download: async () => { throw new Error('NO_DOWNLOAD'); }});
 assert.equal(reopened.outbox()[0].status, 'RECONCILE_REQUIRED');

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push(content.text); return {key: {id: 'x'}}; }};
 const result = await sweepNotifications(restarted, socket, {now: now + 60000, waitMs: 5 * 60 * 1000, text: 'Balas foto ini dengan kode.'});
 assert.equal(sent.length, 0, 'an unknown transport outcome is never retried automatically');
 assert.equal(result.reconcile, 1, 'but it is reported so an operator can act on it');
 assert.equal(reopened.outbox()[0].status, 'RECONCILE_REQUIRED');
 // Released before the setup teardown removes the directory this handle lives in.
 reopened.close();
});

// The receiver reconnects by creating a new socket. A timer that captured the first one would
// keep writing into a dead transport for the rest of the process - a silence that looks exactly
// like "nothing needs chasing".
test('a reconnect is followed, not ignored', async t => {
 const {core, pilot} = setup(t);
 const {startNotificationSweeper, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});

 let clock = 100 * 1000;
 const sweeper = startNotificationSweeper({pilot, text: 'Balas foto ini dengan kode.', waitMs: 5 * 60 * 1000, intervalMs: 1, now: () => clock, setInterval: () => 0, clearInterval: () => {}});

 const first = [];
 const dead = {async sendMessage(jid, content) { first.push(content.text); return {key: {id: 'd'}}; }};
 sweeper.attach(dead);
 assert.equal((await sweeper.sweep()).sent.length, 0, 'nothing is due yet');

 // The connection drops, then a new socket arrives after the photo became due.
 sweeper.detach();
 await pilot.receive({type: 'notify', messages: [child('r1', 'tanpa kode')]});
 clock += 5 * 60 * 1000;
 assert.equal((await sweeper.sweep()).sent.length, 0, 'a detached sweeper sends nothing');
 assert.equal(core.outbox()[0].status, 'PENDING', 'and the reminder stays queued, not lost');

 const second = [];
 const live = {async sendMessage(jid, content) { second.push(content.text); return {key: {id: 'live'}}; }};
 sweeper.attach(live);
 const result = await sweeper.sweep();
 assert.equal(result.sent.length, 1, 'the next sweep uses the socket that is actually connected');
 assert.equal(second.length, 1);
 assert.equal(first.length, 0, 'the dead socket is never written to again');
 assert.equal(core.outbox()[0].status, 'SENT');
 sweeper.stop();
});

// A connection that dies between the claim and the call must not burn the reminder. Core marks
// the claim IN_FLIGHT, which would settle into RECONCILE_REQUIRED on the next open — permanently
// losing a message that never left the machine.
test('a send that fails before reaching the wire is queued again', async t => {
 const {core, pilot} = setup(t);
 const {sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});
 await pilot.receive({type: 'notify', messages: [child('f1', 'tanpa kode', 'a', 100)]});
 const now = 100 * 1000 + 5 * 60 * 1000;

 const dead = {async sendMessage() { throw new Error('Connection Closed'); }};
 await assert.rejects(() => sweepNotifications(pilot, dead, {now, waitMs: 5 * 60 * 1000, text: 'Balas foto ini dengan kode.'}), /Connection Closed/);
 assert.equal(core.outbox()[0].status, 'PENDING', 'the reminder goes back in the queue, not into reconciliation limbo');

 // The next sweep, on a live socket, actually delivers it.
 const sent = [];
 const live = {async sendMessage(jid, content) { sent.push(content.text); return {key: {id: 'later'}}; }};
 const result = await sweepNotifications(pilot, live, {now: now + 60000, waitMs: 5 * 60 * 1000, text: 'Balas foto ini dengan kode.'});
 assert.equal(result.sent.length, 1, 'and it is delivered once the connection is back');
 assert.equal(sent.length, 1);
 assert.equal(core.outbox()[0].status, 'SENT');
});

// A resolved call with no message id is not the same situation: the message may already have
// left. Releasing that claim would post a second copy into the office group.
test('a send with no id is not requeued', async t => {
 const {core, pilot} = setup(t);
 const {sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});
 await pilot.receive({type: 'notify', messages: [child('n2', 'tanpa kode', 'a', 100)]});
 const now = 100 * 1000 + 5 * 60 * 1000;

 const ambiguous = {async sendMessage() { return {}; }};
 await assert.rejects(() => sweepNotifications(pilot, ambiguous, {now, waitMs: 5 * 60 * 1000, text: 'Balas foto ini dengan kode.'}), /NO_SEND_ID/);
 assert.equal(core.outbox()[0].status, 'IN_FLIGHT', 'a possibly-delivered message is never queued again');
});

// The production timer: started once, sweeps immediately, and stops cleanly.
test('start sweeps at once and stop halts it', async t => {
 const {core, pilot} = setup(t);
 const {startNotificationSweeper, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});
 await pilot.receive({type: 'notify', messages: [child('s1', 'tanpa kode', 'a', 100)]});

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push(content.text); return {key: {id: 'st'}}; }};
 const scheduled = [];
 const sweeper = startNotificationSweeper({
  pilot, text: 'Balas foto ini dengan kode.', waitMs: 5 * 60 * 1000,
  now: () => 100 * 1000 + 5 * 60 * 1000,
  setInterval: (fn, ms) => { scheduled.push({fn, ms}); return 7; }, clearInterval: () => {},
 });
 sweeper.attach(socket);
 sweeper.start();
 assert.equal(scheduled[0].ms, 60000, 'the production interval is one minute');
 await new Promise(r => setImmediate(r));
 assert.equal(sent.length, 1, 'starting chases an overdue batch without waiting a minute');

 sweeper.stop();
 assert.equal(sweeper.socket, null);
 assert.equal((await sweeper.sweep()).skipped, 'STOPPED');
});

// The production timer: one sweep call queues and sends, and a second with the same clock sends
// nothing more. If this drifts from what the script does, the reminder stops working silently.
test('one sweep queues and sends the reminder the receiver would send', async t => {
 const {core, pilot} = setup(t);
 const {sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 await pilot.receive({type: 'notify', messages: [child('e1', 'tanpa kode', 'a', 100)]});
 applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});

 const sent = [];
 const socket = {async sendMessage(jid, content, options) { sent.push({jid, content, options}); return {key: {id: 'wa-e'}}; }};
 const now = 100 * 1000 + 5 * 60 * 1000;

 const first = await sweepNotifications(pilot, socket, {now, waitMs: 5 * 60 * 1000, text: 'Balas foto ini dengan kode.'});
 assert.equal(first.planned, 1, 'the sweep both queues and sends in one call');
 assert.equal(first.sent.length, 1);
 assert.equal(sent[0].content.text, 'Balas foto ini dengan kode.');
 assert.equal(sent[0].options.quoted.key.id, 'e1');

 const second = await sweepNotifications(pilot, socket, {now, waitMs: 5 * 60 * 1000, text: 'Balas foto ini dengan kode.'});
 assert.equal(second.planned, 0);
 assert.equal(second.sent.length, 0, 'a repeated sweep at the same clock must send nothing');
 assert.equal(sent.length, 1);
});

// The grant is exactly as wide as the decision behind it: it lets reminders leave, and it does
// not quietly become permission to write to Drive.
test('the reminder grant does not authorise Drive writes', async t => {
 const {core, pilot} = setup(t);
 const {applyGrant} = await import('../src/pilot-notify.js');
 const result = applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'});
 assert.equal(result.approved, true);
 assert.equal(core.permitted('g', 'WA_SEND'), true);
 assert.equal(core.permitted('g', 'ARCHIVE', 'f-shp'), false, 'a reminder approval is not an archive approval');
 // Applying the same grant twice must not record a second approval.
 assert.equal(applyGrant(core, {group: 'g', actor: 'Kepala Office', reference: 'PRD-3.6'}).already, true);
 assert.equal(core.audit().filter(a => a.reason === 'APPROVAL_SET').length, 1);
});

// The shipped configuration is a safety property, not a detail: the reminder must stay quiet in
// the office group until someone puts their name on the decision. This fails the moment a
// half-filled or switched-on block is committed.
test('the shipped config keeps the reminder off until it is approved', async () => {
 const fs = await import('node:fs');
 const {notificationConfig} = await import('../src/pilot-notify.js');
 const workspace = JSON.parse(fs.readFileSync(new URL('../config/workspace.json', import.meta.url), 'utf8'));
 const resolved = notificationConfig(workspace);
 assert.equal(resolved.enabled, false, 'notifications must not be enabled in the committed config');
 assert.ok(['DISABLED', 'APPROVAL_REQUIRED'].includes(resolved.reason), 'and the reason must say why: ' + resolved.reason);

 // The wording and wait are already decided, so an operator only has to fill in the approval.
 const n = workspace.notifications;
 assert.equal(n.wait_minutes, 5);
 assert.ok(typeof n.text === 'string' && n.text.trim().length > 0);
});

// Switching the receiver to a new group on an existing database must not let old WAITING_CODE
// batches from a previous group enter the outbox and block delivery with WRITE_NOT_APPROVED.
test('notifications only schedule and deliver batches for the active pilot group', async t => {
 fs.mkdirSync('test/.scratch', {recursive: true});
 const root = fs.mkdtempSync('test/.scratch/notify-group-');
 const core = new Core(root + '/state.sqlite', {groups: ['g-old', 'g-new'], allowedFolders: ['f-shp'], admins: []});
 t.after(() => { core.close(); fs.rmSync(root, {recursive: true, force: true}); });
 assert.equal(core.configure(CATEGORIES).accepted, true);

 core.ingest({id: 'old-1', group: 'g-old', sender: 'a', type: 'image', caption: 'tanpa kode lama', sourceAt: 10});
 assert.equal(core.batches()[0].status, 'WAITING_CODE');

 const pilot = new LocalPilot({core, groupId: 'g-new', root, startedAt: 0, download: async () => Readable.from([Buffer.from([255, 216, 255, 0])])});
 await pilot.receive({type: 'notify', messages: [{key: {id: 'new-1', remoteJid: 'g-new', participant: 'b', fromMe: false}, message: {imageMessage: {caption: 'tanpa kode baru', mimetype: 'image/jpeg'}}, messageTimestamp: 100}]});
 assert.equal(core.batches().length, 2);

 const {sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g-new', actor: 'Office BAUBAU', reference: 'test-switch-group'});

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push({jid, content}); return {key: {id: 'wa-new-1'}}; }};
 const result = await sweepNotifications(pilot, socket, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, text: 'Balas dengan kode.'});

 assert.equal(core.outbox().length, 1, 'old-group waiting batch must not be scheduled into outbox');
 assert.equal(core.outbox()[0].group, 'g-new');
 assert.equal(result.blocked, undefined);
 assert.equal(result.sent.length, 1);
 assert.equal(sent.length, 1);
 assert.equal(sent[0].jid, 'g-new');
});

// When an officer deletes a waiting photo (Delete for Everyone / protocolMessage REVOKE),
// the bot must cancel any queued reminder and never reply to the deleted message.
test('a deleted photo cancels a queued notification and is not replied to', async t => {
 const {core, pilot} = setup(t);
 const {planNotifications, deliverNotifications, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Office BAUBAU', reference: 'PRD-3.6'});

 await pilot.receive({type: 'notify', messages: [child('del-1', 'tanpa kode', 'a', 100)]});
 assert.equal(core.batches()[0].status, 'WAITING_CODE');

 const now = 100 * 1000 + 5 * 60 * 1000;
 planNotifications(pilot, {now, waitMs: 5 * 60 * 1000, textFor: () => 'Balas dengan kode.'});
 assert.equal(core.outbox().length, 1);

 await pilot.receive({
  type: 'notify',
  messages: [raw('rev-1', {protocolMessage: {type: 0, key: {id: 'del-1', remoteJid: 'g', participant: 'a', fromMe: false}}}, 'a', 150)],
 });

 assert.equal(core.batches()[0].status, 'REVOKED', 'deleted single photo batch must be REVOKED');
 assert.equal(core.outbox()[0].status, 'CANCELLED', 'queued notification for deleted photo must be cancelled');

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push({jid, content}); return {key: {id: 'wa-del'}}; }};
 const result = await deliverNotifications(pilot, socket, {now});
 assert.equal(result.sent.length, 0, 'deleted photo must never receive a reminder');
 assert.equal(sent.length, 0);
});

test('a photo deleted before the wait elapses is never scheduled for notification', async t => {
 const {core, pilot} = setup(t);
 const {sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Office BAUBAU', reference: 'PRD-3.6'});

 await pilot.receive({type: 'notify', messages: [child('del-2', 'tanpa kode', 'a', 100)]});
 await pilot.receive({
  type: 'notify',
  messages: [raw('rev-2', {ephemeralMessage: {message: {protocolMessage: {type: 0, key: {id: 'del-2', remoteJid: 'g', participant: 'a', fromMe: false}}}}}, 'a', 120)],
 });

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push({jid, content}); return {key: {id: 'wa-del-2'}}; }};
 const result = await sweepNotifications(pilot, socket, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, text: 'Balas dengan kode.'});
 assert.equal(result.planned, 0);
 assert.equal(result.sent.length, 0);
 assert.equal(core.outbox().length, 0);
 assert.equal(core.batches()[0].status, 'REVOKED');

 // Refreshing category configuration must not resurrect a revoked batch back into WAITING_CODE.
 assert.equal(core.configure(CATEGORIES).accepted, true);
 assert.equal(core.batches()[0].status, 'REVOKED');
});

test('revoking one photo in an uncoded album stops code chasing on the broken album', async t => {
 const {core, pilot} = setup(t);
 const {sweepNotifications, applyGrant} = await import('../src/pilot-notify.js');
 applyGrant(core, {group: 'g', actor: 'Office BAUBAU', reference: 'PRD-3.6'});

 await pilot.receive({
  type: 'notify',
  messages: [
   raw('alb-p', {albumMessage: {expectedImageCount: 2, expectedVideoCount: 0}}, 'a', 100),
   raw('alb-1', {imageMessage: {caption: '', mimetype: 'image/jpeg'}, messageContextInfo: {messageAssociation: {associationType: 1, parentMessageKey: {id: 'alb-p', remoteJid: 'g', participant: 'a', fromMe: false}}}}, 'a', 101),
   raw('alb-2', {imageMessage: {caption: '', mimetype: 'image/jpeg'}, messageContextInfo: {messageAssociation: {associationType: 1, parentMessageKey: {id: 'alb-p', remoteJid: 'g', participant: 'a', fromMe: false}}}}, 'a', 102),
  ],
 });
 assert.equal(core.batches()[0].status, 'WAITING_CODE');

 await pilot.receive({
  type: 'notify',
  messages: [raw('rev-alb-1', {protocolMessage: {type: 0, key: {id: 'alb-1', remoteJid: 'g', participant: 'a', fromMe: false}}}, 'a', 110)],
 });
 assert.notEqual(core.batches()[0].status, 'WAITING_CODE');

 const sent = [];
 const socket = {async sendMessage(jid, content) { sent.push({jid, content}); return {key: {id: 'wa-alb'}}; }};
 const result = await sweepNotifications(pilot, socket, {now: 100 * 1000 + 5 * 60 * 1000, waitMs: 5 * 60 * 1000, text: 'Balas dengan kode.'});
 assert.equal(result.planned, 0);
 assert.equal(result.sent.length, 0);
});

test('a staged album photo revoked before album completion never completes the album', async t => {
 const {core, pilot} = setup(t);

 await pilot.receive({
  type: 'notify',
  messages: [
   raw('st-1', {imageMessage: {caption: '.SHP', mimetype: 'image/jpeg'}, messageContextInfo: {messageAssociation: {associationType: 1, parentMessageKey: {id: 'st-p', remoteJid: 'g', participant: 'a', fromMe: false}}}}, 'a', 100),
  ],
 });
 await pilot.receive({
  type: 'notify',
  messages: [raw('rev-st-1', {protocolMessage: {type: 0, key: {id: 'st-1', remoteJid: 'g', participant: 'a', fromMe: false}}}, 'a', 110)],
 });
 await pilot.receive({
  type: 'notify',
  messages: [
   raw('st-p', {albumMessage: {expectedImageCount: 2, expectedVideoCount: 0}}, 'a', 115),
   raw('st-2', {imageMessage: {caption: '.SHP', mimetype: 'image/jpeg'}, messageContextInfo: {messageAssociation: {associationType: 1, parentMessageKey: {id: 'st-p', remoteJid: 'g', participant: 'a', fromMe: false}}}}, 'a', 116),
  ],
 });

 assert.equal(core.batches().length, 0, 'revoked staged child must not assemble into a complete album');
 assert.equal(pilot.queue().length, 0);
});

test('an already archived COMPLETED batch is never revoked when its message is deleted later', async t => {
 const {core, pilot} = setup(t);
 core.approve({actor: 'Office BAUBAU', reference: 'PRD-3.1', groups: ['g'], folders: ['f-shp'], operations: ['ARCHIVE']});

 await pilot.receive({type: 'notify', messages: [child('done-1', '.SHP selesai', 'a', 100)]});
 const batch = core.batches()[0];
 const enq = core.enqueue(batch.id);
 assert.equal(enq.accepted, true);
 const job = core.claimJob(1000);
 core.confirmJob(job.id, {folderId: 'f-shp', files: [{sourceKey: core.key(batch.media[0]), fileId: 'drv-1'}]});
 assert.equal(core.batches()[0].status, 'COMPLETED');

 await pilot.receive({
  type: 'notify',
  messages: [raw('rev-done-1', {protocolMessage: {type: 0, key: {id: 'done-1', remoteJid: 'g', participant: 'a', fromMe: false}}}, 'a', 200)],
 });
 assert.equal(core.batches()[0].status, 'COMPLETED');
});
