import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { historyFor, MINUTE_HISTORY_SECONDS, rebucket } from '../js/buckets.js';

// history makes minute buckets from start, with scanned = index + 1 and the
// memory in bytes = index, so each bucket is easy to check.
function history(start, minutes) {
  const indexes = [...Array(minutes).keys()];
  return {
    interval_seconds: 60,
    start,
    requests_scanned: indexes.map((index) => index + 1),
    requests_with_secrets: indexes.map(() => 1),
    requests_exposed: indexes.map((index) => (index % 2 === 0 ? 1 : 0)),
    requests_blocked: indexes.map((index) => (index === 2 ? 1 : 0)),
    memory_bytes_max: indexes.map((index) => index * 10),
    memory_requests_bytes: indexes.map((index) => index * 3),
    memory_cache_bytes: indexes.map((index) => index * 2),
    memory_data_bytes: indexes.map((index) => index),
    memory_free_bytes: indexes.map((index) => index * 3),
    memory_runtime_bytes: indexes.map((index) => index),
  };
}

describe('rebucket', () => {
  it('keeps minute buckets inside the range', () => {
    const start = 600_000;
    const columns = rebucket(history(start, 10), 5 * 60, 60, start + 10 * 60);
    assert.deepEqual(columns.time, [start + 300, start + 360, start + 420, start + 480, start + 540]);
    assert.deepEqual(columns.requests_scanned, [6, 7, 8, 9, 10]);
  });

  it('sums counts and keeps the highest memory sample per bucket, with its parts', () => {
    const start = 600_000;
    const columns = rebucket(history(start, 10), 3600, 300, start + 10 * 60);
    assert.deepEqual(columns.time, [start, start + 300]);
    assert.deepEqual(columns.requests_scanned, [1 + 2 + 3 + 4 + 5, 6 + 7 + 8 + 9 + 10]);
    assert.deepEqual(columns.requests_with_secrets, [5, 5]);
    assert.deepEqual(columns.requests_blocked, [1, 0]);
    assert.deepEqual(columns.requests_exposed, [3, 2]);
    assert.deepEqual(columns.memory_bytes_max, [40, 90]);
    assert.deepEqual(columns.memory_requests_bytes, [12, 27]);
    assert.deepEqual(columns.memory_cache_bytes, [8, 18]);
    assert.deepEqual(columns.memory_data_bytes, [4, 9]);
    assert.deepEqual(columns.memory_free_bytes, [12, 27]);
    assert.deepEqual(columns.memory_runtime_bytes, [4, 9]);
  });

  it('leaves out buckets with missing minutes at both ends', () => {
    // 2 minutes into a 5-minute bucket, for 11 minutes: 3 + 5 + 3 minutes.
    const start = 600_000 + 120;
    const columns = rebucket(history(start, 11), 3600, 300, start + 11 * 60);
    assert.deepEqual(columns.time, [600_300]);
    assert.deepEqual(columns.requests_scanned, [4 + 5 + 6 + 7 + 8]);
  });

  it('holds null in buckets without a run, and returns that time in seconds', () => {
    const start = 600_000;
    // Minutes 3 to 7 had no run. In 2-minute buckets, minute 2 still ran.
    const columns = rebucket({ ...history(start, 14), stopped: [[3, 8]] }, 3600, 120, start + 14 * 60);
    assert.deepEqual(columns.requests_scanned, [1 + 2, 3, null, null, 9 + 10, 11 + 12, 13 + 14]);
    assert.deepEqual(columns.memory_bytes_max, [10, 20, null, null, 90, 110, 130]);
    assert.deepEqual(columns.memory_cache_bytes[2], null);
    assert.deepEqual(columns.stopped, [[start + 180, start + 480]]);

    const partly = rebucket({ ...history(start, 10), stopped: [[3, 4]] }, 3600, 300, start + 10 * 60);
    assert.deepEqual(partly.requests_scanned, [1 + 2 + 3 + 5, 6 + 7 + 8 + 9 + 10]);
  });

  it('cuts the time without a run at the start of the range', () => {
    const start = 600_000;
    // The range starts at minute 5: the first gap ends before it.
    const columns = rebucket({ ...history(start, 10), stopped: [[0, 4], [4, 7]] }, 5 * 60, 60, start + 10 * 60);
    assert.deepEqual(columns.stopped, [[start + 300, start + 420]]);
  });

  it('returns empty columns for an empty history', () => {
    const columns = rebucket(history(600_000, 0), 3600, 60, 600_000);
    assert.deepEqual(columns.time, []);
    assert.deepEqual(columns.memory_bytes_max, []);
  });
});

describe('historyFor', () => {
  it('uses the hour history only above the minute history, when the status has it', () => {
    const status = { history: 'minutes', hourly_history: 'hours' };
    assert.equal(historyFor(status, MINUTE_HISTORY_SECONDS), 'minutes');
    assert.equal(historyFor(status, MINUTE_HISTORY_SECONDS + 1), 'hours');
    assert.equal(historyFor({ history: 'minutes' }, 30 * 86400), 'minutes');
  });
});
