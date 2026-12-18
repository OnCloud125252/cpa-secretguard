// Package metrics counts what the plugin does, for its status page. It keeps
// totals since the plugin started and one bucket per minute for the last 48
// hours. The minute history can come from earlier runs, so the charts go on
// across restarts. It never keeps a secret: only counts and rule IDs.
package metrics

import (
	"slices"
	"sync"
	"time"
)

// HistoryMinutes is the length of the minute history: 2 days, so a day can be
// compared with the day before.
const HistoryMinutes = 48 * 60

// Totals are counts since the plugin started.
type Totals struct {
	// RequestsScanned counts JSON requests that the plugin checked.
	RequestsScanned uint64 `json:"requests_scanned"`
	// RequestsWithSecrets counts scanned requests with one or more secrets.
	RequestsWithSecrets uint64 `json:"requests_with_secrets"`
	// SecretsReplaced counts distinct secret values, once per request.
	SecretsReplaced uint64 `json:"secrets_replaced"`
	// RequestsExposed counts scanned requests in which a signed value, such as
	// thinking text, held a secret of the request. Signed values go upstream
	// unchanged, so the secret did too.
	RequestsExposed uint64 `json:"requests_exposed"`
	// Blocked counts blocked requests by error code.
	Blocked map[string]uint64 `json:"blocked"`
	// RestoredResponse and RestoredStream count placeholders put back in
	// answers.
	RestoredResponse uint64 `json:"restored_response"`
	RestoredStream   uint64 `json:"restored_stream"`
	// Canceled counts requests that ended as canceled.
	Canceled uint64 `json:"canceled"`
	// Expired counts requests that got no completion within the time-to-live.
	Expired uint64 `json:"expired"`
}

// History is the minute history, oldest first. Each column has one value per
// complete minute from Start. The memory columns are the parts of the highest
// sample of each minute, so they add up to MemoryBytesMax. RuleHits holds
// [minute offset, count] pairs for the minutes in which a rule replaced
// secrets. Stopped holds [first offset, end offset) pairs for the minutes in
// which no run of the plugin ran: their columns hold 0, which does not mean
// that no request came.
type History struct {
	IntervalSeconds     int                   `json:"interval_seconds"`
	Start               int64                 `json:"start"`
	Stopped             [][2]int64            `json:"stopped"`
	RequestsScanned     []uint64              `json:"requests_scanned"`
	RequestsWithSecrets []uint64              `json:"requests_with_secrets"`
	RequestsExposed     []uint64              `json:"requests_exposed"`
	RequestsBlocked     []uint64              `json:"requests_blocked"`
	MemoryBytesMax      []uint64              `json:"memory_bytes_max"`
	MemoryRequestsBytes []uint64              `json:"memory_requests_bytes"`
	MemoryCacheBytes    []uint64              `json:"memory_cache_bytes"`
	MemoryDataBytes     []uint64              `json:"memory_data_bytes"`
	MemoryFreeBytes     []uint64              `json:"memory_free_bytes"`
	MemoryRuntimeBytes  []uint64              `json:"memory_runtime_bytes"`
	RuleHits            map[string][][2]int64 `json:"rule_hits"`
}

// MemorySample splits the memory that the Go memory limit counts by what it
// is for. Requests is the work on requests: request bodies and their copies
// during and after a scan, until the garbage collector frees them, and the
// mappings of open requests. Cache is the scan cache. Data is the rest of the
// live heap: the rules, the list of recent secrets and other plugin data. Free
// is heap that the Go runtime keeps for new objects. Runtime is goroutine
// stacks and the data of the garbage collector and the runtime.
type MemorySample struct {
	Requests uint64
	Cache    uint64
	Data     uint64
	Free     uint64
	Runtime  uint64
}

// Total is the memory that the Go memory limit counts.
func (sample MemorySample) Total() uint64 {
	return sample.Requests + sample.Cache + sample.Data + sample.Free + sample.Runtime
}

// Snapshot is a copy of the counts at one moment.
type Snapshot struct {
	Totals   Totals
	RuleHits map[string]uint64
	History  History
}

type minute struct {
	// at is the Unix minute of the bucket. A slot with another minute is stale.
	at          int64
	scanned     uint64
	withSecrets uint64
	exposed     uint64
	blocked     uint64
	memoryMax   MemorySample
	rules       map[string]uint64
}

// Recorder is safe for concurrent use.
type Recorder struct {
	mu       sync.Mutex
	now      func() time.Time
	started  int64
	totals   Totals
	ruleHits map[string]uint64
	minutes  [HistoryMinutes + 1]minute
	// earlier holds the [first, last] Unix minutes of earlier runs, from
	// Import.
	earlier [][2]int64
}

