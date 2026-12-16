import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { changedKeys, formValues, mergeSettings, parseSettings, parseWholeNumber, sameValues, withRuleDisabled } from '../js/settings-model.js';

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

  it('turns empty fields into undefined, so the defaults apply', () => {
    const { settings, errors } = parseSettings(empty);
    assert.deepEqual(errors, []);
    for (const value of Object.values(settings)) assert.equal(value, undefined);
  });

  it('reads lists, numbers and extra rules', () => {
    const values = formValues({
      key_file: ' /run/secrets/key ',
      min_length: 12,
      allow: ['a+', 'b+'],
      extra_rules: [{ id: 'token', regex: 'tok_[a-z]+', secret_group: 1, keywords: ['tok_'], entropy: 3.5 }],
    });
    values.lists.disabled_rules = 'generic-api-key\n\n  jwt  \n';
    const { settings, errors } = parseSettings(values);
    assert.deepEqual(errors, []);
    assert.equal(settings.key_file, '/run/secrets/key');
    assert.equal(settings.min_length, 12);
    assert.deepEqual(settings.allow, ['a+', 'b+']);
    assert.deepEqual(settings.disabled_rules, ['generic-api-key', 'jwt']);
    assert.deepEqual(settings.extra_rules, [{ id: 'token', regex: 'tok_[a-z]+', secret_group: 1, keywords: ['tok_'], entropy: 3.5 }]);
  });

  it('keeps show_recent_secrets only when it is on', () => {
    assert.equal(formValues({ show_recent_secrets: true }).show_recent_secrets, true);
    assert.equal(formValues({ show_recent_secrets: 'yes' }).show_recent_secrets, false);
    assert.equal(parseSettings(formValues({ show_recent_secrets: true })).settings.show_recent_secrets, true);
    assert.equal(parseSettings(formValues({ show_recent_secrets: false })).settings.show_recent_secrets, undefined);
    assert.deepEqual(mergeSettings({ show_recent_secrets: true, enabled: true }, { show_recent_secrets: undefined }), { enabled: true });
  });

  it('leaves out group 0 and entropy 0, which are the defaults', () => {
    const values = formValues({ extra_rules: [{ id: 'x', regex: 'y', secret_group: 0, entropy: 0 }] });
    assert.deepEqual(parseSettings(values).settings.extra_rules, [{ id: 'x', regex: 'y' }]);
  });

  it('names the field of each error', () => {
    const values = formValues({});
    values.numbers.min_length = '1,5';
    values.extra_rules = [
      { id: '', regex: '', keywords: '', secret_group: 'one', entropy: 'high' },
      { id: 'same', regex: 'a', keywords: '', secret_group: '', entropy: '' },
      { id: 'same', regex: 'b', keywords: '', secret_group: '', entropy: '' },
    ];
    const fields = parseSettings(values).errors.map((error) => error.field);
    assert.deepEqual(fields.sort(), [
      'extra_rules.0.entropy',
      'extra_rules.0.id',
      'extra_rules.0.regex',
      'extra_rules.0.secret_group',
      'extra_rules.2.id',
      'min_length',
    ]);
  });

  it('reads watch rules as extra rules, with their own field names', () => {
    const values = formValues({ watch_rules: [{ id: 'w', regex: 'zz_([a-z]+)', secret_group: 1, keywords: ['zz_'] }] });
    assert.deepEqual(parseSettings(values).settings.watch_rules, [{ id: 'w', regex: 'zz_([a-z]+)', secret_group: 1, keywords: ['zz_'] }]);
    values.watch_rules.push({ id: 'w', regex: '', keywords: '', secret_group: '', entropy: '' });
    assert.deepEqual(parseSettings(values).errors.map((error) => error.field).sort(), ['watch_rules.1.id', 'watch_rules.1.regex']);
    assert.equal(parseSettings(formValues({})).settings.watch_rules, undefined);
  });
});

describe('mergeSettings', () => {
  it('keeps the keys that CLIProxyAPI owns', () => {
    const current = { enabled: true, priority: 100, min_length: 8, allow: ['x'] };
    const next = mergeSettings(current, { min_length: 10, allow: undefined, key_file: undefined });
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
    const original = formValues({ min_length: 8, allow: ['a'] });
    const typed = structuredClone(original);
    typed.numbers.min_length = ' 8 ';
    typed.lists.allow = 'a\n';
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

describe('changedKeys', () => {
  it('lists changed, added and removed keys', () => {
    assert.deepEqual(changedKeys({ a: 1, b: [1], c: 3 }, { a: 1, b: [2], d: 4 }), ['b', 'c', 'd']);
    assert.deepEqual(changedKeys({ a: 1 }, { a: 1 }), []);
  });
});
