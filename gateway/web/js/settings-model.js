// The plugin settings as the form edits them. No DOM code here, so the rules
// can be tested in Node.

import { t } from './locale.js';

export const NUMBER_SETTINGS = [
  {
    name: 'max_body_bytes',
    label: t('Largest request body', '最大請求主體', '最大请求主体'),
    unit: t('bytes', '位元組', '字节'),
    fallback: 1073741824,
    help: t('The plugin blocks larger requests. A scan holds about 3 copies of the body.', '外掛會阻擋更大的請求。掃描時約佔用 3 份主體的記憶體。', '插件会阻止更大的请求。扫描时约占用 3 份主体的内存。'),
  },
  {
    name: 'min_length',
    label: t('Shortest secret', '最短機密', '最短机密'),
    unit: t('characters', '個字元', '个字元'),
    fallback: 8,
    help: t('Shorter values are not replaced, because they also match common words.', '較短的值不會被取代，因為它們也會符合常見字詞。', '较短的值不会被替换，因为它们也会符合常见字词。'),
  },
  {
    name: 'scan_cache_entries',
    label: t('Scan cache size', '掃描快取大小', '扫描缓存大小'),
    unit: t('string values', '個字串值', '个字符串值'),
    fallback: 200000,
    help: t('History that is sent again is not scanned again.', '再次送出的歷史內容不會再掃描。', '再次送出的历史内容不会再扫描。'),
  },
  {
    name: 'memory_limit_mib',
    label: t('Memory limit', '記憶體上限', '内存上限'),
    unit: 'MiB',
    fallback: 256,
    help: t(
      'Soft limit for the Go heap of the plugin. Above it, the plugin collects garbage more often.',
      '外掛 Go 堆積的軟性上限。超過上限時，外掛會更頻繁地回收記憶體。',
      '插件 Go 堆积的软性上限。超过上限时，插件会更频繁地回收内存。',
    ),
  },
  {
    name: 'request_ttl_seconds',
    label: t('Request time-to-live', '請求存活時間', '请求存活时间'),
    unit: t('seconds', '秒', '秒'),
    fallback: 3600,
    help: t('The plugin forgets a request with no completion after this idle time.', '請求沒有完成並閒置這麼久後，外掛會忘記它。', '请求没有完成并闲置这么久后，插件会忘记它。'),
  },
];

// The keys that this page owns. Other keys of the plugin object, such as
// enabled and priority, belong to CLIProxyAPI and stay as they are.
export const OWN_KEYS = ['key_file', ...NUMBER_SETTINGS.map((setting) => setting.name), 'show_recent_secrets', 'rules', 'webhooks'];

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

