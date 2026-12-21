import { alert, badge, card, element, replaceContent } from './dom.js';
import { formatNumber, formatTime } from './format.js';
import { t } from './locale.js';
import {
  changedKeys,
  describeChanges,
  disabledRuleKeys,
  EMPTY_RULE,
  formValues,
  mergeSettings,
  NUMBER_SETTINGS,
  parseSettings,
  parseWholeNumber,
  RULE_SECTIONS,
  rulesetRules,
  sameValues,
  sectionOf,
  splitRuleKey,
} from './settings-model.js';
import { createRuleSection, revealNode, SECTION_INFO } from './settings-rules.js';
import { createTester } from './settings-tester.js';
import { createWebhookSection } from './settings-webhooks.js';

const FORM_ID = 'settings-form';
// After a save, the page waits this long for the plugin to read the new
// settings from config.yaml.
const APPLY_TIMEOUT_MS = 30_000;
// The plugin checks the form and runs the test this long after the last
// change, so it does not get a request per key press.
const CHECK_DELAY_MS = 450;
const SECTION_TITLES = {
  general: t('General', '一般', '一般'),
  ...Object.fromEntries(RULE_SECTIONS.map((section) => [section, SECTION_INFO[section].title])),
  webhooks: t('Webhooks', 'Webhook', 'Webhook'),
};

// plural counts in English words, or with a Chinese measure word and noun,
// such as 個欄位, which has no plural form.
function plural(count, word, traditionalWord, simplifiedWord) {
  const number = formatNumber(count);
  return t(`${number} ${word}${count === 1 ? '' : 's'}`, `${number} ${traditionalWord}`, `${number} ${simplifiedWord}`);
}

