import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import {Core} from '../src/core.js';
import {LocalPilot} from '../src/local-pilot.js';

// WhatsApp messages are enveloped: `raw()` takes only the message body, `child()` builds its
// own envelope because a photo carries an association to its album parent.
const raw = (id, message) => ({key: {id, remoteJid: 'g', participant: 's', fromMe: false}, message, messageTimestamp: 100});
const parent = (id, n) => raw(id, {albumMessage: {expectedImageCount: n, expectedVideoCount: 0}});
const child = (id, p) => ({key: {id, remoteJid: 'g', participant: 's', fromMe: false}, message: {imageMessage: {caption: '.SHP dokumen', mimetype: 'image/jpeg'}, messageContextInfo: {messageAssociation: {associationType: 1, parentMessageKey: {id: p, remoteJid: 'g', participant: null}}}}, messageTimestamp: 100});
const ok = async () => Readable.from([Buffer.from([255, 216, 255, 0])]);
const failing = async () => { throw Error('network down'); };

function setup(t) {
 fs.mkdirSync('test/.scratch', {recursive: true});
 const root = fs.mkdtempSync('test/.scratch/recover-');
 const core = new Core(root + '/state.sqlite', {groups: ['g'], allowedFolders: ['f']});
 t.after(() => { core.close(); fs.rmSync(root, {recursive: true, force: true}); });
 core.configure([{id: 'shp', keyword: '.SHP', name: 'SHP', folderId: 'f', active: true}]);
 return {core, root};
}

// One transient failure used to be the end of the line: the album stayed FAILED forever, no
// path offered it again, and the photos were lost with nothing said in the group.
test('a transient download failure retries itself and keeps the photos', async t => {
 const {core, root} = setup(t);
 let calls = 0;
 const flaky = async () => { calls++; if (calls === 1) throw Error('network down'); return ok(); };
 const pilot = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: flaky});
 await pilot.receive({type: 'notify', messages: [parent('p', 2), child('p-0', 'p'), child('p-1', 'p')]});

 assert.equal(pilot.queue()[0].stage, 'LOCAL_VERIFIED', 'the retry must recover the album');
 assert.equal(pilot.receipts().length, 2, 'both photos must be kept');
 assert.equal(pilot.queue()[0].attempts, 2, 'the failed attempt and the retry are both counted');
 assert.equal(pilot.summary().deadLetter, 0);
});

test('retries are bounded and the last attempt is reported instead of lost', async t => {
 const {core, root} = setup(t);
 const pilot = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: failing, maxAttempts: 2});
 await pilot.receive({type: 'notify', messages: [parent('p', 1), child('p-0', 'p')]});

 // The cap is reached inside the same event: no infinite loop, and the limit is honoured.
 const entry = pilot.queue()[0];
 assert.equal(entry.stage, 'FAILED');
 assert.equal(entry.attempts, 2, 'exactly maxAttempts downloads, never more');
 assert.equal(entry.terminal, true, 'an exhausted album must be marked final');
 assert.equal(pilot.summary().deadLetter, 1, 'and it must be countable, not invisible');
 assert.equal(pilot.summary().failed, 1);
});

test('a verified album is never downloaded again by the retry pass', async t => {
 const {core, root} = setup(t);
 const downloaded = [];
 const pilot = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: async raw => { downloaded.push(raw.key.id); return ok(); }});
 await pilot.receive({type: 'notify', messages: [parent('p', 2), child('p-0', 'p'), child('p-1', 'p')]});
 assert.equal(pilot.queue()[0].stage, 'LOCAL_VERIFIED');
 assert.deepEqual(downloaded, ['p-0', 'p-1']);

 // A later event must not re-spend a download on an album that already has its bytes.
 await pilot.receive({type: 'notify', messages: [raw('unrelated', {imageMessage: {caption: '.SHP lain', mimetype: 'image/jpeg'}})]});
 assert.deepEqual(downloaded, ['p-0', 'p-1', 'unrelated'], 'the verified album paid nothing extra');
 assert.equal(pilot.receipts().length, 3);
});

// A crash mid-download left the stage at DOWNLOADING with no worker behind it, so the album
// hung there forever while status.json reported COLLECTING as if work were happening.
test('a crash mid-download is settled at start instead of hanging forever', async t => {
 const {core, root} = setup(t);
 const crashed = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: () => new Promise(() => {})});
 crashed.receive({type: 'notify', messages: [parent('p', 1), child('p-0', 'p')]}).catch(() => {});
 await new Promise(r => setTimeout(r, 80));
 assert.equal(crashed.queue()[0].stage, 'DOWNLOADING');

 const restarted = new LocalPilot({core, groupId: 'g', root, startedAt: 0, download: ok});
 assert.equal(restarted.queue()[0].stage, 'FAILED', 'a stale DOWNLOADING must be settled at start');
 assert.equal(restarted.queue()[0].reason, 'INTERRUPTED');
 assert.notEqual(restarted.summary().state, 'COLLECTING', 'it must not claim to be collecting');
 // The interrupted attempt is not blamed on the download: no attempt has completed yet.
 assert.equal(restarted.queue()[0].attempts ?? 0, 0, 'a crash must not burn the retry budget');
});

