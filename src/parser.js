export function parseInstruction(raw, categories = []) {
  if (typeof raw !== 'string') throw new TypeError('instruction must be text');
  const match = raw.trim().match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const token = match?.[1] ?? '';
  const category = categories.find(c => c.keyword.toUpperCase() === token.toUpperCase());
  const reason = !token.startsWith('.') ? 'NO_CODE' : !category ? 'UNKNOWN_CODE' : !category.active ? 'DISABLED_CODE' : null;
  return {raw, category: reason ? null : category, description: match?.[2] ?? '', reason};
}
