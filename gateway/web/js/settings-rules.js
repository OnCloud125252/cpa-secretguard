import { badge, element, replaceContent } from './dom.js';
import { formatNumber } from './format.js';
import { t } from './locale.js';
import { BUNDLED_RULESETS, EMPTY_RULE, rulesetRules, splitLines } from './settings-model.js';

// The cards of the rule sections on the Settings tab: rulesets with a rule
// picker, and extra rules. Each ruleset and extra rule is a row that opens to
// its editor, so a section shows what it holds at a glance.

export const SECTION_INFO = {
  replace: {
    title: t('Replace rules', '取代規則', '替换规则'),
    intro: t(
      'The plugin replaces each value that these rules find with a placeholder, and restores it in the answer.',
      '外掛會把這些規則找到的每個值取代為佔位符，並在回應中還原。',
      '插件会把这些规则找到的每个值替换为占位符，并在响应中还原。',
    ),
    emptyRulesets: t('No rulesets. Only the extra rules replace values.', '沒有規則集。只有額外規則會取代值。', '没有规则集。只有额外规则会替换值。'),
    emptyExtra: t('No extra rules.', '沒有額外規則。', '没有额外规则。'),
  },
  allow: {
    title: t('Allow rules', '允許規則', '允许规则'),
    intro: t(
      'The plugin never replaces a value when the match of an allow rule covers the whole value, such as a test key. Allow rules run first.',
      '允許規則的符合範圍涵蓋整個值時（例如測試金鑰），外掛絕不取代該值。允許規則會最先執行。',
      '允许规则的符合范围涵盖整个值时（例如测试密钥），插件绝不替换该值。允许规则会最先运行。',
    ),
    emptyRulesets: t('No rulesets.', '沒有規則集。', '没有规则集。'),
    emptyExtra: t(
      'No extra rules. Add one for values that are not secret, such as sk-test-[A-Za-z0-9]+.',
      '沒有額外規則。請為不是機密的值新增一條，例如 sk-test-[A-Za-z0-9]+。',
      '没有额外规则。请为不是机密的值新增一条，例如 sk-test-[A-Za-z0-9]+。',
    ),
  },
  watch: {
    title: t('Watch rules', '只觀察規則', '只观察规则'),
    intro: t(
      'Values that only these rules find go to the model API unchanged. The list of recent secrets shows them, so you see what the replace rules miss. The replace rules that are off also run here.',
      '只有這些規則找到的值會原樣送往模型 API。最近的機密清單會顯示它們，讓你看到取代規則遺漏了什麼。已關閉的取代規則也會在這裡執行。',
      '只有这些规则找到的值会原样送往模型 API。最近的机密清单会显示它们，让你看到替换规则遗漏了什么。已关闭的替换规则也会在这里运行。',
    ),
    emptyRulesets: t(
      'No rulesets. Only the extra rules and the replace rules that are off watch values.',
      '沒有規則集。只有額外規則和已關閉的取代規則會觀察值。',
      '没有规则集。只有额外规则和已关闭的替换规则会观察值。',
    ),
    emptyExtra: t('No extra rules.', '沒有額外規則。', '没有额外规则。'),
  },
};

// BUNDLED_TEXT says what each bundled ruleset holds.
export const BUNDLED_TEXT = {
  gitleaks: t(
    'The default rules of gitleaks, for the keys of many services. A plugin update can add rules.',
    'gitleaks 的預設規則，涵蓋許多服務的金鑰。外掛更新可能會新增規則。',
    'gitleaks 的默认规则，涵盖许多服务的密钥。插件更新可能会新增规则。',
  ),
  secretguard: t(
    'Rules for what the gitleaks rules miss: sk- keys, tokens in URLs, passwords in connection URLs, and cut private keys.',
    '補足 gitleaks 規則遺漏的部分：sk- 金鑰、URL 中的權杖、連線 URL 中的密碼，以及被截斷的私密金鑰。',
    '补足 gitleaks 规则遗漏的部分：sk- 密钥、URL 中的权杖、连接 URL 中的密码，以及被截断的私密密钥。',
  ),
  'secretguard-watch': t(
    'Loose rules for values after key names such as DB_PASSWORD=, and for long random strings.',
    '寬鬆的規則，用於 DB_PASSWORD= 等鍵名之後的值，以及長隨機字串。',
    '宽松的规则，用于 DB_PASSWORD= 等键名之后的值，以及长随机字符串。',
  ),
};

