import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  changedKeys,
  describeChanges,
  disabledRuleKeys,
  EMPTY_WEBHOOK,
  formValues,
  maskedUrl,
  mergeSettings,
  parseSettings,
  parseWholeNumber,
  RULE_SECTIONS,
  rulesetRules,
  sameValues,
  sectionOf,
  splitRuleKey,
  WEBHOOK_EVENTS,
  webhookUrlError,
  withRuleDisabled,
} from '../js/settings-model.js';

describe('parseWholeNumber', () => {
  it('accepts digits with spaces, underscores and comma groups', () => {
    assert.deepEqual(parseWholeNumber('8'), { value: 8 });
    assert.deepEqual(parseWholeNumber(' 200 000 '), { value: 200000 });
    assert.deepEqual(parseWholeNumber('1_073_741_824'), { value: 1073741824 });
    assert.deepEqual(parseWholeNumber('1,073,741,824'), { value: 1073741824 });
  });

  it('gives undefined for an empty field', () => {
    assert.deepEqual(parseWholeNumber(''), { value: undefined });
    assert.deepEqual(parseWholeNumber('   '), { value: undefined });
  });

  it('rejects text that is not a whole number', () => {
    for (const text of ['1,5', '1e3', '1.5', '-8', '0x10', '12,34', 'eight', '1,0000']) {
      assert.ok(parseWholeNumber(text).error, `${text} must fail`);
    }
  });

  it('rejects values below the minimum and above the safe range', () => {
    assert.ok(parseWholeNumber('0').error);
    assert.deepEqual(parseWholeNumber('0', { minimum: 0 }), { value: 0 });
    assert.ok(parseWholeNumber('9007199254740993').error);
  });
});

describe('parseSettings', () => {
  const empty = formValues({});

  it('turns empty fields and default rules into undefined, so the defaults apply', () => {
    const { settings, errors } = parseSettings(empty);
    assert.deepEqual(errors, []);
    for (const value of Object.values(settings)) assert.equal(value, undefined);
  });

  it('shows the default rulesets when the settings name none', () => {
    assert.deepEqual(
      RULE_SECTIONS.map((section) => empty.rules[section].rulesets.map((ruleset) => ruleset.name)),
      [['gitleaks', 'secretguard'], [], ['secretguard-watch']],
    );
  });

  it('reads numbers, rulesets and extra rules', () => {
    const values = formValues({
      key_file: ' /run/secrets/key ',
      min_length: 12,
      rules: {
        replace: {
          rulesets: [{ name: 'gitleaks', disabled: ['generic-api-key'] }, { name: 'company', toml: '[[rules]]\nid = "x"' }],
          extra: [{ id: 'token', regex: 'tok_[a-z]+', secret_group: 1, keywords: ['tok_'], entropy: 3.5 }],
        },
        allow: { extra: [{ id: 'test-keys', regex: 'sk-test-.+' }] },
      },
    });
    values.rules.replace.rulesets[0].disabled += '\n\n  jwt  \n';
    const { settings, errors } = parseSettings(values);
    assert.deepEqual(errors, []);
    assert.equal(settings.key_file, '/run/secrets/key');
    assert.equal(settings.min_length, 12);
    assert.deepEqual(settings.rules, {
      replace: {
        rulesets: [{ name: 'gitleaks', disabled: ['generic-api-key', 'jwt'] }, { name: 'company', toml: '[[rules]]\nid = "x"' }],
        extra: [{ id: 'token', regex: 'tok_[a-z]+', secret_group: 1, keywords: ['tok_'], entropy: 3.5 }],
      },
      allow: { extra: [{ id: 'test-keys', regex: 'sk-test-.+' }] },
    });
  });

  it('keeps an empty list of rulesets, which turns the defaults off', () => {
    const values = formValues({ rules: { watch: { rulesets: [] } } });
    assert.deepEqual(parseSettings(values).settings.rules, { watch: { rulesets: [] } });
  });

  it('keeps show_recent_secrets only when it is on', () => {
    assert.equal(formValues({ show_recent_secrets: true }).show_recent_secrets, true);
    assert.equal(formValues({ show_recent_secrets: 'yes' }).show_recent_secrets, false);
    assert.equal(parseSettings(formValues({ show_recent_secrets: true })).settings.show_recent_secrets, true);
    assert.equal(parseSettings(formValues({ show_recent_secrets: false })).settings.show_recent_secrets, undefined);
    assert.deepEqual(mergeSettings({ show_recent_secrets: true, enabled: true }, { show_recent_secrets: undefined }), { enabled: true });
  });

  it('leaves out group 0 and entropy 0, which are the defaults', () => {
    const values = formValues({ rules: { watch: { extra: [{ id: 'x', regex: 'y', secret_group: 0, entropy: 0 }] } } });
    assert.deepEqual(parseSettings(values).settings.rules.watch.extra, [{ id: 'x', regex: 'y' }]);
  });

  it('names the field of each error', () => {
    const values = formValues({});
    values.numbers.min_length = '1,5';
    values.rules.replace.extra = [
      { id: '', regex: '', keywords: '', secret_group: 'one', entropy: 'high' },
      { id: 'same', regex: 'a', keywords: '', secret_group: '', entropy: '' },
    ];
    values.rules.watch.extra = [{ id: 'same', regex: 'b', keywords: '', secret_group: '', entropy: '' }];
    values.rules.allow.rulesets = [
      { name: 'mine', toml: ' ', disabled: '' },
      { name: 'gitleaks', toml: '', disabled: '' },
      { name: 'Mine', toml: 'x', disabled: '' },
    ];
    const fields = parseSettings(values).errors.map((error) => error.field);
    assert.deepEqual(fields.sort(), [
      'min_length',
      'rules.allow.rulesets.0.toml',
      'rules.allow.rulesets.1.name',
      'rules.allow.rulesets.2.name',
      'rules.replace.extra.0.entropy',
      'rules.replace.extra.0.id',
      'rules.replace.extra.0.regex',
      'rules.replace.extra.0.secret_group',
      'rules.watch.extra.0.id',
    ]);
  });
});

