// The list of recent secrets without DOM code, so it can be tested in Node.

import { formatNumber } from './format.js';
import { t } from './locale.js';

const PLACEHOLDER_PREFIX = '[[SECRET_';
const ID_CHARACTERS = /^[A-Z2-7]+$/;
const SHORT_ID_LENGTH = 8;
const ID_LABEL = /^ID\s+/;

// placeholderCore returns the ID inside a placeholder.
function placeholderCore(placeholder) {
  return placeholder.slice(PLACEHOLDER_PREFIX.length, -2);
}

// shortId returns the short ID of an item, such as ABCD2345. A value that no
// rule replaced has no placeholder, so the page and the webhooks name it by
// this ID.
export function shortId(item) {
  return placeholderCore(item.id).slice(0, SHORT_ID_LENGTH);
}

// searchQuery reads the search text. A placeholder, a part of one, or an ID in
// capitals searches placeholders: the short placeholder is the start of the
// long one, so one prefix finds both. An ID can have the label of the
// webhooks, as in "ID ABCD2345". Rule keys, such as gitleaks/github-pat, are
// in small letters, so other text searches rule keys.
export function searchQuery(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const labeled = ID_LABEL.test(trimmed);
  const marked = labeled || trimmed.startsWith('[') || trimmed.startsWith('SECRET_');
  const core = trimmed.replace(ID_LABEL, '').replace(/^\[{0,2}(?:SECRET_?)?/, '').replace(/\]{1,2}$/, '');
  if (marked || ID_CHARACTERS.test(core)) return { kind: 'placeholder', id: core.toUpperCase() };
  return { kind: 'rule', text: trimmed.toLowerCase() };
}

export function filterItems(items, query) {
  if (!query) return items;
  if (query.kind === 'placeholder') return items.filter((item) => placeholderCore(item.id).startsWith(query.id));
  return items.filter((item) => item.rule.toLowerCase().includes(query.text));
}

// seenIn keeps the items that a request held in the pinned time. The plugin
// marks them in_window when the list is asked for that time. Older than 48
// hours, it knows whole hours only, as the charts do.
export function seenIn(items, pinned) {
  if (!pinned) return items;
  return items.filter((item) => item.in_window);
}

// sameWindow tells whether a list asked for window holds the marks of pinned.
export function sameWindow(window, pinned) {
  return (window ?? null) === null ? !pinned : Boolean(pinned) && window.from === pinned.from && window.to === pinned.to;
}

// pinnedBeforeList tells whether the pinned time ends before the list
// started, in Unix seconds: the list has nothing of that time.
export function pinnedBeforeList(pinned, sinceSeconds) {
  return Boolean(pinned) && pinned.to <= Math.floor(sinceSeconds / 60) * 60;
}

// droppedText names the rows that full kinds dropped, or returns ''.
export function droppedText(dropped, limits) {
  const parts = [
    [dropped?.exposed, limits?.exposed, t('sent unchanged', '原樣送出', '原样送出')],
    [dropped?.replaced, limits?.replaced, t('replaced', '已取代', '已替换')],
    [dropped?.not_replaced, limits?.not_replaced, t('not replaced', '未取代', '未替换')],
  ]
    .filter(([count]) => count > 0)
    .map(([count, limit, label]) =>
      t(`${formatNumber(count)} ${label} (it keeps ${formatNumber(limit)})`, `${label} ${formatNumber(count)} 列（上限 ${formatNumber(limit)} 列）`, `${label} ${formatNumber(count)} 列（上限 ${formatNumber(limit)} 列）`),
    );
  if (parts.length === 0) return '';
  return t(`The list was full, so it dropped the rows seen least recently: ${parts.join(', ')}.`, `清單已滿，因此移除了最久未出現的列：${parts.join('、')}。`, `清单已满，因此移除了最久未出现的列：${parts.join('、')}。`);
}

// maskedValue describes the characters that the plugin kept of a value.
export function maskedValue(item) {
  if (item.head || item.tail) return { shown: true, text: `${item.head}…${item.tail}` };
  // The plugin keeps no characters of a PEM block: its ends are fixed lines.
  if (/(?:^|\/)private-key$/.test(item.rule)) return { shown: false, text: t('Private key', '私密金鑰', '私密密钥') };
  return { shown: false, text: t('Too short to show', '太短，無法顯示', '太短，无法显示') };
}

