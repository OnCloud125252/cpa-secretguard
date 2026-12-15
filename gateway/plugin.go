package gateway

import (
	"encoding/json"
	"fmt"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/redact"
)

// Version is the plugin version. The library file name must match it:
// secretguard-v<Version>.so.
const Version = "0.3.0"

// Repository is shown in the CLIProxyAPI plugin list.
const Repository = "https://github.com/OnCloud125252/cpa-secretguard"

// Name is the plugin ID and the configuration key under plugins.configs.
const Name = "secretguard"

// Plugin answers the CLIProxyAPI plugin RPC calls.
type Plugin struct {
	gateway *Gateway
}

// NewPlugin returns a plugin that blocks requests until it is configured.
func NewPlugin() *Plugin {
	return &Plugin{gateway: New()}
}

// Gateway returns the gateway behind the plugin.
func (p *Plugin) Gateway() *Gateway {
	return p.gateway
}

type envelope struct {
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *envelopeError  `json:"error,omitempty"`
}

type envelopeError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type lifecycleRequest struct {
	ConfigYAML    []byte `json:"config_yaml"`
	SchemaVersion uint32 `json:"schema_version"`
}

type registration struct {
	SchemaVersion uint32             `json:"schema_version"`
	Metadata      pluginapi.Metadata `json:"metadata"`
	Capabilities  capabilities       `json:"capabilities"`
}

type capabilities struct {
	RequestInterceptor bool `json:"request_interceptor"`
	// The after-auth call gets no body. Every CLIProxyAPI v8.1.18 to v8.1.27 path calls the
	// before-auth hook first on the same body, so the body is already redacted,
	// and sending it again would cost several copies of it. This holds while no
	// other plugin rewrites requests after credential selection.
	RequestInterceptorOmitBodyAfter bool `json:"request_interceptor_omit_body_after"`
	RequestLifecyclePlugin          bool `json:"request_lifecycle_plugin"`
	ResponseInterceptor             bool `json:"response_interceptor"`
	StreamChunkInterceptor          bool `json:"response_stream_interceptor"`
	// The restore hooks need the response only. Without these, CLIProxyAPI copies
	// the whole request twice for each accepted response and sends both copies as
	// JSON and base64, which is most of the plugin's memory cost. Both need
	// schema 13 (CLIProxyAPI v8.1.27). An older host rejects this registration and
	// then runs without the plugin.
	ResponseInterceptorOmitRequestBodies     bool `json:"response_interceptor_omit_request_bodies"`
	StreamChunkOmitRequestBodiesOnHeaderInit bool `json:"stream_chunk_omit_request_bodies_on_header_init"`
}

// Handle answers one RPC call. It returns the envelope and whether the call
// succeeded. Request hooks always succeed: CLIProxyAPI sends a request unchanged
// when a hook fails, so failures must come back as a blocked request instead.
func (p *Plugin) Handle(method string, body []byte) (raw []byte, ok bool) {
	defer func() {
		if recovered := recover(); recovered != nil {
			raw, ok = p.recovered(method, body, recovered)
		}
	}()
	switch method {
	case pluginabi.MethodPluginRegister, pluginabi.MethodPluginReconfigure:
		var request lifecycleRequest
		if err := json.Unmarshal(body, &request); err != nil {
			// Register anyway: the gateway blocks requests until configured.
			return success(p.registration())
		}
		_ = p.gateway.Configure(request.ConfigYAML)
		return success(p.registration())
	case pluginabi.MethodRequestInterceptBefore, pluginabi.MethodRequestInterceptAfter:
		var request pluginapi.RequestInterceptRequest
		if err := json.Unmarshal(body, &request); err != nil {
			return success(Block("", fmt.Errorf("%w: cannot decode the request hook call: %v", redact.ErrInternal, err)))
		}
		return success(p.gateway.InterceptRequest(request))
	case pluginabi.MethodResponseInterceptAfter:
		var request pluginapi.ResponseInterceptRequest
		if err := json.Unmarshal(body, &request); err != nil {
			return success(pluginapi.ResponseInterceptResponse{})
		}
		return success(p.gateway.InterceptResponse(request))
	case pluginabi.MethodResponseInterceptStreamChunk:
		var request pluginapi.StreamChunkInterceptRequest
		if err := json.Unmarshal(body, &request); err != nil {
			return success(pluginapi.StreamChunkInterceptResponse{})
		}
		return success(p.gateway.InterceptStreamChunk(request))
	case pluginabi.MethodRequestComplete:
		var completion pluginapi.RequestCompletion
		if err := json.Unmarshal(body, &completion); err == nil {
			p.gateway.Complete(completion)
		}
		return success(struct{}{})
	case pluginabi.MethodPluginQuiesce, pluginabi.MethodPluginShutdown:
		return success(struct{}{})
	default:
		return failure("unknown_method", "unknown method: "+method), false
	}
}

