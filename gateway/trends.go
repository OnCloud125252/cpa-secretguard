package gateway

import (
	"encoding/json"

	stats "secretguard/metrics"
)

// savedRun is the data that a run saves for the next run, in its runs data
// file. A file of another version is left out: the trends start again.
type savedRun struct {
	Version int           `json:"version"`
	Trends  stats.History `json:"trends"`
}

const savedRunVersion = 1

func encodeSavedRun(trends stats.History) ([]byte, error) {
	return json.Marshal(savedRun{Version: savedRunVersion, Trends: trends})
}

func decodeSavedRun(raw []byte) (stats.History, bool) {
	var saved savedRun
	if len(raw) == 0 || json.Unmarshal(raw, &saved) != nil || saved.Version != savedRunVersion {
		return stats.History{}, false
	}
	return saved.Trends, true
}