// createSettings returns the Settings tab. It edits the plugin object in
// config.yaml through the management API: the plugin checks the settings
// first, and the write names the version of config.yaml that it read, so it
// never overwrites a change that it did not see.
//
// The plugin checks the form while it is edited. An error shows at its field
// once the person leaves the field, or after a save, not while they type in
// it. An error of the plugin, such as a regular expression that Go cannot
// compile, also shows on fields that were not touched.
export function createSettings({ client, onSaved, onDraftChange }) {
  let config = null;
  let loadError = '';
  let loading = false;
  let initialValues = null;
  let dirty = false;
  let saving = false;
  let message = null;
  let conflict = null;
  let applyWait = null;
  let lastStatus = null;
  let changes = [];
  let reviewOpen = false;
  let localErrors = [];
  let serverErrors = [];
  let showAll = false;
  // typing holds the fields typed in since they last lost focus.
  const typing = new Set();
  let touched = new WeakSet();
  let visibleErrorCount = 0;
  let checkTimer = 0;
  let checkSequence = 0;
  const fields = new Map();
  const helpNodes = new Map();
  const ruleSections = new Map();
  const sectionBadges = new Map();
  const bundledCache = new Map();
  const general = {};
  let webhookSection = null;

  const notices = element('div', { class: 'stack' });
  const formHost = element('div');
  const tester = createTester({ onInput: scheduleCheck, onRuleClick: (key) => revealRule(key) });
  const footnote = element(
    'p',
    { class: 'settings-footnote' },
    t(
      'Saved settings go to config.yaml of CLIProxyAPI, and the plugin reads them within seconds, without a restart. ',
      '儲存的設定會寫入 CLIProxyAPI 的 config.yaml，外掛會在幾秒內讀取，不需要重新啟動。',
      '保存的设置会写入 CLIProxyAPI 的 config.yaml，插件会在几秒内读取，不需要重新启动。',
    ),
    t(
      'Turn the plugin on or off and set its priority on the Plugins page of the management center.',
      '請在管理中心的「外掛」頁面開啟或關閉外掛，並設定它的優先順序。',
      '请在管理中心的「插件」页面开启或关闭插件，并设置它的优先顺序。',
    ),
  );
  const actionBar = element('div', { class: 'form-actions' });
  const panel = element(
    'section',
    { class: 'stack', id: 'panel-settings', role: 'tabpanel', 'aria-labelledby': 'tab-settings', hidden: true },
    notices,
    element(
      'div',
      { class: 'settings-layout' },
      element('div', { class: 'stack settings-layout__main' }, formHost, footnote),
      element('aside', { class: 'settings-layout__aside', 'aria-label': t('Test', '測試', '测试') }, tester.element),
    ),
    actionBar,
  );

  // Values

  function readValues() {
    const numbers = {};
    for (const setting of NUMBER_SETTINGS) numbers[setting.name] = fields.get(setting.name).value;
    const rules = {};
    for (const section of RULE_SECTIONS) rules[section] = ruleSections.get(section).read();
    return {
      key_file: fields.get('key_file').value,
      numbers,
      show_recent_secrets: fields.get('show_recent_secrets').getAttribute('aria-checked') === 'true',
      rules,
      webhooks: webhookSection.read(),
    };
  }

  // fieldFor finds the input of an error field or a change target.
  function fieldFor(key) {
    const extra = /^rules\.(\w+)\.extra\.(\d+)\.(\w+)$/.exec(key);
    if (extra) return ruleSections.get(extra[1])?.extra()[Number(extra[2])]?.field(extra[3]);
    const ruleset = /^rules\.(\w+)\.rulesets\.(\d+)\.(name|toml|disabled)(?:\.\d+)?$/.exec(key);
    if (ruleset) return ruleSections.get(ruleset[1])?.rulesets()[Number(ruleset[2])]?.field(ruleset[3]);
    const webhook = /^webhooks\.(\d+)\.(url|format|events|show_masked_values)(?:\.\d+)?$/.exec(key);
    if (webhook) return webhookSection?.webhooks()[Number(webhook[1])]?.field(webhook[2]);
    return fields.get(key);
  }

  function usedNames() {
    return new Set(RULE_SECTIONS.flatMap((section) => ruleSections.get(section).rulesets().map((editor) => editor.name())));
  }

  async function fetchBundledRules(name) {
    return rulesetRules(await client.bundledRuleset(name));
  }

  // bundledRules loads the rule list of a bundled ruleset once per page.
  function bundledRules(name) {
    let rules = bundledCache.get(name);
    if (!rules) {
      rules = fetchBundledRules(name);
      bundledCache.set(name, rules);
      rules.catch(() => bundledCache.delete(name));
    }
    return rules;
  }

  // Changes

  function onFormInput(event) {
    const target = event.target;
    if (!target.matches('input:not([type="search"]), textarea')) return;
    typing.add(target);
    // An error of the plugin about this field is about the old text.
    serverErrors = serverErrors.filter((error) => fieldFor(error.field) !== target);
    afterChange();
  }

  // onRulesChange takes a change that is not a key press in a field: a row
  // added or removed, a switch, or a loaded file. A structural change moves
  // the indexes that the errors of the plugin name.
  function onRulesChange(structural, input) {
    if (input) touched.add(input);
    if (structural) serverErrors = [];
    afterChange();
  }

  function onFocusOut(event) {
    if (!typing.delete(event.target)) return;
    touched.add(event.target);
    renderErrors();
  }

  function afterChange() {
    const values = readValues();
    localErrors = parseSettings(values).errors;
    const next = !sameValues(values, initialValues);
    if (next !== dirty) {
      dirty = next;
      if (!conflict) message = null;
    }
    if (!dirty) {
      serverErrors = [];
      reviewOpen = false;
    }
    changes = dirty ? describeChanges(initialValues, values) : [];
    renderContext(values);
    renderErrors();
    tester.setDraft(dirty);
    onDraftChange(dirty ? disabledRuleKeys(values) : null);
    scheduleCheck();
  }

  // Checks

  function scheduleCheck() {
    window.clearTimeout(checkTimer);
    if (!config) return;
    const hasText = Boolean(tester.text().trim());
    if (hasText) tester.setPending();
    else tester.setEmpty();
    if (!hasText && !dirty) {
      checkSequence += 1;
      return;
    }
    checkTimer = window.setTimeout(check, CHECK_DELAY_MS);
  }

  // check sends the form to the plugin: as a test when the tester has text,
  // else as a check of the settings.
  async function check() {
    const text = tester.text();
    const parsed = parseSettings(readValues());
    if (parsed.errors.length) {
      checkSequence += 1;
      if (text.trim()) {
        const count = plural(parsed.errors.length, 'field', '個欄位', '个字段');
        tester.setProblem(t(`${count} of the form must be fixed first.`, `請先修正表單中的 ${count}。`, `请先修正表单中的 ${count}。`));
      }
      return;
    }
    const sequence = ++checkSequence;
    try {
      const next = mergeSettings(config.value, parsed.settings);
      const answer = text.trim() ? await client.test(next, text) : await client.validate(next);
      if (sequence !== checkSequence) return;
      serverErrors = answer.ok ? [] : answer.errors;
      renderErrors();
      if (!text.trim()) return;
      if (answer.ok) tester.setFindings(answer.findings);
      else tester.setProblem(t('The plugin cannot use the settings in the form. See the marked fields.', '外掛無法使用表單中的設定。請查看標示的欄位。', '插件无法使用表单中的设置。请查看标示的字段。'));
    } catch (error) {
      if (sequence === checkSequence && text.trim()) tester.setProblem(error.message);
    }
  }

  // Errors

  function clearErrorMarks() {
    for (const node of formHost.querySelectorAll('[data-field-error]')) node.remove();
    for (const node of formHost.querySelectorAll('[aria-invalid]')) {
      node.removeAttribute('aria-invalid');
      node.removeAttribute('aria-errormessage');
    }
  }

  // renderErrors marks the fields with an error that may show. It returns the
  // marked inputs in the order of the errors, and the messages of errors that
  // have no field.
  function renderErrors() {
    clearErrorMarks();
    const generalMessages = [];
    const byInput = new Map();
    const counts = new Map();
    const add = (error, fromPlugin) => {
      const input = error.field ? fieldFor(error.field) : null;
      if (!input) {
        generalMessages.push(error.message);
        return;
      }
      if (typing.has(input)) return;
      if (!fromPlugin && !showAll && !touched.has(input)) return;
      const messages = byInput.get(input) ?? new Set();
      if (!messages.size) counts.set(sectionOf(error.field), (counts.get(sectionOf(error.field)) ?? 0) + 1);
      messages.add(error.message);
      byInput.set(input, messages);
    };
    for (const error of localErrors) add(error, false);
    for (const error of serverErrors) add(error, true);
    for (const [input, messages] of byInput) {
      const errorId = `${input.id}-error`;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-errormessage', errorId);
      input.closest('.field').append(element('p', { class: 'field__error', id: errorId, 'data-field-error': '' }, [...messages].join(' ')));
    }
    visibleErrorCount = byInput.size;
    renderSectionBadges(counts);
    renderActions();
    return { inputs: [...byInput.keys()], general: generalMessages };
  }

  function showField(input) {
    revealNode(input);
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
  }

  // nextError moves to the next marked field after the focus, and around.
  function nextError() {
    const marked = [...formHost.querySelectorAll('[aria-invalid="true"]')];
    if (!marked.length) return;
    const after = marked.find((input) => document.activeElement.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING);
    showField(after ?? marked[0]);
  }

  // Rendering

  function renderSectionBadges(errorCounts) {
    const changed = new Set(changes.map((change) => change.section));
    for (const [section, slot] of sectionBadges) {
      const errors = errorCounts.get(section) ?? 0;
      replaceContent(
        slot,
        changed.has(section) ? badge('accent', t('Changed', '已變更', '已变更')) : null,
        errors ? badge('error', plural(errors, 'error', '個錯誤', '个错误')) : null,
      );
    }
  }

  function renderNotices() {
    const items = [];
    if (loadError || loading) {
      items.push(
        alert(
          'error',
          t('The settings cannot be loaded', '無法載入設定', '无法加载设置'),
          loading
            ? t('Trying again…', '正在重試…', '正在重试…')
            : t(
                `${loadError} The page shows no form, so it cannot save over settings that it did not read.`,
                `${loadError} 頁面不顯示表單，因此不會覆寫未讀取的設定。`,
                `${loadError} 页面不显示表单，因此不会覆写未读取的设置。`,
              ),
          loading ? null : element('button', { class: 'link-button', type: 'button', onclick: load }, t('Try again', '重試', '重试')),
        ),
      );
    }
    if (lastStatus && !lastStatus.config.ok) {
      items.push(
        alert(
          'error',
          t('The plugin cannot use its settings', '外掛無法使用它的設定', '插件无法使用它的设置'),
          t(
            `${lastStatus.config.error} It blocks every request until you fix this, and saving checks the fix first.`,
            `${lastStatus.config.error} 修正之前，外掛會阻擋所有請求。儲存時會先檢查修正。`,
            `${lastStatus.config.error} 修正之前，插件会阻止所有请求。保存时会先检查修正。`,
          ),
        ),
      );
    }
    replaceContent(notices, items);
    notices.hidden = items.length === 0;
  }

  // The bar keeps its buttons and changes them in place. A field that loses
  // focus to a click on the bar updates the bar before the click ends: a
  // button made again then would miss the click.
  const bar = {
    review: element('div', { class: 'review', id: 'settings-review', hidden: true }),
    message: element('span', { class: 'form-actions__message' }),
    reviewChip: element(
      'button',
      {
        class: 'chip-button',
        type: 'button',
        'aria-expanded': 'false',
        'aria-controls': 'settings-review',
        onclick: () => {
          reviewOpen = !reviewOpen;
          renderActions();
        },
      },
      element('span'),
      element('span', { class: 'chip-button__chevron', 'aria-hidden': 'true' }),
    ),
    errorChip: element('button', { class: 'chip-button chip-button--error', type: 'button', onclick: nextError, title: t('Move to the next field with an error', '移到下一個有錯誤的欄位', '移到下一个有错误的字段') }),
    discard: element('button', { class: 'button', type: 'button', onclick: discard }, t('Discard', '捨棄', '舍弃')),
    save: element('button', { class: 'button button--primary', type: 'submit', form: FORM_ID, title: t('Save (⌘S or Ctrl+S)', '儲存（⌘S 或 Ctrl+S）', '保存（⌘S 或 Ctrl+S）') }),
  };
  let shownMessage;
  replaceContent(
    actionBar,
    bar.review,
    element('div', { class: 'form-actions__status' }, bar.message, bar.reviewChip, bar.errorChip),
    bar.discard,
    bar.save,
  );

  function renderReview() {
    const bySection = new Map();
    for (const change of changes) bySection.set(change.section, [...(bySection.get(change.section) ?? []), change]);
    replaceContent(
      bar.review,
      element('p', { class: 'review__title' }, t('Changes that are not saved', '未儲存的變更', '未保存的变更')),
      [...bySection].map(([section, items]) =>
        element(
          'div',
          { class: 'review__section' },
          element('p', { class: 'review__heading' }, SECTION_TITLES[section]),
          element(
            'ul',
            { class: 'review__list' },
            items.map((change) =>
              element('li', null, element('button', { class: 'review__item', type: 'button', onclick: () => goToChange(change) }, change.text)),
            ),
          ),
        ),
      ),
    );
  }

  // messageContent says what happened last, or the state of the form.
  function messageContent() {
    if (message) {
      const saved = t('Saved', '已儲存', '已保存');
      const labels = { error: t('Not saved', '未儲存', '未保存'), success: saved, pending: saved, warning: saved };
      const kinds = { error: 'error', success: 'success', pending: '', warning: 'warning' };
      return element(
        'span',
        { role: message.kind === 'error' ? 'alert' : 'status' },
        badge(kinds[message.kind], labels[message.kind]),
        ' ',
        message.text,
        (message.actions ?? []).map((action) => [' ', element('button', { class: 'link-button', type: 'button', onclick: action.run }, action.label)]),
      );
    }
    if (dirty) return changes.length ? null : t('You have changes that are not saved.', '你有未儲存的變更。', '你有未保存的变更。');
    const applied = lastStatus?.config?.applied_at;
    return [
      t('No changes.', '沒有變更。', '没有变更。'),
      applied ? t(` The plugin read its settings at ${formatTime(applied)}.`, `外掛在 ${formatTime(applied)} 讀取了設定。`, `插件在 ${formatTime(applied)} 读取了设置。`) : '',
    ];
  }

  function renderActions() {
    actionBar.hidden = !config;
    if (!config) return;
    // A message is made again only when it changes, so its buttons keep
    // their clicks too.
    const messageKey = message ?? `${dirty}:${changes.length > 0}:${lastStatus?.config?.applied_at}`;
    if (messageKey !== shownMessage) {
      shownMessage = messageKey;
      replaceContent(bar.message, messageContent());
    }
    const showReview = reviewOpen && changes.length > 0;
    // The list is made when it opens. It closes before the changes can
    // change, on a click outside it.
    if (showReview && bar.review.hidden) renderReview();
    bar.review.hidden = !showReview;
    bar.reviewChip.hidden = !(dirty && changes.length);
    bar.reviewChip.firstChild.textContent = plural(changes.length, 'change', '項變更', '项更改');
    bar.reviewChip.setAttribute('aria-expanded', String(showReview));
    bar.errorChip.hidden = visibleErrorCount === 0;
    const errorCount = plural(visibleErrorCount, 'error', '個錯誤', '个错误');
    bar.errorChip.textContent = t(`${errorCount}: show next`, `${errorCount}：顯示下一個`, `${errorCount}：显示下一个`);
    bar.discard.disabled = !dirty || saving;
    bar.save.disabled = !dirty || saving || Boolean(conflict);
    bar.save.textContent = saving ? t('Saving…', '正在儲存…', '正在保存…') : t('Save', '儲存', '保存');
  }

  // renderContext shows the notes that depend on the draft: a note shows
  // only when it matters for the change.
  function renderContext(values) {
    general.keyNote.hidden = values.key_file.trim() === initialValues.key_file.trim();
    const turnedOn = values.show_recent_secrets && !initialValues.show_recent_secrets;
    general.risks.classList.toggle('disclosure--attention', turnedOn);
    if (turnedOn) general.risks.open = true;
    const set = NUMBER_SETTINGS.filter((setting) => parseWholeNumber(values.numbers[setting.name]).value !== undefined);
    general.limitsSummary.textContent = set.length
      ? set.map((setting) => `${setting.label} ${values.numbers[setting.name].trim()} ${setting.unit}`).join(' · ')
      : t('All at their defaults', '全部使用預設值', '全部使用默认值');
    ruleSections
      .get('watch')
      .setNotice(
        values.show_recent_secrets
          ? null
          : element(
              'p',
              { class: 'section-notice__text' },
              badge('warning', t('Not running', '未執行', '未运行')),
              t(' Watch rules run only while Show recent secrets is on. ', ' 只觀察規則只在「顯示最近的機密」開啟時執行。', ' 只观察规则只在「显示最近的机密」开启时运行。'),
              element(
                'button',
                { class: 'link-button', type: 'button', onclick: () => showField(fields.get('show_recent_secrets')) },
                t('Show the setting', '顯示這個設定', '显示这个设置'),
              ),
            ),
      );
  }

  function sectionCard(section, body) {
    const slot = element('span', { class: 'card__badges' });
    sectionBadges.set(section, slot);
    const node = card(SECTION_TITLES[section], slot, body);
    node.id = `settings-${section}`;
    return node;
  }

  function build(values) {
    fields.clear();
    helpNodes.clear();
    ruleSections.clear();
    sectionBadges.clear();
    for (const section of RULE_SECTIONS) {
      ruleSections.set(section, createRuleSection(section, values.rules[section], { client, onChange: onRulesChange, bundledRules, usedNames }));
    }
    webhookSection = createWebhookSection(values.webhooks, { client, onChange: onRulesChange });
    const form = element(
      'form',
      {
        class: 'stack',
        id: FORM_ID,
        novalidate: true,
        onsubmit: (event) => {
          event.preventDefault();
          save();
        },
        oninput: onFormInput,
        onfocusout: onFocusOut,
      },
      sectionCard('general', generalBody(values)),
      RULE_SECTIONS.map((section) => sectionCard(section, ruleSections.get(section).element)),
      sectionCard('webhooks', webhookSection.element),
    );
    replaceContent(formHost, form);
    initialValues = readValues();
    dirty = false;
    changes = [];
    reviewOpen = false;
    showAll = false;
    localErrors = [];
    serverErrors = [];
    typing.clear();
    touched = new WeakSet();
    renderContext(initialValues);
    showEffective();
    renderErrors();
    tester.setDraft(false);
    onDraftChange(null);
    scheduleCheck();
  }

  function generalBody(values) {
    general.keyNote = element(
      'p',
      { class: 'note', role: 'status' },
      t(
        'A new key changes every placeholder, and the prompt cache of the model API misses once. If the plugin cannot read the file, it blocks every request.',
        '新的金鑰會改變每個佔位符，模型 API 的提示快取會失效一次。如果外掛無法讀取檔案，會阻擋所有請求。',
        '新的密钥会改变每个占位符，模型 API 的提示缓存会失效一次。如果插件无法读取文件，会阻止所有请求。',
      ),
    );
    general.limitsSummary = element('span', { class: 'disclosure__summary-text' });
    return element(
      'div',
      { class: 'card__body stack general' },
      recentSecretsField(values.show_recent_secrets),
      element(
        'div',
        { class: 'general__group' },
        textField('key_file', t('Placeholder key file', '佔位符金鑰檔案', '占位符密钥文件'), values.key_file, {
          placeholder: t('Empty: the key that the plugin makes in its data directory', '留空：使用外掛在其資料目錄中產生的金鑰', '留空：使用插件在其数据目录中产生的密钥'),
          help: t('A file with 64 or more hex characters. The placeholders come from this key.', '含有 64 個以上十六進位字元的檔案。佔位符由這個金鑰產生。', '含有 64 个以上十六进位字元的文件。占位符由这个密钥产生。'),
        }),
        general.keyNote,
      ),
      element(
        'details',
        { class: 'disclosure general__group' },
        element('summary', { class: 'disclosure__summary' }, element('span', { class: 'disclosure__title' }, t('Limits', '上限', '上限')), general.limitsSummary),
        element(
          'div',
          { class: 'fields disclosure__body' },
          NUMBER_SETTINGS.map((setting) =>
            textField(setting.name, setting.label, values.numbers[setting.name], {
              unit: setting.unit,
              placeholder: t(`Default: ${formatNumber(setting.fallback)}`, `預設值：${formatNumber(setting.fallback)}`, `默认值：${formatNumber(setting.fallback)}`),
              help: setting.help,
              inputMode: 'numeric',
            }),
          ),
        ),
      ),
    );
  }

  // The risks of the list show when the switch turns on, so they are read
  // before the setting is saved.
  function recentSecretsField(checked) {
    const id = 'setting-show_recent_secrets';
    const control = element(
      'button',
      {
        class: 'switch switch--setting',
        type: 'button',
        role: 'switch',
        id,
        'aria-checked': String(checked),
        'aria-describedby': `${id}-help`,
        onclick: () => {
          control.setAttribute('aria-checked', String(control.getAttribute('aria-checked') !== 'true'));
          onRulesChange(false, control);
        },
      },
      element('span', { class: 'switch__track', 'aria-hidden': 'true' }, element('span', { class: 'switch__thumb' })),
      element('span', { class: 'switch__label' }, t('Show recent secrets', '顯示最近的機密', '显示最近的机密')),
    );
    fields.set('show_recent_secrets', control);
    general.risks = element(
      'details',
      { class: 'disclosure disclosure--plain' },
      element('summary', { class: 'disclosure__summary' }, element('span', { class: 'disclosure__title' }, t('What the list keeps, and the risks', '清單保留的內容與風險', '清单保留的内容与风险'))),
      element(
        'div',
        { class: 'stack disclosure__body' },
        element(
          'div',
          { class: 'alert' },
          element(
            'div',
            null,
            element('p', { class: 'alert__title' }, t('The list is in memory only', '清單只存在記憶體中', '清单只存在内存中')),
            element(
              'p',
              null,
              t('The plugin keeps the list in its memory and never writes it to disk. ', '外掛只把清單保留在記憶體中，絕不寫入磁碟。', '插件只把清单保留在内存中，绝不写入磁碟。'),
              t('The request log of CLIProxyAPI does not record answers of the management API. ', 'CLIProxyAPI 的請求日誌不會記錄管理 API 的回應。', 'CLIProxyAPI 的请求日志不会记录管理 API 的响应。'),
              t('A row stays until you forget it, or until CLIProxyAPI restarts. ', '每一列會保留到你忘記它，或到 CLIProxyAPI 重新啟動為止。', '每一列会保留到你忘记它，或到 CLIProxyAPI 重新启动为止。'),
              t('The list is also cleared when you turn this off, and when the settings break. ', '關閉這個設定或設定損壞時，清單也會清空。', '关闭这个设置或设置损坏时，清单也会清空。'),
              t(
                'It keeps at most 100 secrets that went to the model API unchanged, 300 replaced secrets, and 100 values that were not replaced. A full kind drops its row seen least recently.',
                '清單最多保留 100 個未經取代就送往模型 API 的機密、300 個已取代的機密，以及 100 個未取代的值。某一類已滿時，會移除最久沒有出現的一列。',
                '清单最多保留 100 个未经替换就送往模型 API 的机密、300 个已替换的机密，以及 100 个未替换的值。某一类已满时，会移除最久没有出现的一列。',
              ),
            ),
          ),
        ),
        element(
          'div',
          { class: 'alert alert--warning' },
          element(
            'div',
            null,
            element('p', { class: 'alert__title' }, t('It is still a security risk', '這仍有安全風險', '这仍有安全风险')),
            element(
              'ul',
              { class: 'alert__list' },
              element(
                'li',
                null,
                t(
                  'Anyone with the management key can read the list. A row stays for the whole run of CLIProxyAPI, which can be weeks.',
                  '任何持有管理金鑰的人都能讀取清單。每一列會保留到 CLIProxyAPI 這次執行結束，可能長達數週。',
                  '任何持有管理密钥的人都能读取清单。每一列会保留到 CLIProxyAPI 这次运行结束，可能长达数周。',
                ),
              ),
              element(
                'li',
                null,
                t(
                  'A part of a secret makes it easier to guess. Each end shows at most 4 characters, and at most a quarter of the value in total.',
                  '機密的片段會讓它更容易被猜出。每一端最多顯示 4 個字元，總共最多顯示值的四分之一。',
                  '机密的片段会让它更容易被猜出。每一端最多显示 4 个字元，总共最多显示值的四分之一。',
                ),
              ),
              element(
                'li',
                null,
                t('On a CLIProxyAPI that other people use, you also see parts of their secrets.', '在其他人也使用的 CLIProxyAPI 上，你也會看到他們機密的片段。', '在其他人也使用的 CLIProxyAPI 上，你也会看到他们机密的片段。'),
              ),
              element(
                'li',
                null,
                t(
                  'The operating system can still write the memory of CLIProxyAPI to swap or to a crash dump.',
                  '作業系統仍可能把 CLIProxyAPI 的記憶體寫入置換空間或當機傾印。',
                  '作业系统仍可能把 CLIProxyAPI 的内存写入置换空间或当机倾印。',
                ),
              ),
            ),
          ),
        ),
      ),
    );
    return element(
      'div',
      { class: 'general__group' },
      element(
        'div',
        { class: 'field' },
        element('div', { class: 'setting-row' }, control, element('code', { class: 'setting-row__key' }, 'show_recent_secrets')),
        element(
          'p',
          { class: 'field__help', id: `${id}-help` },
          t(
            'The Overview tab lists the secrets since this was turned on, with only the first and last characters of each, and marks the ones that went to the model API unchanged. Watch rules run only while this is on.',
            '「總覽」分頁會列出開啟這個設定後的機密，每個只顯示開頭和結尾的字元，並標示未經取代就送往模型 API 的機密。只觀察規則只在這個設定開啟時執行。',
            '「概览」标签页会列出开启这个设置后的机密，每个只显示开头和结尾的字元，并标示未经替换就送往模型 API 的机密。只观察规则只在这个设置开启时运行。',
          ),
        ),
      ),
      general.risks,
    );
  }

  function textField(name, label, value, options = {}) {
    const id = `setting-${name}`;
    const helpId = `${id}-help`;
    const input = element('input', {
      class: 'input',
      id,
      name,
      value,
      placeholder: options.placeholder,
      inputmode: options.inputMode,
      spellcheck: 'false',
      autocomplete: 'off',
      // Password managers offer to fill these fields. They hold no sign-in.
      'data-1p-ignore': true,
      'data-lpignore': 'true',
      'aria-describedby': helpId,
    });
    fields.set(name, input);
    const help = element('p', { class: 'field__help', id: helpId }, options.help);
    helpNodes.set(name, { node: help, text: options.help });
    const control = options.unit
      ? element('div', { class: 'input-group' }, input, element('span', { class: 'input-group__unit', 'aria-hidden': 'true' }, options.unit))
      : input;
    return element(
      'div',
      { class: 'field' },
      element(
        'label',
        { class: 'field__label', for: id },
        label,
        options.unit ? element('span', { class: 'visually-hidden' }, t(`, ${options.unit}`, `，${options.unit}`, `，${options.unit}`)) : null,
        element('code', null, name),
      ),
      control,
      help,
    );
  }

  function showEffective() {
    const effective = lastStatus?.config?.effective;
    for (const setting of NUMBER_SETTINGS) {
      const help = helpNodes.get(setting.name);
      if (!help) continue;
      const current = effective?.[setting.name];
      help.node.textContent =
        current === undefined ? help.text : t(`${help.text} The plugin uses ${formatNumber(current)} now.`, `${help.text}外掛目前使用 ${formatNumber(current)}。`, `${help.text}插件目前使用 ${formatNumber(current)}。`);
    }
  }

  // Moves

  function goToChange(change) {
    reviewOpen = false;
    renderActions();
    const input = change.target ? fieldFor(change.target) : null;
    if (input) {
      showField(input);
      return;
    }
    const section = document.getElementById(`settings-${change.section}`);
    section?.scrollIntoView({ block: 'start' });
  }

  // revealRule shows a rule by its key, <ruleset>/<rule ID> or extra/<ID>.
  // It returns false when the form has no such ruleset or extra rule.
  function revealRule(key) {
    if (!config) return false;
    const { ruleset, id } = splitRuleKey(key);
    if (ruleset === 'extra') {
      for (const section of RULE_SECTIONS) {
        const editor = ruleSections.get(section).extra().find((candidate) => candidate.id() === id);
        if (editor) {
          showField(editor.field('id'));
          return true;
        }
      }
      return false;
    }
    for (const section of RULE_SECTIONS) {
      const editor = ruleSections.get(section).rulesets().find((candidate) => candidate.name() === ruleset);
      if (editor) {
        editor.revealRule(id);
        return true;
      }
    }
    return false;
  }

  // Actions

  async function load() {
    loading = true;
    renderNotices();
    try {
      config = await client.pluginConfig();
      loadError = '';
      message = null;
      conflict = null;
      build(formValues(config.value));
    } catch (error) {
      config = null;
      loadError = error.message;
      replaceContent(formHost);
      renderActions();
    } finally {
      loading = false;
      renderNotices();
    }
  }

  // showSaveErrors shows every error, also of fields that were not touched,
  // and moves to the first.
  function showSaveErrors() {
    showAll = true;
    typing.clear();
    const result = renderErrors();
    if (result.inputs.length) showField(result.inputs[0]);
    return result;
  }

  async function save() {
    if (saving || !config || !dirty || conflict) return;
    window.clearTimeout(checkTimer);
    checkSequence += 1;
    reviewOpen = false;
    const { settings, errors } = parseSettings(readValues());
    if (errors.length) {
      localErrors = errors;
      const { inputs } = showSaveErrors();
      const count = plural(inputs.length, 'marked field', '個標示的欄位', '个标记的字段');
      message = { kind: 'error', text: t(`Fix ${count}.`, `請修正 ${count}。`, `请修正 ${count}。`) };
      renderActions();
      return;
    }
    saving = true;
    message = null;
    renderActions();
    try {
      const next = mergeSettings(config.value, settings);
      const check = await client.validate(next);
      if (!check.ok) {
        serverErrors = check.errors;
        const result = showSaveErrors();
        const count = plural(result.inputs.length, 'marked field', '個標示的欄位', '个标记的字段');
        message = {
          kind: 'error',
          text: result.general.length
            ? t(`The plugin cannot use these settings: ${result.general.join(' ')}`, `外掛無法使用這些設定：${result.general.join(' ')}`, `插件无法使用这些设置：${result.general.join(' ')}`)
            : t(`The plugin cannot use these settings. Fix ${count}.`, `外掛無法使用這些設定。請修正 ${count}。`, `插件无法使用这些设置。请修正 ${count}。`),
        };
        return;
      }
      const generation = lastStatus?.config?.generation ?? 0;
      await client.savePluginConfig(next, config.etag);
      config = await client.pluginConfig();
      conflict = null;
      build(formValues(config.value));
      applyWait = { generation, deadline: Date.now() + APPLY_TIMEOUT_MS };
      message = { kind: 'pending', text: t('Waiting for the plugin to read the new settings…', '正在等待外掛讀取新設定…', '正在等待插件读取新设置…') };
      onSaved();
    } catch (error) {
      if (error.status === 409 || error.status === 412) {
        await showConflict();
      } else {
        message = { kind: 'error', text: error.message };
      }
    } finally {
      saving = false;
      renderActions();
    }
  }

  async function showConflict() {
    let latest;
    try {
      latest = await client.pluginConfig();
    } catch (error) {
      message = {
        kind: 'error',
        text: t(
          `Someone changed config.yaml, and the page cannot read the new version: ${error.message}`,
          `有人變更了 config.yaml，頁面無法讀取新版本：${error.message}`,
          `有人变更了 config.yaml，页面无法读取新版本：${error.message}`,
        ),
      };
      return;
    }
    const keys = changedKeys(config.value, latest.value);
    conflict = latest;
    message = {
      kind: 'error',
      text: t(
        `Someone changed config.yaml after this page read it${keys.length ? `: ${keys.join(', ')}` : ''}. Your changes are still in the form.`,
        `這個頁面讀取 config.yaml 後，有人變更了它${keys.length ? `：${keys.join(', ')}` : ''}。你的變更仍保留在表單中。`,
        `这个页面读取 config.yaml 后，有人变更了它${keys.length ? `：${keys.join(', ')}` : ''}。你的变更仍保留在表单中。`,
      ),
      actions: [
        { label: t('Save mine over theirs', '以我的變更覆寫對方的變更', '以我的变更覆写对方的变更'), run: saveOverTheirs },
        { label: t('Discard mine and load theirs', '捨棄我的變更並載入對方的版本', '舍弃我的变更并加载对方的版本'), run: load },
      ],
    };
  }

  // Saves the form on top of the new version. Changes by others to keys that
  // this page does not own, such as enabled, stay.
  async function saveOverTheirs() {
    config = conflict;
    conflict = null;
    message = null;
    await save();
  }

  function discard() {
    message = null;
    conflict = null;
    build(formValues(config.value));
  }

  function checkApplied() {
    if (!applyWait || !lastStatus) return;
    const current = lastStatus.config;
    if (current.generation > applyWait.generation) {
      applyWait = null;
      message = current.ok
        ? {
            kind: 'success',
            text: t(`The plugin uses the new settings since ${formatTime(current.applied_at)}.`, `外掛從 ${formatTime(current.applied_at)} 起使用新設定。`, `插件从 ${formatTime(current.applied_at)} 起使用新设置。`),
          }
        : { kind: 'error', text: t(`Saved, but the plugin cannot use these settings: ${current.error}`, `已儲存，但外掛無法使用這些設定：${current.error}`, `已保存，但插件无法使用这些设置：${current.error}`) };
      renderActions();
    } else if (Date.now() > applyWait.deadline) {
      applyWait = null;
      message = {
        kind: 'warning',
        text: t(
          'Saved to config.yaml, but the plugin has not read it after 30 seconds. Restart CLIProxyAPI to apply it.',
          '已儲存到 config.yaml，但外掛在 30 秒後仍未讀取。請重新啟動 CLIProxyAPI 以套用設定。',
          '已保存到 config.yaml，但插件在 30 秒后仍未读取。请重新启动 CLIProxyAPI 以套用设置。',
        ),
      };
      renderActions();
    }
  }

  // ⌘S or Ctrl+S saves while the tab shows. Escape closes the list of changes.
  document.addEventListener('keydown', (event) => {
    if (panel.hidden) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    } else if (event.key === 'Escape' && reviewOpen) {
      reviewOpen = false;
      renderActions();
      actionBar.querySelector('[aria-controls="settings-review"]')?.focus();
    }
  });
  // The path is read at dispatch: a click on the bar makes its buttons again,
  // so the target is no longer inside the bar when this listener runs.
  document.addEventListener('click', (event) => {
    if (reviewOpen && !event.composedPath().includes(actionBar)) {
      reviewOpen = false;
      renderActions();
    }
  });

  return {
    element: panel,
    load,
    isDirty: () => dirty,
    isWaiting: () => Boolean(applyWait),
    revealRule,
    // addExtraRule adds an extra replace rule to the draft and moves to it.
    // It returns false when the settings are not loaded.
    addExtraRule(rule) {
      if (!config) return false;
      const editor = ruleSections.get('replace').addExtra({ ...EMPTY_RULE, ...rule }, { open: true });
      onRulesChange(true);
      showField(editor.field('id'));
      return true;
    },
    // setRuleDisabled turns a replace rule on or off in the draft, by its key
    // <ruleset>/<rule ID>. It returns false when the settings are not loaded
    // or no replace ruleset has that name.
    setRuleDisabled(key, disabled) {
      if (!config) return false;
      const { ruleset, id } = splitRuleKey(key);
      const editor = ruleSections
        .get('replace')
        .rulesets()
        .find((candidate) => candidate.name() === ruleset);
      if (!editor) return false;
      editor.setRuleOff(id, disabled);
      onRulesChange(false, editor.field('disabled'));
      return true;
    },
    updateStatus(status) {
      const appliedBefore = lastStatus?.config?.applied_at;
      lastStatus = status;
      renderNotices();
      showEffective();
      checkApplied();
      if (!message && !dirty && status?.config?.applied_at !== appliedBefore) renderActions();
    },
  };
}
