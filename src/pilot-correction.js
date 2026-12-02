// Correction requests for an album that is queued but not yet archived.
// A correction is a recorded *request*, never an implicit rewrite: changing the routing of an
// album that already reached Drive is out of scope, and a staged album's snapshot is frozen
// until an operator explicitly decides.
const DECISIONS = ['reject'];

function ensureStore(pilot) {
 if (!Array.isArray(pilot.state.corrections)) pilot.state.corrections = [];
 return pilot.state.corrections;
}

function batchOf(pilot, batchId) {
 return typeof pilot.core?.batches === 'function' ? pilot.core.batches().find(b => b.id === batchId) ?? null : null;
}

/**
 * Record a correction request. Refused outright for a batch that is already archived, so an
 * accidental reply can never silently move an album to another category.
 */
export function requestCorrection(pilot, {batchId, sender, text} = {}) {
 if (typeof batchId !== 'string' || !batchId) return {accepted: false, reason: 'UNKNOWN_BATCH'};
 if (typeof sender !== 'string' || !sender) return {accepted: false, reason: 'UNAUTHORIZED_CORRECTION'};
 if (typeof text !== 'string' || !text.trim()) return {accepted: false, reason: 'EMPTY_CORRECTION'};

 const entry = pilot.queue().find(e => e.batchId === batchId);
 const batch = batchOf(pilot, batchId);
 if (!entry || !batch) return {accepted: false, reason: 'UNKNOWN_BATCH'};

 // Authority: the album owner, or a sender explicitly registered as admin.
 const owner = batch.sender;
 const admin = typeof pilot.core?.isAdmin === 'function' && pilot.core.isAdmin(sender);
 if (sender !== owner && !admin) return {accepted: false, reason: 'UNAUTHORIZED_CORRECTION'};

 // Anything already handed to Drive keeps its category. Re-categorising means a new archive
 // operation, which requires a separate approved checkpoint.
 if (entry.stage === 'COMPLETE' || entry.drive) return {accepted: false, reason: 'BATCH_ALREADY_COMPLETE'};

 const store = ensureStore(pilot);
 const wanted = text.trim();
 // Never duplicate an identical pending request from the same sender.
 const duplicate = store.find(c => c.batchId === batchId && c.sender === sender && c.text === wanted && c.status === 'PENDING');
 if (duplicate) return {accepted: true, applied: false, id: duplicate.id, duplicate: true};

 const request = {
  id: `${batchId}:${store.length + 1}`,
  batchId,
  sender,
  role: sender === owner ? 'OWNER' : 'ADMIN',
  text: wanted,
  requested: wanted,
  status: 'PENDING',
  applied: false,
  at: new Date().toISOString(),
 };
 store.push(request);
 pilot.save();
 return {accepted: true, applied: false, id: request.id, reason: null};
}

/**
 * Operator decision on a recorded request. Only non-destructive decisions are supported here;
 * actually re-routing an already prepared album needs a separate approved re-archive operation.
 */
export function decideCorrection(pilot, {id, decision, operator} = {}) {
 const store = ensureStore(pilot);
 const request = store.find(c => c.id === id);
 if (!request) return {accepted: false, reason: 'UNKNOWN_CORRECTION'};
 if (typeof operator !== 'string' || !operator) return {accepted: false, reason: 'OPERATOR_REQUIRED'};
 if (request.status !== 'PENDING') return {accepted: false, reason: 'ALREADY_DECIDED'};
 if (!DECISIONS.includes(decision)) return {accepted: false, reason: decision === 'apply' ? 'APPLY_NOT_SUPPORTED' : 'INVALID_DECISION'};

 request.status = 'REJECTED';
 request.decision = decision;
 request.operator = operator;
 request.decidedAt = new Date().toISOString();
 pilot.save();
 return {accepted: true, request};
}

export function corrections(pilot) {
 return ensureStore(pilot).map(c => ({...c}));
}
