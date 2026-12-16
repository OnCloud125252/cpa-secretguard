import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatWindow } from '../js/format.js';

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
