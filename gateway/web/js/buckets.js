// rebucket groups the minute history of the status into buckets of step
// seconds for the last rangeSeconds. It sums the counts and keeps the highest
// memory value of each bucket, so a 24-hour chart has fewer points than pixels.
// A bucket with missing minutes, at the start or the end of the history,
// would show a false drop, so it is left out.
export function rebucket(history, rangeSeconds, stepSeconds, nowSeconds) {
  const interval = history.interval_seconds;
  const factor = Math.max(1, Math.round(stepSeconds / interval));
  const width = interval * factor;
  const firstAllowed = nowSeconds - rangeSeconds;
  const buckets = [];
  history.requests_scanned.forEach((_value, index) => {
    const time = history.start + index * interval;
    if (time < firstAllowed) return;
    const bucketTime = Math.floor(time / width) * width;
    let bucket = buckets[buckets.length - 1];
    if (!bucket || bucket.time !== bucketTime) {
      bucket = { time: bucketTime, minutes: 0, scanned: 0, withSecrets: 0, blocked: 0, memory: 0 };
      buckets.push(bucket);
    }
    bucket.minutes += 1;
    bucket.scanned += history.requests_scanned[index];
    bucket.withSecrets += history.requests_with_secrets[index];
    bucket.blocked += history.requests_blocked[index];
    bucket.memory = Math.max(bucket.memory, history.memory_bytes_max[index]);
  });
  const complete = buckets.filter((bucket) => bucket.minutes === factor);
  return {
    time: complete.map((bucket) => bucket.time),
    requests_scanned: complete.map((bucket) => bucket.scanned),
    requests_with_secrets: complete.map((bucket) => bucket.withSecrets),
    requests_blocked: complete.map((bucket) => bucket.blocked),
    memory_bytes_max: complete.map((bucket) => bucket.memory),
  };
}
