// replay sends the requests recorded in pi session logs through the redactor and
// reports how it would behave. It prints counts and value shapes only, never a
// detected value.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"secretguard/detect"
	"secretguard/redact"
)

func main() {
	sessions := flag.String("sessions", "", "pi sessions directory")
	workers := flag.Int("workers", 8, "sessions processed in parallel")
	every := flag.Int("every", 1, "process every n-th session file, for a spread sample")
	export := flag.String("export", "", "write recorded requests near these sizes in MiB (for example 1,4,16) to -export-dir, and skip the replay")
	exportDir := flag.String("export-dir", "", "directory for -export")
	flag.Parse()
	if *export != "" {
		if *exportDir == "" {
			fatal(fmt.Errorf("-export needs -export-dir"))
		}
		var err error
		if exporter, err = newRequestExporter(*export); err != nil {
			fatal(err)
		}
	}
	if *sessions == "" {
		fmt.Fprintln(os.Stderr, "usage: replay -sessions <dir>")
		os.Exit(2)
	}

	engine, err := redact.NewEngine(detect.Options{})
	if err != nil {
		fatal(err)
	}
	detector := engine.Replace
	sessionDetector = detector
	redactor, err := redact.New(redact.Config{Key: bytes.Repeat([]byte{7}, 32), Detector: detector})
	if err != nil {
		fatal(err)
	}

	var files []string
	_ = filepath.WalkDir(*sessions, func(path string, entry os.DirEntry, err error) error {
		if err == nil && !entry.IsDir() && strings.HasSuffix(path, ".jsonl") {
			files = append(files, path)
		}
		return nil
	})
	sort.Strings(files)
	if *every > 1 {
		sample := files[:0]
		for i := 0; i < len(files); i += *every {
			sample = append(sample, files[i])
		}
		files = sample
	}

	heapAfterLoad := liveHeap()
	total := newReport()
	jobs := make(chan string)
	var group sync.WaitGroup
	var progressMutex sync.Mutex
	started := time.Now()
	done := 0
	for range *workers {
		group.Go(func() {
			for path := range jobs {
				report := newReport()
				if err := replaySession(path, redactor, report); err != nil {
					fmt.Fprintln(os.Stderr, "skip", filepath.Base(path), err)
				}
				total.merge(report)
				progressMutex.Lock()
				done++
				if done%100 == 0 {
					fmt.Fprintf(os.Stderr, "%d/%d sessions, %s\n", done, len(files), time.Since(started).Round(time.Second))
				}
				progressMutex.Unlock()
			}
		})
	}
	for _, file := range files {
		jobs <- file
	}
	close(jobs)
	group.Wait()
	if exporter != nil {
		if err := exporter.write(*exportDir); err != nil {
			fatal(err)
		}
		return
	}
	total.print(time.Since(started))
	// The cache and the vault are full now, and the request bodies are garbage.
	fmt.Printf("\nlive heap: after loading rules=%d MiB, after the replay=%d MiB\n", heapAfterLoad>>20, liveHeap()>>20)
	runtime.KeepAlive(redactor)
}

func liveHeap() uint64 {
	runtime.GC()
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	return stats.HeapAlloc
}

// sessionDetector reports the rule of each finding for the shape statistics.
var sessionDetector *detect.Set

func fatal(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}

// entry is one session entry, converted to an Anthropic Messages message.
type entry struct {
	id, parent string
	assistant  bool
	compaction bool
	firstKept  string
	model      string // the model that wrote an assistant entry
	message    []byte // {"role":...,"content":[...]}
}

// sent is the request that produced one assistant entry.
type sent struct {
	context  []string
	original []byte
	redacted []byte
}

