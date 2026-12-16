import { alert, badge, card, element, replaceContent } from './dom.js';
import { formatNumber, formatTime } from './format.js';
import {
  BUNDLED_RULESETS,
  changedKeys,
  disabledRuleKeys,
  EMPTY_RULE,
  EMPTY_RULESET,
  formValues,
  mergeSettings,
  NUMBER_SETTINGS,
  parseSettings,
  RULE_SECTIONS,
  sameValues,
  splitRuleKey,
  withRuleDisabled,
} from './settings-model.js';

const FORM_ID = 'settings-form';
// After a save, the page waits this long for the plugin to read the new
// settings from config.yaml.
const APPLY_TIMEOUT_MS = 30_000;

// What each kind of rules does, as its card says.
const SECTION_INFO = {
  replace: {
    title: 'Replace rules',
    intro:
      'The plugin replaces each value that these rules find with a placeholder, and restores it in the answers. The Rules table on the Overview tab counts them, and its switches turn rules off here.',
    emptyRulesets: 'No rulesets. Only the extra rules replace values.',
    emptyExtra: 'No extra rules.',
  },
  allow: {
    title: 'Allow rules',
    intro:
      'The plugin never replaces a value when the match of an allow rule covers the whole value, such as a test key. The list of recent secrets does not show these values. Allow rules come first, before the replace and watch rules.',
    emptyRulesets: 'No rulesets.',
    emptyExtra: 'No extra rules. Add one for values that are not secret, such as sk-test-[A-Za-z0-9]+.',
  },
  watch: {
    title: 'Watch rules',
    intro:
      'Watch rules find values that no replace rule replaces, so you can see what the plugin misses. The list of recent secrets shows them as Not replaced, and they go to the model API as they are. The replace rules that are turned off also run here. Watch rules run only while Show recent secrets is on, and a scan of a new text then takes about 1.6 times as long.',
    emptyRulesets: 'No rulesets. Only the extra rules and the replace rules that are off watch values.',
    emptyExtra: 'No extra rules.',
  },
};

// BUNDLED_TEXT says what each bundled ruleset holds.
const BUNDLED_TEXT = {
  gitleaks: 'The default rules of gitleaks, about 220, for the keys of many services. They come with the plugin, so a plugin update can add rules.',
  secretguard: 'The rules of the plugin for what the gitleaks rules miss: sk- keys, tokens in URLs, passwords in connection URLs, and private keys that are cut.',
  'secretguard-watch': 'Loose rules for values after key names such as DB_PASSWORD=, and for long random strings.',
};

