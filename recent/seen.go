package recent

import "time"

const (
	// seenMinutes is how long the seen times keep their minutes, as the minute
	// history of the charts does.
	seenMinutes = 48 * 60
	// seenHours is how long the seen times last, as the hour history of the
	// charts does.
	seenHours = 30 * 24
)

// bitRing marks units of time, such as minutes, in a ring of bits. A bit is
// for the unit at its position modulo the length. latest is the newest unit
// that the ring holds: the bits of units older than latest - length are for
// newer units already, or clear.
type bitRing struct {
	bits   []uint64
	length int64
	latest int64
}

func newBitRing(length int64) bitRing {
	return bitRing{bits: make([]uint64, (length+63)/64), length: length, latest: -1}
}

func (r *bitRing) position(unit int64) (word int, mask uint64) {
	slot := unit % r.length
	return int(slot / 64), 1 << uint(slot%64)
}

// mark sets the bit of unit, and clears the bits of the units that the ring
// passes on the way from latest.
func (r *bitRing) mark(unit int64) {
	if unit > r.latest {
		for cleared := max(r.latest+1, unit-r.length+1); cleared < unit; cleared++ {
			word, mask := r.position(cleared)
			r.bits[word] &^= mask
		}
		r.latest = unit
	}
	if unit <= r.latest-r.length {
		return
	}
	word, mask := r.position(unit)
	r.bits[word] |= mask
}

// any tells whether a unit from first to last is marked, for the units that
// the ring still holds up to now.
func (r *bitRing) any(first, last, now int64) bool {
	first = max(first, now-r.length+1, r.latest-r.length+1)
	last = min(last, r.latest)
	for unit := first; unit <= last; unit++ {
		word, mask := r.position(unit)
		if r.bits[word]&mask != 0 {
			return true
		}
	}
	return false
}

// seen marks the minutes and hours in which a request held a value. About
// 450 bytes per value, whatever the traffic.
type seen struct {
	minutes bitRing
	hours   bitRing
}

func newSeen() *seen {
	return &seen{minutes: newBitRing(seenMinutes), hours: newBitRing(seenHours)}
}

func (s *seen) mark(at time.Time) {
	s.minutes.mark(at.Unix() / 60)
	s.hours.mark(at.Unix() / 3600)
}

// in tells whether a request held the value from from to before to, in Unix
// seconds. Within the last 48 hours it checks minutes, before that whole
// hours, as the charts do.
func (s *seen) in(from, to int64, now time.Time) bool {
	if to <= from {
		return false
	}
	nowMinute := now.Unix() / 60
	fineFrom := (nowMinute - seenMinutes + 1) * 60
	if to > fineFrom && s.minutes.any(max(from, fineFrom)/60, (to-1)/60, nowMinute) {
		return true
	}
	if from >= fineFrom {
		return false
	}
	return s.hours.any(from/3600, (min(to, fineFrom)-1)/3600, now.Unix()/3600)
}