func replaySession(path string, redactor *redact.Redactor, report *report) error {
	entries, order, err := readSession(path)
	if err != nil {
		return err
	}
	scope := path
	requests := map[string]*sent{}
	var recent []string
	leaks := newLeakCheck(entries, order)
	for _, id := range order {
		current := entries[id]
		if !current.assistant || current.parent == "" {
			continue
		}
		context := buildContext(current.parent, entries)
		if len(context) == 0 {
			continue
		}
		ids := make([]string, len(context))
		messages := make([][]byte, len(context))
		for i, item := range context {
			ids[i] = item.id
			messages[i] = item.message
		}
		body := append(append([]byte(`{"model":"replay","messages":[`), bytes.Join(messages, []byte(","))...), ']', '}')
		if exporter != nil {
			exporter.consider(current.model, body)
			continue
		}

		start := time.Now()
		result, err := redactor.RedactRequest(scope, body)
		elapsed := time.Since(start)
		report.requests++
		report.requestBytes += int64(len(body))
		report.sizes = append(report.sizes, len(body))
		report.latencies = append(report.latencies, elapsed)
		if err != nil {
			report.errors[errorName(err)]++
			continue
		}
		if result.Mapping.Len() > 0 {
			report.requestsWithFindings++
		}
		redacted := result.Apply(body)
		leaks.check(context, redacted)
		if result.OpaqueExposures > 0 {
			report.opaqueRequests++
		}
		if result.Replaced > 0 {
			report.requestsChanged++
		}

		// Prompt cache: the upstream cached the previous request of this branch.
		// It still hits when that request is a byte prefix of this one.
		if previous := requests[lastAssistant(context)]; previous != nil && isPrefix(previous.context, ids) {
			cached := len(previous.original) - 2 // without "]}"
			if commonPrefix(previous.original, body) >= cached {
				report.cacheComparable++
				// Placeholders change lengths, so measure on the redacted bytes.
				cached = len(previous.redacted) - 2
				report.cacheableBytes += int64(cached)
				if lost := cached - commonPrefix(previous.redacted, redacted); lost > 0 {
					report.cacheBroken++
					report.cacheLostBytes += int64(lost)
					report.breakKinds[breakKind(previous.redacted, redacted, commonPrefix(previous.redacted, redacted), lost)]++
				}
			}
		}
		requests[id] = &sent{context: ids, original: body, redacted: redacted}
		recent = append(recent, id)
		if len(recent) > 6 {
			delete(requests, recent[0])
			recent = recent[1:]
		}

		checkRestore(redactor, scope, current, report)
	}
	if exporter != nil {
		return nil
	}
	checkEntries(redactor, scope, entries, order, report)
	leaks.report(report)
	return nil
}

// checkRestore pretends the model wrote placeholders for every known secret in
// its answer, and checks that restoring gives the original answer back.
func checkRestore(redactor *redact.Redactor, scope string, answer *entry, report *report) {
	wrapped := append(append([]byte(`{"answer":`), answer.message...), '}')
	modelOutput, err := redactor.RedactRequest(scope, wrapped)
	if err != nil || modelOutput.Replaced == 0 {
		return
	}
	report.restoreChecked++
	restored, err := modelOutput.Mapping.RestoreJSON(modelOutput.Apply(wrapped))
	if err != nil {
		report.restoreFailed++
		return
	}
	var want, got any
	if json.Unmarshal(wrapped, &want) != nil || json.Unmarshal(restored.Body, &got) != nil || !reflect.DeepEqual(want, got) {
		report.restoreFailed++
	}
}

// checkEntries redacts each entry alone and counts what is replaced.
func checkEntries(redactor *redact.Redactor, scope string, entries map[string]*entry, order []string, report *report) {
	distinct := map[string]string{}
	for _, id := range order {
		item := entries[id]
		original := texts(item.message)
		result, err := redactor.RedactRequest(scope, item.message)
		if err != nil {
			continue
		}
		for rule, count := range result.Rules {
			report.findingRules[rule] += count
		}
		for _, value := range findingValues(result.Apply(item.message), item.message) {
			report.shapes[shape(value)]++
		}
		for _, text := range strings.Split(original, "\x00") {
			for _, finding := range sessionDetector.Detect(text) {
				distinct[finding.Value] = finding.Rule
			}
		}
	}
	for value, rule := range distinct {
		report.distinctValues++
		report.ruleShapes[rule+" | "+shape(value)]++
	}
}

