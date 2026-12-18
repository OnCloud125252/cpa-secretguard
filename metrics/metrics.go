// Package metrics counts what the plugin does, for its status page. It keeps
// totals since the plugin started, one bucket per minute for the last 48
// hours, and one bucket per hour for the last 30 days. The history can come
// from earlier runs, so the charts go on across restarts. It never keeps a
// secret: only counts and rule IDs.
package metrics

import (
	"slices"
	"sync"
	"time"
)

// HistoryMinutes is the length of the minute history: 2 days, so a day can be
// compared with the day before.
const HistoryMinutes = 48 * 60

// HistoryHours is the length of the hour history: 30 days, so a week can be
// compared with the weeks before.
const HistoryHours = 30 * 24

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

// History is a minute or an hour history, oldest first. Each column has one
// value per complete interval from Start. The memory columns are the parts of
// the highest sample of each interval, so they add up to MemoryBytesMax.
// RuleHits holds [offset, count] pairs for the intervals in which a rule
// replaced secrets. Stopped holds [first offset, end offset) pairs for the
// intervals in which no run of the plugin ran: their columns hold 0, which
// does not mean that no request came.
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

// Snapshot is a copy of the counts at one moment. Hours is set only when the
// snapshot asks for more than HistoryMinutes.
type Snapshot struct {
	Totals   Totals
	RuleHits map[string]uint64
	History  History
	Hours    *History
}

// Saved is the history of a run for the next run: the [first, last] Unix
// minutes of each run that it covers, and both histories with their current,
// incomplete interval.
type Saved struct {
	Runs    [][2]int64 `json:"runs"`
	Minutes History    `json:"minutes"`
	Hours   History    `json:"hours"`
}

// bucket is one interval of a history.
type bucket struct {
	// at is the Unix minute or hour of the bucket. A slot with another time
	// is stale.
	at          int64
	scanned     uint64
	withSecrets uint64
	exposed     uint64
	blocked     uint64
	memoryMax   MemorySample
	rules       map[string]uint64
}

// ring holds the buckets of one history. A bucket goes in the slot of its
// time modulo the length, so the oldest bucket gives way to the newest.
type ring struct {
	seconds int64
	slots   []bucket
}

func newRing(seconds int64, length int) ring {
	return ring{seconds: seconds, slots: make([]bucket, length+1)}
}

// unit returns the minute or hour of at.
func (r *ring) unit(at time.Time) int64 {
	return at.Unix() / r.seconds
}

// at returns the bucket of a unit, made empty when it held an older one.
func (r *ring) at(unit int64) *bucket {
	slot := &r.slots[unit%int64(len(r.slots))]
	if slot.at != unit {
		*slot = bucket{at: unit}
	}
	return slot
}

// get returns the bucket of a unit, or nil when the ring has none.
func (r *ring) get(unit int64) *bucket {
	slot := &r.slots[unit%int64(len(r.slots))]
	if slot.at != unit {
		return nil
	}
	return slot
}

// Recorder is safe for concurrent use.
type Recorder struct {
	mu       sync.Mutex
	now      func() time.Time
	started  int64
	totals   Totals
	ruleHits map[string]uint64
	minutes  ring
	hours    ring
	// earlier holds the [first, last] Unix minutes of earlier runs, from
	// Import.
	earlier [][2]int64
}

// New returns a Recorder that starts now.
func New(now func() time.Time) *Recorder {
	return &Recorder{
		now:      now,
		started:  now().Unix() / 60,
		totals:   Totals{Blocked: map[string]uint64{}},
		ruleHits: map[string]uint64{},
		minutes:  newRing(60, HistoryMinutes),
		hours:    newRing(3600, HistoryHours),
	}
}

// buckets returns the buckets of the current minute and hour. The caller
// holds mu.
func (r *Recorder) buckets() [2]*bucket {
	now := r.now()
	return [2]*bucket{r.minutes.at(r.minutes.unit(now)), r.hours.at(r.hours.unit(now))}
}

// Scanned records a checked request. rules holds the distinct secrets of the
// request per rule ID. exposed tells that a signed value of the request held
// one of them.
func (r *Recorder) Scanned(rules map[string]int, exposed bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.totals.RequestsScanned++
	if len(rules) > 0 {
		r.totals.RequestsWithSecrets++
	}
	if exposed {
		r.totals.RequestsExposed++
	}
	for rule, count := range rules {
		r.totals.SecretsReplaced += uint64(count)
		r.ruleHits[rule] += uint64(count)
	}
	for _, current := range r.buckets() {
		current.scanned++
		if len(rules) > 0 {
			current.withSecrets++
		}
		if exposed {
			current.exposed++
		}
		for rule, count := range rules {
			if current.rules == nil {
				current.rules = map[string]uint64{}
			}
			current.rules[rule] += uint64(count)
		}
	}
}