// The picker parses the TOML again this long after the last key press.
const PARSE_DELAY_MS = 300;

let editorCount = 0;

// revealNode opens every closed row and disclosure around a node, so a field
// with an error or a change can be shown.
export function revealNode(node) {
  for (let current = node; current; current = current.parentElement) {
    if (current.matches?.('.item')) openItem(current, true);
    if (current.tagName === 'DETAILS') current.open = true;
  }
}

export function openItem(row, open) {
  row.querySelector(':scope > .item__header > .item__toggle').setAttribute('aria-expanded', String(open));
  row.querySelector(':scope > .item__body').hidden = !open;
}

// itemRow makes a row with a summary that opens and closes its body.
export function itemRow({ summary, body, open, onRemove }) {
  editorCount += 1;
  const bodyId = `item-${editorCount}`;
  const toggle = element(
    'button',
    {
      class: 'item__toggle',
      type: 'button',
      'aria-expanded': String(open),
      'aria-controls': bodyId,
      onclick: () => openItem(row, toggle.getAttribute('aria-expanded') !== 'true'),
    },
    element('span', { class: 'item__chevron', 'aria-hidden': 'true' }),
    summary,
  );
  const remove = element('button', { class: 'button button--ghost button--small button--danger', type: 'button', onclick: onRemove }, t('Remove', '移除', '移除'));
  const row = element('div', { class: 'item' }, element('div', { class: 'item__header' }, toggle, remove), element('div', { class: 'item__body', id: bodyId, hidden: !open }, body));
  return { row, remove };
}

function helpText(id, text) {
  return element('p', { class: 'field__help', id }, text);
}

// createRuleSection returns the card body of one kind of rules. context has
// client, onChange(structural), bundledRules(name), and usedNames().
export function createRuleSection(section, values, context) {
  const info = SECTION_INFO[section];
  const editors = new Map();
  const notice = element('div', { class: 'section-notice' });
  notice.hidden = true;

  const rulesetList = element('div', { class: 'item-list' });
  const extraList = element('div', { class: 'item-list' });
  const rulesetsEmpty = element('p', { class: 'item-list__empty' }, info.emptyRulesets);
  const extraEmpty = element('p', { class: 'item-list__empty' }, info.emptyExtra);

  const syncEmpty = () => {
    rulesetsEmpty.hidden = rulesetList.children.length > 0;
    extraEmpty.hidden = extraList.children.length > 0;
  };

  function remove(editor) {
    // Focus moves to the next row, or to the add button, so the keyboard
    // stays in the section.
    const next = editor.element.nextElementSibling ?? editor.element.previousElementSibling;
    editor.element.remove();
    editors.delete(editor.element);
    syncEmpty();
    context.onChange(true);
    (next?.querySelector('.item__toggle') ?? addRulesetMenu.summary).focus();
  }

  function addRuleset(ruleset, { open = false } = {}) {
    const editor = createRulesetEditor(ruleset, { ...context, open, onRemove: () => remove(editor) });
    editors.set(editor.element, editor);
    rulesetList.append(editor.element);
    syncEmpty();
    return editor;
  }

  function addExtra(rule, { open = false } = {}) {
    const editor = createExtraEditor(rule, { open, onRemove: () => remove(editor) });
    editors.set(editor.element, editor);
    extraList.append(editor.element);
    syncEmpty();
    return editor;
  }

  for (const ruleset of values.rulesets) addRuleset(ruleset);
  for (const rule of values.extra) addExtra(rule);

  const addRulesetMenu = createAddRulesetMenu(context.usedNames, (ruleset) => {
    const editor = addRuleset(ruleset, { open: true });
    context.onChange(true);
    editor.focus();
  });

  const element_ = element(
    'div',
    { class: 'card__body stack' },
    element('p', { class: 'section-intro' }, info.intro),
    notice,
    element(
      'section',
      { class: 'rule-group', 'aria-label': t(`${info.title}: rulesets`, `${info.title}：規則集`, `${info.title}：规则集`) },
      element(
        'div',
        { class: 'rule-group__header' },
        element('h3', { class: 'rule-group__title' }, t('Rulesets', '規則集', '规则集')),
        element(
          'span',
          { class: 'rule-group__hint' },
          t('gitleaks configurations. Rules are named <ruleset>/<rule ID>.', 'gitleaks 設定檔。規則名稱為 <規則集>/<規則 ID>。', 'gitleaks 设置档。规则名称为 <规则集>/<规则 ID>。'),
        ),
        addRulesetMenu.element,
      ),
      rulesetList,
      rulesetsEmpty,
    ),
    element(
      'section',
      { class: 'rule-group', 'aria-label': t(`${info.title}: extra rules`, `${info.title}：額外規則`, `${info.title}：额外规则`) },
      element(
        'div',
        { class: 'rule-group__header' },
        element('h3', { class: 'rule-group__title' }, t('Extra rules', '額外規則', '额外规则')),
        element('span', { class: 'rule-group__hint' }, t('Single rules. They are named extra/<rule ID>.', '單條規則。名稱為 extra/<規則 ID>。', '单条规则。名称为 extra/<规则 ID>。')),
        element(
          'button',
          {
            class: 'button button--small',
            type: 'button',
            onclick: () => {
              const editor = addExtra({ ...EMPTY_RULE }, { open: true });
              context.onChange(true);
              editor.focus();
            },
          },
          t('Add rule', '新增規則', '新增规则'),
        ),
      ),
      extraList,
      extraEmpty,
    ),
  );
  syncEmpty();

  const inOrder = (list) => [...list.children].map((node) => editors.get(node));

  return {
    element: element_,
    read: () => ({ rulesets: inOrder(rulesetList).map((editor) => editor.read()), extra: inOrder(extraList).map((editor) => editor.read()) }),
    rulesets: () => inOrder(rulesetList),
    extra: () => inOrder(extraList),
    addExtra,
    setNotice(content) {
      replaceContent(notice, content);
      notice.hidden = !content;
    },
  };
}

