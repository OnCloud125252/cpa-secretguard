import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryScaleTop } from '../js/charts.js';

describe('memoryScaleTop', () => {
  const steady = Array.from({ length: 100 }, (_value, index) => 50 + (index % 5));

  it('cuts a few peaks far above the typical memory', () => {
    const totals = [...steady];
    totals[10] = 190;
    totals[60] = 180;
    const { top, cut } = memoryScaleTop(totals, 256);
    assert.equal(cut, true);
    assert.ok(top < 100, `top ${top}`);
  });

  it('keeps the whole range without such peaks', () => {
    const { top, cut } = memoryScaleTop(steady, 256);
    assert.equal(cut, false);
    assert.ok(top >= 54 * 1.2 - 0.001);
  });

  it('shows the limit when the memory comes near it', () => {
    const near = steady.map((value) => value + 150);
    assert.deepEqual(memoryScaleTop(near, 256), { top: 256 * 1.08, cut: false });
  });

  it('does not cut with few points on screen, such as in a zoom', () => {
    assert.equal(memoryScaleTop([50, 52, 190, 51, 50], 256).cut, false);
  });

  it('does not cut when high values are common', () => {
    const busy = steady.map((value, index) => (index % 2 ? 190 : value));
    assert.equal(memoryScaleTop(busy, 256).cut, false);
  });
});