// The media envelope only lives in memory, so a restarted process cannot re-download by itself.
// Resending the photos is the remedy an office worker would reach for, and it must work.
test('photos resent after a restart recover the failed album', async t => {
 const {core, root} = setup(t);
 const messages = [parent('p', 1), child('p-0', 'p')];
 const first = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: failing, maxAttempts: 1});
 await first.receive({type: 'notify', messages});
 assert.equal(first.queue()[0].terminal, true, 'the album is final for this process');

 const restarted = new LocalPilot({core, groupId: 'g', root, startedAt: 0, download: ok});
 assert.equal(restarted.queue()[0].stage, 'FAILED', 'it stays failed until someone acts');

 // Same album, same photo ids: this is a resend, not a new album.
 await restarted.receive({type: 'notify', messages});
 assert.equal(restarted.queue()[0].stage, 'LOCAL_VERIFIED', 'the resend must recover it');
 assert.equal(restarted.receipts().length, 1);
 assert.equal(restarted.queue()[0].terminal, undefined, 'a recovered album is no longer final');
});

// A crash spends no attempts at all, so nothing else would ever bring the album back.
test('a download interrupted by a crash is recovered by resending', async t => {
 const {core, root} = setup(t);
 const messages = [parent('p', 1), child('p-0', 'p')];
 const crashed = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: () => new Promise(() => {})});
 crashed.receive({type: 'notify', messages}).catch(() => {});
 await new Promise(r => setTimeout(r, 80));

 const restarted = new LocalPilot({core, groupId: 'g', root, startedAt: 0, download: ok});
 assert.equal(restarted.queue()[0].reason, 'INTERRUPTED');
 assert.equal(restarted.queue()[0].attempts ?? 0, 0, 'a crash must not spend the retry budget');

 await restarted.receive({type: 'notify', messages});
 assert.equal(restarted.queue()[0].stage, 'LOCAL_VERIFIED', 'resending must recover an interrupted album');
 assert.equal(restarted.receipts().length, 1);
});

// A broken photo is not a broken transfer: retrying or resending cannot fix it, and pretending
// otherwise would spend the budget and hide the real problem from whoever looks at the queue.
test('a permanent media failure is final at once and never retried', async t => {
 const {core, root} = setup(t);
 let calls = 0;
 // A PNG body declared as JPEG: the bytes are readable, the photo itself is wrong.
 const wrongType = async () => { calls++; return Readable.from([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 0, 0, 0, 0])]); };
 const pilot = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: wrongType, maxAttempts: 3});
 const messages = [parent('p', 1), child('p-0', 'p')];
 await pilot.receive({type: 'notify', messages});

 assert.equal(pilot.queue()[0].stage, 'FAILED');
 assert.equal(calls, 1, 'a permanent failure must not be retried even when budget remains');
 assert.equal(pilot.queue()[0].terminal, true, 'and it is final immediately');

 // Resending the same broken photo must not burn the budget again.
 await pilot.receive({type: 'notify', messages});
 assert.equal(calls, 1, 'a resend must not revive a permanent failure');
 assert.equal(pilot.receipts().length, 0);
});

test('a completed album is never reopened by a resend', async t => {
 const {core, root} = setup(t);
 const messages = [parent('p', 1), child('p-0', 'p')];
 const pilot = new LocalPilot({core, groupId: 'g', root, startedAt: 99, download: ok});
 await pilot.receive({type: 'notify', messages});
 const entry = pilot.queue()[0];
 const batch = core.batches().find(b => b.id === entry.batchId);
 const {finishDrive} = await import('../src/pilot-drive.js');
 await finishDrive(pilot, async payload => ({
  state: 'COMPLETE', count: 1, folder: {id: 'f1', name: 'SHP_x'}, files: payload.receipts.map(() => ({id: 'i1'})),
 }), {batchId: entry.batchId});
 assert.equal(entry.stage, 'COMPLETE');

 await pilot.receive({type: 'notify', messages});
 assert.equal(entry.stage, 'COMPLETE', 'archived is archived: a resend must not reopen it');
 assert.ok(batch);
});
