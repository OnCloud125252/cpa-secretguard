import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hitsBetween, hitsInRange } from '../js/rules-card.js';

describe('hitsInRange', () => {
  const history = {
    interval_seconds: 60,
    start: 600_000,
    rule_hits: {
      'github-pat': [
        [0, 2],
        [50, 1],
        [59, 4],
      ],
      jwt: [[1, 3]],
    },
  };
  const now = 600_000 + 60 * 60;

  it('sums the minutes inside the range', () => {
    const hits = hitsInRange(history, now, 10 * 60);
    assert.equal(hits.get('github-pat'), 5);
    assert.equal(hits.has('jwt'), false);
  });

  it('counts every minute when the range covers the history', () => {
    const hits = hitsInRange(history, now, 3600);
    assert.equal(hits.get('github-pat'), 7);
    assert.equal(hits.get('jwt'), 3);
  });

  it('returns an empty map without a history', () => {
    assert.equal(hitsInRange(undefined, now, 3600).size, 0);
  });
});

describe('hitsBetween', () => {
  const history = { interval_seconds: 60, start: 600_000, rule_hits: { 'github-pat': [[0, 2], [5, 1], [9, 4]], jwt: [[5, 3]] } };

  it('counts the minutes from the start, up to the end', () => {
    const hits = hitsBetween(history, 600_000 + 5 * 60, 600_000 + 6 * 60);
    assert.equal(hits.get('github-pat'), 1);
    assert.equal(hits.get('jwt'), 3);
    assert.equal(hitsBetween(history, 600_000 + 5 * 60, 600_000 + 10 * 60).get('github-pat'), 5);
  });

  it('is empty for a time without hits', () => {
    assert.equal(hitsBetween(history, 600_000 + 60, 600_000 + 120).size, 0);
  });
});
