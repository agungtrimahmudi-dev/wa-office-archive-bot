import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizePhone, sanitizeDriveSegment, resolveAccountFolderName} from '../src/account-naming.js';

test('normalizePhone normalizes local 08xx, +62, and WhatsApp JID formats', () => {
  assert.equal(normalizePhone('0823-4969-9393'), '6282349699393');
  assert.equal(normalizePhone('+62 823 4969 9393'), '6282349699393');
  assert.equal(normalizePhone('6282349699393@s.whatsapp.net'), '6282349699393');
  assert.equal(normalizePhone('6282349699393:4@s.whatsapp.net'), '6282349699393');
  assert.equal(normalizePhone('190941445025867@lid'), null);
});

test('sanitizeDriveSegment removes emojis, path separators, and dot-only traps', () => {
  assert.equal(sanitizeDriveSegment('  Pak Hendri 😊  '), 'Pak Hendri');
  assert.equal(sanitizeDriveSegment('Hendri / Office: Tim*1'), 'Hendri Office Tim 1');
  assert.equal(sanitizeDriveSegment('..'), '');
  assert.equal(sanitizeDriveSegment('.'), '');
  assert.equal(sanitizeDriveSegment('...😊...'), '');
});

test('resolveAccountFolderName prioritizes Sheets Anggota roster over pushName', () => {
  const roster = [
    {phone: '6282349699393', lid: '', name: 'Pak Hendri', active: true},
    {phone: '6281111111111', lid: '190941445025867@lid', name: 'Mustakim', active: true},
  ];
  assert.equal(
    resolveAccountFolderName({
      sender: '999999@lid',
      senderPn: '6282349699393@s.whatsapp.net',
      pushName: 'Hendri Aja',
      roster,
    }),
    'Pak Hendri',
  );
  assert.equal(
    resolveAccountFolderName({
      sender: '190941445025867@lid',
      pushName: 'Tatro',
      roster,
    }),
    'Mustakim',
  );
});

test('resolveAccountFolderName resolves @lid via group participants and falls back to pushName', () => {
  const participants = [
    {id: '190941445025867@lid', lid: '190941445025867@lid', jid: '6282349699393@s.whatsapp.net', notify: 'Hendri WA'},
  ];
  const roster = [{phone: '6282349699393', lid: '', name: 'Hendri', active: true}];
  assert.equal(
    resolveAccountFolderName({sender: '190941445025867@lid', participants, roster}),
    'Hendri',
  );
  assert.equal(
    resolveAccountFolderName({sender: '259154149134393@lid', pushName: 'La Ode Budi', participants, roster}),
    'La Ode Budi',
  );
});

test('resolveAccountFolderName falls back cleanly when pushName is missing or punctuation-only', () => {
  assert.equal(
    resolveAccountFolderName({sender: '259154149134393@lid', senderPn: '6285212345678@s.whatsapp.net', pushName: '...'}),
    '6285212345678',
  );
  assert.equal(
    resolveAccountFolderName({sender: '259154149134393@lid', pushName: '😊'}),
    'Anggota_4393',
  );
});
