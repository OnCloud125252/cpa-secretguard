package main

/*
#include "plugin_abi.h"
*/
import "C"

// On darwin/amd64 the exported entry point is cliproxy_plugin_init in
// bridge_darwin_amd64.c. It must switch the goroutine register before the cgo
// callback enters this Go runtime, which Go code cannot do.
//
//export cliproxyPluginInit
func cliproxyPluginInit(_ *C.cliproxy_host_api, api *C.cliproxy_plugin_api) C.int {
	return initializePlugin(api)
}
