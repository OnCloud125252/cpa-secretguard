import { alert, badge, card, element, replaceContent } from './dom.js';
import { formatNumber, formatTime } from './format.js';
import {
  changedKeys,
  EMPTY_RULE,
  formValues,
  mergeSettings,
  NUMBER_SETTINGS,
  parseSettings,
  RULE_LISTS,
  sameValues,
  splitLines,
  withRuleDisabled,
} from './settings-model.js';

const FORM_ID = 'settings-form';
// After a save, the page waits this long for the plugin to read the new
// settings from config.yaml.
const APPLY_TIMEOUT_MS = 30_000;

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
  // The editors of each rule list, by setting name: extra_rules, watch_rules.
  const ruleLists = new Map();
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
    return {
      key_file: fields.get('key_file').value,
      numbers,
      lists: { allow: fields.get('allow').value, disabled_rules: fields.get('disabled_rules').value },
      show_recent_secrets: fields.get('show_recent_secrets').checked,
      ...Object.fromEntries(
        RULE_LISTS.map(({ name }) => [
          name,
          [...ruleLists.get(name).list.children].map((editor) => {
            const value = (field) => editor.querySelector(`[data-rule-field="${field}"]`).value;
            return { id: value('id'), regex: value('regex'), keywords: value('keywords'), secret_group: value('secret_group'), entropy: value('entropy') };
          }),
        ]),
      ),
    };
  }

  // fieldFor finds the input of an error field, and a prefix for an item of a
  // list: "allow.2" is line 3 of the allow box.
  function fieldFor(key) {
    const rule = /^(extra_rules|watch_rules)\.(\d+)\.(\w+)$/.exec(key);
    if (rule) return { input: ruleLists.get(rule[1])?.list.children[Number(rule[2])]?.querySelector(`[data-rule-field="${rule[3]}"]`) };
    const item = /^(allow|disabled_rules)\.(\d+)$/.exec(key);
    if (item) return { input: fields.get(item[1]), prefix: `Line ${Number(item[2]) + 1}: ` };
    return { input: fields.get(key) };
  }

  function draftDisabled() {
    return dirty ? new Set(splitLines(fields.get('disabled_rules').value)) : null;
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
    ruleLists.clear();
    const extraRules = ruleListEditor('extra_rules', values.extra_rules, 'No extra rules. The plugin uses the gitleaks rules and its built-in rules.');
    const watchRules = ruleListEditor('watch_rules', values.watch_rules, 'No watch rules of your own. The built-in watch rules still run.');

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
        'Limits',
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
      ),
      card(
        'Detection',
        null,
        element(
          'div',
          { class: 'card__body' },
          element(
            'div',
            { class: 'fields' },
            listField('allow', 'Allowed values', values.lists.allow, {
              help: 'One regular expression per line, in Go syntax, such as (?i)sk-test-[a-z0-9]+. The plugin never replaces a value that fully matches one.',
              placeholder: 'sk-test-[A-Za-z0-9]+',
            }),
            listField('disabled_rules', 'Rules turned off', values.lists.disabled_rules, {
              help: 'One rule ID per line. You can also use the switches in the Rules table on the Overview tab.',
              placeholder: 'generic-api-key',
            }),
          ),
        ),
      ),
      card('Extra rules', extraRules.addButton, element('div', { class: 'card__body' }, extraRules.list, extraRules.empty)),
      recentSecretsCard(values.show_recent_secrets),
      card(
        'Watch rules',
        watchRules.addButton,
        element(
          'div',
          { class: 'card__body stack' },
          element(
            'p',
            { class: 'field__help' },
            'A watch rule finds values that no rule replaces, so you can see what the plugin misses. ',
            'The list of recent secrets shows them as Not replaced, and they go to the model API as they are. ',
            'Besides your rules, the plugin watches with the rules that are turned off, with key names such as DB_PASSWORD=, and for long random strings. ',
            'Watch rules run only while Show recent secrets is on, and then a scan of a new text takes about 3 times as long.',
          ),
          watchRules.list,
          watchRules.empty,
        ),
      ),
    );
    replaceContent(formHost, form);
    initialValues = readValues();
    dirty = false;
    showEffective();
    renderActions();
    onDraftChange(null);
  }

  // ruleListEditor makes the editors of one rule list, with its Add rule
  // button.
  function ruleListEditor(name, rules, emptyText) {
    const list = element('div', { class: 'stack' });
    const empty = element('div', { class: 'empty-editor' }, emptyText);
    const sync = () => {
      empty.hidden = list.children.length > 0;
      [...list.children].forEach((editor, index) => {
        editor.querySelector('.rule-editor__index').textContent = `Rule ${index + 1}`;
      });
    };
    const add = (rule) => {
      list.append(
        ruleEditor(rule, () => {
          sync();
          updateDirty();
        }),
      );
      sync();
    };
    for (const rule of rules) add(rule);
    const addButton = element(
      'button',
      {
        class: 'button button--small',
        type: 'button',
        onclick: () => {
          add({ ...EMPTY_RULE });
          list.lastElementChild.querySelector('input').focus();
          updateDirty();
        },
      },
      'Add rule',
    );
    const editor = { list, empty, add, addButton };
    ruleLists.set(name, editor);
    return editor;
  }

  // The warning sits next to the switch, so it is read before the list is on.
  function recentSecretsCard(checked) {
    const id = 'setting-show_recent_secrets';
    const input = element('input', { class: 'checkbox', type: 'checkbox', id, name: 'show_recent_secrets', checked, 'aria-describedby': `${id}-help ${id}-memory ${id}-risk` });
    fields.set('show_recent_secrets', input);
    return card(
      'Recent secrets',
      null,
      element(
        'div',
        { class: 'card__body stack recent-setting' },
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
            'It marks the secrets that went to the model API unchanged, so you know which ones to rotate.',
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

  function listField(name, label, value, options) {
    const id = `setting-${name}`;
    const helpId = `${id}-help`;
    const textarea = element('textarea', {
      class: 'textarea',
      id,
      name,
      rows: 5,
      spellcheck: 'false',
      placeholder: options.placeholder,
      'aria-describedby': helpId,
      value,
    });
    fields.set(name, textarea);
    return element(
      'div',
      { class: 'field' },
      element('label', { class: 'field__label', for: id }, label, element('code', null, name)),
      textarea,
      element('p', { class: 'field__help', id: helpId }, options.help),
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
        input('id', 'Rule ID', rule.id, { placeholder: 'internal-token', help: 'A new ID. It names the rule in the Rules table and in the list of recent secrets.' }),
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
    // addExtraRule adds an extra rule to the draft and moves to it. It returns
    // false when the settings are not loaded.
    addExtraRule(rule) {
      if (!config) return false;
      const extra = ruleLists.get('extra_rules');
      extra.add({ ...EMPTY_RULE, ...rule });
      updateDirty();
      const editor = extra.list.lastElementChild;
      editor.scrollIntoView({ block: 'center' });
      editor.querySelector('input').focus();
      return true;
    },
    // setRuleDisabled changes the draft list of turned-off rules. It returns
    // false when the settings are not loaded.
    setRuleDisabled(id, disabled) {
      if (!config) return false;
      const box = fields.get('disabled_rules');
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
    if (finding.reason === 'allowed') return [badge('', 'Not replaced'), ' Allowed by ', element('code', null, finding.allow)];
    if (finding.reason === 'too_short') return [badge('', 'Not replaced'), ' Shorter than the shortest secret'];
    if (finding.reason === 'watch') return [badge('warning', 'Not replaced'), ' Only a watch rule or a rule that is off finds it. The list of recent secrets shows it.'];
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