// New returns a Recorder that starts now.
func New(now func() time.Time) *Recorder {
	return &Recorder{
		now:      now,
		started:  unixMinute(now()),
		totals:   Totals{Blocked: map[string]uint64{}},
		ruleHits: map[string]uint64{},
	}
}

func unixMinute(at time.Time) int64 {
	return at.Unix() / 60
}

// bucket returns the bucket of the current minute. The caller holds mu.
func (r *Recorder) bucket() *minute {
	at := unixMinute(r.now())
	slot := &r.minutes[at%int64(len(r.minutes))]
	if slot.at != at {
		*slot = minute{at: at}
	}
	return slot
}

// Scanned records a checked request. rules holds the distinct secrets of the
// request per rule ID. exposed tells that a signed value of the request held
// one of them.
func (r *Recorder) Scanned(rules map[string]int, exposed bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	bucket := r.bucket()
	r.totals.RequestsScanned++
	bucket.scanned++
	if len(rules) > 0 {
		r.totals.RequestsWithSecrets++
		bucket.withSecrets++
	}
	if exposed {
		r.totals.RequestsExposed++
		bucket.exposed++
	}
	for rule, count := range rules {
		r.totals.SecretsReplaced += uint64(count)
		r.ruleHits[rule] += uint64(count)
		if bucket.rules == nil {
			bucket.rules = map[string]uint64{}
		}
		bucket.rules[rule] += uint64(count)
	}
}

// Blocked records a blocked request.
func (r *Recorder) Blocked(code string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.totals.Blocked[code]++
	r.bucket().blocked++
}

// Restored records placeholders put back in an answer.
func (r *Recorder) Restored(count int, stream bool) {
	if count <= 0 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if stream {
		r.totals.RestoredStream += uint64(count)
	} else {
		r.totals.RestoredResponse += uint64(count)
	}
}

// Canceled records a request that ended as canceled.
func (r *Recorder) Canceled() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.totals.Canceled++
}

// Expired records requests that the plugin forgot without a completion.
func (r *Recorder) Expired(count int) {
	if count <= 0 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.totals.Expired += uint64(count)
}

// Memory records a sample of the plugin's memory. Each minute keeps its
// highest sample, with its parts.
func (r *Recorder) Memory(sample MemorySample) {
	r.mu.Lock()
	defer r.mu.Unlock()
	bucket := r.bucket()
	if sample.Total() > bucket.memoryMax.Total() {
		bucket.memoryMax = sample
	}
}

// Snapshot returns a copy of the counts, with the last historyMinutes of the
// minute history, at most HistoryMinutes. The history ends with the last
// complete minute: the current minute would look like a drop.
func (r *Recorder) Snapshot(historyMinutes int) Snapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	totals := r.totals
	totals.Blocked = make(map[string]uint64, len(r.totals.Blocked))
	for code, count := range r.totals.Blocked {
		totals.Blocked[code] = count
	}
	ruleHits := make(map[string]uint64, len(r.ruleHits))
	for rule, count := range r.ruleHits {
		ruleHits[rule] = count
	}
	last := unixMinute(r.now()) - 1
	history := r.history(last-int64(min(max(historyMinutes, 0), HistoryMinutes))+1, last)
	return Snapshot{Totals: totals, RuleHits: ruleHits, History: history}
}

// Export returns the whole minute history with the current minute, for the
// next run to Import. A stop does not wait for the minute to end.
func (r *Recorder) Export() History {
	r.mu.Lock()
	defer r.mu.Unlock()
	last := unixMinute(r.now())
	return r.history(last-HistoryMinutes+1, last)
}

