// Package metrics counts what the plugin does, for its status page. It keeps
// totals since the plugin started and one bucket per minute for the last 24
// hours. It never keeps a secret: only counts and rule IDs.
package metrics

import (
	"sync"
	"time"
)

// HistoryMinutes is the length of the minute history.
const HistoryMinutes = 24 * 60

// Totals are counts since the plugin started.
type Totals struct {
	// RequestsScanned counts JSON requests that the plugin checked.
	RequestsScanned uint64 `json:"requests_scanned"`
	// RequestsWithSecrets counts scanned requests with one or more secrets.
	RequestsWithSecrets uint64 `json:"requests_with_secrets"`
	// SecretsReplaced counts distinct secret values, once per request.
	SecretsReplaced uint64 `json:"secrets_replaced"`
	// OpaqueExposures counts signed values, such as thinking text, that held a
	// secret of their request. They go upstream unchanged.
	OpaqueExposures uint64 `json:"opaque_exposures"`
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
// complete minute from Start. RuleHits holds [minute offset, count] pairs for
// the minutes in which a rule replaced secrets.
type History struct {
	IntervalSeconds     int                   `json:"interval_seconds"`
	Start               int64                 `json:"start"`
	RequestsScanned     []uint64              `json:"requests_scanned"`
	RequestsWithSecrets []uint64              `json:"requests_with_secrets"`
	RequestsBlocked     []uint64              `json:"requests_blocked"`
	MemoryBytesMax      []uint64              `json:"memory_bytes_max"`
	RuleHits            map[string][][2]int64 `json:"rule_hits"`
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
	blocked     uint64
	memoryMax   uint64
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
// request per rule ID.
func (r *Recorder) Scanned(rules map[string]int, opaqueExposures int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	bucket := r.bucket()
	r.totals.RequestsScanned++
	bucket.scanned++
	if len(rules) > 0 {
		r.totals.RequestsWithSecrets++
		bucket.withSecrets++
	}
	r.totals.OpaqueExposures += uint64(opaqueExposures)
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
// highest sample.
func (r *Recorder) Memory(bytes uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	bucket := r.bucket()
	bucket.memoryMax = max(bucket.memoryMax, bytes)
}

// Snapshot returns a copy of the counts. The history ends with the last
// complete minute: the current minute would look like a drop.
func (r *Recorder) Snapshot() Snapshot {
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
	first := max(r.started, last-HistoryMinutes+1)
	history := History{IntervalSeconds: 60, Start: first * 60, RuleHits: map[string][][2]int64{}}
	count := max(0, int(last-first+1))
	history.RequestsScanned = make([]uint64, count)
	history.RequestsWithSecrets = make([]uint64, count)
	history.RequestsBlocked = make([]uint64, count)
	history.MemoryBytesMax = make([]uint64, count)
	for index := range count {
		at := first + int64(index)
		slot := &r.minutes[at%int64(len(r.minutes))]
		if slot.at != at {
			continue
		}
		history.RequestsScanned[index] = slot.scanned
		history.RequestsWithSecrets[index] = slot.withSecrets
		history.RequestsBlocked[index] = slot.blocked
		history.MemoryBytesMax[index] = slot.memoryMax
		for rule, hits := range slot.rules {
			history.RuleHits[rule] = append(history.RuleHits[rule], [2]int64{int64(index), int64(hits)})
		}
	}
	return Snapshot{Totals: totals, RuleHits: ruleHits, History: history}
}
