// holo-plugins: the shared memory a helper makes and the Engine maps, and the two wake-ups
// (plugin_ipc.h says how they're used).
#pragma once

#include <cstdint>
#include <string>

#include "../native/plugin_ipc.h"

namespace holo {

struct Shared {
  std::string name;
  void *base = nullptr;
  uint64_t bytes = 0;
#if defined(_WIN32)
  void *mapping = nullptr, *goEvent = nullptr, *doneEvent = nullptr;
#else
  int fd = -1;
#endif
  hp_header *header() const { return (hp_header *)base; }
};

bool createShared(const std::string &name, uint32_t slots, Shared &out, std::string &error);
void destroyShared(Shared &s);

/** The audio thread: wait until `go` is no longer `seen` (or the time runs out: false). */
bool waitGo(Shared &s, uint32_t seen, int timeoutMs);
/** The audio thread: the jobs have run. */
void signalDone(Shared &s, uint32_t go);

}  // namespace holo