// leakCheck finds values that independent reference patterns match in the
// history, and checks whether each real request still carries them after
// redaction. A value counts as missed if any request sent it.
type leakCheck struct {
	references map[string][]referenceValue // entry ID -> values in its non-opaque text
	checked    map[string]bool
	thinking   string
	sent       map[string]bool // reference|value -> leaked at least once
}

type referenceValue struct {
	reference, value string
	encoded          []byte
}

func newLeakCheck(entries map[string]*entry, order []string) *leakCheck {
	check := &leakCheck{references: map[string][]referenceValue{}, checked: map[string]bool{}, sent: map[string]bool{}}
	var thinking strings.Builder
	for _, id := range order {
		item := entries[id]
		original := texts(item.message)
		for _, reference := range references {
			for _, match := range reference.find(original) {
				encoded, _ := json.Marshal(match)
				check.references[id] = append(check.references[id], referenceValue{reference.name, match, encoded[1 : len(encoded)-1]})
			}
		}
		thinking.WriteString(thinkingText(item.message))
	}
	check.thinking = thinking.String()
	return check
}

// check looks at the entries this request sends for the first time.
func (c *leakCheck) check(context []*entry, redacted []byte) {
	for _, item := range context {
		if c.checked[item.id] {
			continue
		}
		c.checked[item.id] = true
		for _, value := range c.references[item.id] {
			key := value.reference + "\x00" + value.value
			c.sent[key] = c.sent[key] || bytes.Contains(redacted, value.encoded)
		}
	}
}

func (c *leakCheck) report(report *report) {
	for key, leaked := range c.sent {
		reference, value, _ := strings.Cut(key, "\x00")
		if !leaked {
			report.referenceCaught[reference]++
			continue
		}
		where := ""
		if strings.Contains(c.thinking, value) {
			where = " | also in thinking"
		}
		report.referenceMissed[reference+" | "+shape(value)+detail(reference, value)+where]++
	}
}

// thinkingText returns the thinking text of a message.
func thinkingText(message []byte) string {
	var decoded struct {
		Content []struct {
			Thinking string `json:"thinking"`
		} `json:"content"`
	}
	_ = json.Unmarshal(message, &decoded)
	var builder strings.Builder
	for _, block := range decoded.Content {
		builder.WriteString(block.Thinking)
		builder.WriteByte(0)
	}
	return builder.String()
}

// findingValues returns the original substrings that became placeholders.
func findingValues(redacted, original []byte) []string {
	before, after := strings.Split(texts(original), "\x00"), strings.Split(texts(redacted), "\x00")
	if len(before) != len(after) {
		return nil
	}
	var out []string
	for i := range before {
		if before[i] == after[i] {
			continue
		}
		out = append(out, diffValues(before[i], after[i])...)
	}
	return out
}

// diffValues aligns a text with its redacted form and returns each replaced value.
func diffValues(before, after string) []string {
	var out []string
	for {
		index := redact.PlaceholderPattern.FindStringIndex(after)
		if index == nil {
			return out
		}
		prefix := after[:index[0]]
		if !strings.HasPrefix(before, prefix) {
			return out
		}
		before, after = before[len(prefix):], after[index[1]:]
		next := redact.PlaceholderPattern.FindStringIndex(after)
		anchor := after
		if next != nil {
			anchor = after[:next[0]]
		}
		end := len(before) - len(anchor)
		if anchor != "" {
			end = strings.Index(before, anchor)
		}
		if end <= 0 {
			return out
		}
		out = append(out, before[:end])
		before = before[end:]
	}
}

// texts joins the non-key strings of a JSON document, separated by NUL.
func texts(raw []byte) string {
	var decoded any
	if json.Unmarshal(raw, &decoded) != nil {
		return ""
	}
	var parts []string
	var walk func(value any)
	walk = func(value any) {
		switch typed := value.(type) {
		case string:
			parts = append(parts, typed)
		case []any:
			for _, item := range typed {
				walk(item)
			}
		case map[string]any:
			keys := make([]string, 0, len(typed))
			for key := range typed {
				keys = append(keys, key)
			}
			sort.Strings(keys)
			for _, key := range keys {
				// Opaque fields are never redacted, so they are out of scope here.
				if key != "thinking" && key != "signature" && key != "data" {
					walk(typed[key])
				}
			}
		}
	}
	walk(decoded)
	return strings.Join(parts, "\x00")
}

