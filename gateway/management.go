package gateway

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/detect"
	stats "secretguard/metrics"
	"secretguard/recent"
)

// The page and its assets. The demo, the tests and package.json stay out of
// the plugin.
//
//go:embed web/index.html web/app.css web/js/*.js web/vendor/uplot/uPlot.iife.min.js web/vendor/uplot/LICENSE
var webFiles embed.FS

const (
	managementPrefix = "/v0/management/" + Name
	resourcePrefix   = "/v0/resource/plugins/" + Name
	// dashboardPath is the page. Its assets are next to it, so the page links
	// them with relative URLs.
	dashboardPath = resourcePrefix + "/dashboard"

	statusPath   = managementPrefix + "/status"
	validatePath = managementPrefix + "/validate"
	testPath     = managementPrefix + "/test"
	recentPath   = managementPrefix + "/recent"
	forgetPath   = managementPrefix + "/recent/forget"
	dismissPath  = managementPrefix + "/recent/dismiss"
	// webhookTestPath sends a test message to a webhook of the form.
	webhookTestPath = managementPrefix + "/webhooks/test"
	// bundledPath answers the TOML of a bundled ruleset, ?name=<name>, so the
	// settings page can show it and start an edited copy.
	bundledPath = managementPrefix + "/rulesets/bundled"
)

// CLIProxyAPI serves resources without authentication. The page has no data:
// it asks for the management key and reads everything through the management
// routes, which CLIProxyAPI authenticates. The policy allows nothing but files
// of this origin. It has no frame-ancestors: the management center can run on
// another origin and show this page in an iframe.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
	"connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'"

type asset struct {
	body        []byte
	contentType string
	etag        string
}

// assets maps each resource path to its file.
var assets = loadAssets()

func loadAssets() map[string]asset {
	types := map[string]string{
		".html": "text/html; charset=utf-8",
		".css":  "text/css; charset=utf-8",
		".js":   "text/javascript; charset=utf-8",
		"":      "text/plain; charset=utf-8",
	}
	loaded := map[string]asset{}
	err := fs.WalkDir(webFiles, "web", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		body, err := webFiles.ReadFile(name)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(body)
		route := resourcePrefix + strings.TrimPrefix(name, "web")
		if name == "web/index.html" {
			route = dashboardPath
		}
		loaded[route] = asset{body: body, contentType: types[path.Ext(name)], etag: `"` + hex.EncodeToString(sum[:8]) + `"`}
		return nil
	})
	if err != nil {
		panic("secretguard: embedded page: " + err.Error())
	}
	return loaded
}

type managementRoute struct {
	Method string
	Path   string
}

type resourceRoute struct {
	Path        string
	Menu        string `json:",omitempty"`
	Description string `json:",omitempty"`
}

type managementRegistration struct {
	Routes    []managementRoute `json:"routes"`
	Resources []resourceRoute   `json:"resources"`
}

func managementRoutes() managementRegistration {
	registration := managementRegistration{
		Routes: []managementRoute{
			{Method: http.MethodGet, Path: statusPath},
			{Method: http.MethodPost, Path: validatePath},
			{Method: http.MethodPost, Path: testPath},
			{Method: http.MethodGet, Path: recentPath},
			{Method: http.MethodPost, Path: forgetPath},
			{Method: http.MethodPost, Path: dismissPath},
			{Method: http.MethodGet, Path: bundledPath},
			{Method: http.MethodPost, Path: webhookTestPath},
		},
	}
	for route := range assets {
		resource := resourceRoute{Path: route}
		if route == dashboardPath {
			resource.Menu = "secretguard"
			resource.Description = "Status, trends and settings of secretguard."
		}
		registration.Resources = append(registration.Resources, resource)
	}
	return registration
}

