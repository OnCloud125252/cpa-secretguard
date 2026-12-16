// The plugin settings as the form edits them. No DOM code here, so the rules
// can be tested in Node.

export const NUMBER_SETTINGS = [
  {
    name: 'max_body_bytes',
    label: 'Largest request body',
    unit: 'bytes',
    fallback: 1073741824,
    help: 'The plugin blocks larger requests. A scan holds about 3 copies of the body.',
  },
  {
    name: 'min_length',
    label: 'Shortest secret',
    unit: 'characters',
    fallback: 8,
    help: 'Shorter values are not replaced, because they also match common words.',
  },
  {
    name: 'scan_cache_entries',
    label: 'Scan cache size',
    unit: 'string values',
    fallback: 200000,
    help: 'History that is sent again is not scanned again.',
  },
  {
    name: 'memory_limit_mib',
    label: 'Memory limit',
    unit: 'MiB',
    fallback: 256,
    help: 'Soft limit for the Go heap of the plugin. Above it, the plugin collects garbage more often.',
  },
  {
    name: 'request_ttl_seconds',
    label: 'Request time-to-live',
    unit: 'seconds',
    fallback: 3600,
    help: 'The plugin forgets a request with no completion after this idle time.',
  },
];

export const LIST_SETTINGS = ['allow', 'disabled_rules'];

// The keys that this page owns. Other keys of the plugin object, such as
// enabled and priority, belong to CLIProxyAPI and stay as they are.
export const OWN_KEYS = ['key_file', ...NUMBER_SETTINGS.map((setting) => setting.name), ...LIST_SETTINGS, 'extra_rules', 'show_recent_secrets', 'watch_rules'];

// RULE_LISTS are the settings that hold rules in gitleaks terms, with the
// name that their errors use.
export const RULE_LISTS = [
  { name: 'extra_rules', noun: 'extra rule' },
  { name: 'watch_rules', noun: 'watch rule' },
];

// EMPTY_RULE is the raw text of a new rule in the form.
export const EMPTY_RULE = { id: '', regex: '', keywords: '', secret_group: '', entropy: '' };

const WHOLE_NUMBER = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/;
const DECIMAL = /^\d+(?:\.\d+)?$/;

// parseWholeNumber accepts digits, with optional spaces, underscores, or
// commas in groups of 3 as thousands separators. An empty text means "use the
// default".
export function parseWholeNumber(text, { minimum = 1 } = {}) {
  const compact = String(text ?? '').trim().replaceAll(/[\s_]/g, '');
  if (!compact) return { value: undefined };
  if (!WHOLE_NUMBER.test(compact)) return { error: 'Enter a whole number, such as 8 or 200,000.' };
  const value = Number(compact.replaceAll(',', ''));
  if (!Number.isSafeInteger(value)) return { error: 'This number is too large.' };
  if (value < minimum) return { error: `Enter ${minimum} or more.` };
  return { value };
}

export function parseDecimal(text) {
  const compact = String(text ?? '').trim();
  if (!compact) return { value: undefined };
  if (!DECIMAL.test(compact)) return { error: 'Enter a number, such as 3 or 3.5.' };
  return { value: Number(compact) };
}