// createAddRulesetMenu offers the bundled rulesets that no section uses yet,
// and a ruleset with its own TOML.
function createAddRulesetMenu(usedNames, onAdd) {
  const panel = element('div', { class: 'menu__panel', role: 'group', 'aria-label': t('Add a ruleset', '新增規則集', '新增规则集') });
  const summary = element('summary', { class: 'button button--small' }, t('Add ruleset', '新增規則集', '新增规则集'));
  const menu = element('details', { class: 'menu' }, summary, panel);
  const choose = (ruleset) => {
    menu.open = false;
    onAdd(ruleset);
  };
  const option = (title, text, ruleset) =>
    element('button', { class: 'menu__option', type: 'button', onclick: () => choose(ruleset) }, element('span', { class: 'menu__title' }, title), element('span', { class: 'menu__text' }, text));
  // A click outside closes the menu. The listener is there only while the
  // menu is open, so a form that is made again leaves none behind.
  const closeOutside = (event) => {
    if (!event.composedPath().includes(menu)) menu.open = false;
  };
  menu.addEventListener('toggle', () => {
    if (!menu.open) {
      document.removeEventListener('click', closeOutside);
      return;
    }
    document.addEventListener('click', closeOutside);
    const used = usedNames();
    replaceContent(
      panel,
      BUNDLED_RULESETS.filter((name) => !used.has(name)).map((name) => option(name, BUNDLED_TEXT[name], { name, toml: '', disabled: '' })),
      option(t('Own TOML', '自訂 TOML', '自订 TOML'), t('Paste or load a gitleaks configuration.', '貼上或載入 gitleaks 設定檔。', '贴上或加载 gitleaks 设置档。'), { name: '', toml: '', disabled: '' }),
    );
    panel.querySelector('button').focus();
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.stopPropagation();
    menu.open = false;
    summary.focus();
  });
  return { element: menu, summary };
}