// handleManagement answers a management route or a resource.
func (g *Gateway) handleManagement(request pluginapi.ManagementRequest) pluginapi.ManagementResponse {
	switch request.Method + " " + request.Path {
	case http.MethodGet + " " + statusPath:
		seconds, ok := historyRange(request.Query.Get("range"))
		if !ok {
			return jsonResponse(http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("range must be whole seconds from 0 to %d", maxHistorySeconds)})
		}
		return jsonResponse(http.StatusOK, g.Status(seconds))
	case http.MethodPost + " " + validatePath:
		return jsonResponse(http.StatusOK, Validate(request.Body))
	case http.MethodPost + " " + testPath:
		return jsonResponse(http.StatusOK, Test(request.Body))
	case http.MethodGet + " " + recentPath:
		window, ok := recentWindow(request.Query.Get("from"), request.Query.Get("to"))
		if !ok {
			return jsonResponse(http.StatusBadRequest, map[string]string{"error": "from and to must be Unix seconds, both or neither, with from before to"})
		}
		return jsonResponse(http.StatusOK, g.Recent(window))
	case http.MethodPost + " " + forgetPath:
		list, ok := g.Forget(request.Body)
		if !ok {
			return jsonResponse(http.StatusBadRequest, map[string]string{"error": `send {"id": "<id>"} or {"all": true}`})
		}
		return jsonResponse(http.StatusOK, list)
	case http.MethodGet + " " + bundledPath:
		text, ok := detect.Bundled(request.Query.Get("name"))
		if !ok {
			return jsonResponse(http.StatusNotFound, map[string]string{"error": "no bundled ruleset has this name"})
		}
		return pluginapi.ManagementResponse{
			StatusCode: http.StatusOK,
			Headers:    http.Header{"Content-Type": {"text/plain; charset=utf-8"}, "Cache-Control": {"no-store"}},
			Body:       []byte(text),
		}
	case http.MethodPost + " " + webhookTestPath:
		return jsonResponse(http.StatusOK, g.TestWebhook(request.Body))
	case http.MethodPost + " " + dismissPath:
		list, ok := g.Dismiss(request.Body)
		if !ok {
			return jsonResponse(http.StatusBadRequest, map[string]string{"error": `send {"id": "<id>"} of a value that was not replaced`})
		}
		return jsonResponse(http.StatusOK, list)
	}
	if file, ok := assets[request.Path]; ok && request.Method == http.MethodGet {
		return assetResponse(file, request.Headers)
	}
	return jsonResponse(http.StatusNotFound, map[string]string{"error": "not_found"})
}

// maxHistorySeconds is the longest range of the status: the hour history.
const maxHistorySeconds = stats.HistoryHours * 3600

// historyRange reads the range query of the status: the seconds of history
// that the page shows. The page refreshes the status every few seconds, so it
// asks only for the time it shows. Without range, the status holds the whole
// history.
func historyRange(text string) (int, bool) {
	if text == "" {
		return maxHistorySeconds, true
	}
	seconds, err := strconv.Atoi(text)
	if err != nil || seconds < 0 || seconds > maxHistorySeconds {
		return 0, false
	}
	return seconds, true
}

// recentWindow reads the from and to query of the recent secrets: a time
// pinned on the charts, in Unix seconds. Without both, the list marks no item.
func recentWindow(from, to string) (*recent.Window, bool) {
	if from == "" && to == "" {
		return nil, true
	}
	first, fromErr := strconv.ParseInt(from, 10, 64)
	end, toErr := strconv.ParseInt(to, 10, 64)
	if fromErr != nil || toErr != nil || first < 0 || end <= first {
		return nil, false
	}
	return &recent.Window{From: first, To: end}, true
}

func jsonResponse(status int, value any) pluginapi.ManagementResponse {
	body, err := json.Marshal(value)
	if err != nil {
		status, body = http.StatusInternalServerError, []byte(`{"error":"encode_failed"}`)
	}
	return pluginapi.ManagementResponse{
		StatusCode: status,
		Headers: http.Header{
			"Content-Type":  {"application/json"},
			"Cache-Control": {"no-store"},
		},
		Body: body,
	}
}

func assetResponse(file asset, requestHeaders http.Header) pluginapi.ManagementResponse {
	headers := http.Header{
		"Content-Type":            {file.contentType},
		"Content-Security-Policy": {contentSecurityPolicy},
		"X-Content-Type-Options":  {"nosniff"},
		"Referrer-Policy":         {"no-referrer"},
		// The files change with the plugin version: check each time, and use
		// the ETag to skip unchanged files.
		"Cache-Control": {"no-cache"},
		"Etag":          {file.etag},
	}
	if requestHeaders.Get("If-None-Match") == file.etag {
		return pluginapi.ManagementResponse{StatusCode: http.StatusNotModified, Headers: headers}
	}
	return pluginapi.ManagementResponse{StatusCode: http.StatusOK, Headers: headers, Body: file.body}
}
