import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MIN_ZOOM_POINTS, fitZoom, panZoom, wheelFactor, zoomAround, zoomStep } from '../js/zoom.js';

const full = [0, 3600];

describe('zoomAround', () => {
  it('keeps the time under the pointer in place', () => {
    const zoom = zoomAround(null, full, 900, 0.5);
    assert.deepEqual(zoom, { min: 450, max: 2250 });
    // 900 was at 25% of the full range, and is at 25% of the zoom.
    assert.equal((900 - zoom.min) / (zoom.max - zoom.min), 0.25);
  });

  it('stops at the shortest zoom', () => {
    const zoom = zoomAround(null, full, 1800, 0.001);
    assert.ok(Math.abs(zoom.max - zoom.min - MIN_ZOOM_POINTS * 60) < 1e-6);
  });

  it('returns to the full range when zoomed out past it', () => {
    assert.equal(zoomAround({ min: 1000, max: 2000 }, full, 1500, 10), null);
  });
});

describe('panZoom and fitZoom', () => {
  it('moves the zoom and stops at the ends', () => {
    assert.deepEqual(panZoom({ min: 1000, max: 2000 }, full, 300), { min: 1300, max: 2300 });
    assert.deepEqual(panZoom({ min: 1000, max: 2000 }, full, 5000), { min: 2600, max: 3600 });
    assert.deepEqual(panZoom({ min: 1000, max: 2000 }, full, -5000), { min: 0, max: 1000 });
    assert.equal(panZoom(null, full, 300), null);
  });

  it('keeps a zoom inside a full range that moved on', () => {
    assert.deepEqual(fitZoom({ min: 100, max: 1100 }, [600, 4200]), { min: 600, max: 1600 });
  });
});

describe('zoomStep and wheelFactor', () => {
  it('shows minutes in a short zoom', () => {
    assert.equal(zoomStep(null, 300), 300);
    assert.equal(zoomStep({ min: 0, max: 6 * 3600 }, 300), 60);
    assert.equal(zoomStep({ min: 0, max: 7 * 3600 }, 300), 300);
    // Hour points in the 30-day range, for a zoom of 15 days or less.
    assert.equal(zoomStep({ min: 0, max: 15 * 86400 }, 10800, 3600), 3600);
    assert.equal(zoomStep({ min: 0, max: 16 * 86400 }, 10800, 3600), 10800);
  });

  it('zooms in for a negative delta, and caps large steps', () => {
    assert.ok(wheelFactor(-10, 0) < 1);
    assert.ok(wheelFactor(10, 0) > 1);
    assert.equal(wheelFactor(100, 0), wheelFactor(1000, 0));
    assert.equal(wheelFactor(3, 1), wheelFactor(48, 0));
  });
});
