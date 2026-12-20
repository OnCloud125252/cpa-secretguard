// Package fake builds secret-shaped test values at run time, so the source has
// no literal that secret scanners would report.
package fake

import (
	"math/rand/v2"
	"strings"
)

const (
	alphanumeric = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	upperBase32  = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
	base64Chars  = alphanumeric + "+/"
)

func random(seed uint64, alphabet string, length int) string {
	generator := rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15))
	var builder strings.Builder
	for range length {
		builder.WriteByte(alphabet[generator.IntN(len(alphabet))])
	}
	return builder.String()
}

// GitHubToken returns a classic GitHub personal access token.
func GitHubToken(seed uint64) string {
	return "gh" + "p_" + random(seed, alphanumeric, 36)
}

// AWSKeyID returns an AWS access key ID.
func AWSKeyID(seed uint64) string {
	return "AK" + "IA" + random(seed, upperBase32, 16)
}

// GoogleOAuthClientSecret returns a Google OAuth client secret.
func GoogleOAuthClientSecret(seed uint64) string {
	return "GOCS" + "PX-" + random(seed, alphanumeric+"-_", 28)
}

// Hex returns a string of small hex digits, the form of an R2 secret access
// key with length 64.
func Hex(seed uint64, length int) string {
	return random(seed, "0123456789abcdef", length)
}

// Random returns an alphanumeric string.
func Random(seed uint64, length int) string {
	return random(seed, alphanumeric, length)
}

// PrivateKeyLines returns the lines of a PEM private key. The caller joins them,
// so tests can use real or escaped line breaks.
func PrivateKeyLines(seed uint64, bodyLines int) []string {
	lines := []string{"-----BEGIN RSA " + "PRIVATE KEY-----"}
	for i := range bodyLines {
		lines = append(lines, random(seed+uint64(i), base64Chars, 64))
	}
	lines = append(lines, random(seed+999, base64Chars, 20)+"==")
	return append(lines, "-----END RSA "+"PRIVATE KEY-----")
}
