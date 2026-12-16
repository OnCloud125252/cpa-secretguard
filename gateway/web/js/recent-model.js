// The list of recent secrets without DOM code, so it can be tested in Node.

const PLACEHOLDER_PREFIX = '[[SECRET_';
const ID_CHARACTERS = /^[A-Z2-7]+$/;

// placeholderCore returns the ID inside a placeholder.
function placeholderCore(placeholder) {
  return placeholder.slice(PLACEHOLDER_PREFIX.length, -2);
}

// searchQuery reads the search text. A placeholder, a part of one, or an ID in
// capitals searches placeholders: the short placeholder is the start of the
// long one, so one prefix finds both. Rule IDs are in small letters, so other
// text searches rule IDs.
export function searchQuery(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const marked = trimmed.startsWith('[') || trimmed.startsWith('SECRET_');
  const core = trimmed.replace(/^\[{0,2}(?:SECRET_?)?/, '').replace(/\]{1,2}$/, '');
  if (marked || ID_CHARACTERS.test(core)) return { kind: 'placeholder', id: core.toUpperCase() };
  return { kind: 'rule', text: trimmed.toLowerCase() };
}

export function filterItems(items, query) {
  if (!query) return items;
  if (query.kind === 'placeholder') return items.filter((item) => placeholderCore(item.id).startsWith(query.id));
  return items.filter((item) => item.rule.toLowerCase().includes(query.text));
}

// maskedValue describes the characters that the plugin kept of a value.
export function maskedValue(item) {
  if (item.head || item.tail) return { shown: true, text: `${item.head}…${item.tail}` };
  if (item.rule === 'private-key') return { shown: false, text: 'Private key' };
  return { shown: false, text: 'Too short to show' };
}

// The opaque fields, grouped by what they hold. why tells why the plugin
// cannot change the field.
const FIELD_KINDS = [
  {
    fields: ['thinking', 'redacted_thinking'],
    label: 'thinking text',
    why: 'Claude signs its thinking text, and the model API rejects a request in which that text changed.',
  },
  {
    fields: ['reasoning', 'reasoning_content', 'reasoning_text', 'reasoning_details'],
    label: 'reasoning text',
    why: 'Providers check reasoning text against the answer that made it, so the plugin never changes it.',
  },
  {
    fields: ['thought'],
    label: 'a thought part',
    why: 'Gemini checks thought parts with a thought signature, and rejects a request in which they changed.',
  },
  {
    fields: ['signature', 'thinkingSignature', 'thoughtSignature', 'thought_signature'],
    label: 'a signature',
    why: 'The model API checks signatures, so the plugin never changes them.',
  },
  {
    fields: ['encrypted_content'],
    label: 'encrypted reasoning',
    why: 'Only the provider can read and check encrypted reasoning, so the plugin never changes it.',
  },
];

function fieldKind(field) {
  return FIELD_KINDS.find((kind) => kind.fields.includes(field)) ?? { label: `the ${field} field`, why: 'The plugin never changes this field.' };
}

// exposure explains a secret that went upstream unchanged. where is short,
// for the row. fields lists each field with its JSON name and why the plugin
// cannot change it.
export function exposure(item) {
  const kinds = [];
  for (const field of item.exposed_in ?? []) {
    const kind = fieldKind(field);
    const known = kinds.find((entry) => entry.kind === kind);
    if (known) known.names.push(field);
    else kinds.push({ kind, names: [field] });
  }
  const labels = kinds.map((entry) => entry.kind.label);
  const where = labels.length ? `In ${labels.join(' and ')} of an earlier answer` : 'In a signed field of an earlier answer';
  return {
    where,
    fields: kinds.map((entry) => ({ label: entry.kind.label, names: entry.names, why: entry.kind.why })),
  };
}
