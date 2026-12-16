import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { exposure, filterItems, maskedValue, searchQuery } from '../js/recent-model.js';

const items = [
  { id: '[[SECRET_ABCD2345EFGH6723IJKLMNOP]]', rule: 'github-pat', head: 'ghp_', tail: 'x9Q2', length: 40 },
  { id: '[[SECRET_QRST2345UVWX6723YZABCDEF]]', rule: 'aws-access-token', head: 'AK', tail: 'Z7', length: 20 },
  { id: '[[SECRET_MNOP2345UVWX6723YZABCDEF]]', rule: 'private-key', head: '', tail: '', length: 1700 },
];

describe('searchQuery', () => {
  it('reads placeholders in each form', () => {
    for (const text of ['[[SECRET_ABCD2345]]', ' [[SECRET_ABCD2345 ', 'SECRET_ABCD2345', 'ABCD2345', '[[SECRET_abcd2345]]']) {
      assert.deepEqual(searchQuery(text), { kind: 'placeholder', id: 'ABCD2345' }, text);
    }
  });

  it('reads other text as a rule ID', () => {
    assert.deepEqual(searchQuery('GitHub'), { kind: 'rule', text: 'github' });
    assert.deepEqual(searchQuery('aws-access'), { kind: 'rule', text: 'aws-access' });
    assert.equal(searchQuery('   '), null);
  });
});

describe('filterItems', () => {
  it('finds the long placeholder from the short one', () => {
    assert.deepEqual(filterItems(items, searchQuery('[[SECRET_ABCD2345]]')).map((item) => item.rule), ['github-pat']);
    assert.deepEqual(filterItems(items, searchQuery('[[SECRET_ABCD2345EFGH6723IJKLMNOP]]')).map((item) => item.rule), ['github-pat']);
    assert.deepEqual(filterItems(items, searchQuery('[[SECRET_ZZZZ2345]]')), []);
  });

  it('finds rules by a part of the ID', () => {
    assert.deepEqual(filterItems(items, searchQuery('access')).map((item) => item.rule), ['aws-access-token']);
    assert.equal(filterItems(items, null).length, 3);
  });
});

describe('maskedValue', () => {
  it('joins the ends, or says why it shows none', () => {
    assert.deepEqual(maskedValue(items[0]), { shown: true, text: 'ghp_…x9Q2' });
    assert.deepEqual(maskedValue(items[2]), { shown: false, text: 'Private key' });
    assert.deepEqual(maskedValue({ rule: 'jwt', head: '', tail: '', length: 7 }), { shown: false, text: 'Too short to show' });
  });
});

describe('exposure', () => {
  it('names the fields and why they cannot change', () => {
    const result = exposure({ exposed_in: ['reasoning_content', 'thinking', 'reasoning'] });
    assert.equal(result.where, 'In reasoning text and thinking text of an earlier answer');
    assert.deepEqual(result.fields.map((field) => [field.label, field.names]), [
      ['reasoning text', ['reasoning_content', 'reasoning']],
      ['thinking text', ['thinking']],
    ]);
    assert.match(result.fields[1].why, /signs/);
  });

  it('handles an unknown field and an old answer without fields', () => {
    assert.equal(exposure({ exposed_in: ['custom'] }).fields[0].label, 'the custom field');
    assert.equal(exposure({}).where, 'In a signed field of an earlier answer');
  });
});
