package detect

// The rules of the bundled watch ruleset, as keys.
var (
	// WatchAssignment finds a value after a key name that sounds like a
	// secret, as in DB_PASSWORD=value or "api_key": "value".
	WatchAssignment = RuleKey(BundledWatch, "assignment")
	// WatchHighEntropy finds long random strings.
	WatchHighEntropy = RuleKey(BundledWatch, "high-entropy")
)

// Watch finds values that the replace rules do not replace: values of the
// watch rules, and values of the replace rules that the settings turn off.
type Watch struct {
	set *Set
	// off holds the keys of the replace rules that are off.
	off map[string]bool
}

// Detect returns the watch values in text, sorted by value. The caller drops
// the values that the replace rules replace.
func (w *Watch) Detect(text string) []Miss {
	found := w.set.Detect(text)
	misses := make([]Miss, len(found))
	for index, finding := range found {
		reason := MissWatch
		if w.off[finding.Rule] {
			reason = MissRuleOff
		}
		misses[index] = Miss{Finding: finding, Reason: reason}
	}
	return misses
}
