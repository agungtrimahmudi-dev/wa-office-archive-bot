// Album naming, kept in one place so the receiver, the acknowledgement path and the
// Drive worker can never disagree about what an album is called. Nothing here touches
// the network or the credential boundary.

import {categoryPrefix} from './pilot-scope.js';
import {resolveMonthName, sourceDateMakassar} from './month-resolver.js';
import {resolveAccountFolderName, sanitizeDriveSegment} from './account-naming.js';

function resolvedMedia({batch, receipts, keyOf}) {
  const byKey = new Map((batch?.media ?? []).map(m => [keyOf(m), m]));
  const items = [];
  for (const r of receipts ?? []) {
    const media = byKey.get(r.sourceKey);
    if (!media || !Number.isFinite(media.sourceAt)) return null;
    items.push({r, media, date: sourceDateMakassar(media.sourceAt)});
  }
  return items.length ? items : null;
}

// One source date per album, derived from the media timestamps rather than the machine
// clock. Returns null when receipts, media and dates do not agree, so the caller stops
// instead of inventing a date.
function sourceDate(input) {
  const items = resolvedMedia(input);
  if (!items) return null;
  const dates = new Set(items.map(x => x.date).filter(Boolean));
  return dates.size === 1 ? [...dates][0] : null;
}

function earliestSourceAt(input) {
  const items = resolvedMedia(input);
  if (!items) return null;
  return Math.min(...items.map(x => x.media.sourceAt));
}

// Short, stable discriminator taken from the batch ID, so a replay recomputes the same
// name and reconciles instead of creating a second folder.
function discriminator(batch) {
  const id = String(batch?.id ?? '').replaceAll('-', '');
  if (!/^[0-9a-zA-Z]+$/.test(id) || id.length < 8) return null;
  return id.slice(0, 8).toLowerCase();
}

/** Drive folder name (legacy flat layout): `<CATEGORY>_<source date>_<batch prefix>`. Null when underivable. */
export function albumFolderName(input) {
  const date = sourceDate(input);
  const tag = discriminator(input?.batch);
  const prefix = categoryPrefix(input?.batch?.snapshot?.keyword);
  if (!date || !tag || !/^[A-Z][A-Z0-9_]{0,15}$/.test(prefix)) return null;
  return `${prefix}_${date}_${tag}`;
}

/** File prefix: `<CATEGORY>_<source date>`. Null when underivable. */
export function albumFilePrefix(input) {
  const date = sourceDate(input);
  const prefix = categoryPrefix(input?.batch?.snapshot?.keyword);
  if (!date || !/^[A-Z][A-Z0-9_]{0,15}$/.test(prefix)) return null;
  return `${prefix}_${date}`;
}

/** Sanitize caption description for readable Drive file names. */
export function sanitizeFileTitle(description, {maxLength = 80} = {}) {
  return sanitizeDriveSegment(description, {maxLength});
}

/**
 * Derive hierarchical folder path under the category folder: `[<Bulan>, <Nama Akun WA>]`.
 * Returns null when source dates conflict or category prefix is invalid.
 */
export function albumHierarchySegments({batch, receipts, keyOf, participants = [], roster = []} = {}) {
  const date = sourceDate({batch, receipts, keyOf});
  const prefix = categoryPrefix(batch?.snapshot?.keyword);
  if (!date || !/^[A-Z][A-Z0-9_]{0,15}$/.test(prefix)) return null;
  const sourceAt = earliestSourceAt({batch, receipts, keyOf});
  const month = resolveMonthName({description: batch?.description ?? '', sourceAt});
  if (!month) return null;
  const account = sanitizeDriveSegment(batch?.accountFolder) ||
    resolveAccountFolderName({
      sender: batch?.sender,
      senderPn: batch?.senderPn,
      pushName: batch?.pushName,
      participants,
      roster,
    });
  if (!account) return null;
  return [month, account];
}

/**
 * Compute deterministic, collision-safe readable filenames for an album inside an account folder:
 * - With caption description: `<YYYY-MM-DD>_<caption_bersih>_<001>.<ext>`
 *   (appends `_<batch8>` before `_<001>` if any candidate collides with `existingNames`).
 * - Without description: `<CATEGORY>_<YYYY-MM-DD>_<batch8>_<001>.<ext>`
 */
export function albumFileNames({batch, receipts, keyOf, existingNames = []} = {}) {
  const items = resolvedMedia({batch, receipts, keyOf});
  const date = sourceDate({batch, receipts, keyOf});
  const tag = discriminator(batch);
  const prefix = categoryPrefix(batch?.snapshot?.keyword);
  if (!items || !date || !tag || !/^[A-Z][A-Z0-9_]{0,15}$/.test(prefix)) {
    throw Error('SOURCE_DATE_CONFLICT');
  }

  const sorted = [...items].sort(
    (a, b) => a.media.sourceAt - b.media.sourceAt || String(a.r.sourceKey).localeCompare(String(b.r.sourceKey)),
  );
  const title = sanitizeFileTitle(batch?.description ?? '');
  const existing = new Set(existingNames);

  const buildNames = (base) =>
    sorted.map(({r}, idx) => ({
      ...r,
      name: `${base}_${String(idx + 1).padStart(3, '0')}.${r.extension}`,
    }));

  if (!title) {
    return buildNames(`${prefix}_${date}_${tag}`);
  }

  const primaryBase = `${date}_${title}`;
  const primary = buildNames(primaryBase);
  if (primary.some(entry => existing.has(entry.name))) {
    return buildNames(`${primaryBase}_${tag}`);
  }
  return primary;
}
