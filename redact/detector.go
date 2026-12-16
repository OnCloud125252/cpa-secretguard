package redact

import "secretguard/detect"

// DefaultMinLength drops shorter findings. A stored value is replaced wherever it
// occurs, so a short value would also replace common words.
const DefaultMinLength = 8

// NewEngine returns the detectors of the rules. They ignore placeholders, so
// redacting a redacted request changes nothing.
func NewEngine(options detect.Options) (*detect.Engine, error) {
	if options.MinLength <= 0 {
		options.MinLength = DefaultMinLength
	}
	options.Skip = PlaceholderPattern
	return detect.New(options)
}