// WEBHOOK_EVENTS are the events that a webhook can get, in the order of
// EventTypes in the notify package.
export const WEBHOOK_EVENTS = [
  {
    name: 'protection_lost',
    label: t('Blocks every request', '阻擋所有請求', '阻止所有请求'),
    help: t('The settings broke, so the plugin blocks every request.', '設定損壞，因此外掛阻擋所有請求。', '设置损坏，因此插件阻止所有请求。'),
  },
  { name: 'protection_restored', label: t('Protects again', '恢復保護', '恢复保护'), help: t('The settings work again.', '設定恢復正常。', '设置恢复正常。') },
  {
    name: 'secrets_sent_unchanged',
    label: t('Secrets sent unchanged', '機密未經取代送出', '机密未经替换送出'),
    help: t('A signed field, such as thinking text, held a secret. Once per secret.', '簽章欄位（例如思考文字）含有機密。每個機密通知一次。', '签章字段（例如思考文字）含有机密。每个机密通知一次。'),
  },
  {
    name: 'values_not_replaced',
    label: t('Values not replaced', '未取代的值', '未替换的值'),
    help: t(
      'A watch rule found a value. Once per value, and only while Show recent secrets is on.',
      '只觀察規則找到一個值。每個值通知一次，且只在「顯示最近的機密」開啟時通知。',
      '只观察规则找到一个值。每个值通知一次，且只在「显示最近的机密」开启时通知。',
    ),
  },
  {
    name: 'requests_blocked',
    label: t('Requests blocked', '請求遭阻擋', '请求遭阻止'),
    help: t('Bad JSON, a large body, or an internal error. One message per minute.', 'JSON 錯誤、主體過大或內部錯誤。每分鐘一則訊息。', 'JSON 错误、主体过大或内部错误。每分钟一则讯息。'),
  },
  {
    name: 'plugin_stopped',
    label: t('Plugin stopped', '外掛已停止', '插件已停止'),
    help: t('A shutdown, or a run that ended without one, such as a kill.', '正常關閉，或沒有正常關閉就結束的執行，例如遭強制終止。', '正常关闭，或没有正常关闭就结束的运行，例如遭强制终止。'),
  },
  { name: 'memory_high', label: t('Memory near the limit', '記憶體接近上限', '内存接近上限'), help: t('90% or more of the memory limit.', '達到記憶體上限的 90% 以上。', '达到内存上限的 90% 以上。') },
  { name: 'memory_normal', label: t('Memory normal', '記憶體恢復正常', '内存恢复正常'), help: t('Below 75% of the memory limit again.', '再次低於記憶體上限的 75%。', '再次低于内存上限的 75%。') },
];

// WEBHOOK_FORMATS are the payload formats. json is the default.
export const WEBHOOK_FORMATS = [
  { value: 'json', label: 'JSON' },
  { value: 'discord', label: 'Discord' },
  { value: 'slack', label: 'Slack' },
];

const ALL_EVENTS = WEBHOOK_EVENTS.map((event) => event.name);

// EMPTY_WEBHOOK is the raw value of a new webhook in the form: every event,
// and no masked values.
export const EMPTY_WEBHOOK = { url: '', format: 'json', events: ALL_EVENTS, show_masked_values: false };

// MAX_WEBHOOK_URL is the longest webhook URL in bytes, as maxURLLength in the
// notify package.
const MAX_WEBHOOK_URL = 2048;

// BAD_ESCAPE finds a % without 2 hex digits. Go rejects one in the host, the
// path, and the fragment, but not in the query.
const BAD_ESCAPE = /%(?![0-9a-f]{2})/i;