type reference struct {
	name    string
	pattern *regexp.Regexp
	group   int
	exclude *regexp.Regexp
}

func (r reference) find(text string) []string {
	var out []string
	for _, match := range r.pattern.FindAllStringSubmatch(text, -1) {
		value := match[r.group]
		if len(value) < redact.DefaultMinLength || (r.exclude != nil && r.exclude.MatchString(value)) {
			continue
		}
		out = append(out, value)
	}
	return out
}

// references are independent of gitleaks. They come from the privacygateway
// credential rules and common assignment shapes. The assignment references
// also find names and dummy values, so their misses are not all real misses.
var references = []reference{
	{name: "prefix:sk-", pattern: regexp.MustCompile(`sk-[A-Za-z0-9_\-]{20,}`)},
	{name: "prefix:github", pattern: regexp.MustCompile(`(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})`)},
	{name: "prefix:aws", pattern: regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`)},
	{name: "prefix:google", pattern: regexp.MustCompile(`AIza[0-9A-Za-z_\-]{35}`)},
	{name: "prefix:slack", pattern: regexp.MustCompile(`xox[baprs]-[A-Za-z0-9\-]{10,}`)},
	{name: "jwt", pattern: regexp.MustCompile(`eyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}`)},
	{name: "pem-body", pattern: regexp.MustCompile(`PRIVATE KEY-----(?:\s|\\n)+([A-Za-z0-9+/=]{40,})`), group: 1},
	{name: "url-credentials", pattern: regexp.MustCompile(`[a-z][a-z0-9+.-]*://[^\s:/@"'<>]+:([^\s/@"'<>]{8,})@`), group: 1, exclude: placeholderish},
	{name: "assignment", pattern: regexp.MustCompile(`(?i)\b[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY)\b["']?\s*[:=]\s*["']?([^\s"',;)}\]]{8,})`), group: 1, exclude: placeholderish},
}

var placeholderish = regexp.MustCompile(`(?i)^(?:\$|\{\{|<|\[\[SECRET_|process\.env|os\.environ|xxx|your[-_]|example|changeme|placeholder|redacted|\*{3})|^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+[;(]?$|^[A-Za-z_]+\(|^(?:true|false|null|none|undefined|string|str|bool|required|optional)$`)

var (
	hexPattern    = regexp.MustCompile(`^[0-9a-fA-F]+$`)
	prefixPattern = regexp.MustCompile(`^[A-Za-z]{2,12}[_-]`)
	slugPattern   = regexp.MustCompile(`^[A-Za-z]+(?:[-_.][A-Za-z0-9]+){2,}$`)
	upperPattern  = regexp.MustCompile(`[A-Z]`)
	lowerPattern  = regexp.MustCompile(`[a-z]`)
	digitPattern  = regexp.MustCompile(`[0-9]`)
)

// shape describes a value without revealing it.
func shape(value string) string {
	length := len(value)
	bucket := ">=64"
	switch {
	case length < 16:
		bucket = "<16"
	case length < 24:
		bucket = "16-23"
	case length < 40:
		bucket = "24-39"
	case length < 64:
		bucket = "40-63"
	}
	kind := "other"
	switch {
	case strings.Contains(value, "PRIVATE KEY"):
		kind = "pem"
	case strings.HasPrefix(value, "eyJ"):
		kind = "jwt"
	case hexPattern.MatchString(value):
		kind = fmt.Sprintf("hex%d", length)
		if length != 32 && length != 40 && length != 64 {
			kind = "hex"
		}
	case slugPattern.MatchString(value):
		kind = "slug"
	case prefixPattern.MatchString(value):
		kind = "prefixed"
	case upperPattern.MatchString(value) && lowerPattern.MatchString(value) && digitPattern.MatchString(value):
		kind = "mixed-case-digits"
	case !digitPattern.MatchString(value):
		kind = "no-digits"
	}
	return kind + ", len " + bucket
}

func errorName(err error) string {
	for _, known := range []error{redact.ErrMalformedJSON, redact.ErrTooLarge, redact.ErrInternal} {
		if errors.Is(err, known) {
			return known.Error()
		}
	}
	return err.Error()
}

