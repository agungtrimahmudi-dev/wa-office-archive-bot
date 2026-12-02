// Which album may be archived, decided in exactly one place.
//
// The receiver used to hardcode one keyword (`.SHP`) in four separate spots: queueing,
// processing, the Drive boundary and the acknowledgement target. Four copies of the same
// rule drift apart, and the failure mode is expensive — the album is downloaded first and
// only then refused, so the bytes are spent before the rejection.
//
// Scope follows the verified category table instead: a category is in scope when Sheets
// resolved it, it is active, and its Drive folder is one Core was configured to accept.
// What stays explicitly out is documented as a reason, never as a silent drop.

/** Maximum photos in one album. Also the worker's own limit. */
export const MAX_ALBUM = 10;

/** Batch methods the archive accepts: a whole album, or a single photo on its own. */
const ARCHIVABLE = ['ALBUM', 'SINGLE_IMAGE'];

/** Category prefix used in Drive names: `.VHTS` becomes `VHTS`. */
export function categoryPrefix(keyword) {
  return String(keyword ?? '').replace(/^\./, '').toUpperCase();
}

/**
 * Null when the album may be archived, otherwise the reason it may not.
 * Every caller reports the string; none of them invent their own rule.
 */
export function albumScope({batch, allowedFolders}) {
  if (!batch || !ARCHIVABLE.includes(batch.method)) return 'UNKNOWN_BATCH_METHOD';
  if (!['READY', 'COMPLETED'].includes(batch.status)) return 'ALBUM_NOT_READY';
  if (!Number.isInteger(batch.expected) || batch.expected < 1 || batch.expected > MAX_ALBUM) return 'ALBUM_TOO_LARGE';
  if (!Array.isArray(batch.media) || batch.media.length !== batch.expected) return 'ALBUM_INCOMPLETE';
  const category = batch.snapshot;
  // An album with no resolved category has no destination: guessing one would file the
  // photos into whatever folder happened to be first.
  if (!category || !category.keyword || !category.folderId) return 'UNKNOWN_CATEGORY_FOLDER';
  if (category.active === false) return 'DISABLED_CATEGORY';
  if (!allowedFolders?.has?.(category.folderId)) return 'UNKNOWN_CATEGORY_FOLDER';
  return null;
}