// The opaque fields, grouped by what they hold. why tells why the plugin
// cannot change the field.
const FIELD_KINDS = [
  {
    fields: ['thinking', 'redacted_thinking'],
    label: t('thinking text', '思考文字', '思考文字'),
    why: t('Claude signs its thinking text, and the model API rejects a request in which that text changed.', 'Claude 會為思考文字簽章，若文字有變更，模型 API 會拒絕該請求。', 'Claude 会为思考文字签章，若文字有变更，模型 API 会拒绝该请求。'),
  },
  {
    fields: ['reasoning', 'reasoning_content', 'reasoning_text', 'reasoning_details'],
    label: t('reasoning text', '推理文字', '推理文字'),
    why: t('Providers check reasoning text against the answer that made it, so the plugin never changes it.', '供應商會將推理文字與產生它的回答比對，因此外掛不會變更它。', '供应商会将推理文字与产生它的回答比对，因此插件不会变更它。'),
  },
  {
    fields: ['thought'],
    label: t('a thought part', '思考區塊', '思考区块'),
    why: t('Gemini checks thought parts with a thought signature, and rejects a request in which they changed.', 'Gemini 會用思考簽章檢查思考區塊，若區塊有變更，會拒絕該請求。', 'Gemini 会用思考签章检查思考区块，若区块有变更，会拒绝该请求。'),
  },
  {
    fields: ['signature', 'thinkingSignature', 'thoughtSignature', 'thought_signature'],
    label: t('a signature', '簽章', '签章'),
    why: t('The model API checks signatures, so the plugin never changes them.', '模型 API 會檢查簽章，因此外掛不會變更它。', '模型 API 会检查签章，因此插件不会变更它。'),
  },
  {
    fields: ['encrypted_content'],
    label: t('encrypted reasoning', '加密推理', '加密推理'),
    why: t('Only the provider can read and check encrypted reasoning, so the plugin never changes it.', '只有供應商能讀取並檢查加密推理，因此外掛不會變更它。', '只有供应商能读取并检查加密推理，因此插件不会变更它。'),
  },
];

function fieldKind(field) {
  return (
    FIELD_KINDS.find((kind) => kind.fields.includes(field)) ?? {
      label: t(`the ${field} field`, `${field} 欄位`, `${field} 字段`),
      why: t('The plugin never changes this field.', '外掛不會變更此欄位。', '插件不会变更此字段。'),
    }
  );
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
  { key: 'all', label: t('All', '全部', '全部') },
  { key: 'exposed', label: t('Sent unchanged', '原樣送出', '原样送出') },
  { key: 'not_replaced', label: t('Not replaced', '未取代', '未替换') },
  { key: 'replaced', label: t('Replaced', '已取代', '已替换') },
];

export function stateOf(item) {
  if (item.exposed) return 'exposed';
  if (item.not_replaced) return 'not_replaced';
  return 'replaced';
}

export function withState(items, state) {
  return state === 'all' ? items : items.filter((item) => stateOf(item) === state);
}

const BUNDLED_WATCH = {
  'secretguard-watch/assignment': t(
    'It comes after a key name that sounds like a secret, such as PASSWORD= or api_key:.',
    '它出現在看似機密的鍵名之後，例如 PASSWORD= 或 api_key:。',
    '它出现在看似机密的键名之后，例如 PASSWORD= 或 api_key:。',
  ),
  'secretguard-watch/high-entropy': t('It is a long random string, as generated keys are.', '它是一段很長的隨機字串，就像產生的金鑰。', '它是一段很长的随机字符串，就像产生的密钥。'),
};

// missReason explains a value that went upstream because no rule replaced it.
// why says what found it, fix says what to do if it is a secret.
export function missReason(item) {
  switch (item.not_replaced) {
    case 'too_short':
      return {
        why: t(
          `The rule ${item.rule} found it, but it is shorter than the shortest secret (min_length).`,
          `規則 ${item.rule} 找到了它，但它比最短機密長度（min_length）還短。`,
          `规则 ${item.rule} 找到了它，但它比最短机密长度（min_length）还短。`,
        ),
        fix: t('Lower min_length on the Settings tab. A low value also replaces short words.', '在「設定」分頁調低 min_length。值太低也會取代短字詞。', '在「设置」标签页调低 min_length。值太低也会替换短字词。'),
      };
    case 'rule_off':
      return {
        why: t(`The replace rule ${item.rule} found it, but the settings turn this rule off.`, `取代規則 ${item.rule} 找到了它，但設定已關閉此規則。`, `替换规则 ${item.rule} 找到了它，但设置已关闭此规则。`),
        fix: t('Turn the rule on again.', '重新開啟此規則。', '重新开启此规则。'),
      };
    default:
      return {
        why: BUNDLED_WATCH[item.rule] ?? t(`The watch rule ${item.rule} found it.`, `監看規則 ${item.rule} 找到了它。`, `监看规则 ${item.rule} 找到了它。`),
        fix: t('Add a replace rule that finds it, so the plugin replaces it from now on.', '新增能找到它的取代規則，外掛之後就會取代它。', '新增能找到它的替换规则，插件之后就会替换它。'),
      };
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// suggestedRule returns the raw text of an extra replace rule that finds the values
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