// Import adds the minute history of an earlier run. Minutes that are older
// than HistoryMinutes are left out. A minute that this run also recorded, as
// when the plugin starts again within the minute, adds both.
func (r *Recorder) Import(earlier History) {
	if earlier.IntervalSeconds != 60 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	oldest := unixMinute(r.now()) - HistoryMinutes
	first := earlier.Start / 60
	count := len(earlier.RequestsScanned)
	column := func(values []uint64, index int) uint64 {
		if index < len(values) {
			return values[index]
		}
		return 0
	}
	for _, span := range runningSpans(first, count, earlier.Stopped) {
		if span[1] >= oldest {
			r.earlier = append(r.earlier, [2]int64{max(span[0], oldest), span[1]})
		}
	}
	slot := func(index int) *minute {
		at := first + int64(index)
		bucket := &r.minutes[at%int64(len(r.minutes))]
		if bucket.at != at {
			*bucket = minute{at: at}
		}
		return bucket
	}
	for index := range count {
		if first+int64(index) < oldest {
			continue
		}
		memory := MemorySample{
			Requests: column(earlier.MemoryRequestsBytes, index),
			Cache:    column(earlier.MemoryCacheBytes, index),
			Data:     column(earlier.MemoryDataBytes, index),
			Free:     column(earlier.MemoryFreeBytes, index),
			Runtime:  column(earlier.MemoryRuntimeBytes, index),
		}
		scanned, withSecrets := column(earlier.RequestsScanned, index), column(earlier.RequestsWithSecrets, index)
		exposed, blocked := column(earlier.RequestsExposed, index), column(earlier.RequestsBlocked, index)
		if scanned+withSecrets+exposed+blocked+memory.Total() == 0 {
			continue
		}
		bucket := slot(index)
		bucket.scanned += scanned
		bucket.withSecrets += withSecrets
		bucket.exposed += exposed
		bucket.blocked += blocked
		if memory.Total() > bucket.memoryMax.Total() {
			bucket.memoryMax = memory
		}
	}
	for rule, pairs := range earlier.RuleHits {
		for _, pair := range pairs {
			if pair[0] < 0 || pair[0] >= int64(count) || first+pair[0] < oldest || pair[1] <= 0 {
				continue
			}
			bucket := slot(int(pair[0]))
			if bucket.rules == nil {
				bucket.rules = map[string]uint64{}
			}
			bucket.rules[rule] += uint64(pair[1])
		}
	}
}

// runningSpans returns the [first, last] minutes of a history of count
// minutes from first that are not in its stopped pairs.
func runningSpans(first int64, count int, stopped [][2]int64) [][2]int64 {
	var spans [][2]int64
	next := int64(0)
	for _, gap := range stopped {
		from, to := max(gap[0], next), min(gap[1], int64(count))
		if from >= to {
			continue
		}
		if from > next {
			spans = append(spans, [2]int64{first + next, first + from - 1})
		}
		next = to
	}
	if next < int64(count) {
		spans = append(spans, [2]int64{first + next, first + int64(count) - 1})
	}
	return spans
}

// history returns the minutes from first to last that a run covered: it
// starts with the first minute of the oldest run. The caller holds mu.
func (r *Recorder) history(first, last int64) History {
	runs := append(slices.Clone(r.earlier), [2]int64{r.started, last})
	slices.SortFunc(runs, func(left, right [2]int64) int { return int(left[0] - right[0]) })
	first = max(first, runs[0][0])
	history := History{IntervalSeconds: 60, Start: first * 60, Stopped: [][2]int64{}, RuleHits: map[string][][2]int64{}}
	// The gaps between the runs, as offsets from first.
	covered := first
	for _, run := range runs {
		if run[0] > covered && covered <= last {
			history.Stopped = append(history.Stopped, [2]int64{covered - first, min(run[0], last+1) - first})
		}
		covered = max(covered, run[1]+1)
	}
	if covered <= last {
		history.Stopped = append(history.Stopped, [2]int64{covered - first, last + 1 - first})
	}
	count := max(0, int(last-first+1))
	history.RequestsScanned = make([]uint64, count)
	history.RequestsWithSecrets = make([]uint64, count)
	history.RequestsExposed = make([]uint64, count)
	history.RequestsBlocked = make([]uint64, count)
	history.MemoryBytesMax = make([]uint64, count)
	history.MemoryRequestsBytes = make([]uint64, count)
	history.MemoryCacheBytes = make([]uint64, count)
	history.MemoryDataBytes = make([]uint64, count)
	history.MemoryFreeBytes = make([]uint64, count)
	history.MemoryRuntimeBytes = make([]uint64, count)
	for index := range count {
		at := first + int64(index)
		slot := &r.minutes[at%int64(len(r.minutes))]
		if slot.at != at {
			continue
		}
		history.RequestsScanned[index] = slot.scanned
		history.RequestsWithSecrets[index] = slot.withSecrets
		history.RequestsExposed[index] = slot.exposed
		history.RequestsBlocked[index] = slot.blocked
		history.MemoryBytesMax[index] = slot.memoryMax.Total()
		history.MemoryRequestsBytes[index] = slot.memoryMax.Requests
		history.MemoryCacheBytes[index] = slot.memoryMax.Cache
		history.MemoryDataBytes[index] = slot.memoryMax.Data
		history.MemoryFreeBytes[index] = slot.memoryMax.Free
		history.MemoryRuntimeBytes[index] = slot.memoryMax.Runtime
		for rule, hits := range slot.rules {
			history.RuleHits[rule] = append(history.RuleHits[rule], [2]int64{int64(index), int64(hits)})
		}
	}
	return history
}
