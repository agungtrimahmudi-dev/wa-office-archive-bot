import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMonthName, sourceDateMakassar} from '../src/month-resolver.js';

// 2026-12-02 11:30:00 WITA (03:30:00 UTC)
const DEC_2_WITA = 1796182200;
// 2026-11-30 23:30:00 UTC -> 2026-12-01 07:30:00 WITA (December in Makassar!)
const NOV_30_UTC_IS_DEC_WITA = 1796081400;

test('sourceDateMakassar formats date in Asia/Makassar timezone', () => {
  assert.equal(sourceDateMakassar(DEC_2_WITA), '2026-12-02');
  assert.equal(sourceDateMakassar(NOV_30_UTC_IS_DEC_WITA), '2026-12-01');
  assert.equal(sourceDateMakassar(null), null);
});

test('resolveMonthName uses single explicit Indonesian month from caption', () => {
  assert.equal(
    resolveMonthName({description: 'dokumentasi november rapat evaluasi', sourceAt: DEC_2_WITA}),
    'November',
  );
  assert.equal(
    resolveMonthName({description: 'pengawasan Desember mustakim tatro', sourceAt: DEC_2_WITA}),
    'Desember',
  );
  assert.equal(
    resolveMonthName({description: 'kegiatan JANUARI lapangan', sourceAt: DEC_2_WITA}),
    'Januari',
  );
});

test('resolveMonthName falls back to sourceAt in WITA when caption has zero or multiple months', () => {
  assert.equal(
    resolveMonthName({description: 'rapat koordinasi lapangan', sourceAt: DEC_2_WITA}),
    'Desember',
  );
  assert.equal(
    resolveMonthName({description: '', sourceAt: NOV_30_UTC_IS_DEC_WITA}),
    'Desember',
  );
  assert.equal(
    resolveMonthName({description: 'rekap November untuk Desember', sourceAt: DEC_2_WITA}),
    'Desember',
  );
});

test('resolveMonthName avoids false substring matches inside ordinary words', () => {
  assert.equal(
    resolveMonthName({description: 'pengawasan di pasar mei-ling', sourceAt: DEC_2_WITA}),
    'Desember',
  );
  assert.equal(
    resolveMonthName({description: 'kunjungan julianto', sourceAt: DEC_2_WITA}),
    'Desember',
  );
});
