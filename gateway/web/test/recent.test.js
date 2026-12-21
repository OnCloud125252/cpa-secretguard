import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { exposure, filterItems, maskedValue, missReason, droppedText, pinnedBeforeList, sameWindow, searchQuery, seenIn, shortId, stateOf, suggestedRule, withState } from '../js/recent-model.js';

const items = [
  { id: '[[SECRET_ABCD2345EFGH6723IJKLMNOP]]', rule: 'gitleaks/github-pat', head: 'ghp_', tail: 'x9Q2', length: 40 },
  { id: '[[SECRET_QRST2345UVWX6723YZABCDEF]]', rule: 'gitleaks/aws-access-token', head: 'AK', tail: 'Z7', length: 20 },
  { id: '[[SECRET_MNOP2345UVWX6723YZABCDEF]]', rule: 'secretguard/private-key', head: '', tail: '', length: 1700 },
];

describe('searchQuery', () => {
  it('reads placeholders in each form', () => {
    for (const text of ['[[SECRET_ABCD2345]]', ' [[SECRET_ABCD2345 ', 'SECRET_ABCD2345', 'ABCD2345', '[[SECRET_abcd2345]]']) {
      assert.deepEqual(searchQuery(text), { kind: 'placeholder', id: 'ABCD2345' }, text);
    }
  });

  it('reads the ID of a webhook message', () => {
    for (const text of ['ID QRST2345', ' ID  QRST2345 ']) {
      assert.deepEqual(searchQuery(text), { kind: 'placeholder', id: 'QRST2345' }, text);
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
    assert.deepEqual(filterItems(items, searchQuery('[[SECRET_ABCD2345]]')).map((item) => item.rule), ['gitleaks/github-pat']);
    assert.deepEqual(filterItems(items, searchQuery('[[SECRET_ABCD2345EFGH6723IJKLMNOP]]')).map((item) => item.rule), ['gitleaks/github-pat']);
    assert.deepEqual(filterItems(items, searchQuery('[[SECRET_ZZZZ2345]]')), []);
  });

  it('finds a value by the short ID that the webhooks send', () => {
    assert.equal(shortId(items[1]), 'QRST2345');
    assert.deepEqual(filterItems(items, searchQuery(`ID ${shortId(items[1])}`)).map((item) => item.rule), ['gitleaks/aws-access-token']);
  });

  it('finds rules by a part of the ID', () => {
    assert.deepEqual(filterItems(items, searchQuery('access')).map((item) => item.rule), ['gitleaks/aws-access-token']);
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
    assert.deepEqual(result.fields.map((field) => [field.label, field.names]), [
      ['reasoning text', ['reasoning_content', 'reasoning']],
      ['thinking text', ['thinking']],
    ]);
    assert.match(result.fields[1].why, /signs/);
  });

  it('handles an unknown field and an old answer without fields', () => {
    assert.equal(exposure({ exposed_in: ['custom'] }).fields[0].label, 'the custom field');
    assert.deepEqual(exposure({}).fields, []);
  });
});

describe('seenIn', () => {
  const items = [{ rule: 'a', in_window: true }, { rule: 'b', in_window: false }, { rule: 'c' }];

  it('keeps the items that the plugin marked in the pinned time', () => {
    assert.deepEqual(seenIn(items, { from: 660, to: 720 }).map((item) => item.rule), ['a']);
    assert.equal(seenIn(items, null).length, 3);
  });

  it('tells whether a list holds the marks of the pinned time', () => {
    assert.equal(sameWindow(null, null), true);
    assert.equal(sameWindow(null, { from: 0, to: 60 }), false);
    assert.equal(sameWindow({ from: 0, to: 60 }, { from: 0, to: 60, step: 60 }), true);
    assert.equal(sameWindow({ from: 0, to: 60 }, { from: 60, to: 120 }), false);
    assert.equal(sameWindow({ from: 0, to: 60 }, null), false);
  });

  it('tells a pinned time that ends before the list started', () => {
    assert.equal(pinnedBeforeList({ from: 0, to: 60 }, 90), true);
    assert.equal(pinnedBeforeList({ from: 60, to: 120 }, 90), false);
    assert.equal(pinnedBeforeList(null, 90), false);
  });
});

describe('droppedText', () => {
  it('names only the kinds that dropped rows', () => {
    assert.equal(droppedText({ exposed: 0, replaced: 0, not_replaced: 0 }, {}), '');
    const text = droppedText({ exposed: 0, replaced: 2, not_replaced: 1200 }, { exposed: 100, replaced: 300, not_replaced: 100 });
    assert.match(text, /2 replaced \(it keeps 300\), 1,200 not replaced \(it keeps 100\)/);
    assert.doesNotMatch(text, /sent unchanged/);
  });
});

describe('state and reason of a row', () => {
  const rows = [
    { exposed: true, not_replaced: '' },
    { exposed: false, not_replaced: 'watch', rule: 'secretguard-watch/assignment' },
    { exposed: false, not_replaced: '' },
  ];

  it('filters by state', () => {
    assert.deepEqual(rows.map(stateOf), ['exposed', 'not_replaced', 'replaced']);
    assert.equal(withState(rows, 'all').length, 3);
    assert.deepEqual(withState(rows, 'not_replaced'), [rows[1]]);
  });

  it('explains each reason', () => {
    assert.match(missReason(rows[1]).why, /key name/);
    assert.match(missReason({ not_replaced: 'watch', rule: 'mine' }).why, /watch rule mine/);
    assert.match(missReason({ not_replaced: 'rule_off', rule: 'jwt' }).fix, /Turn the rule on/);
  });

  it('suggests a rule for the key name', () => {
    const rule = suggestedRule({ context: 'DB_PASSWORD' });
    assert.equal(rule.id, 'db-password-value');
    const match = new RegExp(rule.regex).exec('DB_PASSWORD="Tr0ub4dor-3x"');
    assert.equal(match[1], 'Tr0ub4dor-3x');
    assert.equal(rule.keywords, 'db_password');
    assert.equal(suggestedRule({ context: '' }), null);
  });
});
