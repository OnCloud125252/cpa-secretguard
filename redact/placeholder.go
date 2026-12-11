package redact

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base32"
	"regexp"
)

const (
	placeholderPrefix = "[[SECRET_"
	placeholderSuffix = "]]"
	placeholderIDLen  = 12
	// PlaceholderMaxLen is the length of every placeholder.
	PlaceholderMaxLen = len(placeholderPrefix) + placeholderIDLen + len(placeholderSuffix)
)

// PlaceholderPattern matches one placeholder.
var PlaceholderPattern = regexp.MustCompile(`\[\[SECRET_[A-Z2-7]{12}\]\]`)

// placeholderFor depends only on the key, the scope and the value. The same value
// always gets the same placeholder, also after a restart, so the redacted prompt
// stays byte-identical and the upstream prompt cache keeps working. The scope is
// part of the input, so one caller cannot learn whether another caller sent the
// same value.
func placeholderFor(key []byte, scope, value string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(scope))
	mac.Write([]byte{0})
	mac.Write([]byte(value))
	sum := mac.Sum(nil)
	id := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(sum[:8])[:placeholderIDLen]
	return placeholderPrefix + id + placeholderSuffix
}