// webhookUrlError tells what is wrong with a webhook URL, or returns ''. It
// checks a URL as checkURL in the notify package does, with the same
// messages, so the form shows what the plugin would say.
export function webhookUrlError(text) {
  if (!text.trim()) return t('Enter the URL of the webhook.', '請輸入 Webhook 的 URL。', '请输入 Webhook 的 URL。');
  if (/\s/.test(text)) return t('Remove the spaces from the URL.', '請移除 URL 中的空格。', '请移除 URL 中的空格。');
  if (new TextEncoder().encode(text).length > MAX_WEBHOOK_URL) {
    return t(`The URL is longer than ${MAX_WEBHOOK_URL} characters.`, `URL 超過 ${MAX_WEBHOOK_URL} 個字元。`, `URL 超过 ${MAX_WEBHOOK_URL} 个字元。`);
  }
  // The query is a ? before the first #. A ? in the fragment is part of it.
  const withoutQuery = text.replace(/^([^?#]*)\?[^#]*/, '$1');
  // Go needs the //: without it, a URL such as http:example.com has no host.
  if (/^https?:\/\//i.test(text) && !BAD_ESCAPE.test(withoutQuery)) {
    try {
      if (new URL(text).host) return '';
    } catch {
      // The message below says what a URL needs.
    }
  }
  return t('Enter a URL that starts with https:// or http://.', '請輸入以 https:// 或 http:// 開頭的 URL。', '请输入以 https:// 或 http:// 开头的 URL。');
}

// maskedUrl shows only the scheme and host of a webhook URL, as the status
// does: the path holds the token.
export function maskedUrl(text) {
  try {
    const url = new URL(text);
    if (!url.host) return '…';
    const rest = (url.pathname && url.pathname !== '/') || url.search ? '/…' : '';
    return `${url.protocol}//${url.host}${rest}`;
  } catch {
    return '…';
  }
}

const WHOLE_NUMBER = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/;
const DECIMAL = /^\d+(?:\.\d+)?$/;

// parseWholeNumber accepts digits, with optional spaces, underscores, or
// commas in groups of 3 as thousands separators. An empty text means "use the
// default".
export function parseWholeNumber(text, { minimum = 1 } = {}) {
  const compact = String(text ?? '').trim().replaceAll(/[\s_]/g, '');
  if (!compact) return { value: undefined };
  if (!WHOLE_NUMBER.test(compact)) return { error: t('Enter a whole number, such as 8 or 200,000.', '請輸入整數，例如 8 或 200,000。', '请输入整数，例如 8 或 200,000。') };
  const value = Number(compact.replaceAll(',', ''));
  if (!Number.isSafeInteger(value)) return { error: t('This number is too large.', '這個數字太大。', '这个数字太大。') };
  if (value < minimum) return { error: t(`Enter ${minimum} or more.`, `請輸入 ${minimum} 或更大的數字。`, `请输入 ${minimum} 或更大的数字。`) };
  return { value };
}

export function parseDecimal(text) {
  const compact = String(text ?? '').trim();
  if (!compact) return { value: undefined };
  if (!DECIMAL.test(compact)) return { error: t('Enter a number, such as 3 or 3.5.', '請輸入數字，例如 3 或 3.5。', '请输入数字，例如 3 或 3.5。') };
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
  const webhooks = (Array.isArray(config.webhooks) ? config.webhooks : []).map((webhook) => ({
    url: text(webhook?.url),
    format: text(webhook?.format) || 'json',
    events: Array.isArray(webhook?.events) && webhook.events.length ? webhook.events.map(text) : ALL_EVENTS,
    show_masked_values: webhook?.show_masked_values === true,
  }));
  return { key_file: text(config.key_file), numbers, show_recent_secrets: config.show_recent_secrets === true, rules, webhooks };
}

// parseWebhooks reads the webhooks. A webhook with every event saves no
// events list, so it gets the events of a later version too. Errors name
// webhooks.<index>.<field>.
function parseWebhooks(rawWebhooks, fail) {
  const urls = new Set();
  const webhooks = rawWebhooks.map((raw, index) => {
    const field = (name) => `webhooks.${index}.${name}`;
    const webhook = { url: raw.url.trim() };
    const urlError = webhookUrlError(webhook.url);
    if (urlError) fail(field('url'), urlError);
    else if (urls.has(webhook.url)) fail(field('url'), t('Another webhook has this URL.', '另一個 Webhook 已使用這個 URL。', '另一个 Webhook 已使用这个 URL。'));
    urls.add(webhook.url);
    if (raw.format !== 'json') webhook.format = raw.format;
    const events = ALL_EVENTS.filter((name) => raw.events.includes(name));
    if (!events.length) fail(field('events'), t('Pick one event or more.', '請至少選擇一個事件。', '请至少选择一个事件。'));
    else if (events.length < ALL_EVENTS.length) webhook.events = events;
    if (raw.show_masked_values) webhook.show_masked_values = true;
    return webhook;
  });
  return webhooks.length ? webhooks : undefined;
}

// parseExtraRule reads one extra rule. field names an error field.
function parseExtraRule(raw, field, fail) {
  const rule = { id: raw.id.trim(), regex: raw.regex.trim() };
  if (!rule.id) fail(field('id'), t('Enter a rule ID.', '請輸入規則 ID。', '请输入规则 ID。'));
  else if (rule.id.includes('/')) fail(field('id'), t('A rule ID cannot have a slash.', '規則 ID 不能包含斜線。', '规则 ID 不能包含斜线。'));
  if (!rule.regex) fail(field('regex'), t('Enter a regular expression.', '請輸入正規表示式。', '请输入正规表示式。'));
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
      if (!ruleset.name) fail(field('name'), t('Enter a name.', '請輸入名稱。', '请输入名称。'));
      else if (ruleset.name === 'extra') fail(field('name'), t('The name extra is for the extra rules.', '名稱 extra 保留給額外規則。', '名称 extra 保留给额外规则。'));
      else if (!RULESET_NAME.test(ruleset.name)) {
        fail(
          field('name'),
          t(
            'Use small letters, digits, dots, dashes, and underscores. Start with a letter or a digit.',
            '請使用小寫字母、數字、點、破折號和底線。開頭必須是字母或數字。',
            '请使用小写字母、数字、点、破折号和底线。开头必须是字母或数字。',
          ),
        );
      } else if (names.has(ruleset.name)) fail(field('name'), t('Another ruleset has this name.', '另一個規則集已使用這個名稱。', '另一个规则集已使用这个名称。'));
      names.add(ruleset.name);
      if (rawRuleset.toml.trim()) ruleset.toml = rawRuleset.toml;
      else if (!BUNDLED_RULESETS.includes(ruleset.name)) fail(field('toml'), t('Paste the TOML of the rules.', '請貼上規則的 TOML。', '请贴上规则的 TOML。'));
      const disabled = splitLines(rawRuleset.disabled);
      if (disabled.length) ruleset.disabled = disabled;
      return ruleset;
    });
    const extra = raw.extra.map((rawRule, index) => {
      const rule = parseExtraRule(rawRule, (name) => `rules.${section}.extra.${index}.${name}`, fail);
      if (rule.id && extraIds.has(rule.id)) fail(`rules.${section}.extra.${index}.id`, t('Another extra rule has this ID.', '另一個額外規則已使用這個 ID。', '另一个额外规则已使用这个 ID。'));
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
  settings.webhooks = parseWebhooks(values.webhooks, fail);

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

// TOML_HEADER and TOML_STRING_KEY read the lines of a gitleaks configuration
// that rulesetRules needs: table headers, and id and description keys with a
// basic or a literal string.
const TOML_HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;
const TOML_STRING_KEY = /^\s*(id|description)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/;

function tomlString(text) {
  if (text.startsWith("'")) return text.slice(1, -1);
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(1, -1);
  }
}

// rulesetRules lists the rules of a gitleaks configuration in TOML, in their
// order: [{ id, description }]. It reads only the keys of each [[rules]]
// table, not the keys of its sub-tables such as [[rules.allowlists]]. The
// plugin checks the whole TOML: this list only helps to pick rules.
export function rulesetRules(toml) {
  const rules = [];
  let current = null;
  for (const line of String(toml ?? '').split('\n')) {
    const header = TOML_HEADER.exec(line);
    if (header) {
      current = header[1] === 'rules' && /^\s*\[\[/.test(line) ? { id: '', description: '' } : null;
      if (current) rules.push(current);
      continue;
    }
    const key = current && TOML_STRING_KEY.exec(line);
    if (key) current[key[1]] = tomlString(key[2]);
  }
  return rules.filter((rule) => rule.id);
}

// GENERAL_SETTINGS are the settings on the General card.
const GENERAL_SETTINGS = new Set(['key_file', 'show_recent_secrets', ...NUMBER_SETTINGS.map((setting) => setting.name)]);

// sectionOf returns the card of an error field or a change target: general,
// or a rule section.
export function sectionOf(field) {
  const rule = /^rules\.(\w+)\./.exec(field ?? '');
  if (rule && RULE_SECTIONS.includes(rule[1])) return rule[1];
  if (/^webhooks\./.test(field ?? '')) return 'webhooks';
  return GENERAL_SETTINGS.has(String(field ?? '').split('.')[0]) ? 'general' : null;
}

function numberText(text, unit) {
  const parsed = parseWholeNumber(text);
  if (parsed.error) return String(text).trim();
  if (parsed.value === undefined) return t('default', '預設值', '默认值');
  return `${parsed.value.toLocaleString('en-US')} ${unit}`;
}

function idList(ids) {
  if (ids.length <= 3) return ids.join(', ');
  const shown = ids.slice(0, 3).join(', ');
  return t(`${shown} and ${ids.length - 3} more`, `${shown} 及另外 ${ids.length - 3} 個`, `${shown} 及另外 ${ids.length - 3} 个`);
}

// describeChanges lists the changes from the raw values before to the raw
// values after, in words: [{ section, target, text }]. target is the field
// to show for the change, or null when the change has no field, such as a
// removed ruleset.
export function describeChanges(before, after) {
  const changes = [];
  const add = (section, target, text) => changes.push({ section, target, text });

  const keyBefore = before.key_file.trim();
  const keyAfter = after.key_file.trim();
  if (keyBefore !== keyAfter) {
    add(
      'general',
      'key_file',
      keyAfter ? t(`Key file: ${keyAfter}`, `金鑰檔案：${keyAfter}`, `密钥文件：${keyAfter}`) : t('Key file: the key that the plugin makes', '金鑰檔案：外掛產生的金鑰', '密钥文件：插件产生的密钥'),
    );
  }
  if (before.show_recent_secrets !== after.show_recent_secrets) {
    add(
      'general',
      'show_recent_secrets',
      after.show_recent_secrets ? t('Show recent secrets: on', '顯示最近的機密：開啟', '显示最近的机密：开启') : t('Show recent secrets: off', '顯示最近的機密：關閉', '显示最近的机密：关闭'),
    );
  }
  for (const setting of NUMBER_SETTINGS) {
    const old = numberText(before.numbers[setting.name], setting.unit);
    const next = numberText(after.numbers[setting.name], setting.unit);
    if (old !== next) add('general', setting.name, t(`${setting.label}: ${old} → ${next}`, `${setting.label}：${old} → ${next}`, `${setting.label}：${old} → ${next}`));
  }

  for (const section of RULE_SECTIONS) {
    const prefix = `rules.${section}`;
    const oldRulesets = new Map(before.rules[section].rulesets.map((ruleset) => [ruleset.name.trim(), ruleset]));
    const newNames = new Set();
    after.rules[section].rulesets.forEach((ruleset, index) => {
      const name = ruleset.name.trim();
      const target = (field) => `${prefix}.rulesets.${index}.${field}`;
      newNames.add(name);
      const old = oldRulesets.get(name);
      if (!old) {
        add(section, target('name'), t(`Add ruleset ${name || '(no name)'}`, `新增規則集 ${name || '（無名稱）'}`, `新增规则集 ${name || '（无名称）'}`));
        return;
      }
      const oldToml = old.toml.trim();
      const newToml = ruleset.toml.trim();
      if (oldToml !== newToml) {
        let text = t(`${name}: TOML changed`, `${name}：TOML 已變更`, `${name}：TOML 已变更`);
        if (!newToml) text = t(`${name}: use the bundled rules again`, `${name}：改回使用內建規則`, `${name}：改回使用内建规则`);
        else if (!oldToml) text = t(`${name}: use an edited copy of the bundled rules`, `${name}：使用內建規則的編輯副本`, `${name}：使用内建规则的编辑副本`);
        add(section, target('toml'), text);
      }
      const oldOff = new Set(splitLines(old.disabled));
      const newOff = new Set(splitLines(ruleset.disabled));
      const turnedOff = [...newOff].filter((id) => !oldOff.has(id));
      const turnedOn = [...oldOff].filter((id) => !newOff.has(id));
      if (turnedOff.length) add(section, target('disabled'), t(`${name}: turn off ${idList(turnedOff)}`, `${name}：關閉 ${idList(turnedOff)}`, `${name}：关闭 ${idList(turnedOff)}`));
      if (turnedOn.length) add(section, target('disabled'), t(`${name}: turn on ${idList(turnedOn)}`, `${name}：開啟 ${idList(turnedOn)}`, `${name}：开启 ${idList(turnedOn)}`));
    });
    for (const name of oldRulesets.keys()) {
      if (!newNames.has(name)) add(section, null, t(`Remove ruleset ${name}`, `移除規則集 ${name}`, `移除规则集 ${name}`));
    }

    const oldRules = new Map(before.rules[section].extra.map((rule) => [rule.id.trim(), rule]));
    const newIds = new Set();
    after.rules[section].extra.forEach((rule, index) => {
      const id = rule.id.trim();
      const target = `${prefix}.extra.${index}.id`;
      newIds.add(id);
      const old = oldRules.get(id);
      if (!old || !id) add(section, target, t(`Add extra rule ${id || '(no ID)'}`, `新增額外規則 ${id || '（無 ID）'}`, `新增额外规则 ${id || '（无 ID）'}`));
      else if (!sameExtraRule(old, rule)) add(section, target, t(`Change extra rule ${id}`, `變更額外規則 ${id}`, `变更额外规则 ${id}`));
    });
    for (const id of oldRules.keys()) {
      if (!newIds.has(id)) add(section, null, t(`Remove extra rule ${id}`, `移除額外規則 ${id}`, `移除额外规则 ${id}`));
    }
  }

  const oldWebhooks = new Map(before.webhooks.map((webhook) => [webhook.url.trim(), webhook]));
  const newUrls = new Set();
  after.webhooks.forEach((webhook, index) => {
    const url = webhook.url.trim();
    const target = (field) => `webhooks.${index}.${field}`;
    const name = url ? maskedUrl(url) : t('(no URL)', '（無 URL）', '（无 URL）');
    newUrls.add(url);
    const old = oldWebhooks.get(url);
    if (!old) {
      add('webhooks', target('url'), t(`Add webhook ${name}`, `新增 Webhook ${name}`, `新增 Webhook ${name}`));
      return;
    }
    if (old.format !== webhook.format) add('webhooks', target('format'), t(`${name}: format ${webhook.format}`, `${name}：格式 ${webhook.format}`, `${name}：格式 ${webhook.format}`));
    if (JSON.stringify(ALL_EVENTS.filter((event) => old.events.includes(event))) !== JSON.stringify(ALL_EVENTS.filter((event) => webhook.events.includes(event)))) {
      add('webhooks', target('events'), t(`${name}: change the events`, `${name}：變更事件`, `${name}：变更事件`));
    }
    if (old.show_masked_values !== webhook.show_masked_values) {
      add(
        'webhooks',
        target('show_masked_values'),
        webhook.show_masked_values
          ? t(`${name}: send masked values`, `${name}：傳送遮罩後的值`, `${name}：传送遮罩后的值`)
          : t(`${name}: stop sending masked values`, `${name}：停止傳送遮罩後的值`, `${name}：停止传送遮罩后的值`),
      );
    }
  });
  for (const url of oldWebhooks.keys()) {
    if (!newUrls.has(url)) add('webhooks', null, t(`Remove webhook ${maskedUrl(url)}`, `移除 Webhook ${maskedUrl(url)}`, `移除 Webhook ${maskedUrl(url)}`));
  }
  return changes;
}

// sameExtraRule compares two extra rules as the plugin reads them, also when
// a field has an error.
function sameExtraRule(left, right) {
  const read = (raw) => {
    const errors = [];
    const rule = parseExtraRule(raw, (name) => name, (field) => errors.push(field));
    return JSON.stringify(errors.length ? raw : rule);
  };
  return read(left) === read(right);
}

// changedKeys lists the keys whose values differ between two plugin objects.
export function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])).sort();
}
