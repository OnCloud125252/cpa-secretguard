// On darwin/amd64, every Go runtime keeps the current goroutine at %gs:0x30,
// a fixed thread-local slot (golang/go#23617). The host CLIProxyAPI is a Go
// program, so when it calls into the plugin, the slot holds a goroutine of the
// host runtime. The cgo callback of the plugin would take it as its own and
// corrupt both runtimes.
//
// Each entry point therefore puts the plugin runtime's goroutine of this thread
// in the slot, calls the Go function, and puts the host's goroutine back. On
// the first call on a thread, the plugin has no goroutine there yet: the empty
// slot makes the cgo callback bind an extra M of the plugin runtime to the
// thread, which the next call finds again. The plugin never calls the host, so
// no switch in the other direction is necessary.
//
// The same technique is in github.com/zduu/cpa-usage-plugin, which found it.

#include "_cgo_export.h"

static _Thread_local void* plugin_g;

static void* current_g(void) {
	void* g;
	__asm__ volatile("movq %%gs:0x30, %0" : "=r"(g) : : "memory");
	return g;
}

static void set_g(void* g) {
	__asm__ volatile("movq %0, %%gs:0x30" : : "r"(g) : "memory");
}

static void* enter_plugin(void) {
	void* host_g = current_g();
	set_g(plugin_g);
	return host_g;
}

static void leave_plugin(void* host_g) {
	plugin_g = current_g();
	set_g(host_g);
}

static int bridge_call(char* method, uint8_t* request, size_t length, cliproxy_buffer* response) {
	void* host_g = enter_plugin();
	int status = cliproxyPluginCall(method, request, length, response);
	leave_plugin(host_g);
	return status;
}

static void bridge_free(void* ptr, size_t length) {
	void* host_g = enter_plugin();
	cliproxyPluginFree(ptr, length);
	leave_plugin(host_g);
}

static void bridge_shutdown(void) {
	void* host_g = enter_plugin();
	cliproxyPluginShutdown();
	leave_plugin(host_g);
}

__attribute__((visibility("default")))
int cliproxy_plugin_init(cliproxy_host_api* host, cliproxy_plugin_api* api) {
	void* host_g = enter_plugin();
	int status = cliproxyPluginInit(host, api);
	leave_plugin(host_g);
	if (status == 0 && api != NULL) {
		api->call = bridge_call;
		api->free_buffer = bridge_free;
		api->shutdown = bridge_shutdown;
	}
	return status;
}
