import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatAgo, formatTime, formatWindow } from '../js/format.js';

describe('formatAgo', () => {
  const now = '2026-12-16T14:30:00Z';

  it('names a time by how long ago it was', () => {
    assert.equal(formatAgo('2026-12-16T14:29:31Z', now), 'just now');
    assert.equal(formatAgo('2026-12-16T14:27:59Z', now), '2 min ago');
    assert.equal(formatAgo('2026-12-16T11:29:00Z', now), '3 h ago');
  });

  it('names a time in the future, from a clock that is a little ahead, as now', () => {
    assert.equal(formatAgo('2026-12-16T14:30:04Z', now), 'just now');
  });

  it('gives the date of a time a day ago or more', () => {
    assert.equal(formatAgo('2026-12-15T14:30:00Z', now), formatTime('2026-12-15T14:30:00Z'));
  });
});

describe('formatWindow', () => {
  const at = (text) => Math.floor(new Date(text).getTime() / 1000);

  it('names one minute by its start', () => {
    assert.doesNotMatch(formatWindow({ from: at('2026-12-16T14:08:00'), to: at('2026-12-16T14:09:00') }), /–/);
  });

  it('names a range by its start and end, with the day of the end only when it changes', () => {
    const sameDay = formatWindow({ from: at('2026-12-16T14:08:00'), to: at('2026-12-16T14:30:00') });
    assert.equal(sameDay.split('–').length, 2);
    assert.doesNotMatch(sameDay.split('–')[1], /16/);
    const nextDay = formatWindow({ from: at('2026-12-16T23:00:00'), to: at('2026-12-17T01:00:00') });
    assert.match(nextDay.split('–')[1], /17/);
  });
});
