package redact

import (
	"encoding/json"
	"errors"
	"net/http"
)

// Errors that block a request. The gateway never sends a request it could not
// check, so each one ends the request with an error the client can read.
var (
	ErrMalformedJSON = errors.New("request body is not valid JSON")
	ErrTooLarge      = errors.New("request body is too large")
	ErrCapacity      = errors.New("too many secrets to store")
	ErrInternal      = errors.New("internal error")
)

// Failure is an error response for the client.
type Failure struct {
	Status int
	Body   []byte
}

// failureCode is the stable machine-readable code for each error.
func failureCode(err error) (int, string) {
	switch {
	case errors.Is(err, ErrMalformedJSON):
		return http.StatusBadRequest, "secretguard_malformed_json"
	case errors.Is(err, ErrTooLarge):
		return http.StatusRequestEntityTooLarge, "secretguard_body_too_large"
	case errors.Is(err, ErrCapacity):
		return http.StatusServiceUnavailable, "secretguard_capacity"
	default:
		return http.StatusInternalServerError, "secretguard_internal"
	}
}

// NewFailure builds the error response in the shape the client's API uses, so
// that clients show the message instead of a generic parse error. format is the
// CLIProxyAPI source format, such as "claude", "openai" or "gemini".
func NewFailure(format string, err error) Failure {
	status, code := failureCode(err)
	message := "secretguard blocked this request: " + err.Error()
	var body any
	switch format {
	case "claude":
		kind := "invalid_request_error"
		switch status {
		case http.StatusRequestEntityTooLarge:
			kind = "request_too_large"
		case http.StatusServiceUnavailable:
			kind = "overloaded_error"
		case http.StatusInternalServerError:
			kind = "api_error"
		}
		body = map[string]any{"type": "error", "error": map[string]any{"type": kind, "message": message}}
	case "gemini", "gemini-cli", "antigravity":
		body = map[string]any{"error": map[string]any{"code": status, "message": message, "status": googleStatus(status)}}
	default:
		kind := "invalid_request_error"
		if status >= 500 {
			kind = "server_error"
		}
		body = map[string]any{"error": map[string]any{"message": message, "type": kind, "code": code, "param": nil}}
	}
	encoded, _ := json.Marshal(body)
	return Failure{Status: status, Body: encoded}
}

func googleStatus(status int) string {
	switch status {
	case http.StatusBadRequest, http.StatusRequestEntityTooLarge:
		return "INVALID_ARGUMENT"
	case http.StatusServiceUnavailable:
		return "UNAVAILABLE"
	default:
		return "INTERNAL"
	}
}