func lastAssistant(context []*entry) string {
	for i := len(context) - 1; i >= 0; i-- {
		if context[i].assistant {
			return context[i].id
		}
	}
	return ""
}

func isPrefix(prefix, ids []string) bool {
	if len(prefix) > len(ids) {
		return false
	}
	for i := range prefix {
		if prefix[i] != ids[i] {
			return false
		}
	}
	return true
}

func commonPrefix(a, b []byte) int {
	n := min(len(a), len(b))
	for i := range n {
		if a[i] != b[i] {
			return i
		}
	}
	return n
}

// buildContext follows pi: the path from the root to leaf, cut at the latest compaction.
func buildContext(leaf string, entries map[string]*entry) []*entry {
	var path []*entry
	for id := leaf; id != ""; {
		item := entries[id]
		if item == nil {
			break
		}
		path = append(path, item)
		id = item.parent
	}
	for i, j := 0, len(path)-1; i < j; i, j = i+1, j-1 {
		path[i], path[j] = path[j], path[i]
	}
	compaction := -1
	for i, item := range path {
		if item.compaction {
			compaction = i
		}
	}
	if compaction < 0 {
		return path
	}
	out := []*entry{path[compaction]}
	for i := 0; i < compaction; i++ {
		if path[i].id == path[compaction].firstKept {
			out = append(out, path[i:compaction]...)
			break
		}
	}
	return append(out, path[compaction+1:]...)
}

type rawEntry struct {
	Type             string          `json:"type"`
	ID               string          `json:"id"`
	ParentID         *string         `json:"parentId"`
	Message          json.RawMessage `json:"message"`
	Summary          string          `json:"summary"`
	FirstKeptEntryID string          `json:"firstKeptEntryId"`
	Content          json.RawMessage `json:"content"`
}

type piMessage struct {
	Role       string          `json:"role"`
	Model      string          `json:"model"`
	Content    json.RawMessage `json:"content"`
	ToolCallID string          `json:"toolCallId"`
	IsError    bool            `json:"isError"`
	Summary    string          `json:"summary"`
	Command    string          `json:"command"`
	Output     string          `json:"output"`
}

type piBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	Thinking  string          `json:"thinking"`
	Signature string          `json:"thinkingSignature"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
	Data      string          `json:"data"`
	MimeType  string          `json:"mimeType"`
}

func readSession(path string) (map[string]*entry, []string, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	reader := bufio.NewReaderSize(file, 1<<20)
	entries := map[string]*entry{}
	var order []string
	for {
		line, readErr := reader.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			var raw rawEntry
			if json.Unmarshal(line, &raw) == nil && raw.ID != "" {
				item := convert(raw)
				entries[item.id] = item
				order = append(order, item.id)
			}
		}
		if readErr != nil {
			break
		}
	}
	return entries, order, nil
}

func convert(raw rawEntry) *entry {
	item := &entry{id: raw.ID, compaction: raw.Type == "compaction", firstKept: raw.FirstKeptEntryID}
	if raw.ParentID != nil {
		item.parent = *raw.ParentID
	}
	role := "user"
	var blocks []map[string]any
	switch raw.Type {
	case "compaction", "branch_summary":
		blocks = []map[string]any{{"type": "text", "text": raw.Summary}}
	case "custom_message":
		blocks = contentBlocks(raw.Content)
	case "message":
		var message piMessage
		if json.Unmarshal(raw.Message, &message) == nil {
			switch message.Role {
			case "assistant":
				role, item.assistant, item.model = "assistant", true, message.Model
				blocks = contentBlocks(message.Content)
			case "toolResult":
				inner := make([]any, 0)
				for _, block := range contentBlocks(message.Content) {
					inner = append(inner, block)
				}
				blocks = []map[string]any{{"type": "tool_result", "tool_use_id": message.ToolCallID, "is_error": message.IsError, "content": inner}}
			case "bashExecution":
				blocks = []map[string]any{{"type": "text", "text": message.Command + "\n" + message.Output}}
			default:
				blocks = contentBlocks(message.Content)
				if len(blocks) == 0 && message.Summary != "" {
					blocks = []map[string]any{{"type": "text", "text": message.Summary}}
				}
			}
		}
	}
	if blocks == nil {
		blocks = []map[string]any{}
	}
	item.message, _ = json.Marshal(map[string]any{"role": role, "content": blocks})
	return item
}

func contentBlocks(raw json.RawMessage) []map[string]any {
	if len(raw) == 0 {
		return nil
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return []map[string]any{{"type": "text", "text": text}}
	}
	var blocks []piBlock
	if json.Unmarshal(raw, &blocks) != nil {
		return nil
	}
	out := make([]map[string]any, 0, len(blocks))
	for _, block := range blocks {
		switch block.Type {
		case "text":
			out = append(out, map[string]any{"type": "text", "text": block.Text})
		case "thinking":
			out = append(out, map[string]any{"type": "thinking", "thinking": block.Thinking, "signature": block.Signature})
		case "toolCall":
			var input any = map[string]any{}
			if len(block.Arguments) > 0 {
				_ = json.Unmarshal(block.Arguments, &input)
			}
			out = append(out, map[string]any{"type": "tool_use", "id": block.ID, "name": block.Name, "input": input})
		case "image":
			out = append(out, map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": block.MimeType, "data": block.Data}})
		}
	}
	return out
}

type report struct {
	mu                   sync.Mutex
	sessions             int
	requests             int
	requestBytes         int64
	errors               map[string]int
	requestsWithFindings int
	requestsChanged      int
	latencies            []time.Duration
	sizes                []int
	cacheComparable      int
	cacheBroken          int
	cacheableBytes       int64
	cacheLostBytes       int64
	restoreChecked       int
	restoreFailed        int
	opaqueRequests       int
	findingRules         map[string]int
	shapes               map[string]int
	referenceCaught      map[string]int
	referenceMissed      map[string]int
	breakKinds           map[string]int
	ruleShapes           map[string]int
	distinctValues       int
}

func newReport() *report {
	return &report{
		errors:          map[string]int{},
		findingRules:    map[string]int{},
		shapes:          map[string]int{},
		referenceCaught: map[string]int{},
		referenceMissed: map[string]int{},
		breakKinds:      map[string]int{},
		ruleShapes:      map[string]int{},
	}
}

func (r *report) merge(other *report) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sessions++
	r.requests += other.requests
	r.requestBytes += other.requestBytes
	r.requestsWithFindings += other.requestsWithFindings
	r.requestsChanged += other.requestsChanged
	r.latencies = append(r.latencies, other.latencies...)
	r.sizes = append(r.sizes, other.sizes...)
	r.cacheComparable += other.cacheComparable
	r.cacheBroken += other.cacheBroken
	r.cacheableBytes += other.cacheableBytes
	r.cacheLostBytes += other.cacheLostBytes
	r.restoreChecked += other.restoreChecked
	r.restoreFailed += other.restoreFailed
	r.opaqueRequests += other.opaqueRequests
	r.distinctValues += other.distinctValues
	for _, pair := range []struct{ to, from map[string]int }{
		{r.errors, other.errors}, {r.findingRules, other.findingRules}, {r.shapes, other.shapes},
		{r.referenceCaught, other.referenceCaught}, {r.referenceMissed, other.referenceMissed}, {r.breakKinds, other.breakKinds}, {r.ruleShapes, other.ruleShapes},
	} {
		for key, value := range pair.from {
			pair.to[key] += value
		}
	}
}

func (r *report) print(elapsed time.Duration) {
	fmt.Printf("# sessions=%d requests=%d requestBytes=%d elapsed=%s\n", r.sessions, r.requests, r.requestBytes, elapsed.Round(time.Second))
	printCounts("blocked requests by error", r.errors)
	fmt.Printf("\nrequests with findings=%d changed=%d\n", r.requestsWithFindings, r.requestsChanged)
	sort.Slice(r.latencies, func(i, j int) bool { return r.latencies[i] < r.latencies[j] })
	at := func(p float64) time.Duration {
		if len(r.latencies) == 0 {
			return 0
		}
		return r.latencies[int(float64(len(r.latencies)-1)*p)].Round(time.Microsecond)
	}
	sort.Ints(r.sizes)
	size := func(p float64) string {
		if len(r.sizes) == 0 {
			return "0"
		}
		return fmt.Sprintf("%.1fMiB", float64(r.sizes[int(float64(len(r.sizes)-1)*p)])/(1<<20))
	}
	fmt.Printf("request size (system prompt and tools not included): p50=%s p90=%s p99=%s p99.9=%s max=%s\n", size(0.5), size(0.9), size(0.99), size(0.999), size(1))
	fmt.Printf("redact time per request: p50=%s p90=%s p99=%s max=%s\n", at(0.5), at(0.9), at(0.99), at(1))
	fmt.Printf("\n## prompt cache (requests whose previous request is a byte prefix before redaction)\n")
	fmt.Printf("comparable=%d brokenByRedaction=%d cacheableBytes=%d lostBytes=%d (%.3f%%)\n",
		r.cacheComparable, r.cacheBroken, r.cacheableBytes, r.cacheLostBytes, 100*float64(r.cacheLostBytes)/float64(max(r.cacheableBytes, 1)))
	printCounts("cache breaks: what changed at the first differing byte", r.breakKinds)
	fmt.Printf("\n## restore round trip of assistant answers\nchecked=%d failed=%d\n", r.restoreChecked, r.restoreFailed)
	fmt.Printf("\n## requests with a secret of the request in thinking or other opaque fields=%d\n", r.opaqueRequests)
	printCounts("findings by rule (distinct per entry)", r.findingRules)
	printCounts("replaced values by shape (per entry)", r.shapes)
	fmt.Printf("\ndistinct detected values (per session)=%d\n", r.distinctValues)
	printCounts("distinct detected values: rule | shape (per session)", r.ruleShapes)
	printCounts("reference values caught (distinct per session)", r.referenceCaught)
	printCounts("reference values missed: reference | shape (distinct per session)", r.referenceMissed)
}

func printCounts(title string, counts map[string]int) {
	keys := make([]string, 0, len(counts))
	for key := range counts {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool { return counts[keys[i]] > counts[keys[j]] })
	fmt.Printf("\n## %s\n", title)
	for _, key := range keys {
		fmt.Printf("%9d  %s\n", counts[key], key)
	}
}

// breakKind says, without values, what differs at the first changed byte.
func breakKind(before, after []byte, at, lost int) string {
	window := func(body []byte) string {
		return string(body[max(at-PlaceholderWindow, 0):min(at+PlaceholderWindow, len(body))])
	}
	beforeHas := strings.Contains(window(before), "[[SECRET_")
	afterHas := strings.Contains(window(after), "[[SECRET_")
	kind := "raw -> raw"
	switch {
	case beforeHas && afterHas:
		kind = "placeholder -> placeholder"
	case afterHas:
		kind = "raw -> placeholder"
	case beforeHas:
		kind = "placeholder -> raw"
	}
	size := "lost <1KiB"
	switch {
	case lost >= 1<<20:
		size = "lost >=1MiB"
	case lost >= 64<<10:
		size = "lost 64KiB-1MiB"
	case lost >= 1<<10:
		size = "lost 1-64KiB"
	}
	return kind + ", " + size
}

// PlaceholderWindow is how far around a change breakKind looks for placeholders.
const PlaceholderWindow = 80

var skFamily = regexp.MustCompile(`^sk-(?:[a-z]{2,8}-(?:v[0-9]+-|api[0-9]+-)?)?`)

// detail adds a value family that is safe to print: a public key prefix or a
// flag, never part of the secret itself.
func detail(reference, value string) string {
	switch reference {
	case "prefix:sk-":
		return " | family " + skFamily.FindString(value)
	case "prefix:aws":
		return fmt.Sprintf(" | ends with EXAMPLE: %v", strings.HasSuffix(value, "EXAMPLE"))
	case "jwt":
		return fmt.Sprintf(" | parts %d, has = or /: %v", strings.Count(value, ".")+1, strings.ContainsAny(value, "=/"))
	}
	return ""
}
