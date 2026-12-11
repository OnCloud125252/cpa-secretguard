package redact

import (
	"sort"
	"unicode/utf16"
	"unicode/utf8"
)

// Edit replaces body[Start:End] with Text. Offsets refer to the body that was
// redacted.
type Edit struct {
	Start, End int
	Text       []byte
}

// ApplyEdits returns body with the edits applied. Edits must not overlap.
func ApplyEdits(body []byte, edits []Edit) []byte {
	if len(edits) == 0 {
		return body
	}
	sorted := append([]Edit(nil), edits...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Start < sorted[j].Start })
	size := len(body)
	for _, item := range sorted {
		size += len(item.Text) - (item.End - item.Start)
	}
	out := make([]byte, 0, size)
	cursor := 0
	for _, item := range sorted {
		out = append(out, body[cursor:item.Start]...)
		out = append(out, item.Text...)
		cursor = item.End
	}
	return append(out, body[cursor:]...)
}

// secretEdits returns edits that replace each value the matcher finds in the
// non-opaque strings. Each edit covers only the value's bytes inside the string
// literal, so a large string with one secret gives a small edit. It also
// returns the number of strings that changed.
func (d *document) secretEdits(m *matcher) ([]Edit, int, error) {
	var edits []Edit
	changed := 0
	for _, item := range d.leaves {
		if item.opaque {
			continue
		}
		spans := m.spans(item.value)
		if len(spans) == 0 {
			continue
		}
		changed++
		literal := d.raw[item.start:item.end]
		positions := make([]int, 0, 2*len(spans))
		for _, s := range spans {
			positions = append(positions, s.start, s.end)
		}
		raw, ok := rawPositions(literal, item.value, positions)
		if !ok {
			// The literal does not map byte for byte to its value. Replace
			// the whole string instead.
			encoded, err := encodeString(m.apply(item.value, spans))
			if err != nil {
				return nil, 0, err
			}
			edits = append(edits, Edit{Start: item.start, End: item.end, Text: encoded})
			continue
		}
		for i, s := range spans {
			edits = append(edits, Edit{
				Start: item.start + raw[2*i],
				End:   item.start + raw[2*i+1],
				Text:  []byte(m.placeholders[s.index]),
			})
		}
	}
	return edits, changed, nil
}

// rawPositions maps sorted byte positions in the decoded value of a JSON string
// literal to positions in the literal. It reports false when a position falls
// inside one escape sequence, or when the literal does not decode to value.
// It allocates only the result.
func rawPositions(literal []byte, value string, positions []int) ([]int, bool) {
	out := make([]int, len(positions))
	next := 0
	decoded := 0
	raw := 1
	end := len(literal) - 1
	var buffer [utf8.UTFMax]byte
	for raw < end {
		for next < len(positions) && positions[next] == decoded {
			out[next] = raw
			next++
		}
		if next < len(positions) && positions[next] < decoded {
			return nil, false
		}
		var unit []byte
		size := 1
		c := literal[raw]
		if c != '\\' {
			unit = literal[raw : raw+1]
		} else {
			size = 2
			switch literal[raw+1] {
			case '"', '\\', '/':
				unit = literal[raw+1 : raw+2]
			case 'b':
				unit = []byte{'\b'}
			case 'f':
				unit = []byte{'\f'}
			case 'n':
				unit = []byte{'\n'}
			case 'r':
				unit = []byte{'\r'}
			case 't':
				unit = []byte{'\t'}
			case 'u':
				r, ok := hex4(literal[raw+2:])
				if !ok {
					return nil, false
				}
				size = 6
				if utf16.IsSurrogate(r) {
					low, ok := rune(0), false
					if raw+12 <= end && literal[raw+6] == '\\' && literal[raw+7] == 'u' {
						low, ok = hex4(literal[raw+8:])
					}
					if !ok {
						return nil, false
					}
					r = utf16.DecodeRune(r, low)
					if r == utf8.RuneError {
						return nil, false
					}
					size = 12
				}
				n := utf8.EncodeRune(buffer[:], r)
				unit = buffer[:n]
			default:
				return nil, false
			}
		}
		if decoded+len(unit) > len(value) || value[decoded:decoded+len(unit)] != string(unit) {
			return nil, false
		}
		decoded += len(unit)
		raw += size
	}
	for next < len(positions) && positions[next] == decoded {
		out[next] = raw
		next++
	}
	return out, next == len(positions) && decoded == len(value)
}

func hex4(text []byte) (rune, bool) {
	if len(text) < 4 {
		return 0, false
	}
	var r rune
	for _, c := range text[:4] {
		r <<= 4
		switch {
		case c >= '0' && c <= '9':
			r |= rune(c - '0')
		case c >= 'a' && c <= 'f':
			r |= rune(c - 'a' + 10)
		case c >= 'A' && c <= 'F':
			r |= rune(c - 'A' + 10)
		default:
			return 0, false
		}
	}
	return r, true
}
