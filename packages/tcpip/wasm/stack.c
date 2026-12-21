#include "lwip/init.h"
#include "lwip/netif.h"
#include "lwip/timeouts.h"
#include "macros.h"

EXPORT("process_queued_packets")
void process_queued_packets() {
  // Loop through each netif and process queued
  // inbound packets (eg. loopback packets)
  struct netif *netif;
  NETIF_FOREACH(netif) {
    netif_poll(netif);
  }
}

EXPORT("process_timeouts")
void process_timeouts() {
  // Check for expired timeouts
  sys_check_timeouts();
}

// How long the host may wait before calling process_queued_packets() and
// process_timeouts() again, in ms: 0 while an interface has looped-back
// packets queued, the time to lwIP's next timeout otherwise, or -1 when no
// timeout is pending. The host calls it after every call into the stack,
// which may have queued packets or armed a timeout.
EXPORT("next_timeout_ms")
int next_timeout_ms() {
#if LWIP_NETIF_LOOPBACK
  struct netif *netif;
  NETIF_FOREACH(netif) {
    if (netif->loop_first != NULL) {
      return 0;
    }
  }
#endif
  u32_t sleep = sys_timeouts_sleeptime();
  if (sleep == SYS_TIMEOUTS_SLEEPTIME_INFINITE) {
    return -1;
  }
  return sleep > 0x7fffffff ? 0x7fffffff : (int)sleep;
}

// Initialize the lwIP stack
//
// We compile as a WASI reactor module (ie. a lib) which has no main() function
// Instead we set up a constructor function which is called when the module is loaded
//
// Under the hood, reactor modules call _initialize() as the entry point which
// wasi-libc implements, and in turn calls __wasm_call_ctors() to run constructors
// See https://github.com/WebAssembly/wasi-libc/blob/main/libc-bottom-half/crt/crt1-reactor.c
__attribute__((constructor)) void initialize() {
  lwip_init();
}