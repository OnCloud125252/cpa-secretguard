package redact

import "secretguard/detect"

// DefaultMinLength drops shorter findings. A stored value is replaced wherever it
// occurs, so a short value would also replace common words.
const DefaultMinLength = 8

// NewDetector returns the default secret detectors. They ignore placeholders,
// so redacting a redacted request changes nothing.
func NewDetector(options detect.Options) (*detect.Set, error) {
	if options.MinLength <= 0 {
		options.MinLength = DefaultMinLength
	}
	options.Skip = PlaceholderPattern
	return detect.NewDefault(options)
}
