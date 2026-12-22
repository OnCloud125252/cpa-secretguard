package gateway

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginapi"

	"secretguard/redact"
)

// Version is the plugin version. The library file name must match it:
// secretguard-v<Version>.so.
const Version = "1.1.1"

// Repository is shown in the CLIProxyAPI plugin list.
const Repository = "https://github.com/OnCloud125252/cpa-secretguard"

// Name is the plugin ID and the configuration key under plugins.configs.
const Name = "secretguard"

// DisplayName is the product name shown by management clients.
const DisplayName = "SecretGuard"

// Logo is the small icon because the management center shows the logo at 16
// to 52 px. The plugin store entry uses the same URL.
const Logo = "https://raw.githubusercontent.com/OnCloud125252/cpa-secretguard/main/docs/images/icon/icon-small.svg"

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
	// The status and settings page, and the routes it reads.
	ManagementAPI bool `json:"management_api"`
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
		p.gateway.Start()
		return success(p.registration())
	case pluginabi.MethodRequestInterceptBefore, pluginabi.MethodRequestInterceptAfter:
		var request pluginapi.RequestInterceptRequest
		if err := json.Unmarshal(body, &request); err != nil {
			return success(p.gateway.Block("", fmt.Errorf("%w: cannot decode the request hook call: %v", redact.ErrInternal, err)))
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
	case pluginabi.MethodManagementRegister:
		return success(managementRoutes())
	case pluginabi.MethodManagementHandle:
		var request pluginapi.ManagementRequest
		if err := json.Unmarshal(body, &request); err != nil {
			return success(jsonResponse(http.StatusBadRequest, map[string]string{"error": "invalid_request"}))
		}
		return success(p.gateway.handleManagement(request))
	case pluginabi.MethodPluginShutdown:
		p.Shutdown()
		return success(struct{}{})
	case pluginabi.MethodPluginQuiesce:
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
		return success(p.gateway.Block(request.SourceFormat, fmt.Errorf("%w: %v", redact.ErrInternal, value)))
	case pluginabi.MethodPluginRegister, pluginabi.MethodPluginReconfigure:
		return success(p.registration())
	case pluginabi.MethodManagementHandle:
		return success(jsonResponse(http.StatusInternalServerError, map[string]string{"error": "internal_error"}))
	default:
		return success(struct{}{})
	}
}

// Shutdown records the stop and forgets all requests.
func (p *Plugin) Shutdown() {
	p.gateway.Stop()
	p.gateway.Reset()
}

func (p *Plugin) registration() registration {
	return registration{
		SchemaVersion: pluginabi.SchemaVersion,
		Metadata: pluginapi.Metadata{
			Name:    DisplayName,
			Version: Version,
			Author:  "OnCloud",
			// CLIProxyAPI rejects a registration without a repository.
			GitHubRepository: Repository,
			Logo:             Logo,
			// No ConfigFields: the plugin's own page edits its settings and checks
			// them first. The generic form of the management center cannot.
		},
		Capabilities: capabilities{
			RequestInterceptor:                       true,
			RequestInterceptorOmitBodyAfter:          true,
			RequestLifecyclePlugin:                   true,
			ResponseInterceptor:                      true,
			StreamChunkInterceptor:                   true,
			ResponseInterceptorOmitRequestBodies:     true,
			StreamChunkOmitRequestBodiesOnHeaderInit: true,
			ManagementAPI:                            true,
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
