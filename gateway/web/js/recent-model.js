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

// seenIn keeps the items that a request held in the pinned time: from, and
// before to, in Unix seconds.
export function seenIn(items, pinned) {
  if (!pinned) return items;
  return items.filter((item) => (item.seen_minutes ?? []).some((minute) => minute >= pinned.from && minute < pinned.to));
}

// pinnedTooOld tells whether the pinned time is older than the list keeps.
export function pinnedTooOld(pinned, nowSeconds, idleSeconds) {
  return Boolean(pinned) && pinned.to <= Math.floor(nowSeconds / 60) * 60 - idleSeconds;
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

// exposure explains a secret that went upstream unchanged: each kind of field
// that held it, with the JSON names and why the plugin cannot change it.
export function exposure(item) {
  const kinds = [];
  for (const field of item.exposed_in ?? []) {
    const kind = fieldKind(field);
    const known = kinds.find((entry) => entry.kind === kind);
    if (known) known.names.push(field);
    else kinds.push({ kind, names: [field] });
  }
  return { fields: kinds.map((entry) => ({ label: entry.kind.label, names: entry.names, why: entry.kind.why })) };
}

// STATES are the filters of the list, by state of a row.
export const STATES = [
  { key: 'all', label: 'All' },
  { key: 'exposed', label: 'Sent unchanged' },
  { key: 'not_replaced', label: 'Not replaced' },
  { key: 'replaced', label: 'Replaced' },
];

export function stateOf(item) {
  if (item.exposed) return 'exposed';
  if (item.not_replaced) return 'not_replaced';
  return 'replaced';
}

export function withState(items, state) {
  return state === 'all' ? items : items.filter((item) => stateOf(item) === state);
}

const BUILT_IN_WATCH = {
  'watch-assignment': 'It comes after a key name that sounds like a secret, such as PASSWORD= or api_key:.',
  'watch-high-entropy': 'It is a long random string, as generated keys are.',
};

// missReason explains a value that went upstream because no rule replaced it.
// why says what found it, fix says what to do if it is a secret.
export function missReason(item) {
  switch (item.not_replaced) {
    case 'allowed':
      return {
        why: `The rule ${item.rule} found it, but it fully matches the allowed value ${item.detail}.`,
        fix: 'Make the allowed value narrower on the Settings tab.',
      };
    case 'too_short':
      return {
        why: `The rule ${item.rule} found it, but it is shorter than the shortest secret (min_length).`,
        fix: 'Lower min_length on the Settings tab. A low value also replaces short words.',
      };
    case 'rule_off':
      return {
        why: `The rule ${item.rule} found it, but the settings turn this rule off.`,
        fix: 'Turn the rule on again.',
      };
    default:
      return {
        why: BUILT_IN_WATCH[item.rule] ?? `Your watch rule ${item.rule} found it.`,
        fix: 'Add an extra rule that finds it, so the plugin replaces it from now on.',
      };
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// suggestedRule returns the raw text of an extra rule that finds the values
// after the key name of an item, or null without a key name.
export function suggestedRule(item) {
  if (!item.context) return null;
  const id = `${item.context.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'key'}-value`;
  return {
    id,
    regex: `${escapeRegExp(item.context)}["']?\\s*[:=]\\s*["']?([^\\s"']+)`,
    keywords: item.context.toLowerCase(),
    secret_group: '1',
    entropy: '',
  };
}