// createRulesetEditor edits one ruleset. A bundled ruleset without TOML shows
// what it holds, and "Edit a copy" fills in its TOML. The rule picker lists
// the rules of the TOML, or of the bundled rules, with a switch each.
function createRulesetEditor(ruleset, { client, onChange, bundledRules, open, onRemove }) {
  editorCount += 1;
  const prefix = `ruleset-${editorCount}`;
  let disabled = splitLines(ruleset.disabled);
  // rules is null while the bundled rules load.
  let rules = null;
  let rulesError = '';
  let filter = '';
  let offOnly = false;
  let parseTimer = 0;

  const name = element('input', {
    class: 'input mono',
    id: `${prefix}-name`,
    'data-ruleset-field': 'name',
    value: ruleset.name,
    placeholder: 'company',
    spellcheck: 'false',
    autocomplete: 'off',
    // Password managers offer to fill these fields. They hold no sign-in.
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'aria-describedby': `${prefix}-name-help`,
  });
  const toml = element('textarea', {
    class: 'textarea ruleset-editor__toml',
    id: `${prefix}-toml`,
    'data-ruleset-field': 'toml',
    rows: 12,
    spellcheck: 'false',
    placeholder: "[[rules]]\nid = \"internal-token\"\nregex = '''\\b(itk_[A-Za-z0-9]{32})\\b'''\nkeywords = [\"itk_\"]",
    'aria-describedby': `${prefix}-toml-help`,
    value: ruleset.toml,
  });

  const trimmedName = () => name.value.trim();
  const isBundledName = () => BUNDLED_RULESETS.includes(trimmedName());
  const usesBundled = () => isBundledName() && !toml.value.trim();

  // Summary

  const summaryName = element('code', { class: 'item__name' });
  const summaryKind = element('span');
  const summaryCount = element('span', { class: 'item__meta' });

  // Rule picker

  const search = element('input', {
    class: 'input input--small',
    id: `${prefix}-search`,
    type: 'search',
    placeholder: t('Filter rules', '篩選規則', '筛选规则'),
    spellcheck: 'false',
    autocomplete: 'off',
    // Password managers offer to fill these fields. They hold no sign-in.
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'data-ruleset-field': 'disabled',
    'aria-describedby': `${prefix}-picker-count`,
    oninput: () => {
      filter = search.value.trim().toLowerCase();
      renderPicker();
    },
  });
  const allButton = element('button', { class: 'segmented__button', type: 'button', 'aria-pressed': 'true', onclick: () => setOffOnly(false) });
  const offButton = element('button', { class: 'segmented__button', type: 'button', 'aria-pressed': 'false', onclick: () => setOffOnly(true) });
  const pickerList = element('ul', { class: 'picker__list', 'aria-label': t('Rules', '規則', '规则') });
  const pickerBar = element(
    'div',
    { class: 'picker__bar' },
    element('label', { class: 'field__label', for: `${prefix}-search` }, t('Rules', '規則', '规则')),
    search,
    element('div', { class: 'segmented', role: 'group', 'aria-label': t('Show rules', '顯示規則', '显示规则') }, allButton, offButton),
  );
  const pickerState = element('p', { class: 'picker__state', id: `${prefix}-picker-count`, role: 'status' });
  const unknownList = element('div', { class: 'picker__unknown' });

  function setOffOnly(value) {
    offOnly = value;
    allButton.setAttribute('aria-pressed', String(!value));
    offButton.setAttribute('aria-pressed', String(value));
    renderPicker();
  }

  function ruleSwitch(rule) {
    const off = disabled.includes(rule.id);
    const button = element(
      'button',
      {
        class: 'switch picker__switch',
        type: 'button',
        role: 'switch',
        'aria-checked': String(!off),
        'data-rule-id': rule.id,
        title: rule.description || undefined,
        onclick: () => setRuleOff(rule.id, button.getAttribute('aria-checked') === 'true'),
      },
      element('span', { class: 'switch__track', 'aria-hidden': 'true' }, element('span', { class: 'switch__thumb' })),
      element('span', { class: 'picker__text' }, element('code', { class: 'picker__id' }, rule.id), rule.description ? element('span', { class: 'picker__description' }, rule.description) : null),
    );
    return element('li', null, button);
  }

  function renderPicker() {
    const known = new Set((rules ?? []).map((rule) => rule.id));
    const unknown = rules ? disabled.filter((id) => !known.has(id)) : [];
    const offCount = disabled.filter((id) => known.has(id)).length;
    allButton.textContent = `${t('All', '全部', '全部')} ${rules ? formatNumber(rules.length) : ''}`.trim();
    offButton.textContent = `${t('Off', '已關閉', '已关闭')} ${formatNumber(offCount)}`;
    pickerBar.hidden = !rules?.length;
    if (rules === null) {
      replaceContent(pickerList);
      pickerState.textContent = rulesError || t('Loading the rules…', '正在載入規則…', '正在加载规则…');
    } else if (rules.length === 0) {
      replaceContent(pickerList);
      pickerState.textContent = usesBundled()
        ? t('This ruleset has no rules.', '這個規則集沒有規則。', '这个规则集没有规则。')
        : t('Add [[rules]] with an id to the TOML to pick rules here.', '在 TOML 中加入含有 id 的 [[rules]]，就能在這裡選擇規則。', '在 TOML 中加入含有 id 的 [[rules]]，就能在这里选择规则。');
    } else {
      const shown = rules.filter(
        (rule) => (!offOnly || disabled.includes(rule.id)) && (!filter || rule.id.toLowerCase().includes(filter) || rule.description.toLowerCase().includes(filter)),
      );
      replaceContent(pickerList, shown.map(ruleSwitch));
      const total = formatNumber(rules.length);
      const on = formatNumber(rules.length - offCount);
      const visible = formatNumber(shown.length);
      pickerState.textContent =
        shown.length === rules.length
          ? t(`${on} of ${total} rules on.`, `已開啟 ${on} / ${total} 條規則。`, `已开启 ${on} / ${total} 条规则。`)
          : t(`${visible} of ${total} rules shown.`, `顯示 ${visible} / ${total} 條規則。`, `显示 ${visible} / ${total} 条规则。`);
    }
    replaceContent(
      unknownList,
      unknown.map((id) =>
        element(
          'div',
          { class: 'picker__unknown-row' },
          badge('error', t('Not in this ruleset', '不在這個規則集中', '不在这个规则集中')),
          element('code', null, id),
          element('button', { class: 'link-button', type: 'button', onclick: () => setRuleOff(id, false) }, t('Remove from the list', '從清單移除', '从清单移除')),
        ),
      ),
    );
    renderSummary();
  }

  function renderSummary() {
    summaryName.textContent = trimmedName() || t('New ruleset', '新規則集', '新规则集');
    let kind = badge('', t('Own TOML', '自訂 TOML', '自订 TOML'));
    if (usesBundled()) kind = badge('success', t('Bundled', '內建', '内建'));
    else if (isBundledName()) kind = badge('', t('Edited copy', '編輯副本', '编辑副本'));
    replaceContent(summaryKind, kind);
    if (rules === null) {
      summaryCount.textContent = rulesError ? t('Rules not loaded', '規則未載入', '规则未加载') : t('Loading…', '正在載入…', '正在加载…');
      return;
    }
    const known = new Set(rules.map((rule) => rule.id));
    const offCount = disabled.filter((id) => known.has(id)).length;
    const unknownCount = disabled.length - offCount;
    const on = formatNumber(rules.length - offCount);
    const total = formatNumber(rules.length);
    replaceContent(
      summaryCount,
      t(`${on} of ${total} on`, `已開啟 ${on} / ${total}`, `已开启 ${on} / ${total}`),
      unknownCount ? [' ', badge('error', t(`${unknownCount} unknown`, `${unknownCount} 個未知`, `${unknownCount} 个未知`))] : null,
    );
  }

  function applyRuleOff(id, off) {
    disabled = disabled.filter((item) => item !== id);
    if (off) disabled.push(id);
    renderPicker();
  }

  function setRuleOff(id, off) {
    applyRuleOff(id, off);
    // The same switch keeps focus after the list is made again. With Off
    // only, a rule turned on leaves the list, and focus goes to the filter.
    (pickerList.querySelector(`[data-rule-id="${CSS.escape(id)}"]`) ?? search).focus();
    onChange(false, search);
  }

  // loadRules finds the rules for the picker: the bundled rules, or the
  // rules of the TOML.
  async function loadRules() {
    rulesError = '';
    if (usesBundled()) {
      const requested = trimmedName();
      rules = null;
      renderPicker();
      try {
        const loaded = await bundledRules(requested);
        if (trimmedName() === requested && usesBundled()) rules = loaded;
      } catch (error) {
        rulesError = t(`The bundled rules cannot be loaded: ${error.message}`, `無法載入內建規則：${error.message}`, `无法加载内建规则：${error.message}`);
      }
    } else {
      rules = rulesetRules(toml.value);
    }
    renderPicker();
  }

  // Source: bundled rules, or TOML

  const bundledText = element('p', { class: 'source__text' });
  const copyButton = element(
    'button',
    {
      class: 'button button--small',
      type: 'button',
      onclick: async () => {
        copyButton.disabled = true;
        try {
          toml.value = await client.bundledRuleset(trimmedName());
          sourceChanged();
          toml.setSelectionRange(0, 0);
          toml.focus();
          toml.scrollTop = 0;
        } catch (error) {
          bundledText.textContent = t(`The bundled rules cannot be loaded: ${error.message}`, `無法載入內建規則：${error.message}`, `无法加载内建规则：${error.message}`);
        } finally {
          copyButton.disabled = false;
        }
      },
    },
    t('Edit a copy', '編輯副本', '编辑副本'),
  );
  const resetButton = element(
    'button',
    {
      class: 'button button--small',
      type: 'button',
      onclick: () => {
        toml.value = '';
        sourceChanged();
        copyButton.focus();
      },
    },
    t('Use the bundled rules', '使用內建規則', '使用内建规则'),
  );
  const fileInput = element('input', {
    type: 'file',
    accept: '.toml,text/plain',
    hidden: true,
    onchange: async () => {
      const file = fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      toml.value = await file.text();
      sourceChanged();
    },
  });
  const bundledPanel = element('div', { class: 'source' }, bundledText, copyButton);
  const nameField = element(
    'div',
    { class: 'field ruleset-editor__name' },
    element('label', { class: 'field__label', for: `${prefix}-name` }, t('Name', '名稱', '名称')),
    name,
    helpText(`${prefix}-name-help`, t('Small letters, digits, dots, dashes, and underscores.', '小寫字母、數字、點、破折號和底線。', '小写字母、数字、点、破折号和底线。')),
  );
  const tomlField = element(
    'div',
    { class: 'field' },
    element(
      'div',
      { class: 'ruleset-editor__toml-header' },
      element('label', { class: 'field__label', for: `${prefix}-toml` }, 'TOML'),
      element(
        'div',
        { class: 'ruleset-editor__tools' },
        element('button', { class: 'button button--small', type: 'button', onclick: () => fileInput.click() }, t('Load a file', '載入檔案', '加载文件')),
        resetButton,
        fileInput,
      ),
    ),
    toml,
    helpText(
      `${prefix}-toml-help`,
      t(
        'A gitleaks configuration: [[rules]] with an id and a regex, and optional keywords, entropy, secretGroup, and allowlists. [extend] is not supported: add the other configuration as its own ruleset.',
        'gitleaks 設定檔：[[rules]] 需要 id 和 regex，可選用 keywords、entropy、secretGroup 和 allowlists。不支援 [extend]：請把另一個設定檔新增為獨立的規則集。',
        'gitleaks 设置档：[[rules]] 需要 id 和 regex，可选用 keywords、entropy、secretGroup 和 allowlists。不支援 [extend]：请把另一个设置档新增为独立的规则集。',
      ),
    ),
  );

  // Name and TOML show while the ruleset does not use the bundled rules. The
  // name of a bundled ruleset is fixed: it is how the plugin finds the rules.
  function syncSource() {
    const bundled = usesBundled();
    bundledPanel.hidden = !bundled;
    tomlField.hidden = bundled;
    nameField.hidden = bundled;
    resetButton.hidden = !isBundledName() || bundled;
    bundledText.textContent = bundled ? BUNDLED_TEXT[trimmedName()] : '';
  }

  function sourceChanged() {
    syncSource();
    loadRules();
    onChange(false, toml);
  }

  const picker = element(
    'div',
    { class: 'field picker' },
    pickerBar,
    pickerList,
    pickerState,
    unknownList,
  );

  const { row } = itemRow({
    summary: [summaryName, summaryKind, summaryCount],
    open,
    onRemove,
    body: element('div', { class: 'ruleset-editor' }, nameField, bundledPanel, tomlField, picker),
  });
  row.addEventListener('input', (event) => {
    if (event.target === name) {
      syncSource();
      renderSummary();
      if (usesBundled() || rules === null) loadRules();
    } else if (event.target === toml) {
      window.clearTimeout(parseTimer);
      parseTimer = window.setTimeout(() => {
        syncSource();
        loadRules();
      }, PARSE_DELAY_MS);
    }
  });

  syncSource();
  loadRules();

  return {
    element: row,
    name: trimmedName,
    read: () => ({ name: name.value, toml: toml.value, disabled: disabled.join('\n') }),
    // field returns the input that shows the errors of a field.
    field: (fieldName) => ({ name, toml, disabled: search })[fieldName],
    focus() {
      if (nameField.hidden) row.querySelector('.item__toggle').focus();
      else name.focus();
    },
    setRuleOff: applyRuleOff,
    // revealRule opens the ruleset and moves to the switch of one rule.
    revealRule(id) {
      openItem(row, true);
      search.value = id;
      filter = id.toLowerCase();
      setOffOnly(false);
      const target = pickerList.querySelector(`[data-rule-id="${CSS.escape(id)}"]`) ?? search;
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
    },
  };
}

