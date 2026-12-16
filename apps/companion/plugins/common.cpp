#include "common.h"

#include <cmath>
#include <cstdarg>
#include <cstring>
#include <sys/stat.h>

#if defined(_WIN32)
#include <io.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace holo {

static std::mutex out_lock;

void logf(const char *fmt, ...) {
  char line[2048];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof line, fmt, ap);
  va_end(ap);
  std::lock_guard<std::mutex> g(out_lock);
  fprintf(stderr, "%s\n", line);
  fflush(stderr);
}

void send(const Json &msg) {
  std::string line = msg.dump();
  line.push_back('\n');
  std::lock_guard<std::mutex> g(out_lock);
  fwrite(line.data(), 1, line.size(), stdout);
  fflush(stdout);
}

// ---- JSON ----

static void dumpString(const std::string &s, std::string &out) {
  out.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char b[8];
          snprintf(b, sizeof b, "\\u%04x", c);
          out += b;
        } else
          out.push_back((char)c);
    }
  }
  out.push_back('"');
}

static void dumpTo(const Json &j, std::string &out) {
  switch (j.kind) {
    case Json::kNull: out += "null"; break;
    case Json::kBool: out += j.b ? "true" : "false"; break;
    case Json::kNum: {
      if (!std::isfinite(j.n)) {
        out += "null";
        break;
      }
      char b[40];
      if (j.n == std::floor(j.n) && std::fabs(j.n) < 9e15)
        snprintf(b, sizeof b, "%.0f", j.n);
      else
        snprintf(b, sizeof b, "%.17g", j.n);
      out += b;
      break;
    }
    case Json::kStr: dumpString(j.s, out); break;
    case Json::kArr:
      out.push_back('[');
      for (size_t i = 0; i < j.a.size(); i++) {
        if (i) out.push_back(',');
        dumpTo(j.a[i], out);
      }
      out.push_back(']');
      break;
    case Json::kObj:
      out.push_back('{');
      for (size_t i = 0; i < j.o.size(); i++) {
        if (i) out.push_back(',');
        dumpString(j.o[i].first, out);
        out.push_back(':');
        dumpTo(j.o[i].second, out);
      }
      out.push_back('}');
      break;
  }
}

std::string Json::dump() const {
  std::string out;
  dumpTo(*this, out);
  return out;
}