// Blocked records a blocked request.
func (r *Recorder) Blocked(code string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.totals.Blocked[code]++
	for _, current := range r.buckets() {
		current.blocked++
	}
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

// Memory records a sample of the plugin's memory. Each minute and each hour
// keeps its highest sample, with its parts.
func (r *Recorder) Memory(sample MemorySample) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, current := range r.buckets() {
		if sample.Total() > current.memoryMax.Total() {
			current.memoryMax = sample
		}
	}
}

// Snapshot returns a copy of the counts, with the last historySeconds of the
// minute history, at most HistoryMinutes. Above that, it also returns the
// hour history for historySeconds, at most HistoryHours. A history ends with
// the last complete interval: the current one would look like a drop.
func (r *Recorder) Snapshot(historySeconds int) Snapshot {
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
	historySeconds = max(historySeconds, 0)
	now := r.now()
	lastMinute := r.minutes.unit(now) - 1
	minutes := int64(min((historySeconds+59)/60, HistoryMinutes))
	snapshot := Snapshot{Totals: totals, RuleHits: ruleHits, History: r.history(&r.minutes, lastMinute-minutes+1, lastMinute)}
	if historySeconds > HistoryMinutes*60 {
		lastHour := r.hours.unit(now) - 1
		hours := int64(min((historySeconds+3599)/3600, HistoryHours))
		history := r.history(&r.hours, lastHour-hours+1, lastHour)
		snapshot.Hours = &history
	}
	return snapshot
}

// Export returns both histories with their current interval, for the next
// run to Import. A stop does not wait for the interval to end.
func (r *Recorder) Export() Saved {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	lastMinute, lastHour := r.minutes.unit(now), r.hours.unit(now)
	return Saved{
		Runs:    r.runs(lastMinute),
		Minutes: r.history(&r.minutes, lastMinute-HistoryMinutes+1, lastMinute),
		Hours:   r.history(&r.hours, lastHour-HistoryHours+1, lastHour),
	}
}

// Import adds the history of earlier runs. Intervals older than their
// history are left out. An interval that this run also recorded, as when the
// plugin starts again within the minute, adds both.
func (r *Recorder) Import(saved Saved) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	oldest := r.hours.unit(now)*60 - HistoryHours*60
	for _, run := range saved.Runs {
		if run[1] >= oldest && run[0] <= run[1] {
			r.earlier = append(r.earlier, [2]int64{max(run[0], oldest), run[1]})
		}
	}
	importHistory(&r.minutes, saved.Minutes, r.minutes.unit(now)-HistoryMinutes)
	importHistory(&r.hours, saved.Hours, r.hours.unit(now)-HistoryHours)
}

func importHistory(target *ring, earlier History, oldest int64) {
	if int64(earlier.IntervalSeconds) != target.seconds {
		return
	}
	first := earlier.Start / target.seconds
	count := len(earlier.RequestsScanned)
	column := func(values []uint64, index int) uint64 {
		if index < len(values) {
			return values[index]
		}
		return 0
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
		current := target.at(first + int64(index))
		current.scanned += scanned
		current.withSecrets += withSecrets
		current.exposed += exposed
		current.blocked += blocked
		if memory.Total() > current.memoryMax.Total() {
			current.memoryMax = memory
		}
	}
	for rule, pairs := range earlier.RuleHits {
		for _, pair := range pairs {
			if pair[0] < 0 || pair[0] >= int64(count) || first+pair[0] < oldest || pair[1] <= 0 {
				continue
			}
			current := target.at(first + pair[0])
			if current.rules == nil {
				current.rules = map[string]uint64{}
			}
			current.rules[rule] += uint64(pair[1])
		}
	}
}

// runs returns the [first, last] Unix minutes of the earlier runs and of this
// run up to last, oldest first. The caller holds mu.
func (r *Recorder) runs(last int64) [][2]int64 {
	runs := append(slices.Clone(r.earlier), [2]int64{r.started, last})
	slices.SortFunc(runs, func(left, right [2]int64) int { return int(left[0] - right[0]) })
	return runs
}

// history returns the intervals from first to last of a ring that a run
// covered: it starts with the interval of the oldest run. The caller holds
// mu.
func (r *Recorder) history(source *ring, first, last int64) History {
	perMinute := source.seconds / 60
	// The runs in units of the ring. A unit counts as run when a run covered
	// any minute of it.
	var runs [][2]int64
	for _, run := range r.runs(r.minutes.unit(r.now())) {
		runs = append(runs, [2]int64{run[0] / perMinute, run[1] / perMinute})
	}
	first = max(first, runs[0][0])
	history := History{IntervalSeconds: int(source.seconds), Start: first * source.seconds, Stopped: [][2]int64{}, RuleHits: map[string][][2]int64{}}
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
		slot := source.get(first + int64(index))
		if slot == nil {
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
