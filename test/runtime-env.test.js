import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {ensurePrivateDir, resolveGroupSubject, resolvePython, resolveSecretDir, resolveWorkspacePath} from '../src/runtime-env.js';

test('runtime env helpers resolve VPS overrides and keep existing defaults', () => {
 assert.equal(resolveSecretDir({}, {}), 'C:/path/to/credentials');
 assert.equal(resolveSecretDir({BOT_WA_SECRET_DIR: '/opt/bot/secret'}, {secret_dir: '/ignored'}), '/opt/bot/secret');
 assert.equal(resolveSecretDir({}, {secret_dir: '/srv/secret'}), '/srv/secret');

 assert.equal(resolveWorkspacePath('/repo', {}), path.join('/repo', 'config', 'workspace.json'));
 assert.equal(resolveWorkspacePath('/repo', {BOT_WA_WORKSPACE_PATH: '/opt/bot/workspace.json'}), path.resolve('/opt/bot/workspace.json'));

 assert.equal(resolvePython({}, 'win32'), 'C:/Users/agungtm/AppData/Local/hermes/hermes-agent/venv/Scripts/python.exe');
 assert.equal(resolvePython({}, 'linux'), 'python3');
 assert.equal(resolvePython({BOT_WA_PYTHON: '/opt/venv/bin/python'}, 'linux'), '/opt/venv/bin/python');

 assert.equal(resolveGroupSubject({}), 'SIPALING NGODING');
 assert.equal(resolveGroupSubject({group_subject: '  Grup Dokumentasi Kantor  '}), 'Grup Dokumentasi Kantor');
});

test('ensurePrivateDir enforces 0700 on POSIX and fails closed when mode stays broad', () => {
 let mode = 0o755;
 const calls = [];
 const fakeFs = {
  mkdirSync(p, opts) { calls.push(['mkdir', p, opts]); },
  chmodSync(p, m) { calls.push(['chmod', p, m]); mode = m; },
  statSync() { return {mode: 0o040000 | mode}; },
 };
 ensurePrivateDir('/tmp/bot-data', {platform: 'linux', fs: fakeFs});
 assert.deepEqual(calls, [['mkdir', '/tmp/bot-data', {recursive: true, mode: 0o700}], ['chmod', '/tmp/bot-data', 0o700]]);

 const brokenFs = {
  mkdirSync() {},
  chmodSync() {},
  statSync() { return {mode: 0o040755}; },
 };
 assert.throws(() => ensurePrivateDir('/tmp/bot-data', {platform: 'linux', fs: brokenFs}), /^Error: PRIVATE_ACL_FAILED$/);
});
