import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {classifyExit, runSupervisor} from '../src/pilot-supervisor.js';

test('supervisor CLI help and flag validation fail closed without starting receiver', () => {
 const help = spawnSync(process.execPath, ['scripts/pilot_supervisor.mjs', '--help'], {encoding: 'utf8'});
 assert.equal(help.status, 0);
 assert.match(help.stdout, /--start/);
 assert.match(help.stdout, /--keep <n>/);
 assert.match(help.stdout, /--min-age-days <n>/);

 for (const args of [[], ['--start', '--keep', 'abc'], ['--start', '--min-age-days', '-1'], ['--start', '--retention-hours']]) {
  const bad = spawnSync(process.execPath, ['scripts/pilot_supervisor.mjs', ...args], {encoding: 'utf8'});
  assert.equal(bad.status, 2, `expected exit 2 for ${args.join(' ')}`);
 }
});

test('fatal exits stop immediately and write sanitized alert without secrets', async () => {
 for (const [stderr, statusState, expectedReason] of [
  ['OFFICE_GET_FAILED\n', null, 'OFFICE_GET_FAILED'],
  ['PAIRING_REQUIRED\n', null, 'PAIRING_REQUIRED'],
  ['LOCAL_PILOT_START_FAILED\n', {state: 'LOGGED_OUT'}, 'LOGGED_OUT'],
  ['LOCAL_PILOT_START_FAILED\n', {state: 'WRONG_ACCOUNT'}, 'WRONG_ACCOUNT'],
  ['LOCAL_PILOT_START_FAILED\n', {state: 'GROUP_CHANGED'}, 'GROUP_CHANGED'],
 ]) {
  const alerts = [];
  let spawns = 0;
  const res = await runSupervisor({
   spawnReceiver: async () => {
    spawns++;
    return {exitCode: 1, stderr: `${stderr}secret-token-should-never-appear`};
   },
   readStatus: () => statusState,
   writeAlert: a => alerts.push(a),
   stopRequested: () => false,
   sleep: async () => {},
   now: () => 1000,
  });
  assert.equal(spawns, 1, `${expectedReason} must not restart`);
  assert.equal(res.state, 'ALERT_STOPPED');
  assert.equal(res.reason, expectedReason);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reason, expectedReason);
  assert.equal(alerts[0].actionRequired, true);
  assert.equal(JSON.stringify(alerts).includes('secret-token'), false);
 }
});

test('transient exits restart with bounded backoff and reset counter after healthy run', async () => {
 let tick = 0;
 const now = () => tick;
 const sleeps = [];
 const alerts = [];
 let runs = 0;
 const res = await runSupervisor({
  spawnReceiver: async () => {
   runs++;
   if (runs === 1) { tick += 5000; return {exitCode: 1, stderr: 'LOCAL_PILOT_START_FAILED\n'}; }
   if (runs === 2) { tick += 120000; return {exitCode: 1, stderr: ''}; } // healthy run resets quickRestarts
   if (runs === 3) { tick += 1000; return {exitCode: 1, stderr: ''}; }
   return {exitCode: 0, stderr: ''};
  },
  readStatus: () => ({state: 'DISCONNECTED_STOPPED'}),
  writeAlert: a => alerts.push(a),
  stopRequested: () => false,
  sleep: async ms => { sleeps.push(ms); },
  now,
  healthyRunMs: 60000,
  baseDelayMs: 100,
  maxDelayMs: 1000,
  maxQuickRestarts: 2,
 });
 assert.equal(runs, 4);
 assert.equal(res.state, 'STOPPED');
 assert.deepEqual(sleeps, [100, 100, 100], 'healthy run must reset backoff and quick-restart budget');
 assert.equal(alerts.length, 0);
});

