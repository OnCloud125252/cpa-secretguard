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

// The keys that this page owns. Other keys of the plugin object, such as
// enabled and priority, belong to CLIProxyAPI and stay as they are.
export const OWN_KEYS = ['key_file', ...NUMBER_SETTINGS.map((setting) => setting.name), 'show_recent_secrets', 'rules'];

// RULE_SECTIONS are the kinds of rules, by what they do with a value.
export const RULE_SECTIONS = ['replace', 'allow', 'watch'];

// BUNDLED_RULESETS come with the plugin. A ruleset with one of these names
// and no TOML uses the bundled rules.
export const BUNDLED_RULESETS = ['gitleaks', 'secretguard', 'secretguard-watch'];

// DEFAULT_RULESETS are the rulesets of each section when the settings name
// none. They match DefaultReplace and DefaultWatch in the detect package.
export const DEFAULT_RULESETS = { replace: ['gitleaks', 'secretguard'], allow: [], watch: ['secretguard-watch'] };

// RULESET_NAME is the form of a ruleset name, as CheckRulesetName in the
// detect package checks it. extra is the name in the keys of extra rules.
const RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// EMPTY_RULESET is the raw text of a new ruleset in the form.
export const EMPTY_RULESET = { name: '', toml: '', disabled: '' };

// EMPTY_RULE is the raw text of a new extra rule in the form.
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
  const text = (value) => (value === undefined || value === null ? '' : String(value));
  const rules = {};
  for (const section of RULE_SECTIONS) {
    const settings = config.rules?.[section] ?? {};
    const rulesets = Array.isArray(settings.rulesets) ? settings.rulesets : DEFAULT_RULESETS[section].map((name) => ({ name }));
    rules[section] = {
      rulesets: rulesets.map((ruleset) => ({
        name: text(ruleset.name),
        toml: text(ruleset.toml),
        disabled: Array.isArray(ruleset.disabled) ? ruleset.disabled.join('\n') : '',
      })),
      extra: (Array.isArray(settings.extra) ? settings.extra : []).map((rule) => ({
        id: text(rule.id),
        regex: text(rule.regex),
        keywords: Array.isArray(rule.keywords) ? rule.keywords.join(', ') : '',
        secret_group: text(rule.secret_group),
        entropy: text(rule.entropy),
      })),
    };
  }
  return { key_file: text(config.key_file), numbers, show_recent_secrets: config.show_recent_secrets === true, rules };
}

// parseExtraRule reads one extra rule. field names an error field.
function parseExtraRule(raw, field, fail) {
  const rule = { id: raw.id.trim(), regex: raw.regex.trim() };
  if (!rule.id) fail(field('id'), 'Enter a rule ID.');
  else if (rule.id.includes('/')) fail(field('id'), 'A rule ID cannot have a slash.');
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
}

// parseRules reads the rules of each section. A section keeps only what
// differs from its defaults, so the plugin picks up new default rulesets of a
// later version. Errors name rules.<section>.rulesets.<index>.<field> and
// rules.<section>.extra.<index>.<field>.
function parseRules(rawRules, fail) {
  const rules = {};
  const names = new Set();
  const extraIds = new Set();
  for (const section of RULE_SECTIONS) {
    const raw = rawRules[section];
    const rulesets = raw.rulesets.map((rawRuleset, index) => {
      const field = (name) => `rules.${section}.rulesets.${index}.${name}`;
      const ruleset = { name: rawRuleset.name.trim() };
      if (!ruleset.name) fail(field('name'), 'Enter a name.');
      else if (ruleset.name === 'extra') fail(field('name'), 'The name extra is for the extra rules.');
      else if (!RULESET_NAME.test(ruleset.name)) fail(field('name'), 'Use small letters, digits, dots, dashes, and underscores. Start with a letter or a digit.');
      else if (names.has(ruleset.name)) fail(field('name'), 'Another ruleset has this name.');
      names.add(ruleset.name);
      if (rawRuleset.toml.trim()) ruleset.toml = rawRuleset.toml;
      else if (!BUNDLED_RULESETS.includes(ruleset.name)) fail(field('toml'), 'Paste the TOML of the rules.');
      const disabled = splitLines(rawRuleset.disabled);
      if (disabled.length) ruleset.disabled = disabled;
      return ruleset;
    });
    const extra = raw.extra.map((rawRule, index) => {
      const rule = parseExtraRule(rawRule, (name) => `rules.${section}.extra.${index}.${name}`, fail);
      if (rule.id && extraIds.has(rule.id)) fail(`rules.${section}.extra.${index}.id`, 'Another extra rule has this ID.');
      extraIds.add(rule.id);
      return rule;
    });
    const isDefault = JSON.stringify(rulesets) === JSON.stringify(DEFAULT_RULESETS[section].map((name) => ({ name })));
    const settings = {};
    if (!isDefault) settings.rulesets = rulesets;
    if (extra.length) settings.extra = extra;
    if (Object.keys(settings).length) rules[section] = settings;
  }
  return Object.keys(rules).length ? rules : undefined;
}

// parseSettings turns raw field text into plugin settings. An empty field
// gives undefined: the key is removed and the plugin uses its default. Errors
// name their field: a setting name, or a field of a ruleset or extra rule.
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

  // Off is the default, so off removes the key.
  settings.show_recent_secrets = values.show_recent_secrets ? true : undefined;
  settings.rules = parseRules(values.rules, fail);

  return { settings, errors };
}

// disabledRuleKeys returns the keys, <ruleset>/<rule ID>, of the replace
// rules that the raw values turn off.
export function disabledRuleKeys(values) {
  return new Set(values.rules.replace.rulesets.flatMap((ruleset) => splitLines(ruleset.disabled).map((id) => `${ruleset.name.trim()}/${id}`)));
}

// splitRuleKey returns the ruleset name and rule ID of a rule key.
export function splitRuleKey(key) {
  const slash = key.indexOf('/');
  return slash < 0 ? { ruleset: '', id: key } : { ruleset: key.slice(0, slash), id: key.slice(slash + 1) };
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
