#include "lib.h"

#include <cstring>

#include "common.h"

#if defined(_WIN32)
#include <windows.h>
#elif defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#else
#include <dlfcn.h>
#endif

namespace holo {

#if defined(_WIN32)
static std::wstring widen(const std::string &s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
  std::wstring w(n > 0 ? (size_t)n : 1, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, &w[0], n);
  if (!w.empty() && w.back() == L'\0') w.pop_back();
  return w;
}
#endif

Library::~Library() { close(); }

bool Library::open(const std::string &path, std::string &error) {
  close();
#if defined(_WIN32)
  // a plugin's own DLLs beside it are found first
  HMODULE h = LoadLibraryExW(widen(path).c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
  if (!h) h = LoadLibraryW(widen(path).c_str());
  if (!h) {
    error = "couldn't load " + path + " (error " + std::to_string(GetLastError()) + ")";
    return false;
  }
  handle_ = (void *)h;
  return true;
#elif defined(__APPLE__)
  if (isDir(path)) {
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(nullptr, (const UInt8 *)path.c_str(), (CFIndex)path.size(), true);
    if (!url) {
      error = "bad path " + path;
      return false;
    }
    CFBundleRef b = CFBundleCreate(nullptr, url);
    CFRelease(url);
    if (!b) {
      error = "not a bundle: " + path;
      return false;
    }
    CFErrorRef err = nullptr;
    if (!CFBundleLoadExecutableAndReturnError(b, &err)) {
      error = "couldn't load " + path;
      if (err) {
        CFStringRef d = CFErrorCopyDescription(err);
        char buf[512];
        if (d && CFStringGetCString(d, buf, sizeof buf, kCFStringEncodingUTF8)) error += std::string(": ") + buf;
        if (d) CFRelease(d);
        CFRelease(err);
      }
      CFRelease(b);
      return false;
    }
    bundle_ = (void *)b;
    return true;
  }
  handle_ = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
  if (!handle_) {
    const char *e = dlerror();
    error = e ? e : ("couldn't load " + path);
    return false;
  }
  return true;
#else
  handle_ = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
  if (!handle_) {
    const char *e = dlerror();
    error = e ? e : ("couldn't load " + path);
    return false;
  }
  return true;
#endif
}

void *Library::function(const char *name) {
#if defined(_WIN32)
  return handle_ ? (void *)GetProcAddress((HMODULE)handle_, name) : nullptr;
#elif defined(__APPLE__)
  if (bundle_) {
    CFStringRef s = CFStringCreateWithCString(nullptr, name, kCFStringEncodingUTF8);
    void *f = CFBundleGetFunctionPointerForName((CFBundleRef)bundle_, s);
    CFRelease(s);
    return f;
  }
  return handle_ ? dlsym(handle_, name) : nullptr;
#else
  return handle_ ? dlsym(handle_, name) : nullptr;
#endif
}

void *Library::data(const char *name) {
#if defined(__APPLE__)
  if (bundle_) {
    CFStringRef s = CFStringCreateWithCString(nullptr, name, kCFStringEncodingUTF8);
    void *f = CFBundleGetDataPointerForName((CFBundleRef)bundle_, s);
    CFRelease(s);
    return f;
  }
#endif
  return function(name);
}

void Library::close() {
  // plugins are never unloaded from a helper: many keep threads or statics that outlive their last
  // instance, and the helper itself goes away with the song
  handle_ = nullptr;
  bundle_ = nullptr;
}

std::string vst3Binary(const std::string &path) {
  if (!isDir(path)) return path;
  std::string name = baseName(path);
  size_t dot = name.rfind(".vst3");
  std::string stem = dot == std::string::npos ? name : name.substr(0, dot);
#if defined(_WIN32)
#if defined(_M_ARM64) || defined(__aarch64__)
  const char *arch = "arm64-win";
#else
  const char *arch = "x86_64-win";
#endif
  std::string bin = joinPath(joinPath(joinPath(path, "Contents"), arch), stem + ".vst3");
  return bin;
#elif defined(__APPLE__)
  return path;  // the bundle itself
#else
#if defined(__aarch64__)
  const char *arch = "aarch64-linux";
#else
  const char *arch = "x86_64-linux";
#endif
  return joinPath(joinPath(joinPath(path, "Contents"), arch), stem + ".so");
#endif
}

std::string machineArchs(const std::string &binary) {
  std::string bytes;
  FILE *f = nullptr;
#if defined(_WIN32)
  f = _wfopen(widen(binary).c_str(), L"rb");
#else
  f = fopen(binary.c_str(), "rb");
#endif
  if (!f) return "";
  bytes.resize(4096);
  size_t n = fread(&bytes[0], 1, bytes.size(), f);
  fclose(f);
  bytes.resize(n);
  if (n < 8) return "";
  auto u32 = [&](size_t at, bool big) -> uint32_t {
    if (at + 4 > bytes.size()) return 0;
    const auto *b = (const unsigned char *)bytes.data() + at;
    return big ? (uint32_t)b[0] << 24 | (uint32_t)b[1] << 16 | (uint32_t)b[2] << 8 | b[3]
               : (uint32_t)b[3] << 24 | (uint32_t)b[2] << 16 | (uint32_t)b[1] << 8 | b[0];
  };
  auto cpu = [](uint32_t t) -> std::string {
    if (t == 0x01000007) return "x86_64";
    if (t == 0x0100000c) return "arm64";
    if (t == 7) return "i386";
    return "";
  };
  uint32_t magic = u32(0, true);
  if (magic == 0xCAFEBABE || magic == 0xCAFEBABF) {  // a universal binary
    uint32_t count = u32(4, true);
    std::string out;
    for (uint32_t i = 0; i < count && i < 8; i++) {
      std::string a = cpu(u32(8 + i * (magic == 0xCAFEBABF ? 32 : 20), true));
      if (!a.empty()) out += (out.empty() ? "" : ",") + a;
    }
    return out;
  }
  if (magic == 0xCFFAEDFE || magic == 0xCEFAEDFE) return cpu(u32(4, false));  // thin Mach-O
  if (bytes[0] == 'M' && bytes[1] == 'Z') {
    uint32_t pe = u32(0x3C, false);
    if (pe + 6 > bytes.size()) return "";
    uint16_t machine = (uint16_t)((unsigned char)bytes[pe + 4] | (unsigned char)bytes[pe + 5] << 8);
    if (machine == 0x8664) return "x86_64";
    if (machine == 0xAA64) return "arm64";
    if (machine == 0x14c) return "i386";
    return "";
  }
  if (bytes[0] == 0x7f && bytes[1] == 'E' && bytes[2] == 'L' && bytes[3] == 'F' && n > 20) {
    uint16_t machine = (uint16_t)((unsigned char)bytes[18] | (unsigned char)bytes[19] << 8);
    if (machine == 62) return "x86_64";
    if (machine == 183) return "arm64";
    if (machine == 3) return "i386";
  }
  return "";
}

}  // namespace holo
