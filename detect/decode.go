package detect

import (
	"regexp"
	"strconv"
	"strings"
)

// escapePattern matches the escapes that hide the key, separator, or end of a
// secret: a run of backslashes before a quote, a slash, an escape letter, a
// \u00XX code, a line break (a shell line continuation), or the end of the
// text. A run of any length takes away any depth of escaping.
var escapePattern = regexp.MustCompile(`\\+(?:["'/nrt]|u00[0-7][0-9A-Fa-f]|\r?\n|$)`)

// percentPattern matches a percent-encoded byte of printable ASCII.
var percentPattern = regexp.MustCompile(`%[2-7][0-9A-Fa-f]`)

// decoded returns text without its escapes and percent-encoding, or "" when
// text has neither.
func decoded(text string) string {
	if !strings.ContainsAny(text, `\%`) {
		return ""
	}
	plain := percentPattern.ReplaceAllStringFunc(text, func(match string) string {
		code, _ := strconv.ParseUint(match[1:], 16, 8)
		return string(rune(code))
	})
	plain = escapePattern.ReplaceAllStringFunc(plain, func(match string) string {
		escape := strings.TrimLeft(match, `\`)
		switch {
		case escape == "":
			return ""
		case escape == "n" || escape == "r":
			return "\n"
		case escape == "t":
			return "\t"
		case strings.HasSuffix(escape, "\n"):
			return "\n"
		case strings.HasPrefix(escape, "u"):
			code, _ := strconv.ParseUint(escape[1:], 16, 8)
			return string(rune(code))
		}
		return escape
	})
	if plain == text {
		return ""
	}
	return plain
}

// views returns the texts to scan for text: text itself, and its decoded form
// when that differs.
//
// Rules expect a secret after a plain key and separator, with a plain end. In
// agent traffic a secret is often in text that is encoded once more: a JSON
// file written by a tool call, an env file with shell line continuations, or
// a percent-encoded URL. The rules miss these forms, so a Set also scans the
// text with the encoding taken away. A value found there counts only when it
// occurs unchanged in the text, because only such a value can be replaced.
func views(text string) []string {
	if plain := decoded(text); plain != "" {
		return []string{text, plain}
	}
	return []string{text}
}