namespace {
struct Parser {
  const std::string &t;
  size_t i = 0;
  std::string err;
  explicit Parser(const std::string &text) : t(text) {}
  void ws() {
    while (i < t.size() && (t[i] == ' ' || t[i] == '\t' || t[i] == '\n' || t[i] == '\r')) i++;
  }
  bool fail(const char *m) {
    if (err.empty()) err = m;
    return false;
  }
  static void putUtf8(uint32_t cp, std::string &out) {
    if (cp < 0x80)
      out.push_back((char)cp);
    else if (cp < 0x800) {
      out.push_back((char)(0xC0 | (cp >> 6)));
      out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
      out.push_back((char)(0xE0 | (cp >> 12)));
      out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back((char)(0x80 | (cp & 0x3F)));
    } else {
      out.push_back((char)(0xF0 | (cp >> 18)));
      out.push_back((char)(0x80 | ((cp >> 12) & 0x3F)));
      out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back((char)(0x80 | (cp & 0x3F)));
    }
  }
  bool hex4(uint32_t &v) {
    if (i + 4 > t.size()) return fail("short \\u escape");
    v = 0;
    for (int k = 0; k < 4; k++) {
      char c = t[i++];
      v <<= 4;
      if (c >= '0' && c <= '9') v |= (uint32_t)(c - '0');
      else if (c >= 'a' && c <= 'f') v |= (uint32_t)(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') v |= (uint32_t)(c - 'A' + 10);
      else return fail("bad \\u escape");
    }
    return true;
  }
  bool string(std::string &out) {
    if (t[i] != '"') return fail("expected a string");
    i++;
    while (i < t.size() && t[i] != '"') {
      char c = t[i++];
      if (c != '\\') {
        out.push_back(c);
        continue;
      }
      if (i >= t.size()) return fail("short escape");
      char e = t[i++];
      switch (e) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          uint32_t cp;
          if (!hex4(cp)) return false;
          if (cp >= 0xD800 && cp < 0xDC00 && i + 6 <= t.size() && t[i] == '\\' && t[i + 1] == 'u') {
            i += 2;
            uint32_t lo;
            if (!hex4(lo)) return false;
            cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
          }
          putUtf8(cp, out);
          break;
        }
        default: return fail("bad escape");
      }
    }
    if (i >= t.size()) return fail("unterminated string");
    i++;
    return true;
  }
  bool value(Json &out, int depth) {
    if (depth > 64) return fail("too deep");
    ws();
    if (i >= t.size()) return fail("unexpected end");
    char c = t[i];
    if (c == '{') {
      out = Json::object();
      i++;
      ws();
      if (i < t.size() && t[i] == '}') {
        i++;
        return true;
      }
      for (;;) {
        ws();
        std::string key;
        if (i >= t.size() || !string(key)) return fail("expected a key");
        ws();
        if (i >= t.size() || t[i] != ':') return fail("expected ':'");
        i++;
        Json v;
        if (!value(v, depth + 1)) return false;
        out.o.emplace_back(std::move(key), std::move(v));
        ws();
        if (i < t.size() && t[i] == ',') {
          i++;
          continue;
        }
        if (i < t.size() && t[i] == '}') {
          i++;
          return true;
        }
        return fail("expected ',' or '}'");
      }
    }
    if (c == '[') {
      out = Json::array();
      i++;
      ws();
      if (i < t.size() && t[i] == ']') {
        i++;
        return true;
      }
      for (;;) {
        Json v;
        if (!value(v, depth + 1)) return false;
        out.a.push_back(std::move(v));
        ws();
        if (i < t.size() && t[i] == ',') {
          i++;
          continue;
        }
        if (i < t.size() && t[i] == ']') {
          i++;
          return true;
        }
        return fail("expected ',' or ']'");
      }
    }
    if (c == '"') {
      out = Json(std::string());
      return string(out.s);
    }
    if (t.compare(i, 4, "true") == 0) {
      i += 4;
      out = Json(true);
      return true;
    }
    if (t.compare(i, 5, "false") == 0) {
      i += 5;
      out = Json(false);
      return true;
    }
    if (t.compare(i, 4, "null") == 0) {
      i += 4;
      out = Json();
      return true;
    }
    const char *start = t.c_str() + i;
    char *end = nullptr;
    double d = strtod(start, &end);
    if (end == start) return fail("unexpected character");
    i += (size_t)(end - start);
    out = Json(d);
    return true;
  }
};
}  // namespace

bool Json::parse(const std::string &text, Json &out, std::string *error) {
  Parser p(text);
  if (!p.value(out, 0)) {
    if (error) *error = p.err;
    return false;
  }
  p.ws();
  if (p.i != text.size()) {
    if (error) *error = "trailing characters";
    return false;
  }
  return true;
}

// ---- base64 ----

static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string base64(const std::string &bytes) {
  std::string out;
  out.reserve((bytes.size() + 2) / 3 * 4);
  size_t i = 0;
  const auto *b = (const unsigned char *)bytes.data();
  for (; i + 2 < bytes.size(); i += 3) {
    uint32_t v = (uint32_t)b[i] << 16 | (uint32_t)b[i + 1] << 8 | b[i + 2];
    out.push_back(B64[v >> 18]);
    out.push_back(B64[(v >> 12) & 63]);
    out.push_back(B64[(v >> 6) & 63]);
    out.push_back(B64[v & 63]);
  }
  if (i < bytes.size()) {
    uint32_t v = (uint32_t)b[i] << 16;
    if (i + 1 < bytes.size()) v |= (uint32_t)b[i + 1] << 8;
    out.push_back(B64[v >> 18]);
    out.push_back(B64[(v >> 12) & 63]);
    out.push_back(i + 1 < bytes.size() ? B64[(v >> 6) & 63] : '=');
    out.push_back('=');
  }
  return out;
}

