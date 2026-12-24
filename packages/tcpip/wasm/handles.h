#ifndef HANDLES_H
#define HANDLES_H

#include <stdint.h>

// What the host calls a connection, a listener or a socket by. Handles count
// up and are not given out again while their owner lives; 0 is none. One that
// outlives its owner leads nowhere, whatever lwIP put in the owner's place.
typedef uint32_t handle_t;

// lwIP keeps one pointer-sized argument per PCB for its owner's use.
static inline void *handle_arg(handle_t handle) {
  return (void *)(uintptr_t)handle;
}

static inline handle_t handle_of(const void *arg) {
  return (handle_t)(uintptr_t)arg;
}

#endif  // HANDLES_H