// createSettings returns the Settings tab. It edits the plugin object in
// config.yaml through the management API: the plugin checks the settings
// first, and the write names the version of config.yaml that it read, so it
// never overwrites a change that it did not see.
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
  let ruleCount = 0;
  let lastStatus = null;
  // The editors of each kind of rules: { rulesets, extra } lists by section.
  const sections = new Map();
  const helpNodes = new Map();
  const fields = new Map();

  const intro = element('p');
  const notices = element('div', { class: 'stack' });
  const formHost = element('div');
  const tester = createTester();
  const actionBar = element('div', { class: 'form-actions' });
  const panel = element(
    'section',
    { class: 'stack', id: 'panel-settings', role: 'tabpanel', 'aria-labelledby': 'tab-settings', hidden: true },
    element('div', { class: 'alert' }, intro),
    notices,
    formHost,
    tester.element,
    actionBar,
  );

  // Values

  function readValues() {
    const numbers = {};
    for (const setting of NUMBER_SETTINGS) numbers[setting.name] = fields.get(setting.name).value;
    const rules = {};
    for (const section of RULE_SECTIONS) {
      const { rulesets, extra } = sections.get(section);
      rules[section] = {
        rulesets: [...rulesets.list.children].map((editor) => {
          const value = (field) => editor.querySelector(`[data-ruleset-field="${field}"]`).value;
          return { name: value('name'), toml: value('toml'), disabled: value('disabled') };
        }),
        extra: [...extra.list.children].map((editor) => {
          const value = (field) => editor.querySelector(`[data-rule-field="${field}"]`).value;
          return { id: value('id'), regex: value('regex'), keywords: value('keywords'), secret_group: value('secret_group'), entropy: value('entropy') };
        }),
      };
    }
    return {
      key_file: fields.get('key_file').value,
      numbers,
      show_recent_secrets: fields.get('show_recent_secrets').checked,
      rules,
    };
  }

  // fieldFor finds the input of an error field, and a prefix for an item of a
  // list: "rules.replace.rulesets.0.disabled.2" is line 3 of the turned-off
  // rules of the first replace ruleset.
  function fieldFor(key) {
    const extra = /^rules\.(\w+)\.extra\.(\d+)\.(\w+)$/.exec(key);
    if (extra) return { input: sections.get(extra[1])?.extra.list.children[Number(extra[2])]?.querySelector(`[data-rule-field="${extra[3]}"]`) };
    const ruleset = /^rules\.(\w+)\.rulesets\.(\d+)\.(name|toml|disabled)(?:\.(\d+))?$/.exec(key);
    if (ruleset) {
      const input = sections.get(ruleset[1])?.rulesets.list.children[Number(ruleset[2])]?.querySelector(`[data-ruleset-field="${ruleset[3]}"]`);
      return { input, prefix: ruleset[4] === undefined ? '' : `Line ${Number(ruleset[4]) + 1}: ` };
    }
    return { input: fields.get(key) };
  }

  function draftDisabled() {
    return dirty ? disabledRuleKeys(readValues()) : null;
  }

  function updateDirty(event) {
    // An edited field loses its error: the error was about the old text.
    const edited = event?.target;
    if (edited?.getAttribute?.('aria-invalid') === 'true') {
      edited.removeAttribute('aria-invalid');
      document.getElementById(edited.getAttribute('aria-errormessage'))?.remove();
    }
    const next = !sameValues(readValues(), initialValues);
    if (next !== dirty) {
      dirty = next;
      if (!conflict) message = null;
      if (!dirty) clearErrors();
      renderActions();
    }
    onDraftChange(draftDisabled());
  }

  // Rendering

  function renderIntro() {
    const applied = lastStatus?.config?.applied_at;
    replaceContent(
      intro,
      'Saved settings go to config.yaml of CLIProxyAPI, and the plugin reads them within seconds, without a restart. ',
      applied ? `It last read its settings at ${formatTime(applied)}. ` : '',
      'Turn the plugin on or off and set its priority on the Plugins page of the management center.',
    );
  }

  function renderNotices() {
    const items = [];
    if (loadError || loading) {
      items.push(
        alert(
          'error',
          'The settings cannot be loaded',
          loading ? 'Trying again…' : `${loadError} The page shows no form, so it cannot save over settings that it did not read.`,
          loading ? null : element('button', { class: 'link-button', type: 'button', onclick: load }, 'Try again'),
        ),
      );
    }
    if (lastStatus && !lastStatus.config.ok) {
      items.push(
        alert(
          'error',
          'The plugin cannot use its settings',
          `${lastStatus.config.error} It blocks every request until you fix this, and saving checks the fix first.`,
        ),
      );
    }
    replaceContent(notices, items);
    notices.hidden = items.length === 0;
  }

  function renderActions() {
    actionBar.hidden = !config;
    let statusNode;
    if (message) {
      const labels = { error: 'Not saved', success: 'Saved', pending: 'Saved', warning: 'Saved' };
      const kinds = { error: 'error', success: 'success', pending: '', warning: 'warning' };
      statusNode = element(
        'div',
        { class: 'form-actions__status', role: message.kind === 'error' ? 'alert' : 'status' },
        badge(kinds[message.kind], labels[message.kind]),
        ' ',
        message.text,
        (message.actions ?? []).map((action) => [' ', element('button', { class: 'link-button', type: 'button', onclick: action.run }, action.label)]),
      );
    } else {
      statusNode = element('div', { class: 'form-actions__status' }, dirty ? 'You have changes that are not saved.' : 'No changes.');
    }
    replaceContent(
      actionBar,
      statusNode,
      element(
        'button',
        { class: 'button button--primary', type: 'submit', form: FORM_ID, disabled: !dirty || saving || !config || Boolean(conflict) },
        saving ? 'Saving…' : 'Save',
      ),
      element('button', { class: 'button', type: 'button', disabled: !dirty || saving, onclick: discard }, 'Discard'),
    );
  }

  function build(values) {
    fields.clear();
    helpNodes.clear();
    sections.clear();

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
        oninput: updateDirty,
      },
      card(
        'Placeholder key',
        null,
        element(
          'div',
          { class: 'card__body' },
          element(
            'div',
            { class: 'fields' },
            textField('key_file', 'Key file', values.key_file, {
              placeholder: 'Empty: the plugin makes and uses its own key',
              help: 'A file with 64 or more hex characters. Leave it empty to use the key that the plugin makes in its data directory.',
              wide: true,
            }),
          ),
          element(
            'p',
            { class: 'note' },
            'A new key changes every placeholder. The prompt cache of the model API misses once. If the plugin cannot read the file, it blocks every request.',
          ),
        ),
      ),
      card(
        'General',
        null,
        element(
          'div',
          { class: 'card__body' },
          element(
            'div',
            { class: 'fields' },
            NUMBER_SETTINGS.map((setting) =>
              textField(setting.name, setting.label, values.numbers[setting.name], {
                unit: setting.unit,
                placeholder: `Default: ${formatNumber(setting.fallback)}`,
                help: setting.help,
                inputMode: 'numeric',
              }),
            ),
          ),
        ),
        recentSecretsField(values.show_recent_secrets),
      ),
      RULE_SECTIONS.map((section) => ruleSectionCard(section, values.rules[section])),
    );
    replaceContent(formHost, form);
    initialValues = readValues();
    dirty = false;
    showEffective();
    renderActions();
    onDraftChange(null);
  }

  // ruleSectionCard makes the card of one kind of rules: its rulesets and
  // its extra rules.
  function ruleSectionCard(section, values) {
    const info = SECTION_INFO[section];
    const rulesets = editorList(info.emptyRulesets, (ruleset, onRemove) => rulesetEditor(ruleset, onRemove), 'Ruleset');
    const extra = editorList(info.emptyExtra, (rule, onRemove) => ruleEditor(rule, onRemove), 'Rule');
    for (const ruleset of values.rulesets) rulesets.add(ruleset);
    for (const rule of values.extra) extra.add(rule);
    sections.set(section, { rulesets, extra });
    const addButton = (label, list, empty) =>
      element(
        'button',
        {
          class: 'button button--small',
          type: 'button',
          onclick: () => {
            list.add({ ...empty });
            list.list.lastElementChild.querySelector('input').focus();
            updateDirty();
          },
        },
        label,
      );
    return card(
      info.title,
      null,
      element(
        'div',
        { class: 'card__body stack' },
        element('p', { class: 'field__help' }, info.intro),
        element(
          'section',
          { class: 'rule-group' },
          element('div', { class: 'rule-group__header' }, element('h3', { class: 'rule-group__title' }, 'Rulesets'), addButton('Add ruleset', rulesets, EMPTY_RULESET)),
          element(
            'p',
            { class: 'field__help' },
            `gitleaks configurations in TOML. Each rule has the key <ruleset name>/<rule ID>. A ruleset named ${BUNDLED_RULESETS.join(', ')} with no TOML uses the rules that come with the plugin.`,
          ),
          rulesets.list,
          rulesets.empty,
        ),
        element(
          'section',
          { class: 'rule-group' },
          element('div', { class: 'rule-group__header' }, element('h3', { class: 'rule-group__title' }, 'Extra rules'), addButton('Add rule', extra, EMPTY_RULE)),
          element('p', { class: 'field__help' }, 'Single rules in gitleaks terms. Their keys are extra/<rule ID>.'),
          extra.list,
          extra.empty,
        ),
      ),
    );
  }

  // editorList keeps a list of editors with a numbered header and an empty
  // state.
  function editorList(emptyText, makeEditor, noun) {
    const list = element('div', { class: 'rule-list' });
    const empty = element('div', { class: 'empty-editor' }, emptyText);
    const sync = () => {
      empty.hidden = list.children.length > 0;
      [...list.children].forEach((editor, index) => {
        editor.querySelector('.rule-editor__index').textContent = `${noun} ${index + 1}`;
      });
    };
    const add = (value) => {
      list.append(
        makeEditor(value, () => {
          sync();
          updateDirty();
        }),
      );
      sync();
    };
    sync();
    return { list, empty, add };
  }

  // rulesetEditor edits one ruleset. A ruleset with a bundled name and no
  // TOML uses the bundled rules: the editor then shows what they are, and
  // Edit a copy fills in their TOML.
  function rulesetEditor(ruleset, onRemove) {
    ruleCount += 1;
    const prefix = `ruleset-${ruleCount}`;
    const field = (name, label, control, help) =>
      element(
        'div',
        { class: 'field' },
        element('label', { class: 'field__label', for: `${prefix}-${name}` }, label),
        control,
        help ? element('p', { class: 'field__help', id: `${prefix}-${name}-help` }, help) : null,
      );
    const name = element('input', {
      class: 'input mono',
      id: `${prefix}-name`,
      'data-ruleset-field': 'name',
      value: ruleset.name,
      placeholder: 'company',
      spellcheck: 'false',
      autocomplete: 'off',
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
    const disabled = element('textarea', {
      class: 'textarea',
      id: `${prefix}-disabled`,
      'data-ruleset-field': 'disabled',
      rows: 2,
      spellcheck: 'false',
      placeholder: 'rule-id',
      'aria-describedby': `${prefix}-disabled-help`,
      value: ruleset.disabled,
    });
    const kind = element('span');
    const bundledText = element('p', { class: 'field__help' });
    const fileInput = element('input', {
      type: 'file',
      accept: '.toml,text/plain',
      hidden: true,
      onchange: async () => {
        const file = fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        toml.value = await file.text();
        changed();
      },
    });
    const copyButton = element(
      'button',
      {
        class: 'button button--small',
        type: 'button',
        onclick: async () => {
          copyButton.disabled = true;
          try {
            toml.value = await client.bundledRuleset(name.value.trim());
            changed();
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
          changed();
        },
      },
      'Use the bundled rules',
    );
    const bundledPanel = element('div', { class: 'ruleset-editor__bundled' }, bundledText, element('div', null, copyButton));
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
      element(
        'p',
        { class: 'field__help', id: `${prefix}-toml-help` },
        'A gitleaks configuration: [[rules]] with an id and a regex, and optional keywords, entropy, secretGroup, and allowlists. [extend] is not supported: add the other configuration as its own ruleset.',
      ),
    );
    // sync shows the bundled rules or the TOML, after the name or the TOML
    // changed.
    const sync = () => {
      const bundledName = BUNDLED_RULESETS.includes(name.value.trim());
      const usesBundled = bundledName && !toml.value.trim();
      bundledPanel.hidden = !usesBundled;
      tomlField.hidden = usesBundled;
      resetButton.hidden = !bundledName || usesBundled;
      bundledText.textContent = usesBundled ? BUNDLED_TEXT[name.value.trim()] : '';
      let label = 'Own TOML';
      if (usesBundled) label = 'Bundled with the plugin';
      else if (bundledName) label = 'Edited copy';
      replaceContent(kind, badge(usesBundled ? 'success' : '', label));
    };
    const changed = () => {
      sync();
      updateDirty();
    };
    const editor = element(
      'div',
      { class: 'rule-editor', oninput: sync },
      element(
        'div',
        { class: 'rule-editor__header' },
        element('span', { class: 'rule-editor__index' }),
        kind,
        element(
          'button',
          {
            class: 'button button--ghost button--small button--danger',
            type: 'button',
            onclick: () => {
              editor.remove();
              onRemove();
            },
          },
          'Remove',
        ),
      ),
      element(
        'div',
        { class: 'ruleset-editor__body' },
        field('name', 'Name', name),
        field('disabled', 'Rules turned off', disabled, 'One rule ID per line, without the ruleset name.'),
        bundledPanel,
        tomlField,
      ),
    );
    sync();
    return editor;
  }

  // The warning sits next to the switch, so it is read before the list is on.
  function recentSecretsField(checked) {
    const id = 'setting-show_recent_secrets';
    const input = element('input', { class: 'checkbox', type: 'checkbox', id, name: 'show_recent_secrets', checked, 'aria-describedby': `${id}-help ${id}-memory ${id}-risk` });
    fields.set('show_recent_secrets', input);
    return element(
      'div',
      { class: 'card__body card__body--divided stack recent-setting' },
      element(
        'div',
        { class: 'field' },
        element(
          'label',
          { class: 'check', for: id },
          input,
          element('span', { class: 'field__label' }, 'Show recent secrets', element('code', null, 'show_recent_secrets')),
        ),
        element(
          'p',
          { class: 'field__help', id: `${id}-help` },
          'The Overview tab lists the secrets that the plugin replaced in the last hour, with only the first and last characters of each. ',
          'It marks the secrets that went to the model API unchanged, so you know which ones to rotate. ',
          'It also lists the values that the watch rules find.',
        ),
      ),
      element(
        'div',
        { class: 'alert', id: `${id}-memory` },
        element(
          'div',
          null,
          element('p', { class: 'alert__title' }, 'The list is in memory only'),
          element(
            'p',
            null,
            'The plugin keeps the list in its memory and never writes it to disk. ',
            'The request log of CLIProxyAPI does not record answers of the management API. ',
            'The list is cleared when you turn this off, when the settings break, and when CLIProxyAPI restarts. ',
            'A secret that went to the model API unchanged stays in the list until you forget it, up to 100 secrets in total.',
          ),
        ),
      ),
      element(
        'div',
        { class: 'alert alert--warning', id: `${id}-risk` },
        element(
          'div',
          null,
          element('p', { class: 'alert__title' }, 'It is still a security risk'),
          element(
            'ul',
            { class: 'alert__list' },
            element('li', null, 'Anyone with the management key can read the list.'),
            element('li', null, 'A part of a secret makes it easier to guess. Each end shows at most 4 characters, and at most a quarter of the value in total.'),
            element('li', null, 'On a CLIProxyAPI that other people use, you also see parts of their secrets.'),
            element('li', null, 'The operating system can still write the memory of CLIProxyAPI to swap or to a crash dump.'),
          ),
        ),
      ),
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
      { class: `field${options.wide ? ' field--wide' : ''}` },
      element(
        'label',
        { class: 'field__label', for: id },
        label,
        options.unit ? element('span', { class: 'visually-hidden' }, `, ${options.unit}`) : null,
        element('code', null, name),
      ),
      control,
      help,
    );
  }

  function ruleEditor(rule, onRemove) {
    ruleCount += 1;
    const prefix = `rule-${ruleCount}`;
    const input = (name, label, value, options = {}) => {
      const helpId = options.help ? `${prefix}-${name}-help` : null;
      return element(
        'div',
        { class: `field${options.class ? ` ${options.class}` : ''}` },
        element('label', { class: 'field__label', for: `${prefix}-${name}` }, label),
        element('input', {
          class: 'input mono',
          id: `${prefix}-${name}`,
          'data-rule-field': name,
          value,
          placeholder: options.placeholder,
          inputmode: options.inputMode,
          spellcheck: 'false',
          autocomplete: 'off',
          'aria-describedby': helpId,
        }),
        options.help ? element('p', { class: 'field__help', id: helpId }, options.help) : null,
      );
    };
    const editor = element(
      'div',
      { class: 'rule-editor' },
      element(
        'div',
        { class: 'rule-editor__header' },
        element('span', { class: 'rule-editor__index' }),
        element(
          'button',
          {
            class: 'button button--ghost button--small button--danger',
            type: 'button',
            onclick: () => {
              editor.remove();
              onRemove();
            },
          },
          'Remove',
        ),
      ),
      element(
        'div',
        { class: 'rule-editor__body' },
        input('id', 'Rule ID', rule.id, { placeholder: 'internal-token', help: 'The Rules table and the list of recent secrets name the rule extra/<ID>.' }),
        input('regex', 'Regular expression', rule.regex, {
          class: 'field--regex',
          placeholder: '\\b(itk_[A-Za-z0-9]{32})\\b',
          help: 'Go syntax. It matches the secret, or holds it in a capture group.',
        }),
        input('keywords', 'Keywords', rule.keywords, {
          class: 'field--keywords',
          placeholder: 'itk_',
          help: 'Comma-separated. The rule runs only on text that holds one of them, which keeps scans fast. Empty: the rule runs on all text.',
        }),
        input('secret_group', 'Group', rule.secret_group, {
          class: 'field--small',
          inputMode: 'numeric',
          placeholder: '0',
          help: 'The capture group that holds the secret. 0 is the whole match.',
        }),
        input('entropy', 'Entropy', rule.entropy, {
          class: 'field--small',
          inputMode: 'decimal',
          placeholder: '0',
          help: 'From 0 to 8. Values this random or less are skipped. 0 keeps all.',
        }),
      ),
    );
    return editor;
  }

  function showEffective() {
    const effective = lastStatus?.config?.effective;
    for (const setting of NUMBER_SETTINGS) {
      const help = helpNodes.get(setting.name);
      if (!help) continue;
      const current = effective?.[setting.name];
      help.node.textContent = current === undefined ? help.text : `${help.text} The plugin uses ${formatNumber(current)} now.`;
    }
  }

  function clearErrors() {
    for (const node of formHost.querySelectorAll('[data-field-error]')) node.remove();
    for (const node of formHost.querySelectorAll('[aria-invalid]')) node.removeAttribute('aria-invalid');
  }

  // showErrors marks each field with an error. It returns the messages of
  // errors without a field.
  function showErrors(errors) {
    clearErrors();
    const general = [];
    const byInput = new Map();
    for (const { field, message: text } of errors) {
      const { input, prefix = '' } = field ? fieldFor(field) : {};
      if (!input) {
        general.push(text);
        continue;
      }
      byInput.set(input, [...(byInput.get(input) ?? []), prefix + text]);
    }
    for (const [input, texts] of byInput) {
      const errorId = `${input.id}-error`;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-errormessage', errorId);
      input.closest('.field').append(element('p', { class: 'field__error', id: errorId, 'data-field-error': '' }, texts.join(' ')));
    }
    byInput.keys().next().value?.focus();
    return general;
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

  async function save() {
    if (saving || !config || !dirty) return;
    const { settings, errors } = parseSettings(readValues());
    if (errors.length) {
      showErrors(errors);
      message = { kind: 'error', text: 'Fix the marked fields.' };
      renderActions();
      return;
    }
    clearErrors();
    saving = true;
    message = null;
    renderActions();
    try {
      const next = mergeSettings(config.value, settings);
      const check = await client.validate(next);
      if (!check.ok) {
        const general = showErrors(check.errors);
        message = { kind: 'error', text: general.length ? `The plugin cannot use these settings: ${general.join(' ')}` : 'The plugin cannot use these settings. Fix the marked fields.' };
        return;
      }
      const generation = lastStatus?.config?.generation ?? 0;
      await client.savePluginConfig(next, config.etag);
      config = await client.pluginConfig();
      conflict = null;
      build(formValues(config.value));
      applyWait = { generation, deadline: Date.now() + APPLY_TIMEOUT_MS };
      message = { kind: 'pending', text: 'Waiting for the plugin to read the new settings…' };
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
      message = { kind: 'error', text: `Someone changed config.yaml, and the page cannot read the new version: ${error.message}` };
      return;
    }
    const keys = changedKeys(config.value, latest.value);
    conflict = latest;
    message = {
      kind: 'error',
      text: `Someone changed config.yaml after this page read it${keys.length ? `: ${keys.join(', ')}` : ''}. Your changes are still in the form.`,
      actions: [
        { label: 'Save mine over theirs', run: saveOverTheirs },
        { label: 'Discard mine and load theirs', run: load },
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
        ? { kind: 'success', text: `The plugin uses the new settings since ${formatTime(current.applied_at)}.` }
        : { kind: 'error', text: `Saved, but the plugin cannot use these settings: ${current.error}` };
      renderActions();
    } else if (Date.now() > applyWait.deadline) {
      applyWait = null;
      message = {
        kind: 'warning',
        text: 'Saved to config.yaml, but the plugin has not read it after 30 seconds. Restart CLIProxyAPI to apply it.',
      };
      renderActions();
    }
  }

  // Test a value

  function createTester() {
    const value = element('textarea', {
      class: 'textarea',
      id: 'test-value',
      rows: 3,
      spellcheck: 'false',
      placeholder: 'Paste text with a value to check, such as a log line or a config line.',
      'aria-describedby': 'test-value-help',
    });
    const results = element('div', { class: 'test-results', role: 'status' });
    const run = element('button', { class: 'button', type: 'button', onclick: test }, 'Test with the settings in the form');
    async function test() {
      if (!config) return;
      const parsed = parseSettings(readValues());
      if (parsed.errors.length) {
        showErrors(parsed.errors);
        replaceContent(results, alert('error', 'Fix the marked fields first.'));
        return;
      }
      run.disabled = true;
      run.textContent = 'Testing…';
      try {
        const answer = await client.test(mergeSettings(config.value, parsed.settings), value.value);
        if (!answer.ok) {
          const general = showErrors(answer.errors);
          replaceContent(results, alert('error', 'The settings in the form have errors', general.join(' ') || 'See the marked fields.'));
          return;
        }
        replaceContent(results, findingList(answer.findings));
      } catch (error) {
        replaceContent(results, alert('error', 'The test failed', error.message));
      } finally {
        run.disabled = false;
        run.textContent = 'Test with the settings in the form';
      }
    }
    return {
      element: card(
        'Test a value',
        null,
        element(
          'div',
          { class: 'card__body stack' },
          element(
            'div',
            { class: 'field' },
            element('label', { class: 'field__label', for: 'test-value' }, 'Text to check'),
            value,
            element(
              'p',
              { class: 'field__help', id: 'test-value-help' },
              'The test uses the settings in the form, also changes that are not saved. CLIProxyAPI checks the text and does not keep it.',
            ),
          ),
          element('div', null, run),
          results,
        ),
      ),
    };
  }

  return {
    element: panel,
    load,
    isDirty: () => dirty,
    isWaiting: () => Boolean(applyWait),
    // addExtraRule adds an extra replace rule to the draft and moves to it.
    // It returns false when the settings are not loaded.
    addExtraRule(rule) {
      if (!config) return false;
      const extra = sections.get('replace').extra;
      extra.add({ ...EMPTY_RULE, ...rule });
      updateDirty();
      const editor = extra.list.lastElementChild;
      editor.scrollIntoView({ block: 'center' });
      editor.querySelector('input').focus();
      return true;
    },
    // setRuleDisabled turns a replace rule on or off in the draft, by its key
    // <ruleset>/<rule ID>. It returns false when the settings are not loaded
    // or no replace ruleset has that name.
    setRuleDisabled(key, disabled) {
      if (!config) return false;
      const { ruleset, id } = splitRuleKey(key);
      const editor = [...sections.get('replace').rulesets.list.children].find((candidate) => candidate.querySelector('[data-ruleset-field="name"]').value.trim() === ruleset);
      if (!editor) return false;
      const box = editor.querySelector('[data-ruleset-field="disabled"]');
      box.value = withRuleDisabled(box.value, id, disabled);
      updateDirty();
      return true;
    },
    updateStatus(status) {
      lastStatus = status;
      renderIntro();
      renderNotices();
      showEffective();
      checkApplied();
    },
  };
}

function findingList(findings) {
  if (!findings.length) return element('p', { class: 'field__help' }, 'No rule finds a secret in this text.');
  const outcome = (finding) => {
    if (finding.reason === 'allowed') return [badge('', 'Not replaced'), ' The allow rule ', element('code', null, finding.allow), ' covers it.'];
    if (finding.reason === 'too_short') return [badge('', 'Not replaced'), ' Shorter than the shortest secret'];
    if (finding.reason === 'rule_off') return [badge('warning', 'Not replaced'), ' The rule is turned off. The list of recent secrets shows it.'];
    if (finding.reason === 'watch') return [badge('warning', 'Not replaced'), ' Only a watch rule finds it. The list of recent secrets shows it.'];
    return [badge('success', 'Replaced')];
  };
  return element(
    'ul',
    { class: 'findings' },
    findings.map((finding) =>
      element(
        'li',
        { class: 'findings__item' },
        element('code', { class: 'findings__match' }, finding.match),
        element('span', { class: 'findings__rule' }, 'Rule ', element('code', null, finding.rule)),
        element('span', { class: 'findings__outcome' }, outcome(finding)),
      ),
    ),
  );
}