test('consecutive quick crashes hit restart cap and emit fatal alert', async () => {
 const alerts = [];
 let runs = 0;
 let t = 0;
 const res = await runSupervisor({
  spawnReceiver: async () => { runs++; t += 500; return {exitCode: 1, stderr: ''}; },
  readStatus: () => ({state: 'DISCONNECTED_STOPPED'}),
  writeAlert: a => alerts.push(a),
  stopRequested: () => false,
  sleep: async () => {},
  now: () => t,
  maxQuickRestarts: 3,
  healthyRunMs: 60000,
  baseDelayMs: 10,
 });
 assert.equal(runs, 3);
 assert.equal(res.state, 'ALERT_STOPPED');
 assert.equal(res.reason, 'RESTART_LIMIT_EXCEEDED');
 assert.equal(alerts.length, 1);
 assert.equal(alerts[0].lastReason, 'DISCONNECTED_STOPPED');
});

test('scheduled retention runs on interval without stopping receiver and catches errors safely', async () => {
 let t = 100000;
 const retentionCalls = [];
 let runs = 0;
 const res = await runSupervisor({
  spawnReceiver: async () => {
   runs++;
   t += 4000;
   return {exitCode: runs < 3 ? 1 : 0, stderr: ''};
  },
  runRetention: async opts => { retentionCalls.push(opts); return {status: 0}; },
  readStatus: () => ({state: 'DISCONNECTED_STOPPED'}),
  writeAlert: () => {},
  stopRequested: () => false,
  sleep: async () => { t += 5000; },
  now: () => t,
  retentionIntervalMs: 10000,
  keepAlbums: 3,
  minAgeDays: 14,
 });
 assert.equal(res.state, 'STOPPED');
 assert.equal(retentionCalls.length, 2, 'retention runs initially and again once interval elapses');
 assert.deepEqual(retentionCalls[0], {keepAlbums: 3, minAgeDays: 14});
});

test('classifyExit distinguishes clean stop from usage error', () => {
 assert.equal(classifyExit({exitCode: 0, stderr: '', status: null, stoppedByUser: false}).action, 'stop');
 assert.equal(classifyExit({exitCode: 2, stderr: '', status: null, stoppedByUser: false}).reason, 'INVALID_USAGE');
 assert.equal(classifyExit({exitCode: 1, stderr: '', status: null, stoppedByUser: true}).reason, 'CLEAN_STOP');
});

test('supervisor CLI runs retention pass then stops and writes alert.json on fatal receiver exit', t => {
 fs.mkdirSync('test/.scratch', {recursive: true});
 const tmp = fs.mkdtempSync(path.resolve('test/.scratch/sup-cli-'));
 fs.mkdirSync(path.join(tmp, 'scripts'), {recursive: true});
 fs.mkdirSync(path.join(tmp, 'data', 'local-pilot'), {recursive: true});
 fs.copyFileSync(path.resolve('scripts/pilot_supervisor.mjs'), path.join(tmp, 'scripts/pilot_supervisor.mjs'));
 fs.symlinkSync(path.resolve('src'), path.join(tmp, 'src'), 'junction');
 fs.writeFileSync(path.join(tmp, 'scripts/local_pilot.mjs'), `
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const log = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/local-pilot/calls.log');
fs.appendFileSync(log, process.argv.slice(2).join(' ') + '\\n');
if (process.argv.includes('--retention')) process.exit(0);
process.stderr.write('OFFICE_GET_FAILED\\n');
process.exit(1);
`);
 t.after(() => {
  try { fs.rmSync(path.join(tmp, 'src'), {recursive: false}); } catch {}
  fs.rmSync(tmp, {recursive: true, force: true});
 });

 const r = spawnSync(process.execPath, [path.join(tmp, 'scripts/pilot_supervisor.mjs'), '--start', '--keep', '3', '--min-age-days', '14'], {encoding: 'utf8'});
 assert.equal(r.status, 1);
 assert.match(r.stderr, /SUPERVISOR_ALERT: OFFICE_GET_FAILED/);
 const calls = fs.readFileSync(path.join(tmp, 'data/local-pilot/calls.log'), 'utf8').trim().split(/\r?\n/);
 assert.deepEqual(calls, ['--retention --apply --keep 3 --min-age-days 14', '--start']);
 const alert = JSON.parse(fs.readFileSync(path.join(tmp, 'data/local-pilot/alert.json'), 'utf8'));
 assert.equal(alert.reason, 'OFFICE_GET_FAILED');
 assert.equal(alert.actionRequired, true);
});
