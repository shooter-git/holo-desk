// holo-plugins: HO[LO] Engine's plugin helper. Plugins never load inside the Engine itself: each runs
// here, in a process the Engine starts, so one that crashes takes only itself with it, and its window
// has a native main thread to live on.
//
//   holo-plugins scan --format <id> --path <file>   every plugin in a file, one JSON line each
//   holo-plugins host --shm <name> --slots <n>      host instances for the Engine (host.cpp)
//   holo-plugins version                            the helper protocol it speaks
#include <cstddef>
#include <cstring>
#include <string>
#include <thread>

#include "instance.h"

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#endif

namespace holo {

int hostMain(const std::string &name, uint32_t slots);

Format *clapFormat();
Format *vst3Format();
#if defined(__linux__)
Format *lv2Format();
#endif
#if defined(__APPLE__)
Format *auFormat();
#endif

#if defined(HOLO_EXTRA_FORMATS)
/*
 * A format module built from this helper (its sources and a format of its own, compiled with
 * HOLO_EXTRA_FORMATS: build.mjs's HOLO_HELPER_EXTRA): the formats it adds.
 */
std::vector<Format *> extraFormats();
#endif

std::vector<Format *> formats() {
  std::vector<Format *> out{vst3Format(), clapFormat()};
#if defined(HOLO_EXTRA_FORMATS)
  for (auto *f : extraFormats()) out.push_back(f);
#endif
#if defined(__APPLE__)
  out.push_back(auFormat());
#endif
#if defined(__linux__)
  out.push_back(lv2Format());
#endif
  return out;
}

/*
 * `--as NAME=FORMAT`: this helper as a format module of its own, hosting FORMAT's plugins under the
 * format id NAME (how a module made of this helper is tested, and how a format can be offered under
 * a name of its own).
 */
static std::string asName, asFormat;

Format *formatById(const std::string &id) {
  const std::string &want = !asName.empty() && id == asName ? asFormat : id;
  for (auto *f : formats())
    if (want == f->id()) return f;
  return nullptr;
}

namespace audio {
static std::thread::id mainId, audioId;
static thread_local bool borrowedAudio = false;
void markMainThread() { mainId = std::this_thread::get_id(); }
void markAudioThread() { audioId = std::this_thread::get_id(); }
bool onMainThread() { return std::this_thread::get_id() == mainId && !borrowedAudio; }
bool onAudioThread() { return std::this_thread::get_id() == audioId || borrowedAudio; }
}  // namespace audio

Json PluginDesc::json() const {
  Json j = Json::object();
  j.set("format", format);
  j.set("uid", uid);
  j.set("name", name);
  j.set("vendor", vendor);
  j.set("version", version);
  j.set("kind", kind);
  j.set("path", path);
  if (!category.empty()) j.set("category", category);
  auto buses = [](const std::vector<Bus> &bs) {
    Json a = Json::array();
    for (auto &b : bs) {
      Json o = Json::object();
      o.set("name", b.name);
      o.set("channels", (double)b.channels);
      if (!b.main) o.set("main", false);
      a.push(o);
    }
    return a;
  };
  Json caps = Json::object();
  caps.set("ins", buses(ins));
  caps.set("outs", buses(outs));
  caps.set("midiIn", midiIn);
  caps.set("midiOut", midiOut);
  caps.set("editor", editor);
  caps.set("offline", offline);
  caps.set("noteExpression", noteExpression);
  if (realtimeOnly) caps.set("realtimeOnly", true);
  j.set("caps", caps);
  Json a = Json::array();
  for (auto &s : archs)
    if (!s.empty()) a.push(s);
  j.set("archs", a);
  if (!extra.o.empty()) j.set("extra", extra);
  return j;
}

int scanMain(const std::string &format, const std::string &path) {
  audio::markMainThread();
  Format *f = formatById(format);
  if (!f) {
    Json e = Json::object();
    e.set("error", "this helper doesn't host " + format);
    send(e);
    return 3;
  }
  std::vector<PluginDesc> found;
  std::string error;
  if (!f->scan(path, found, error)) {
    Json e = Json::object();
    e.set("error", error);
    send(e);
    return 0;
  }
  for (auto &d : found) {
    Json j = Json::object();
    Json p = d.json();
    if (!asName.empty()) p.set("format", asName);
    j.set("plugin", p);
    send(j);
  }
  Json done = Json::object();
  done.set("done", true);
  done.set("count", (double)found.size());
  send(done);
  // some plugins leave threads behind that don't let a process end politely
  fflush(stdout);
#if defined(_WIN32)
  TerminateProcess(GetCurrentProcess(), 0);
#endif
  _Exit(0);
}

}  // namespace holo

