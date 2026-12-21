package redact

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base32"
	"regexp"
	"strings"
)

const (
	placeholderPrefix = "[[SECRET_"
	placeholderSuffix = "]]"
	// shortIDLen is 40 bits. Short placeholders keep prompts small. Two values of
	// one request share a short ID with a chance of about 1 in 2^41 per pair.
	shortIDLen = 8
	// longIDLen is 120 bits. Values whose short IDs collide in a request use it.
	longIDLen = 24
	// PlaceholderMaxLen is the length of the longest placeholder.
	PlaceholderMaxLen = len(placeholderPrefix) + longIDLen + len(placeholderSuffix)
)

// PlaceholderPattern matches one placeholder of either length.
var PlaceholderPattern = regexp.MustCompile(`\[\[SECRET_(?:[A-Z2-7]{24}|[A-Z2-7]{8})\]\]`)

var idEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

// placeholderIDs depends only on the key, the scope and the value. The same value
// always gets the same placeholder, also after a restart, so the redacted prompt
// stays byte-identical and the upstream prompt cache keeps working. The scope is
// part of the input, so one caller cannot learn whether another caller sent the
// same value. The short ID is a prefix of the long ID.
func placeholderIDs(key []byte, scope, value string) (short, long string) {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(scope))
	mac.Write([]byte{0})
	mac.Write([]byte(value))
	id := idEncoding.EncodeToString(mac.Sum(nil))
	return wrapID(id[:shortIDLen]), wrapID(id[:longIDLen])
}

func wrapID(id string) string {
	return placeholderPrefix + id + placeholderSuffix
}

// ShortID returns the short ID inside a placeholder of either length, such as
// ABCD2345. It names a value without the value: the search of the list of
// recent secrets finds the value by it, also a value that went upstream
// without a placeholder.
func ShortID(placeholder string) string {
	id := strings.TrimSuffix(strings.TrimPrefix(placeholder, placeholderPrefix), placeholderSuffix)
	return id[:min(len(id), shortIDLen)]
}
