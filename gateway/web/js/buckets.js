// rebucket groups the minute history of the status into buckets of step
// seconds for the last rangeSeconds. It sums the counts and keeps the highest
// memory sample of each bucket with its parts, so a 48-hour chart has fewer
// points than pixels. A bucket with missing minutes, at the start or the end
// of the history, would show a false drop, so it is left out. A bucket in
// which no run of the plugin ran holds null, so the lines break there.
// stopped holds the [from, to) seconds in which no run ran.
// The parts of each memory sample, as the history names them memory_<part>_bytes.
const MEMORY_PARTS = ['requests', 'cache', 'data', 'free', 'runtime'];

// MINUTE_HISTORY_SECONDS is the length of the minute history. Longer ranges
// use the hour history, which the status holds only when the page asks for
// more.
export const MINUTE_HISTORY_SECONDS = 48 * 3600;

// historyFor returns the history of the status for the last seconds: the
// minute history, or the hour history for a longer time.
export function historyFor(status, seconds) {
  return seconds > MINUTE_HISTORY_SECONDS && status?.hourly_history ? status.hourly_history : status?.history;
}

export function rebucket(history, rangeSeconds, stepSeconds, nowSeconds) {
  const interval = history.interval_seconds;
  const factor = Math.max(1, Math.round(stepSeconds / interval));
  const width = interval * factor;
  const firstAllowed = nowSeconds - rangeSeconds;
  const column = (name, index) => history[name]?.[index] ?? 0;
  const stoppedMinutes = new Set();
  for (const [from, to] of history.stopped ?? []) {
    for (let index = from; index < to; index += 1) stoppedMinutes.add(index);
  }
  const buckets = [];
  history.requests_scanned.forEach((_value, index) => {
    const time = history.start + index * interval;
    if (time < firstAllowed) return;
    const bucketTime = Math.floor(time / width) * width;
    let bucket = buckets[buckets.length - 1];
    if (!bucket || bucket.time !== bucketTime) {
      bucket = { time: bucketTime, minutes: 0, running: 0, scanned: 0, withSecrets: 0, exposed: 0, blocked: 0, memory: -1, parts: {} };
      buckets.push(bucket);
    }
    bucket.minutes += 1;
    if (stoppedMinutes.has(index)) return;
    bucket.running += 1;
    bucket.scanned += column('requests_scanned', index);
    bucket.withSecrets += column('requests_with_secrets', index);
    bucket.exposed += column('requests_exposed', index);
    bucket.blocked += column('requests_blocked', index);
    const memory = column('memory_bytes_max', index);
    if (memory > bucket.memory) {
      bucket.memory = memory;
      bucket.parts = Object.fromEntries(MEMORY_PARTS.map((part) => [part, column(`memory_${part}_bytes`, index)]));
    }
  });
  const complete = buckets.filter((bucket) => bucket.minutes === factor);
  const value = (read) => complete.map((bucket) => (bucket.running === 0 ? null : read(bucket)));
  return {
    time: complete.map((bucket) => bucket.time),
    requests_scanned: value((bucket) => bucket.scanned),
    requests_with_secrets: value((bucket) => bucket.withSecrets),
    requests_exposed: value((bucket) => bucket.exposed),
    requests_blocked: value((bucket) => bucket.blocked),
    memory_bytes_max: value((bucket) => bucket.memory),
    ...Object.fromEntries(MEMORY_PARTS.map((part) => [`memory_${part}_bytes`, value((bucket) => bucket.parts[part])])),
    stopped: (history.stopped ?? [])
      .map(([from, to]) => [Math.max(firstAllowed, history.start + from * interval), history.start + to * interval])
      .filter(([from, to]) => to > from),
  };
}
