// holo-plugins: loading a plugin's code (a DLL, a shared object, a macOS bundle).
#pragma once

#include <string>

namespace holo {

class Library {
 public:
  ~Library();
  /** A file, or on macOS a bundle folder. */
  bool open(const std::string &path, std::string &error);
  void *function(const char *name);
  /** A data symbol (CLAP's clap_entry is one). */
  void *data(const char *name);
  /** macOS: the CFBundleRef (VST3's bundleEntry takes it); null elsewhere. */
  void *bundle() const { return bundle_; }
  /** The OS's handle (dlopen's, or the HMODULE). */
  void *handle() const { return handle_; }
  void close();
  bool loaded() const { return handle_ != nullptr || bundle_ != nullptr; }

 private:
  void *handle_ = nullptr;
  void *bundle_ = nullptr;
};

/** The binary inside a VST3 bundle for this system (the path itself for an old single-file .vst3). */
std::string vst3Binary(const std::string &path);
/** The architectures a binary was built for (x86_64, arm64…): the Rosetta helper takes Intel-only ones. */
std::string machineArchs(const std::string &binary);

}  // namespace holo
