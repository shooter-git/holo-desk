// holo-plugins: small things every part uses. JSON (the control messages are JSON lines), base64
// (plugin states travel in them), text in UTF-8 and UTF-16, and a log that goes to stderr.
#pragma once

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace holo {

// ---- log ----
void logf(const char *fmt, ...)
#if defined(__GNUC__)
    __attribute__((format(printf, 1, 2)))
#endif
    ;

// ---- JSON ----
struct Json {
  enum Kind { kNull, kBool, kNum, kStr, kArr, kObj } kind = kNull;
  bool b = false;
  double n = 0;
  std::string s;
  std::vector<Json> a;
  std::vector<std::pair<std::string, Json>> o;

  Json() = default;
  Json(std::nullptr_t) {}
  Json(bool v) : kind(kBool), b(v) {}
  Json(int v) : kind(kNum), n(v) {}
  Json(unsigned v) : kind(kNum), n(v) {}
  Json(long v) : kind(kNum), n((double)v) {}
  Json(long long v) : kind(kNum), n((double)v) {}
  Json(unsigned long v) : kind(kNum), n((double)v) {}
  Json(unsigned long long v) : kind(kNum), n((double)v) {}
  Json(double v) : kind(kNum), n(v) {}
  Json(const char *v) : kind(kStr), s(v ? v : "") {}
  Json(std::string v) : kind(kStr), s(std::move(v)) {}
  static Json array() {
    Json j;
    j.kind = kArr;
    return j;
  }
  static Json object() {
    Json j;
    j.kind = kObj;
    return j;
  }

  Json &set(const std::string &key, Json v) {
    kind = kObj;
    for (auto &kv : o)
      if (kv.first == key) {
        kv.second = std::move(v);
        return *this;
      }
    o.emplace_back(key, std::move(v));
    return *this;
  }
  Json &push(Json v) {
    kind = kArr;
    a.push_back(std::move(v));
    return *this;
  }
  const Json *get(const std::string &key) const {
    if (kind != kObj) return nullptr;
    for (auto &kv : o)
      if (kv.first == key) return &kv.second;
    return nullptr;
  }
  std::string str(const std::string &key, const std::string &fallback = "") const {
    auto v = get(key);
    return v && v->kind == kStr ? v->s : fallback;
  }
  double num(const std::string &key, double fallback = 0) const {
    auto v = get(key);
    return v && v->kind == kNum ? v->n : fallback;
  }
  bool flag(const std::string &key, bool fallback = false) const {
    auto v = get(key);
    return v && v->kind == kBool ? v->b : fallback;
  }
  std::string dump() const;
  static bool parse(const std::string &text, Json &out, std::string *error = nullptr);
};

// ---- base64 ----
std::string base64(const std::string &bytes);
bool unbase64(const std::string &text, std::string &bytes);

// ---- text ----
std::string utf8(const std::u16string &s);
std::string utf8(const char16_t *s, size_t max = SIZE_MAX);
std::u16string utf16(const std::string &s);
std::string hex(const uint8_t *bytes, size_t n);
std::string lower(std::string s);

// ---- files ----
bool readFile(const std::string &path, std::string &bytes);
bool isDir(const std::string &path);
bool exists(const std::string &path);
std::string baseName(const std::string &path);
std::string joinPath(const std::string &a, const std::string &b);

// ---- one writer, one reader, no lock: the main thread hands the audio thread changes this way ----
template <typename T, size_t N> class Ring {
 public:
  bool push(const T &v) {
    size_t w = w_.load(std::memory_order_relaxed);
    if (w - r_.load(std::memory_order_acquire) >= N) return false;
    buf_[w % N] = v;
    w_.store(w + 1, std::memory_order_release);
    return true;
  }
  bool pop(T &v) {
    size_t r = r_.load(std::memory_order_relaxed);
    if (r == w_.load(std::memory_order_acquire)) return false;
    v = buf_[r % N];
    r_.store(r + 1, std::memory_order_release);
    return true;
  }

 private:
  T buf_[N];
  std::atomic<size_t> w_{0}, r_{0};
};

// ---- writing control messages: one line each, from any thread ----
void send(const Json &msg);

}  // namespace holo