describe('disabledRuleKeys and splitRuleKey', () => {
  it('names the turned-off replace rules by key', () => {
    const values = formValues({ rules: { replace: { rulesets: [{ name: 'gitleaks', disabled: ['jwt'] }, { name: 'mine', toml: 'x', disabled: ['a'] }] } } });
    assert.deepEqual([...disabledRuleKeys(values)], ['gitleaks/jwt', 'mine/a']);
    assert.deepEqual(splitRuleKey('gitleaks/github-pat'), { ruleset: 'gitleaks', id: 'github-pat' });
    assert.deepEqual(splitRuleKey('a/b/c'), { ruleset: 'a', id: 'b/c' });
  });
});

describe('mergeSettings', () => {
  it('keeps the keys that CLIProxyAPI owns', () => {
    const current = { enabled: true, priority: 100, min_length: 8, rules: { allow: { extra: [] } } };
    const next = mergeSettings(current, { min_length: 10, rules: undefined, key_file: undefined });
    assert.deepEqual(next, { enabled: true, priority: 100, min_length: 10 });
  });

  it('ignores keys that the page does not own', () => {
    assert.deepEqual(mergeSettings({ enabled: true }, { enabled: false, priority: 1 }), { enabled: true });
  });

  it('does not change the current object', () => {
    const current = { min_length: 8 };
    mergeSettings(current, { min_length: 9 });
    assert.deepEqual(current, { min_length: 8 });
  });
});