export function splitLines(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function splitKeywords(text) {
  return String(text ?? '')
    .split(',')
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

// formValues returns the raw text of each field for a plugin object, in the
// shape that parseSettings reads.
export function formValues(config) {
  const numbers = {};
  for (const setting of NUMBER_SETTINGS) {
    numbers[setting.name] = config[setting.name] === undefined ? '' : String(config[setting.name]);
  }
  const list = (value) => (Array.isArray(value) ? value.join('\n') : '');
  const text = (value) => (value === undefined || value === null ? '' : String(value));
  return {
    key_file: text(config.key_file),
    numbers,
    lists: { allow: list(config.allow), disabled_rules: list(config.disabled_rules) },
    show_recent_secrets: config.show_recent_secrets === true,
    ...Object.fromEntries(
      RULE_LISTS.map(({ name }) => [
        name,
        (Array.isArray(config[name]) ? config[name] : []).map((rule) => ({
          id: text(rule.id),
          regex: text(rule.regex),
          keywords: Array.isArray(rule.keywords) ? rule.keywords.join(', ') : '',
          secret_group: text(rule.secret_group),
          entropy: text(rule.entropy),
        })),
      ]),
    ),
  };
}

// parseRules reads one list of rules. Its errors name extra_rules.<index>.<field>
// or watch_rules.<index>.<field>.
function parseRules({ name, noun }, rawRules, fail) {
  const rules = rawRules.map((raw, index) => {
    const field = (key) => `${name}.${index}.${key}`;
    const rule = { id: raw.id.trim(), regex: raw.regex.trim() };
    if (!rule.id) fail(field('id'), 'Enter a rule ID.');
    if (!rule.regex) fail(field('regex'), 'Enter a regular expression.');
    const group = parseWholeNumber(raw.secret_group, { minimum: 0 });
    if (group.error) fail(field('secret_group'), group.error);
    else if (group.value) rule.secret_group = group.value;
    const keywords = splitKeywords(raw.keywords);
    if (keywords.length) rule.keywords = keywords;
    const entropy = parseDecimal(raw.entropy);
    if (entropy.error) fail(field('entropy'), entropy.error);
    else if (entropy.value) rule.entropy = entropy.value;
    return rule;
  });
  const seen = new Set();
  rules.forEach((rule, index) => {
    if (!rule.id) return;
    if (seen.has(rule.id)) fail(`${name}.${index}.id`, `Another ${noun} has this ID.`);
    seen.add(rule.id);
  });
  return rules.length ? rules : undefined;
}

// parseSettings turns raw field text into plugin settings. An empty field
// gives undefined: the key is removed and the plugin uses its default. Errors
// name their field: a setting name, or <rule list>.<index>.<field>.
export function parseSettings(values) {
  const settings = {};
  const errors = [];
  const fail = (field, message) => errors.push({ field, message });

  settings.key_file = values.key_file.trim() || undefined;

  for (const setting of NUMBER_SETTINGS) {
    const parsed = parseWholeNumber(values.numbers[setting.name]);
    if (parsed.error) fail(setting.name, parsed.error);
    else settings[setting.name] = parsed.value;
  }

  for (const name of LIST_SETTINGS) {
    const lines = splitLines(values.lists[name]);
    settings[name] = lines.length ? lines : undefined;
  }

  for (const list of RULE_LISTS) settings[list.name] = parseRules(list, values[list.name], fail);
  // Off is the default, so off removes the key.
  settings.show_recent_secrets = values.show_recent_secrets ? true : undefined;

  return { settings, errors };
}

// mergeSettings applies the settings to the plugin object. Only the page's own
// keys change: an undefined value removes its key.
export function mergeSettings(current, settings) {
  const next = { ...current };
  for (const name of OWN_KEYS) {
    if (!(name in settings)) continue;
    if (settings[name] === undefined) delete next[name];
    else next[name] = settings[name];
  }
  return next;
}

// sameValues tells whether two sets of raw field text give the same settings.
// It compares parsed settings when both parse, so "8" and " 8 " are equal, and
// it compares the text when one of them has errors.
export function sameValues(left, right) {
  const parsedLeft = parseSettings(left);
  const parsedRight = parseSettings(right);
  if (parsedLeft.errors.length || parsedRight.errors.length) return JSON.stringify(left) === JSON.stringify(right);
  return JSON.stringify(parsedLeft.settings) === JSON.stringify(parsedRight.settings);
}

// withRuleDisabled adds a rule ID to the text of the turned-off rules, or
// removes every line with it. Other lines stay as they are.
export function withRuleDisabled(text, id, disabled) {
  const lines = String(text ?? '').split('\n');
  const kept = lines.filter((line) => line.trim() !== id);
  if (disabled) {
    while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
    kept.push(id);
  }
  return kept.join('\n');
}

// changedKeys lists the keys whose values differ between two plugin objects.
export function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])).sort();
}