int main(int argc, char **argv) {
#if defined(_WIN32)
  _setmode(_fileno(stdout), _O_BINARY);
  _setmode(_fileno(stdin), _O_BINARY);
  // a plugin crash ends this process quietly (no Windows error dialog waiting for someone)
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
#endif
  // (a format module's own arguments come first: --as NAME=FORMAT)
  while (argc > 2 && !strcmp(argv[1], "--as")) {
    std::string a = argv[2];
    size_t eq = a.find('=');
    if (eq != std::string::npos) {
      holo::asName = a.substr(0, eq);
      holo::asFormat = a.substr(eq + 1);
    }
    argv += 2;
    argc -= 2;
  }
  std::string mode = argc > 1 ? argv[1] : "";
  auto opt = [&](const char *name) -> std::string {
    for (int i = 2; i + 1 < argc; i++)
      if (!strcmp(argv[i], name)) return argv[i + 1];
    return "";
  };
  if (mode == "layout") {
    // where everything is in the shared memory: HO[LO] Engine's JavaScript checks its own against it
#define OFF(t, f) (unsigned)offsetof(t, f)
    printf("{\"header\":%u,\"slot\":%u,\"go\":%u,\"done\":%u,\"beat\":%u,\"n_jobs\":%u,\"jobs\":%u,\"chain\":%u,"
           "\"frames\":%u,\"n_events\":%u,\"n_params\":%u,\"flags\":%u,\"in_channels\":%u,\"out_channels\":%u,"
           "\"transport\":%u,\"status\":%u,\"latency\":%u,\"tail\":%u,\"sleep\":%u,\"out_n_events\":%u,"
           "\"out_n_params\":%u,\"silent\":%u,\"events\":%u,\"params\":%u,\"out_events\":%u,\"out_params\":%u,"
           "\"in\":%u,\"out\":%u,\"event_size\":%u,\"param_size\":%u,\"transport_size\":%u}\n",
           HP_HEADER_BYTES, HP_SLOT_BYTES, OFF(hp_header, go), OFF(hp_header, done), OFF(hp_header, beat),
           OFF(hp_header, n_jobs), OFF(hp_header, jobs), OFF(hp_header, chain), OFF(hp_slot, ctl.frames),
           OFF(hp_slot, ctl.n_events), OFF(hp_slot, ctl.n_params), OFF(hp_slot, ctl.flags), OFF(hp_slot, ctl.in_channels),
           OFF(hp_slot, ctl.out_channels), OFF(hp_slot, ctl.transport), OFF(hp_slot, ctl.status),
           OFF(hp_slot, ctl.latency), OFF(hp_slot, ctl.tail), OFF(hp_slot, ctl.sleep), OFF(hp_slot, ctl.out_n_events),
           OFF(hp_slot, ctl.out_n_params), OFF(hp_slot, ctl.silent), OFF(hp_slot, events), OFF(hp_slot, params),
           OFF(hp_slot, out_events), OFF(hp_slot, out_params), OFF(hp_slot, in), OFF(hp_slot, out),
           (unsigned)sizeof(hp_event), (unsigned)sizeof(hp_param), (unsigned)sizeof(hp_transport));
#undef OFF
    return 0;
  }
  if (mode == "version") {
    printf("{\"protocol\":[%d,%d]}\n", HP_VERSION_MAJOR, HP_VERSION_MINOR);
    return 0;
  }
  if (mode == "scan") return holo::scanMain(opt("--format"), opt("--path"));
  if (mode == "host") {
    std::string slots = opt("--slots");
    return holo::hostMain(opt("--shm"), slots.empty() ? 1 : (uint32_t)std::stoul(slots));
  }
  fprintf(stderr, "holo-plugins: HO[LO] Engine starts this itself (scan | host | version)\n");
  return 1;
}
