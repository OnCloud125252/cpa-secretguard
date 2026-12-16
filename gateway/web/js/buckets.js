// rebucket groups the minute history of the status into buckets of step
// seconds for the last rangeSeconds. It sums the counts and keeps the highest
// memory sample of each bucket with its parts, so a 24-hour chart has fewer
// points than pixels. A bucket with missing minutes, at the start or the end
// of the history, would show a false drop, so it is left out.
// The parts of each memory sample, as the history names them memory_<part>_bytes.
const MEMORY_PARTS = ['requests', 'cache', 'data', 'free', 'runtime'];

export function rebucket(history, rangeSeconds, stepSeconds, nowSeconds) {
  const interval = history.interval_seconds;
  const factor = Math.max(1, Math.round(stepSeconds / interval));
  const width = interval * factor;
  const firstAllowed = nowSeconds - rangeSeconds;
  const column = (name, index) => history[name]?.[index] ?? 0;
  const buckets = [];
  history.requests_scanned.forEach((_value, index) => {
    const time = history.start + index * interval;
    if (time < firstAllowed) return;
    const bucketTime = Math.floor(time / width) * width;
    let bucket = buckets[buckets.length - 1];
    if (!bucket || bucket.time !== bucketTime) {
      bucket = { time: bucketTime, minutes: 0, scanned: 0, withSecrets: 0, exposed: 0, blocked: 0, memory: -1, parts: {} };
      buckets.push(bucket);
    }
    bucket.minutes += 1;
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
  return {
    time: complete.map((bucket) => bucket.time),
    requests_scanned: complete.map((bucket) => bucket.scanned),
    requests_with_secrets: complete.map((bucket) => bucket.withSecrets),
    requests_exposed: complete.map((bucket) => bucket.exposed),
    requests_blocked: complete.map((bucket) => bucket.blocked),
    memory_bytes_max: complete.map((bucket) => bucket.memory),
    ...Object.fromEntries(MEMORY_PARTS.map((part) => [`memory_${part}_bytes`, complete.map((bucket) => bucket.parts[part])])),
  };
}