bool unbase64(const std::string &text, std::string &bytes) {
  static int8_t map[256];
  static bool made = false;
  if (!made) {
    memset(map, -1, sizeof map);
    for (int k = 0; k < 64; k++) map[(unsigned char)B64[k]] = (int8_t)k;
    made = true;
  }
  bytes.clear();
  bytes.reserve(text.size() / 4 * 3);
  uint32_t v = 0;
  int bits = 0;
  for (unsigned char c : text) {
    if (c == '=' || c == '\n' || c == '\r') continue;
    int8_t d = map[c];
    if (d < 0) return false;
    v = (v << 6) | (uint32_t)d;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push_back((char)((v >> bits) & 0xFF));
    }
  }
  return true;
}

// ---- text ----

std::string utf8(const char16_t *s, size_t max) {
  std::string out;
  for (size_t i = 0; i < max && s[i]; i++) {
    uint32_t cp = s[i];
    if (cp >= 0xD800 && cp < 0xDC00 && i + 1 < max && s[i + 1] >= 0xDC00 && s[i + 1] < 0xE000) {
      cp = 0x10000 + ((cp - 0xD800) << 10) + (uint32_t)(s[i + 1] - 0xDC00);
      i++;
    }
    Parser::putUtf8(cp, out);
  }
  return out;
}

std::string utf8(const std::u16string &s) { return utf8(s.c_str(), s.size()); }

std::u16string utf16(const std::string &s) {
  std::u16string out;
  size_t i = 0;
  while (i < s.size()) {
    unsigned char c = (unsigned char)s[i];
    uint32_t cp;
    int extra;
    if (c < 0x80) {
      cp = c;
      extra = 0;
    } else if ((c & 0xE0) == 0xC0) {
      cp = c & 0x1F;
      extra = 1;
    } else if ((c & 0xF0) == 0xE0) {
      cp = c & 0x0F;
      extra = 2;
    } else {
      cp = c & 0x07;
      extra = 3;
    }
    i++;
    for (int k = 0; k < extra && i < s.size(); k++, i++) cp = (cp << 6) | ((unsigned char)s[i] & 0x3F);
    if (cp >= 0x10000) {
      cp -= 0x10000;
      out.push_back((char16_t)(0xD800 + (cp >> 10)));
      out.push_back((char16_t)(0xDC00 + (cp & 0x3FF)));
    } else
      out.push_back((char16_t)cp);
  }
  return out;
}

std::string hex(const uint8_t *bytes, size_t n) {
  static const char *d = "0123456789ABCDEF";
  std::string out;
  for (size_t i = 0; i < n; i++) {
    out.push_back(d[bytes[i] >> 4]);
    out.push_back(d[bytes[i] & 15]);
  }
  return out;
}

std::string lower(std::string s) {
  for (auto &c : s)
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
  return s;
}

// ---- files ----

#if defined(_WIN32)
static std::wstring wide(const std::string &s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
  std::wstring w(n > 0 ? (size_t)n : 1, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, &w[0], n);
  if (!w.empty() && w.back() == L'\0') w.pop_back();
  return w;
}
#endif

bool readFile(const std::string &path, std::string &bytes) {
#if defined(_WIN32)
  FILE *f = _wfopen(wide(path).c_str(), L"rb");
#else
  FILE *f = fopen(path.c_str(), "rb");
#endif
  if (!f) return false;
  bytes.clear();
  char buf[65536];
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, f)) > 0) bytes.append(buf, n);
  fclose(f);
  return true;
}

bool isDir(const std::string &path) {
#if defined(_WIN32)
  DWORD a = GetFileAttributesW(wide(path).c_str());
  return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
#else
  struct stat st;
  return stat(path.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
#endif
}

bool exists(const std::string &path) {
#if defined(_WIN32)
  return GetFileAttributesW(wide(path).c_str()) != INVALID_FILE_ATTRIBUTES;
#else
  struct stat st;
  return stat(path.c_str(), &st) == 0;
#endif
}

std::string baseName(const std::string &path) {
  std::string p = path;
  while (!p.empty() && (p.back() == '/' || p.back() == '\\')) p.pop_back();
  size_t k = p.find_last_of("/\\");
  return k == std::string::npos ? p : p.substr(k + 1);
}

std::string joinPath(const std::string &a, const std::string &b) {
  if (a.empty()) return b;
  char last = a.back();
  if (last == '/' || last == '\\') return a + b;
#if defined(_WIN32)
  return a + "\\" + b;
#else
  return a + "/" + b;
#endif
}

}  // namespace holo