describe('sameValues', () => {
  it('treats text that gives the same settings as the same', () => {
    const original = formValues({ min_length: 8, rules: { replace: { rulesets: [{ name: 'gitleaks', disabled: ['a'] }] } } });
    const typed = structuredClone(original);
    typed.numbers.min_length = ' 8 ';
    typed.rules.replace.rulesets[0].disabled = 'a\n';
    assert.ok(sameValues(original, typed));
  });

  it('sees a real change', () => {
    const original = formValues({ min_length: 8 });
    const changed = structuredClone(original);
    changed.numbers.min_length = '9';
    assert.ok(!sameValues(original, changed));
  });

  it('compares the text when a field has an error', () => {
    const original = formValues({});
    const invalid = structuredClone(original);
    invalid.numbers.min_length = 'x';
    assert.ok(!sameValues(original, invalid));
  });
});

describe('withRuleDisabled', () => {
  it('adds a rule at the end, after trailing empty lines', () => {
    assert.equal(withRuleDisabled('jwt\n\n', 'github-pat', true), 'jwt\ngithub-pat');
    assert.equal(withRuleDisabled('', 'github-pat', true), 'github-pat');
  });

  it('does not add a rule twice', () => {
    assert.equal(withRuleDisabled('github-pat\njwt', 'github-pat', true), 'jwt\ngithub-pat');
  });

  it('removes every line with the rule and keeps the others', () => {
    assert.equal(withRuleDisabled('a\n github-pat \nb\ngithub-pat', 'github-pat', false), 'a\nb');
  });
});

describe('rulesetRules', () => {
  it('lists the id and description of each rule, in order', () => {
    const toml = [
      'title = "mine"',
      '',
      '[[rules]]',
      'id = "first"',
      'description = "A \\"quoted\\" word."',
      "regex = '''x'''",
      '',
      '[[rules.allowlists]]',
      'id = "not-a-rule"',
      'description = "An allowlist."',
      '',
      '[[rules]] # a comment',
      "id = 'second'",
      '',
      '[allowlist]',
      'id = "global"',
    ].join('\n');
    assert.deepEqual(rulesetRules(toml), [
      { id: 'first', description: 'A "quoted" word.' },
      { id: 'second', description: '' },
    ]);
  });

  it('skips rules without an id and reads empty text', () => {
    assert.deepEqual(rulesetRules('[[rules]]\nregex = "x"'), []);
    assert.deepEqual(rulesetRules(''), []);
    assert.deepEqual(rulesetRules(undefined), []);
  });
});

describe('sectionOf', () => {
  it('names the card of a field', () => {
    assert.equal(sectionOf('min_length'), 'general');
    assert.equal(sectionOf('key_file'), 'general');
    assert.equal(sectionOf('show_recent_secrets'), 'general');
    assert.equal(sectionOf('rules.watch.extra.0.regex'), 'watch');
    assert.equal(sectionOf('rules.replace.rulesets.1.disabled.2'), 'replace');
    assert.equal(sectionOf('rules.other.extra.0.id'), null);
    assert.equal(sectionOf(''), null);
    assert.equal(sectionOf(undefined), null);
  });
});