// createExtraEditor edits one extra rule in gitleaks terms.
function createExtraEditor(rule, { open, onRemove }) {
  editorCount += 1;
  const prefix = `rule-${editorCount}`;
  const inputs = {};
  const input = (fieldName, label, value, options = {}) => {
    const helpId = options.help ? `${prefix}-${fieldName}-help` : null;
    inputs[fieldName] = element('input', {
      class: 'input mono',
      id: `${prefix}-${fieldName}`,
      'data-rule-field': fieldName,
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
    return element(
      'div',
      { class: `field${options.class ? ` ${options.class}` : ''}` },
      element('label', { class: 'field__label', for: `${prefix}-${fieldName}` }, label),
      inputs[fieldName],
      options.help ? helpText(helpId, options.help) : null,
    );
  };
  const body = element(
    'div',
    { class: 'rule-editor__body' },
    input('id', t('Rule ID', '規則 ID', '规则 ID'), rule.id, { placeholder: 'internal-token' }),
    input('regex', t('Regular expression', '正規表示式', '正规表示式'), rule.regex, {
      class: 'field--regex',
      placeholder: '\\b(itk_[A-Za-z0-9]{32})\\b',
      help: t('Go syntax. It matches the secret, or holds it in a capture group.', 'Go 語法。它符合機密本身，或在擷取群組中包含機密。', 'Go 语法。它符合机密本身，或在撷取群组中包含机密。'),
    }),
    input('keywords', t('Keywords', '關鍵字', '关键字'), rule.keywords, {
      class: 'field--keywords',
      placeholder: 'itk_',
      help: t(
        'Comma-separated. The rule runs only on text with one of them, which keeps scans fast. Empty: all text.',
        '以逗號分隔。規則只在含有其中之一的文字上執行，讓掃描保持快速。留空：所有文字。',
        '以逗号分隔。规则只在含有其中之一的文字上运行，让扫描保持快速。留空：所有文字。',
      ),
    }),
    input('secret_group', t('Group', '群組', '群组'), rule.secret_group, {
      class: 'field--small',
      inputMode: 'numeric',
      placeholder: '0',
      help: t('The capture group of the secret. 0: the whole match.', '機密所在的擷取群組。0：整個符合內容。', '机密所在的撷取群组。0：整个符合内容。'),
    }),
    input('entropy', t('Entropy', '熵值', '熵值'), rule.entropy, {
      class: 'field--small',
      inputMode: 'decimal',
      placeholder: '0',
      help: t('0 to 8. Values this random or less are skipped.', '0 到 8。隨機程度不超過此值的值會略過。', '0 到 8。随机程度不超过此值的值会略过。'),
    }),
  );

  const summaryName = element('code', { class: 'item__name' });
  const summaryRegex = element('code', { class: 'item__meta item__regex' });
  const sync = () => {
    summaryName.textContent = inputs.id.value.trim() || t('New rule', '新規則', '新规则');
    summaryRegex.textContent = inputs.regex.value.trim();
  };
  const { row } = itemRow({ summary: [summaryName, summaryRegex], body, open, onRemove });
  row.addEventListener('input', sync);
  sync();

  return {
    element: row,
    id: () => inputs.id.value.trim(),
    read: () => Object.fromEntries(Object.entries(inputs).map(([fieldName, node]) => [fieldName, node.value])),
    field: (fieldName) => inputs[fieldName],
    focus: () => inputs.id.focus(),
  };
}
