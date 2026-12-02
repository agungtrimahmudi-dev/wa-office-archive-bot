/**
 * WhatsApp sender identity resolution and Drive-safe folder name sanitization.
 */

const INVALID_DRIVE_CHARS = /[/\\:*?"<>|\x00-\x1f\x7f]+/g;
// Keep ASCII + Latin-extended letters/digits, spaces, and basic safe punctuation.
const NON_TEXT_SYMBOLS = /[^\p{L}\p{N}\s._\-(),&]/gu;

/** Normalize Indonesian phone numbers or WA JIDs to `62...` digits, or null for `@lid`/non-phone. */
export function normalizePhone(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /@lid$/i.test(trimmed)) return null;
  const stripped = trimmed.replace(/:\d+@/, '@').replace(/@.*$/, '');
  const digits = stripped.replace(/\D+/g, '');
  if (digits.length < 8) return null;
  if (digits.startsWith('0')) return '62' + digits.slice(1);
  return digits;
}

/** Sanitize a string into a safe single Drive folder/title segment without losing readable words. */
export function sanitizeDriveSegment(raw, {maxLength = 64} = {}) {
  if (typeof raw !== 'string') return '';
  let clean = raw
    .normalize('NFC')
    .replace(INVALID_DRIVE_CHARS, ' ')
    .replace(NON_TEXT_SYMBOLS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s_-]+|[.\s_-]+$/g, '');
  if (!clean || clean === '.' || clean === '..' || !/[A-Za-z0-9\p{L}\p{N}]/u.test(clean)) return '';
  if (clean.length > maxLength) {
    clean = clean.slice(0, maxLength);
    const lastSpace = clean.lastIndexOf(' ');
    if (lastSpace > Math.floor(maxLength * 0.5)) clean = clean.slice(0, lastSpace);
    clean = clean.replace(/[.\s_-]+$/g, '');
  }
  return clean === '.' || clean === '..' ? '' : clean;
}

function findParticipant(sender, participants) {
  if (!sender || !Array.isArray(participants)) return null;
  const bare = sender.replace(/:\d+@/, '@');
  return participants.find(p => p && (p.id === sender || p.id === bare || p.lid === sender || p.lid === bare)) ?? null;
}

/**
 * Resolve the Drive account folder name for a sender:
 * 1. Active override from Sheets `Anggota` roster (matched by `@lid` or normalized phone).
 * 2. Sanitized WhatsApp `pushName` (or participant `name`/`notify`).
 * 3. Safe fallback to normalized phone digits or short sender suffix.
 */
export function resolveAccountFolderName({sender = '', senderPn = null, pushName = '', participants = [], roster = []} = {}) {
  const participant = findParticipant(sender, participants);
  const pnCandidate = senderPn || participant?.jid || (/@s\.whatsapp\.net$/i.test(sender) ? sender : null);
  const phone = normalizePhone(pnCandidate);
  const bareSender = typeof sender === 'string' ? sender.replace(/:\d+@/, '@') : '';

  if (Array.isArray(roster)) {
    const match = roster.find(entry => {
      if (!entry || entry.active === false) return false;
      const lidMatch = entry.lid && (entry.lid === sender || entry.lid === bareSender);
      const phoneMatch = phone && entry.phone && normalizePhone(entry.phone) === phone;
      return Boolean(lidMatch || phoneMatch);
    });
    if (match) {
      const fromRoster = sanitizeDriveSegment(match.name);
      if (fromRoster) return fromRoster;
    }
  }

  for (const rawName of [pushName, participant?.name, participant?.notify]) {
    const clean = sanitizeDriveSegment(rawName);
    if (clean) return clean;
  }

  if (phone) return phone;
  const shortId = bareSender.replace(/@.*/, '').replace(/[^A-Za-z0-9]/g, '').slice(-4) || 'anon';
  return `Anggota_${shortId}`;
}
