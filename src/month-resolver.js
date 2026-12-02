/**
 * Indonesian month name and Asia/Makassar source-date resolution helpers.
 */

export const MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const MONTH_INDEX = new Map(MONTH_NAMES.map((name, i) => [name.toLowerCase(), i]));
const MONTH_PATTERN = new RegExp(
  `(?:^|[^A-Za-z0-9-])(${MONTH_NAMES.map(m => m.toLowerCase()).join('|')})(?=$|[^A-Za-z0-9-])`,
  'gi',
);
const DATE_FMT = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Makassar'});
const MONTH_NUM_FMT = new Intl.DateTimeFormat('en-US', {timeZone: 'Asia/Makassar', month: 'numeric'});

/** Format an epoch-seconds timestamp as `YYYY-MM-DD` in Asia/Makassar (WITA). */
export function sourceDateMakassar(sourceAt) {
  if (!Number.isFinite(sourceAt)) return null;
  return DATE_FMT.format(new Date(sourceAt * 1000));
}

/**
 * Resolve folder month (`Januari`..`Desember`):
 * - Uses explicit month name from caption/reply when exactly one distinct month appears.
 * - Falls back to `sourceAt` (Asia/Makassar) when zero or multiple months appear.
 */
export function resolveMonthName({description = '', sourceAt = null} = {}) {
  if (typeof description === 'string' && description.trim()) {
    const found = new Set();
    for (const m of description.matchAll(MONTH_PATTERN)) {
      const idx = MONTH_INDEX.get(m[1].toLowerCase());
      if (idx !== undefined) found.add(MONTH_NAMES[idx]);
    }
    if (found.size === 1) return [...found][0];
  }
  if (!Number.isFinite(sourceAt)) return null;
  const num = Number(MONTH_NUM_FMT.format(new Date(sourceAt * 1000)));
  return Number.isInteger(num) && num >= 1 && num <= 12 ? MONTH_NAMES[num - 1] : null;
}