describe('describeChanges', () => {
  const base = formValues({
    min_length: 8,
    rules: {
      replace: {
        rulesets: [{ name: 'gitleaks', disabled: ['a'] }, { name: 'secretguard' }],
        extra: [{ id: 'token', regex: 'tok_[a-z]+' }, { id: 'old', regex: 'o' }],
      },
    },
  });

  it('lists nothing for the same values', () => {
    assert.deepEqual(describeChanges(base, structuredClone(base)), []);
  });

  it('names each change, with the field to show', () => {
    const after = structuredClone(base);
    after.numbers.min_length = '10';
    after.numbers.memory_limit_mib = '512';
    after.show_recent_secrets = true;
    after.rules.replace.rulesets[0].disabled = 'b\nc';
    after.rules.replace.rulesets[1].toml = '[[rules]]\nid = "x"';
    after.rules.replace.extra = [{ id: 'token', regex: 'tok_[a-z]{8}', keywords: '', secret_group: '', entropy: '' }];
    after.rules.allow.rulesets = [{ name: 'mine', toml: 'x', disabled: '' }];
    after.rules.watch.rulesets = [];
    assert.deepEqual(describeChanges(base, after), [
      { section: 'general', target: 'show_recent_secrets', text: 'Show recent secrets: on' },
      { section: 'general', target: 'min_length', text: 'Shortest secret: 8 characters → 10 characters' },
      { section: 'general', target: 'memory_limit_mib', text: 'Memory limit: default → 512 MiB' },
      { section: 'replace', target: 'rules.replace.rulesets.0.disabled', text: 'gitleaks: turn off b, c' },
      { section: 'replace', target: 'rules.replace.rulesets.0.disabled', text: 'gitleaks: turn on a' },
      { section: 'replace', target: 'rules.replace.rulesets.1.toml', text: 'secretguard: use an edited copy of the bundled rules' },
      { section: 'replace', target: 'rules.replace.extra.0.id', text: 'Change extra rule token' },
      { section: 'replace', target: null, text: 'Remove extra rule old' },
      { section: 'allow', target: 'rules.allow.rulesets.0.name', text: 'Add ruleset mine' },
      { section: 'watch', target: null, text: 'Remove ruleset secretguard-watch' },
    ]);
  });

  it('sees text that the plugin reads the same as no change', () => {
    const after = structuredClone(base);
    after.numbers.min_length = ' 8 ';
    after.rules.replace.extra[0].regex = ' tok_[a-z]+ ';
    after.rules.replace.rulesets[0].disabled = 'a\n\n';
    assert.deepEqual(describeChanges(base, after), []);
  });

  it('names a new rule without an ID, and shortens long lists', () => {
    const after = structuredClone(base);
    after.rules.watch.extra = [{ id: '', regex: '', keywords: '', secret_group: '', entropy: '' }];
    after.rules.replace.rulesets[0].disabled = 'a\nb\nc\nd\ne';
    assert.deepEqual(
      describeChanges(base, after).map((change) => change.text),
      ['gitleaks: turn off b, c, d and 1 more', 'Add extra rule (no ID)'],
    );
  });
});

describe('changedKeys', () => {
  it('lists changed, added and removed keys', () => {
    assert.deepEqual(changedKeys({ a: 1, b: [1], c: 3 }, { a: 1, b: [2], d: 4 }), ['b', 'c', 'd']);
    assert.deepEqual(changedKeys({ a: 1 }, { a: 1 }), []);
  });
});

