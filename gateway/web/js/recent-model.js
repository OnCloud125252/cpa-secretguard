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
