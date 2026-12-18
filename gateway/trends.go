package gateway

import (
	"encoding/json"

	stats "secretguard/metrics"
)

// savedRun is the data that a run saves for the next run, in its runs data
// file. A file of another version is left out: the trends start again.
type savedRun struct {
	Version int         `json:"version"`
	Trends  stats.Saved `json:"trends"`
}

const savedRunVersion = 2

func encodeSavedRun(trends stats.Saved) ([]byte, error) {
	return json.Marshal(savedRun{Version: savedRunVersion, Trends: trends})
}

func decodeSavedRun(raw []byte) (stats.Saved, bool) {
	var saved savedRun
	if len(raw) == 0 || json.Unmarshal(raw, &saved) != nil || saved.Version != savedRunVersion {
		return stats.Saved{}, false
	}
	return saved.Trends, true
}
