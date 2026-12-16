#include "shm.h"

#include <atomic>
#include <cstring>

#if defined(_WIN32)
#include <windows.h>
#else
#include <errno.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__linux__)
#include <linux/futex.h>
#include <sys/syscall.h>
#include <time.h>
#elif defined(__APPLE__)
extern "C" int __ulock_wait(uint32_t operation, void *addr, uint64_t value, uint32_t timeout_us);
extern "C" int __ulock_wake(uint32_t operation, void *addr, uint64_t wake_value);
#define UL_COMPARE_AND_WAIT_SHARED 3
#define ULF_WAKE_ALL 0x00000100
#endif
#endif

namespace holo {

static uint32_t load(volatile uint32_t *p) { return __atomic_load_n((uint32_t *)p, __ATOMIC_ACQUIRE); }
static void store(volatile uint32_t *p, uint32_t v) { __atomic_store_n((uint32_t *)p, v, __ATOMIC_RELEASE); }

bool createShared(const std::string &name, uint32_t slots, Shared &out, std::string &error) {
  if (slots < 1 || slots > HP_MAX_SLOTS) {
    error = "slots out of range";
    return false;
  }
  uint64_t bytes = HP_BYTES(slots);
  out.name = name;
  out.bytes = bytes;
#if defined(_WIN32)
  std::string base = "Local\\" + name;
  HANDLE m = CreateFileMappingA(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, (DWORD)(bytes >> 32), (DWORD)bytes,
                                base.c_str());
  if (!m) {
    error = "CreateFileMapping failed (" + std::to_string(GetLastError()) + ")";
    return false;
  }
  void *p = MapViewOfFile(m, FILE_MAP_ALL_ACCESS, 0, 0, (SIZE_T)bytes);
  if (!p) {
    CloseHandle(m);
    error = "MapViewOfFile failed";
    return false;
  }
  out.mapping = m;
  out.base = p;
  out.goEvent = CreateEventA(nullptr, FALSE, FALSE, (base + "-go").c_str());
  out.doneEvent = CreateEventA(nullptr, FALSE, FALSE, (base + "-done").c_str());
  if (!out.goEvent || !out.doneEvent) {
    error = "CreateEvent failed";
    return false;
  }
#else
  std::string n = "/" + name;
  shm_unlink(n.c_str());
  int fd = shm_open(n.c_str(), O_CREAT | O_EXCL | O_RDWR, 0600);
  if (fd < 0) {
    error = std::string("shm_open failed: ") + strerror(errno);
    return false;
  }
  if (ftruncate(fd, (off_t)bytes) != 0) {
    error = std::string("ftruncate failed: ") + strerror(errno);
    close(fd);
    shm_unlink(n.c_str());
    return false;
  }
  void *p = mmap(nullptr, (size_t)bytes, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (p == MAP_FAILED) {
    error = std::string("mmap failed: ") + strerror(errno);
    close(fd);
    shm_unlink(n.c_str());
    return false;
  }
  out.fd = fd;
  out.base = p;
#endif
  memset(out.base, 0, (size_t)bytes);
  hp_header *h = out.header();
  h->magic = HP_MAGIC;
  h->major = HP_VERSION_MAJOR;
  h->minor = HP_VERSION_MINOR;
  h->slots = slots;
  h->slot_bytes = HP_SLOT_BYTES;
  h->header_bytes = HP_HEADER_BYTES;
#if defined(_WIN32)
  h->pid = (uint32_t)GetCurrentProcessId();
#else
  h->pid = (uint32_t)getpid();
#endif
  return true;
}

void destroyShared(Shared &s) {
#if defined(_WIN32)
  if (s.base) UnmapViewOfFile(s.base);
  if (s.mapping) CloseHandle(s.mapping);
  if (s.goEvent) CloseHandle(s.goEvent);
  if (s.doneEvent) CloseHandle(s.doneEvent);
  s.mapping = s.goEvent = s.doneEvent = nullptr;
#else
  if (s.base) munmap(s.base, (size_t)s.bytes);
  if (s.fd >= 0) close(s.fd);
  shm_unlink(("/" + s.name).c_str());
  s.fd = -1;
#endif
  s.base = nullptr;
}

bool waitGo(Shared &s, uint32_t seen, int timeoutMs) {
  volatile uint32_t *go = &s.header()->go;
  if (load(go) != seen) return true;
#if defined(_WIN32)
  DWORD start = GetTickCount();
  for (;;) {
    if (load(go) != seen) return true;
    DWORD spent = GetTickCount() - start;
    if (timeoutMs >= 0 && spent >= (DWORD)timeoutMs) return false;
    WaitForSingleObject((HANDLE)s.goEvent, timeoutMs < 0 ? INFINITE : (DWORD)timeoutMs - spent);
  }
#elif defined(__linux__)
  struct timespec ts;
  ts.tv_sec = timeoutMs / 1000;
  ts.tv_nsec = (long)(timeoutMs % 1000) * 1000000L;
  while (load(go) == seen) {
    long r = syscall(SYS_futex, (uint32_t *)go, FUTEX_WAIT, seen, timeoutMs < 0 ? nullptr : &ts, nullptr, 0);
    if (r != 0 && errno == ETIMEDOUT) return load(go) != seen;
  }
  return true;
#elif defined(__APPLE__)
  while (load(go) == seen) {
    int r = __ulock_wait(UL_COMPARE_AND_WAIT_SHARED, (void *)go, seen, timeoutMs < 0 ? 0 : (uint32_t)timeoutMs * 1000);
    if (r < 0 && errno == ETIMEDOUT) return load(go) != seen;
  }
  return true;
#endif
}

void signalDone(Shared &s, uint32_t go) {
  volatile uint32_t *done = &s.header()->done;
  store(done, go);
#if defined(_WIN32)
  SetEvent((HANDLE)s.doneEvent);
#elif defined(__linux__)
  syscall(SYS_futex, (uint32_t *)done, FUTEX_WAKE, 0x7fffffff, nullptr, nullptr, 0);
#elif defined(__APPLE__)
  __ulock_wake(UL_COMPARE_AND_WAIT_SHARED | ULF_WAKE_ALL, (void *)done, 0);
#endif
}

}  // namespace holo
