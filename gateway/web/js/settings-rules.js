import { badge, element, replaceContent } from './dom.js';
import { formatNumber } from './format.js';
import { BUNDLED_RULESETS, EMPTY_RULE, rulesetRules, splitLines } from './settings-model.js';

// The cards of the rule sections on the Settings tab: rulesets with a rule
// picker, and extra rules. Each ruleset and extra rule is a row that opens to
// its editor, so a section shows what it holds at a glance.

export const SECTION_INFO = {
  replace: {
    title: 'Replace rules',
    intro: 'The plugin replaces each value that these rules find with a placeholder, and restores it in the answer.',
    emptyRulesets: 'No rulesets. Only the extra rules replace values.',
    emptyExtra: 'No extra rules.',
  },
  allow: {
    title: 'Allow rules',
    intro: 'The plugin never replaces a value when the match of an allow rule covers the whole value, such as a test key. Allow rules run first.',
    emptyRulesets: 'No rulesets.',
    emptyExtra: 'No extra rules. Add one for values that are not secret, such as sk-test-[A-Za-z0-9]+.',
  },
  watch: {
    title: 'Watch rules',
    intro:
      'Values that only these rules find go to the model API unchanged. The list of recent secrets shows them, so you see what the replace rules miss. The replace rules that are off also run here.',
    emptyRulesets: 'No rulesets. Only the extra rules and the replace rules that are off watch values.',
    emptyExtra: 'No extra rules.',
  },
};