describe('webhooks', () => {
  const hook = 'https://discord.com/api/webhooks/1/token';

  it('reads the webhooks of the settings, with every event when none are named', () => {
    const values = formValues({ webhooks: [{ url: hook, format: 'discord', show_masked_values: true }, { url: 'https://example.com/x', events: ['memory_high'] }] });
    assert.deepEqual(values.webhooks, [
      { url: hook, format: 'discord', events: WEBHOOK_EVENTS.map((event) => event.name), show_masked_values: true },
      { url: 'https://example.com/x', format: 'json', events: ['memory_high'], show_masked_values: false },
    ]);
    assert.deepEqual(formValues({}).webhooks, []);
  });

  it('saves only what differs from the defaults', () => {
    const values = formValues({});
    values.webhooks = [
      { ...EMPTY_WEBHOOK, url: ` ${hook} ` },
      { url: 'https://example.com/x', format: 'slack', events: ['memory_normal', 'protection_lost'], show_masked_values: true },
    ];
    const { settings, errors } = parseSettings(values);
    assert.deepEqual(errors, []);
    assert.deepEqual(settings.webhooks, [
      { url: hook },
      { url: 'https://example.com/x', format: 'slack', events: ['protection_lost', 'memory_normal'], show_masked_values: true },
    ]);
    assert.equal(parseSettings(formValues({})).settings.webhooks, undefined);
  });

  it('names the field of each error', () => {
    const values = formValues({});
    values.webhooks = [
      { ...EMPTY_WEBHOOK, url: '' },
      { ...EMPTY_WEBHOOK, url: 'ftp://example.com' },
      { ...EMPTY_WEBHOOK, url: hook, events: [] },
      { ...EMPTY_WEBHOOK, url: hook },
    ];
    assert.deepEqual(
      parseSettings(values).errors.map((error) => error.field),
      ['webhooks.0.url', 'webhooks.1.url', 'webhooks.2.events', 'webhooks.3.url'],
    );
    assert.equal(sectionOf('webhooks.2.events'), 'webhooks');
  });

  it('describes changes by the host of each webhook', () => {
    const before = formValues({ webhooks: [{ url: hook }, { url: 'https://old.example.com/x' }] });
    const after = structuredClone(before);
    after.webhooks[0].format = 'discord';
    after.webhooks[0].events = ['protection_lost'];
    after.webhooks[0].show_masked_values = true;
    after.webhooks[1] = { ...EMPTY_WEBHOOK, url: 'https://new.example.com/y' };
    assert.deepEqual(describeChanges(before, after), [
      { section: 'webhooks', target: 'webhooks.0.format', text: 'https://discord.com/…: format discord' },
      { section: 'webhooks', target: 'webhooks.0.events', text: 'https://discord.com/…: change the events' },
      { section: 'webhooks', target: 'webhooks.0.show_masked_values', text: 'https://discord.com/…: send masked values' },
      { section: 'webhooks', target: 'webhooks.1.url', text: 'Add webhook https://new.example.com/…' },
      { section: 'webhooks', target: null, text: 'Remove webhook https://old.example.com/…' },
    ]);
  });

  it('masks the path of a URL', () => {
    assert.equal(maskedUrl(hook), 'https://discord.com/…');
    assert.equal(maskedUrl('https://hooks.example.com'), 'https://hooks.example.com');
    assert.equal(maskedUrl('http://relay:8080/?token=x'), 'http://relay:8080/…');
    assert.equal(maskedUrl('nope'), '…');
    assert.equal(maskedUrl('localhost:8080'), '…');
  });

  it('checks a URL as the plugin does', () => {
    assert.equal(webhookUrlError(hook), '');
    assert.equal(webhookUrlError('http://relay:8080/hook'), '');
    assert.equal(webhookUrlError(''), 'Enter the URL of the webhook.');
    assert.equal(webhookUrlError('https://example.com/a b'), 'Remove the spaces from the URL.');
    assert.equal(webhookUrlError('HTTPS://example.com/x'), '');
    assert.equal(webhookUrlError('https://example.com/?a=%zz'), '');
    assert.equal(webhookUrlError('https://example.com/?a=%zz#ok'), '');
    assert.equal(webhookUrlError('https://example.com/%2F'), '');
    assert.equal(webhookUrlError(`https://example.com/${'a'.repeat(2028)}`), '');
    assert.equal(webhookUrlError(`https://example.com/${'a'.repeat(2029)}`), 'The URL is longer than 2048 characters.');
    assert.equal(webhookUrlError(`https://example.com/${'é'.repeat(1015)}`), 'The URL is longer than 2048 characters.');
    for (const text of [
      'ftp://example.com',
      'localhost:8080',
      'https://',
      'https://[',
      'example.com/hook',
      'http:example.com',
      'https:/example.com',
      'https://example.com/%zz',
      'https://example.com/#%zz',
      'https://ex%zzample.com/',
      'https://example.com/#?%zz',
    ]) {
      assert.equal(webhookUrlError(text), 'Enter a URL that starts with https:// or http://.', text);
    }
  });

  it('sees a webhook without a URL that did not change as no change', () => {
    const before = formValues({ webhooks: [{ url: '' }] });
    assert.deepEqual(describeChanges(before, structuredClone(before)), []);
    const after = structuredClone(before);
    after.webhooks[0].format = 'slack';
    assert.deepEqual(describeChanges(before, after), [{ section: 'webhooks', target: 'webhooks.0.format', text: '(no URL): format slack' }]);
  });

  it('keeps webhooks when merging, and removes the key without webhooks', () => {
    assert.deepEqual(mergeSettings({ enabled: true, webhooks: [{ url: hook }] }, { webhooks: undefined }), { enabled: true });
  });
});