// recovered answers a call whose handler panicked. A panic that reached the host
// would mark the plugin as broken, and the host would then skip it for every
// later request.
func (p *Plugin) recovered(method string, body []byte, value any) ([]byte, bool) {
	switch method {
	case pluginabi.MethodRequestInterceptBefore, pluginabi.MethodRequestInterceptAfter:
		var request struct{ SourceFormat string }
		_ = json.Unmarshal(body, &request)
		return success(Block(request.SourceFormat, fmt.Errorf("%w: %v", redact.ErrInternal, value)))
	case pluginabi.MethodPluginRegister, pluginabi.MethodPluginReconfigure:
		return success(p.registration())
	default:
		return success(struct{}{})
	}
}

// Shutdown forgets all requests.
func (p *Plugin) Shutdown() {
	p.gateway.Reset()
}

func (p *Plugin) registration() registration {
	return registration{
		SchemaVersion: pluginabi.SchemaVersion,
		Metadata: pluginapi.Metadata{
			Name:    Name,
			Version: Version,
			Author:  "OnCloud",
			// CLIProxyAPI rejects a registration without a repository.
			GitHubRepository: Repository,
			ConfigFields: []pluginapi.ConfigField{
				{Name: "key_file", Type: pluginapi.ConfigFieldTypeString, Description: "File with the placeholder key: 64 or more hex characters. When it is not set, the plugin makes its own key in <plugins dir>/data/secretguard/key. Requests are blocked while the key cannot be read."},
				{Name: "max_body_bytes", Type: pluginapi.ConfigFieldTypeInteger, Description: "Largest request body to scan. Larger requests are blocked. Default 1 GiB."},
				{Name: "min_length", Type: pluginapi.ConfigFieldTypeInteger, Description: "Shortest secret to replace. Default 8."},
				{Name: "allow", Type: pluginapi.ConfigFieldTypeArray, Description: "Regular expressions for values that are never replaced."},
				{Name: "disabled_rules", Type: pluginapi.ConfigFieldTypeArray, Description: "Rule IDs to turn off."},
				{Name: "extra_rules", Type: pluginapi.ConfigFieldTypeArray, Description: "Extra rules: id, regex, secret_group, keywords, entropy."},
				{Name: "scan_cache_entries", Type: pluginapi.ConfigFieldTypeInteger, Description: "String values whose scan result is cached. Default 200000."},
				{Name: "memory_limit_mib", Type: pluginapi.ConfigFieldTypeInteger, Description: "Soft limit for the plugin's Go heap in MiB. Default 256."},
				{Name: "request_ttl_seconds", Type: pluginapi.ConfigFieldTypeInteger, Description: "Forget a request with no completion after this idle time. Default 3600."},
			},
		},
		Capabilities: capabilities{
			RequestInterceptor:                       true,
			RequestInterceptorOmitBodyAfter:          true,
			RequestLifecyclePlugin:                   true,
			ResponseInterceptor:                      true,
			StreamChunkInterceptor:                   true,
			ResponseInterceptorOmitRequestBodies:     true,
			StreamChunkOmitRequestBodiesOnHeaderInit: true,
		},
	}
}

func success(value any) ([]byte, bool) {
	result, err := json.Marshal(value)
	if err != nil {
		return failure("encode_error", err.Error()), false
	}
	raw, err := json.Marshal(envelope{OK: true, Result: result})
	if err != nil {
		return failure("encode_error", err.Error()), false
	}
	return raw, true
}

func failure(code, message string) []byte {
	raw, err := json.Marshal(envelope{Error: &envelopeError{Code: code, Message: message}})
	if err != nil {
		return []byte(`{"ok":false,"error":{"code":"plugin_error","message":"encode error"}}`)
	}
	return raw
}