// BUNDLED_TEXT says what each bundled ruleset holds.
export const BUNDLED_TEXT = {
  gitleaks: 'The default rules of gitleaks, for the keys of many services. A plugin update can add rules.',
  secretguard: 'Rules for what the gitleaks rules miss: sk- keys, tokens in URLs, passwords in connection URLs, and cut private keys.',
  'secretguard-watch': 'Loose rules for values after key names such as DB_PASSWORD=, and for long random strings.',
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
  const remove = element('button', { class: 'button button--ghost button--small button--danger', type: 'button', onclick: onRemove }, 'Remove');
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
      { class: 'rule-group', 'aria-label': `${info.title}: rulesets` },
      element(
        'div',
        { class: 'rule-group__header' },
        element('h3', { class: 'rule-group__title' }, 'Rulesets'),
        element('span', { class: 'rule-group__hint' }, 'gitleaks configurations. Rules are named <ruleset>/<rule ID>.'),
        addRulesetMenu.element,
      ),
      rulesetList,
      rulesetsEmpty,
    ),
    element(
      'section',
      { class: 'rule-group', 'aria-label': `${info.title}: extra rules` },
      element(
        'div',
        { class: 'rule-group__header' },
        element('h3', { class: 'rule-group__title' }, 'Extra rules'),
        element('span', { class: 'rule-group__hint' }, 'Single rules. They are named extra/<rule ID>.'),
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
          'Add rule',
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
  const panel = element('div', { class: 'menu__panel', role: 'group', 'aria-label': 'Add a ruleset' });
  const summary = element('summary', { class: 'button button--small' }, 'Add ruleset');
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
      option('Own TOML', 'Paste or load a gitleaks configuration.', { name: '', toml: '', disabled: '' }),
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
    placeholder: 'Filter rules',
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
  const pickerList = element('ul', { class: 'picker__list', 'aria-label': 'Rules' });
  const pickerBar = element(
    'div',
    { class: 'picker__bar' },
    element('label', { class: 'field__label', for: `${prefix}-search` }, 'Rules'),
    search,
    element('div', { class: 'segmented', role: 'group', 'aria-label': 'Show rules' }, allButton, offButton),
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
    allButton.textContent = `All ${rules ? formatNumber(rules.length) : ''}`.trim();
    offButton.textContent = `Off ${formatNumber(offCount)}`;
    pickerBar.hidden = !rules?.length;
    if (rules === null) {
      replaceContent(pickerList);
      pickerState.textContent = rulesError || 'Loading the rules…';
    } else if (rules.length === 0) {
      replaceContent(pickerList);
      pickerState.textContent = usesBundled() ? 'This ruleset has no rules.' : 'Add [[rules]] with an id to the TOML to pick rules here.';
    } else {
      const shown = rules.filter(
        (rule) => (!offOnly || disabled.includes(rule.id)) && (!filter || rule.id.toLowerCase().includes(filter) || rule.description.toLowerCase().includes(filter)),
      );
      replaceContent(pickerList, shown.map(ruleSwitch));
      pickerState.textContent =
        shown.length === rules.length ? `${formatNumber(rules.length - offCount)} of ${formatNumber(rules.length)} rules on.` : `${formatNumber(shown.length)} of ${formatNumber(rules.length)} rules shown.`;
    }
    replaceContent(
      unknownList,
      unknown.map((id) =>
        element(
          'div',
          { class: 'picker__unknown-row' },
          badge('error', 'Not in this ruleset'),
          element('code', null, id),
          element('button', { class: 'link-button', type: 'button', onclick: () => setRuleOff(id, false) }, 'Remove from the list'),
        ),
      ),
    );
    renderSummary();
  }

  function renderSummary() {
    summaryName.textContent = trimmedName() || 'New ruleset';
    let kind = badge('', 'Own TOML');
    if (usesBundled()) kind = badge('success', 'Bundled');
    else if (isBundledName()) kind = badge('', 'Edited copy');
    replaceContent(summaryKind, kind);
    if (rules === null) {
      summaryCount.textContent = rulesError ? 'Rules not loaded' : 'Loading…';
      return;
    }
    const known = new Set(rules.map((rule) => rule.id));
    const offCount = disabled.filter((id) => known.has(id)).length;
    const unknownCount = disabled.length - offCount;
    replaceContent(
      summaryCount,
      `${formatNumber(rules.length - offCount)} of ${formatNumber(rules.length)} on`,
      unknownCount ? [' ', badge('error', `${unknownCount} unknown`)] : null,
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
        rulesError = `The bundled rules cannot be loaded: ${error.message}`;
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
          bundledText.textContent = `The bundled rules cannot be loaded: ${error.message}`;
        } finally {
          copyButton.disabled = false;
        }
      },
    },
    'Edit a copy',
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
    'Use the bundled rules',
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
    element('label', { class: 'field__label', for: `${prefix}-name` }, 'Name'),
    name,
    helpText(`${prefix}-name-help`, 'Small letters, digits, dots, dashes, and underscores.'),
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
        element('button', { class: 'button button--small', type: 'button', onclick: () => fileInput.click() }, 'Load a file'),
        resetButton,
        fileInput,
      ),
    ),
    toml,
    helpText(
      `${prefix}-toml-help`,
      'A gitleaks configuration: [[rules]] with an id and a regex, and optional keywords, entropy, secretGroup, and allowlists. [extend] is not supported: add the other configuration as its own ruleset.',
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
    input('id', 'Rule ID', rule.id, { placeholder: 'internal-token' }),
    input('regex', 'Regular expression', rule.regex, {
      class: 'field--regex',
      placeholder: '\\b(itk_[A-Za-z0-9]{32})\\b',
      help: 'Go syntax. It matches the secret, or holds it in a capture group.',
    }),
    input('keywords', 'Keywords', rule.keywords, {
      class: 'field--keywords',
      placeholder: 'itk_',
      help: 'Comma-separated. The rule runs only on text with one of them, which keeps scans fast. Empty: all text.',
    }),
    input('secret_group', 'Group', rule.secret_group, { class: 'field--small', inputMode: 'numeric', placeholder: '0', help: 'The capture group of the secret. 0: the whole match.' }),
    input('entropy', 'Entropy', rule.entropy, { class: 'field--small', inputMode: 'decimal', placeholder: '0', help: '0 to 8. Values this random or less are skipped.' }),
  );

  const summaryName = element('code', { class: 'item__name' });
  const summaryRegex = element('code', { class: 'item__meta item__regex' });
  const sync = () => {
    summaryName.textContent = inputs.id.value.trim() || 'New rule';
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
