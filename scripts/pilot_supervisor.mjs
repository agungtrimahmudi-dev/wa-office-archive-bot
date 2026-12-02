import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {writeJSONSync} from '../src/atomic-json.js';
import {runSupervisor} from '../src/pilot-supervisor.js';

const USAGE = `Usage: node scripts/pilot_supervisor.mjs --start [--keep <n>] [--min-age-days <n>] [--retention-hours <n>]
Supervise scripts/local_pilot.mjs --start with bounded restart on transient disconnects,
sanitized fatal alerts in data/local-pilot/alert.json, and periodic quarantine retention.
--start              required to launch the supervised receiver.
--keep <n>           newest complete albums kept out of quarantine (default 3).
--min-age-days <n>   minimum remote completion age before quarantine (default 14).
--retention-hours <n> periodic retention interval in hours (default 6, 0 disables).
Stop cleanly with Ctrl+C or by creating data/local-pilot/STOP.
`;

if (process.argv.includes('--help')) {
 process.stdout.write(USAGE);
 process.exit(0);
}

const argv = process.argv.slice(2);
if (argv[0] !== '--start') {
 process.stderr.write('Explicit --start required. Use --help for usage.\n');
 process.exit(2);
}

const allowedFlags = new Set(['--keep', '--min-age-days', '--retention-hours']);
const numFlag = (name, fallback) => {
 const i = argv.indexOf(name);
 if (i < 0) return fallback;
 const v = argv[i + 1];
 if (!v || v.startsWith('--') || !/^\d+$/.test(v)) process.exit(2);
 return Number(v);
};
for (let i = 1; i < argv.length; i++) {
 const a = argv[i];
 if (!allowedFlags.has(a)) process.exit(2);
 i++;
 if (i >= argv.length) process.exit(2);
}

const keepAlbums = numFlag('--keep', 3);
const minAgeDays = numFlag('--min-age-days', 14);
const retentionHours = numFlag('--retention-hours', 6);
const retentionIntervalMs = retentionHours * 3600000;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = path.join(root, 'data', 'local-pilot');
const localPilot = path.join(root, 'scripts', 'local_pilot.mjs');
const stopFile = path.join(data, 'STOP');
const statusFile = path.join(data, 'status.json');
const alertFile = path.join(data, 'alert.json');
const supervisorStatusFile = path.join(data, 'supervisor-status.json');

let stopping = false;
let activeChild = null;
const requestStop = () => {
 stopping = true;
 try { activeChild?.kill('SIGTERM'); } catch {}
};
process.once('SIGINT', requestStop);
process.once('SIGTERM', requestStop);

const stopRequested = () => stopping || fs.existsSync(stopFile);
const readStatus = () => {
 try { return JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch { return null; }
};
const writeAlert = alert => {
 fs.mkdirSync(data, {recursive: true});
 writeJSONSync(fs, alertFile, alert);
 process.stderr.write(`SUPERVISOR_ALERT: ${alert.reason}\n`);
};
const writeSupervisorStatus = payload => {
 fs.mkdirSync(data, {recursive: true});
 writeJSONSync(fs, supervisorStatusFile, {...payload, pid: process.pid, updatedAt: new Date().toISOString()});
};

let retentionRunning = false;
const runRetention = async ({keepAlbums: k, minAgeDays: d}) => {
 if (retentionRunning || stopRequested()) return {skipped: true};
 retentionRunning = true;
 try {
  return await new Promise(resolve => {
   const child = spawn(process.execPath, [localPilot, '--retention', '--apply', '--keep', String(k), '--min-age-days', String(d)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
   });
   let stderr = '';
   child.stderr.on('data', chunk => { stderr += String(chunk); });
   child.on('exit', code => resolve({status: code ?? 1, stderr}));
   child.on('error', () => resolve({status: 1, stderr: 'RETENTION_SPAWN_FAILED'}));
  });
 } finally {
  retentionRunning = false;
 }
};

let retentionTimer = null;
if (retentionIntervalMs > 0) {
 retentionTimer = setInterval(() => {
  void runRetention({keepAlbums, minAgeDays});
 }, retentionIntervalMs);
 retentionTimer.unref?.();
}

const spawnReceiver = () => new Promise(resolve => {
 const child = spawn(process.execPath, [localPilot, '--start'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
 });
 activeChild = child;
 let stderr = '';
 child.stdout.on('data', chunk => { process.stdout.write(chunk); });
 child.stderr.on('data', chunk => {
  const s = String(chunk);
  if (stderr.length < 2048) stderr += s;
 });
 const stopPoll = setInterval(() => {
  if (stopRequested()) {
   try { child.kill('SIGTERM'); } catch {}
  }
 }, 500);
 child.on('exit', code => {
  clearInterval(stopPoll);
  if (activeChild === child) activeChild = null;
  resolve({exitCode: code ?? 1, stderr});
 });
 child.on('error', () => {
  clearInterval(stopPoll);
  if (activeChild === child) activeChild = null;
  resolve({exitCode: 1, stderr: 'SUPERVISOR_SPAWN_FAILED'});
 });
});

try {
 writeSupervisorStatus({state: 'STARTING', keepAlbums, minAgeDays, retentionHours});
 const summary = await runSupervisor({
  spawnReceiver,
  runRetention,
  readStatus,
  writeAlert,
  stopRequested,
  retentionIntervalMs,
  keepAlbums,
  minAgeDays,
  onEvent: ev => {
   writeSupervisorStatus({state: ev.type.toUpperCase(), ...ev, keepAlbums, minAgeDays, retentionHours});
  },
 });
 writeSupervisorStatus(summary);
 process.exit(summary.state === 'STOPPED' ? 0 : 1);
} finally {
 clearInterval(retentionTimer);
}
