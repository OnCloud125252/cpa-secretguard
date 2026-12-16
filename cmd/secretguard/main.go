// Command secretguard builds the CLIProxyAPI plugin as a C shared library:
//
//	CGO_ENABLED=1 go build -buildmode=c-shared -o secretguard-v<version>.so ./cmd/secretguard
package main

/*
#include "plugin_abi.h"

extern int cliproxyPluginCall(char*, uint8_t*, size_t, cliproxy_buffer*);
extern void cliproxyPluginFree(void*, size_t);
extern void cliproxyPluginShutdown(void);
*/
import "C"

import (
	"unsafe"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/pluginabi"

	"secretguard/gateway"
)

var plugin = gateway.NewPlugin()

func main() {}

// initializePlugin fills in the plugin API. The exported entry point that
// calls it depends on the platform: see init_default.go and
// init_darwin_amd64.go.
func initializePlugin(api *C.cliproxy_plugin_api) C.int {
	if api == nil {
		return 1
	}
	api.abi_version = C.uint32_t(pluginabi.ABIVersion)
	api.call = C.cliproxy_plugin_call_fn(C.cliproxyPluginCall)
	api.free_buffer = C.cliproxy_plugin_free_fn(C.cliproxyPluginFree)
	api.shutdown = C.cliproxy_plugin_shutdown_fn(C.cliproxyPluginShutdown)
	return 0
}

//export cliproxyPluginCall
func cliproxyPluginCall(method *C.char, request *C.uint8_t, requestLen C.size_t, response *C.cliproxy_buffer) C.int {
	if response != nil {
		response.ptr = nil
		response.len = 0
	}
	// The host owns this memory for the length of the call. Handle only decodes
	// it and keeps nothing, so no copy is needed.
	var body []byte
	if request != nil && requestLen > 0 {
		body = unsafe.Slice((*byte)(unsafe.Pointer(request)), int(requestLen))
	}
	name := ""
	if method != nil {
		name = C.GoString(method)
	}
	raw, ok := plugin.Handle(name, body)
	writeResponse(response, raw)
	if !ok {
		return 1
	}
	return 0
}

//export cliproxyPluginFree
func cliproxyPluginFree(ptr unsafe.Pointer, _ C.size_t) {
	if ptr != nil {
		C.free(ptr)
	}
}

//export cliproxyPluginShutdown
func cliproxyPluginShutdown() {
	plugin.Shutdown()
}

func writeResponse(response *C.cliproxy_buffer, raw []byte) {
	if response == nil || len(raw) == 0 {
		return
	}
	ptr := C.CBytes(raw)
	if ptr == nil {
		return
	}
	response.ptr = ptr
	response.len = C.size_t(len(raw))
}
