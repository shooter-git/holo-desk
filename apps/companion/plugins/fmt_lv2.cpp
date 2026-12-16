// holo-plugins: LV2 on Linux, through lilv (ISC), the system's, loaded at run time: a computer
// without it (liblilv-0.so.0) simply has no LV2 plugins here, and says so.
#include <dlfcn.h>
#include <lv2/atom/atom.h>
#include <lv2/atom/util.h>
#include <lv2/buf-size/buf-size.h>
#include <lv2/core/lv2.h>
#include <lv2/instance-access/instance-access.h>
#include <lv2/midi/midi.h>
#include <lv2/options/options.h>
#include <lv2/parameters/parameters.h>
#include <lv2/state/state.h>
#include <lv2/time/time.h>
#include <lv2/ui/ui.h>
#include <lv2/urid/urid.h>
#include <lv2/worker/worker.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <thread>
#include <vector>

#include "instance.h"
#include "lib.h"
#include "ui.h"

namespace holo {

namespace {

// ---- lilv, as much of it as this needs ----
struct LilvWorld;
struct LilvPlugin;
struct LilvPort;
struct LilvNode;
struct LilvState;
struct LilvUI;
struct LilvPluginClass;
typedef void LilvPlugins;
typedef void LilvUIs;
typedef void LilvNodes;
typedef void LilvIter;
struct LilvInstance {
  const LV2_Descriptor *lv2_descriptor;
  LV2_Handle lv2_handle;
  void *pimpl;
};
typedef const void *(*GetPortValue)(const char *, void *, uint32_t *, uint32_t *);
typedef void (*SetPortValue)(const char *, void *, const void *, uint32_t, uint32_t);

struct Lilv {
  bool tried = false, ok = false;
  void *lib = nullptr;
#define LILV_CALLS(X)                                                                                         \
  X(LilvWorld *, lilv_world_new, (void))                                                                      \
  X(void, lilv_world_load_bundle, (LilvWorld *, const LilvNode *))                                            \
  X(void, lilv_world_load_all, (LilvWorld *))                                                                 \
  X(const LilvPlugins *, lilv_world_get_all_plugins, (const LilvWorld *))                                     \
  X(LilvIter *, lilv_plugins_begin, (const LilvPlugins *))                                                    \
  X(const LilvPlugin *, lilv_plugins_get, (const LilvPlugins *, LilvIter *))                                  \
  X(LilvIter *, lilv_plugins_next, (const LilvPlugins *, LilvIter *))                                         \
  X(bool, lilv_plugins_is_end, (const LilvPlugins *, LilvIter *))                                             \
  X(const LilvPlugin *, lilv_plugins_get_by_uri, (const LilvPlugins *, const LilvNode *))                     \
  X(const LilvNode *, lilv_plugin_get_uri, (const LilvPlugin *))                                              \
  X(LilvNode *, lilv_plugin_get_name, (const LilvPlugin *))                                                   \
  X(LilvNode *, lilv_plugin_get_author_name, (const LilvPlugin *))                                            \
  X(const LilvPluginClass *, lilv_plugin_get_class, (const LilvPlugin *))                                     \
  X(const LilvNode *, lilv_plugin_class_get_label, (const LilvPluginClass *))                                 \
  X(const LilvNode *, lilv_plugin_get_bundle_uri, (const LilvPlugin *))                                       \
  X(const LilvNode *, lilv_plugin_get_library_uri, (const LilvPlugin *))                                      \
  X(uint32_t, lilv_plugin_get_num_ports, (const LilvPlugin *))                                                \
  X(const LilvPort *, lilv_plugin_get_port_by_index, (const LilvPlugin *, uint32_t))                          \
  X(bool, lilv_port_is_a, (const LilvPlugin *, const LilvPort *, const LilvNode *))                           \
  X(const LilvNode *, lilv_port_get_symbol, (const LilvPlugin *, const LilvPort *))                           \
  X(LilvNode *, lilv_port_get_name, (const LilvPlugin *, const LilvPort *))                                   \
  X(void, lilv_port_get_range, (const LilvPlugin *, const LilvPort *, LilvNode **, LilvNode **, LilvNode **))   \
  X(bool, lilv_port_has_property, (const LilvPlugin *, const LilvPort *, const LilvNode *))                   \
  X(bool, lilv_port_supports_event, (const LilvPlugin *, const LilvPort *, const LilvNode *))                 \
  X(LilvNodes *, lilv_plugin_get_required_features, (const LilvPlugin *))                                     \
  X(LilvIter *, lilv_nodes_begin, (const LilvNodes *))                                                        \
  X(const LilvNode *, lilv_nodes_get, (const LilvNodes *, LilvIter *))                                        \
  X(LilvIter *, lilv_nodes_next, (const LilvNodes *, LilvIter *))                                             \
  X(bool, lilv_nodes_is_end, (const LilvNodes *, LilvIter *))                                                 \
  X(void, lilv_nodes_free, (LilvNodes *))                                                                     \
  X(LilvUIs *, lilv_plugin_get_uis, (const LilvPlugin *))                                                     \
  X(LilvIter *, lilv_uis_begin, (const LilvUIs *))                                                            \
  X(const LilvUI *, lilv_uis_get, (const LilvUIs *, LilvIter *))                                              \
  X(LilvIter *, lilv_uis_next, (const LilvUIs *, LilvIter *))                                                 \
  X(bool, lilv_uis_is_end, (const LilvUIs *, LilvIter *))                                                     \
  X(void, lilv_uis_free, (LilvUIs *))                                                                         \
  X(const LilvNode *, lilv_ui_get_uri, (const LilvUI *))                                                      \
  X(bool, lilv_ui_is_a, (const LilvUI *, const LilvNode *))                                                   \
  X(const LilvNode *, lilv_ui_get_binary_uri, (const LilvUI *))                                               \
  X(const LilvNode *, lilv_ui_get_bundle_uri, (const LilvUI *))                                               \
  X(LilvNode *, lilv_new_uri, (LilvWorld *, const char *))                                                    \
  X(LilvNode *, lilv_new_file_uri, (LilvWorld *, const char *, const char *))                                 \
  X(const char *, lilv_node_as_string, (const LilvNode *))                                                    \
  X(const char *, lilv_node_as_uri, (const LilvNode *))                                                       \
  X(float, lilv_node_as_float, (const LilvNode *))                                                            \
  X(void, lilv_node_free, (LilvNode *))                                                                       \
  X(char *, lilv_file_uri_parse, (const char *, char **))                                                     \
  X(LilvInstance *, lilv_plugin_instantiate, (const LilvPlugin *, double, const LV2_Feature *const *))        \
  X(void, lilv_instance_free, (LilvInstance *))                                                               \
  X(LilvState *, lilv_state_new_from_instance,                                                                \
    (const LilvPlugin *, LilvInstance *, LV2_URID_Map *, const char *, const char *, const char *,            \
     const char *, GetPortValue, void *, uint32_t, const LV2_Feature *const *))                               \
  X(char *, lilv_state_to_string,                                                                             \
    (LilvWorld *, LV2_URID_Map *, LV2_URID_Unmap *, const LilvState *, const char *, const char *))           \
  X(LilvState *, lilv_state_new_from_string, (LilvWorld *, LV2_URID_Map *, const char *))                     \
  X(void, lilv_state_restore,                                                                                 \
    (const LilvState *, LilvInstance *, SetPortValue, void *, uint32_t, const LV2_Feature *const *))          \
  X(void, lilv_state_free, (LilvState *))                                                                     \
  X(void, lilv_free, (void *))
#define LILV_DECLARE(ret, name, args) ret(*name) args = nullptr;
  LILV_CALLS(LILV_DECLARE)
#undef LILV_DECLARE
  bool load() {
    if (tried) return ok;
    tried = true;
    lib = dlopen("liblilv-0.so.0", RTLD_NOW | RTLD_GLOBAL);
    if (!lib) return false;
#define LILV_LOAD(ret, name, args)        \
  name = (ret(*) args)dlsym(lib, #name); \
  if (!name) return false;
    LILV_CALLS(LILV_LOAD)
#undef LILV_LOAD
    ok = true;
    return true;
  }
} L;

// ---- URIDs: one map for the whole helper ----
std::mutex uridLock;
std::map<std::string, LV2_URID> uridOf;
std::vector<std::string> uriOf{""};
LV2_URID mapUri(LV2_URID_Map_Handle, const char *uri) {
  std::lock_guard<std::mutex> g(uridLock);
  auto it = uridOf.find(uri);
  if (it != uridOf.end()) return it->second;
  LV2_URID id = (LV2_URID)uriOf.size();
  uriOf.push_back(uri);
  uridOf[uri] = id;
  return id;
}
const char *unmapUri(LV2_URID_Unmap_Handle, LV2_URID id) {
  std::lock_guard<std::mutex> g(uridLock);
  return id < uriOf.size() ? uriOf[id].c_str() : nullptr;
}
LV2_URID_Map uridMap{nullptr, mapUri};
LV2_URID_Unmap uridUnmap{nullptr, unmapUri};
LV2_URID urid(const char *uri) { return mapUri(nullptr, uri); }

LilvWorld *world = nullptr;
struct Nodes {
  LilvNode *audio, *control, *atom, *input, *output, *midiEvent, *timePosition, *reportsLatency, *latency,
      *toggled, *integer, *enumeration, *notOnGui, *x11ui, *instrumentClass, *connectionOptional;
} N;

bool ready(std::string &error) {
  if (!L.load()) {
    error = "LV2 needs lilv (liblilv-0.so.0): install it with your system's package manager";
    return false;
  }
  if (!world) {
    world = L.lilv_world_new();
    auto u = [](const char *s) { return L.lilv_new_uri(world, s); };
    N.audio = u(LV2_CORE__AudioPort);
    N.control = u(LV2_CORE__ControlPort);
    N.atom = u(LV2_ATOM__AtomPort);
    N.input = u(LV2_CORE__InputPort);
    N.output = u(LV2_CORE__OutputPort);
    N.midiEvent = u(LV2_MIDI__MidiEvent);
    N.timePosition = u(LV2_TIME__Position);
    N.reportsLatency = u(LV2_CORE__reportsLatency);
    N.latency = u(LV2_CORE__latency);
    N.toggled = u(LV2_CORE__toggled);
    N.integer = u(LV2_CORE__integer);
    N.enumeration = u(LV2_CORE__enumeration);
    N.notOnGui = u("http://lv2plug.in/ns/extensions/port-props#notOnGUI");
    N.x11ui = u(LV2_UI__X11UI);
    N.instrumentClass = u(LV2_CORE__InstrumentPlugin);
    N.connectionOptional = u(LV2_CORE__connectionOptional);
  }
  return true;
}

std::string str(const LilvNode *n) { return n ? L.lilv_node_as_string(n) : ""; }
std::string strFree(LilvNode *n) {
  std::string s = str(n);
  if (n) L.lilv_node_free(n);
  return s;
}

/** A folder's file: URI, every character a URI can't carry as it is escaped (lilv leaves spaces). */
std::string fileUri(const std::string &path) {
  std::string out = "file://";
  static const char *hexd = "0123456789ABCDEF";
  for (unsigned char c : path) {
    if (isalnum(c) || c == '/' || c == '-' || c == '_' || c == '.' || c == '~') out.push_back((char)c);
    else {
      out.push_back('%');
      out.push_back(hexd[c >> 4]);
      out.push_back(hexd[c & 15]);
    }
  }
  if (out.back() != '/') out.push_back('/');
  return out;
}

std::vector<const LilvPlugin *> pluginsIn(const std::string &path) {
  LilvNode *b = L.lilv_new_uri(world, fileUri(path).c_str());
  L.lilv_world_load_bundle(world, b);
  std::string want = str(b);
  L.lilv_node_free(b);
  std::vector<const LilvPlugin *> out;
  const LilvPlugins *all = L.lilv_world_get_all_plugins(world);
  for (LilvIter *i = L.lilv_plugins_begin(all); !L.lilv_plugins_is_end(all, i); i = L.lilv_plugins_next(all, i)) {
    const LilvPlugin *pl = L.lilv_plugins_get(all, i);
    if (str(L.lilv_plugin_get_bundle_uri(pl)) == want) out.push_back(pl);
  }
  return out;
}

struct Port {
  uint32_t index;
  std::string symbol, name;
  enum Kind { Audio, Control, Atom, Other } kind = Other;
  bool input = true, midi = false, time = false, latency = false, optional = false;
  float def = 0, min = 0, max = 1;
  bool toggled = false, integer = false, hidden = false;
};

std::vector<Port> portsOf(const LilvPlugin *pl) {
  std::vector<Port> ports;
  uint32_t n = L.lilv_plugin_get_num_ports(pl);
  for (uint32_t i = 0; i < n; i++) {
    const LilvPort *pt = L.lilv_plugin_get_port_by_index(pl, i);
    Port p;
    p.index = i;
    p.symbol = str(L.lilv_port_get_symbol(pl, pt));
    p.name = strFree(L.lilv_port_get_name(pl, pt));
    p.input = L.lilv_port_is_a(pl, pt, N.input);
    p.optional = L.lilv_port_has_property(pl, pt, N.connectionOptional);
    if (L.lilv_port_is_a(pl, pt, N.audio)) p.kind = Port::Audio;
    else if (L.lilv_port_is_a(pl, pt, N.control)) {
      p.kind = Port::Control;
      LilvNode *d = nullptr, *mn = nullptr, *mx = nullptr;
      L.lilv_port_get_range(pl, pt, &d, &mn, &mx);
      p.min = mn ? L.lilv_node_as_float(mn) : 0;
      p.max = mx ? L.lilv_node_as_float(mx) : 1;
      p.def = d ? L.lilv_node_as_float(d) : p.min;
      if (d) L.lilv_node_free(d);
      if (mn) L.lilv_node_free(mn);
      if (mx) L.lilv_node_free(mx);
      p.latency = !p.input && (L.lilv_port_has_property(pl, pt, N.reportsLatency) || p.symbol == "latency");
      p.toggled = L.lilv_port_has_property(pl, pt, N.toggled);
      p.integer = L.lilv_port_has_property(pl, pt, N.integer) || L.lilv_port_has_property(pl, pt, N.enumeration);
      p.hidden = L.lilv_port_has_property(pl, pt, N.notOnGui);
    } else if (L.lilv_port_is_a(pl, pt, N.atom)) {
      p.kind = Port::Atom;
      p.midi = L.lilv_port_supports_event(pl, pt, N.midiEvent);
      p.time = L.lilv_port_supports_event(pl, pt, N.timePosition);
    }
    ports.push_back(p);
  }
  return ports;
}

void describe(const LilvPlugin *pl, const std::string &path, PluginDesc &d) {
  d.format = "lv2";
  d.uid = str(L.lilv_plugin_get_uri(pl));
  d.name = strFree(L.lilv_plugin_get_name(pl));
  d.vendor = strFree(L.lilv_plugin_get_author_name(pl));
  d.path = path;
  d.category = str(L.lilv_plugin_class_get_label(L.lilv_plugin_get_class(pl)));
  auto ports = portsOf(pl);
  int ain = 0, aout = 0;
  for (auto &p : ports) {
    if (p.kind == Port::Audio) (p.input ? ain : aout)++;
    if (p.kind == Port::Atom && p.midi) (p.input ? d.midiIn : d.midiOut) = true;
  }
  if (ain) d.ins.push_back({"Input", ain, true});
  if (aout) d.outs.push_back({"Output", aout, true});
  std::string cat = lower(d.category);
  d.kind = cat.find("instrument") != std::string::npos || (d.midiIn && !ain) ? "instrument" : (d.midiIn && !aout ? "midi" : "effect");
  LilvUIs *uis = L.lilv_plugin_get_uis(pl);
  if (uis) {
    for (LilvIter *i = L.lilv_uis_begin(uis); !L.lilv_uis_is_end(uis, i); i = L.lilv_uis_next(uis, i))
      if (L.lilv_ui_is_a(L.lilv_uis_get(uis, i), N.x11ui)) d.editor = true;
    L.lilv_uis_free(uis);
  }
  d.offline = true;
  char *lib = L.lilv_file_uri_parse(str(L.lilv_plugin_get_library_uri(pl)).c_str(), nullptr);
  if (lib) {
    d.archs.push_back(machineArchs(lib));
    L.lilv_free(lib);
  }
}

}  // namespace

class Lv2Instance final : public Instance {
 public:
  const LilvPlugin *plugin = nullptr;
  LilvInstance *inst = nullptr;
  std::vector<Port> ports;
  std::vector<float> controls;  // every port's value (control ports)
  std::vector<uint32_t> paramPorts; // control input ports shown as parameters
  int latencyPort = -1;
  std::vector<uint32_t> audioIn, audioOut;
  int midiIn = -1, midiOut = -1;
  bool midiInTime = false;
  std::vector<std::vector<uint8_t>> atomBufs;
  double rate = 48000;
  uint32_t maxFrames = HP_BLOCK;
  bool active = false;
  std::string bundle;

  // features
  LV2_Options_Option options[4];
  int32_t blockLength = HP_BLOCK;
  float rateF = 48000;
  LV2_Feature fMap{LV2_URID__map, &uridMap};
  LV2_Feature fUnmap{LV2_URID__unmap, &uridUnmap};
  LV2_Feature fOptions{LV2_OPTIONS__options, options};
  LV2_Feature fBounded{LV2_BUF_SIZE__boundedBlockLength, nullptr};
  LV2_Worker_Schedule schedule{this, scheduleWork};
  LV2_Feature fWorker{LV2_WORKER__schedule, &schedule};
  const LV2_Feature *features[6] = {&fMap, &fUnmap, &fOptions, &fBounded, &fWorker, nullptr};
  const LV2_Worker_Interface *worker = nullptr;
  std::mutex workLock;
  std::vector<std::string> workQueue, responses;

  struct Change {
    uint32_t port;
    float value;
  };
  Ring<Change, 1024> pending;

  // the editor (X11 UIs)
  void *uiLib = nullptr;
  const LV2UI_Descriptor *uiDesc = nullptr;
  LV2UI_Handle uiHandle = nullptr;
  LV2UI_Widget uiWidget = nullptr;
  const LV2UI_Idle_Interface *uiIdle = nullptr;
  int uiTimer = 0;
  int uiWidth = 400, uiHeight = 300;

  static LV2_Worker_Status scheduleWork(LV2_Worker_Schedule_Handle h, uint32_t size, const void *data) {
    auto *self = (Lv2Instance *)h;
    std::lock_guard<std::mutex> g(self->workLock);
    self->workQueue.emplace_back((const char *)data, size);
    if (self->events.mainCallback) self->events.mainCallback();
    return LV2_WORKER_SUCCESS;
  }
  static LV2_Worker_Status respond(LV2_Worker_Respond_Handle h, uint32_t size, const void *data) {
    auto *self = (Lv2Instance *)h;
    std::lock_guard<std::mutex> g(self->workLock);
    self->responses.emplace_back((const char *)data, size);
    return LV2_WORKER_SUCCESS;
  }

  ~Lv2Instance() override {
    editorClose();
    deactivate();
    if (inst) L.lilv_instance_free(inst);
  }

  bool setUp(const LilvPlugin *pl, const std::string &path, std::string &error) {
    plugin = pl;
    describe(pl, path, desc);
    bundle = path;
    ports = portsOf(pl);
    controls.assign(ports.size(), 0.f);
    atomBufs.assign(ports.size(), {});
    for (auto &p : ports) {
      if (p.kind == Port::Control) {
        controls[p.index] = p.def;
        if (p.input && !p.hidden) paramPorts.push_back(p.index);
        if (p.latency) latencyPort = (int)p.index;
      } else if (p.kind == Port::Audio)
        (p.input ? audioIn : audioOut).push_back(p.index);
      else if (p.kind == Port::Atom) {
        atomBufs[p.index].assign(65536, 0);
        if (p.input && p.midi && midiIn < 0) {
          midiIn = (int)p.index;
          midiInTime = p.time;
        }
        if (!p.input && p.midi && midiOut < 0) midiOut = (int)p.index;
      }
    }
    return true;
  }

  bool instantiate(std::string &error) {
    if (inst) return true;
    blockLength = (int32_t)maxFrames;
    rateF = (float)rate;
    options[0] = {LV2_OPTIONS_INSTANCE, 0, urid(LV2_BUF_SIZE__maxBlockLength), sizeof(int32_t), urid(LV2_ATOM__Int), &blockLength};
    options[1] = {LV2_OPTIONS_INSTANCE, 0, urid(LV2_BUF_SIZE__minBlockLength), sizeof(int32_t), urid(LV2_ATOM__Int), &blockLength};
    options[2] = {LV2_OPTIONS_INSTANCE, 0, urid(LV2_PARAMETERS__sampleRate), sizeof(float), urid(LV2_ATOM__Float), &rateF};
    options[3] = {LV2_OPTIONS_INSTANCE, 0, 0, 0, 0, nullptr};
    inst = L.lilv_plugin_instantiate(plugin, rate, features);
    if (!inst) {
      error = "the plugin didn't start";
      return false;
    }
    const auto *d = inst->lv2_descriptor;
    if (d->extension_data) worker = (const LV2_Worker_Interface *)d->extension_data(LV2_WORKER__interface);
    for (auto &p : ports) {
      if (p.kind == Port::Control) d->connect_port(inst->lv2_handle, p.index, &controls[p.index]);
      else if (p.kind == Port::Atom) d->connect_port(inst->lv2_handle, p.index, atomBufs[p.index].data());
    }
    return true;
  }

  bool activate(double r, uint32_t mf, bool offline, std::string &error) override {
    (void)offline;
    if (inst && std::fabs(r - rate) > 0.5) {
      // LV2 takes its rate when it's made: a new instance, with the state carried over
      std::string state;
      stateGet(state);
      deactivate();
      L.lilv_instance_free(inst);
      inst = nullptr;
      rate = r;
      maxFrames = mf;
      if (!instantiate(error)) return false;
      std::string e2;
      if (!state.empty()) stateSet(state, e2);
    } else {
      deactivate();
      rate = r;
      maxFrames = mf;
      if (!instantiate(error)) return false;
    }
    if (inst->lv2_descriptor->activate) inst->lv2_descriptor->activate(inst->lv2_handle);
    active = true;
    return true;
  }
  void deactivate() override {
    if (!active) return;
    if (inst->lv2_descriptor->deactivate) inst->lv2_descriptor->deactivate(inst->lv2_handle);
    active = false;
  }

  std::vector<ParamInfo> params() override {
    std::vector<ParamInfo> out;
    for (uint32_t pi : paramPorts) {
      auto &p = ports[pi];
      ParamInfo i;
      i.id = p.index;
      i.key = p.symbol;
      i.name = p.name;
      i.min = p.min;
      i.max = p.max;
      i.def = p.def;
      i.steps = p.toggled ? 1 : p.integer ? (int)std::lround(p.max - p.min) : 0;
      out.push_back(i);
    }
    return out;
  }
  double norm(uint32_t port, double plain) const {
    auto &p = ports[port];
    return p.max > p.min ? std::min(1.0, std::max(0.0, (plain - p.min) / (p.max - p.min))) : 0;
  }
  float plain(uint32_t port, double n) const {
    auto &p = ports[port];
    double v = p.min + std::min(1.0, std::max(0.0, n)) * (p.max - p.min);
    if (p.toggled || p.integer) v = std::round(v);
    return (float)v;
  }
  double paramGet(uint32_t index) override {
    if (index >= paramPorts.size()) return 0;
    return norm(paramPorts[index], controls[paramPorts[index]]);
  }
  void paramSet(uint32_t index, double v) override {
    if (index >= paramPorts.size()) return;
    uint32_t port = paramPorts[index];
    float pv = plain(port, v);
    if (!active) controls[port] = pv;
    else pending.push({port, pv});
  }
  std::string paramText(uint32_t index, double v) override {
    if (index >= paramPorts.size()) return "";
    char buf[64];
    snprintf(buf, sizeof buf, "%g", plain(paramPorts[index], v));
    return buf;
  }

  static const void *portValue(const char *symbol, void *ud, uint32_t *size, uint32_t *type) {
    auto *self = (Lv2Instance *)ud;
    for (auto &p : self->ports)
      if (p.kind == Port::Control && p.input && p.symbol == symbol) {
        *size = sizeof(float);
        *type = urid(LV2_ATOM__Float);
        return &self->controls[p.index];
      }
    *size = 0;
    *type = 0;
    return nullptr;
  }
  static void setPortValue(const char *symbol, void *ud, const void *value, uint32_t size, uint32_t type) {
    auto *self = (Lv2Instance *)ud;
    if (size != sizeof(float) || type != urid(LV2_ATOM__Float)) return;
    for (auto &p : self->ports)
      if (p.kind == Port::Control && p.input && p.symbol == symbol) self->controls[p.index] = *(const float *)value;
  }

  bool stateGet(std::string &bytes) override {
    if (!inst) return false;
    LilvState *st = L.lilv_state_new_from_instance(plugin, inst, &uridMap, nullptr, nullptr, nullptr, nullptr,
                                                    portValue, this, LV2_STATE_IS_POD | LV2_STATE_IS_PORTABLE, features);
    if (!st) return false;
    char *s = L.lilv_state_to_string(world, &uridMap, &uridUnmap, st, "urn:holo:state", nullptr);
    L.lilv_state_free(st);
    if (!s) return false;
    bytes = s;
    L.lilv_free(s);
    return true;
  }
  bool stateSet(const std::string &bytes, std::string &error) override {
    if (!inst) {
      error = "not started";
      return false;
    }
    LilvState *st = L.lilv_state_new_from_string(world, &uridMap, bytes.c_str());
    if (!st) {
      error = "not an LV2 state";
      return false;
    }
    L.lilv_state_restore(st, inst, setPortValue, this, 0, features);
    L.lilv_state_free(st);
    return true;
  }

  uint32_t latency() override { return latencyPort >= 0 ? (uint32_t)std::max(0.f, controls[(size_t)latencyPort]) : 0; }

  void idle() override {
    std::vector<std::string> jobs;
    {
      std::lock_guard<std::mutex> g(workLock);
      jobs.swap(workQueue);
    }
    if (worker && worker->work)
      for (auto &j : jobs) worker->work(inst->lv2_handle, respond, this, (uint32_t)j.size(), j.data());
  }

  // ---- editor: an X11 UI ----
  static void uiWrite(LV2UI_Controller c, uint32_t port, uint32_t size, uint32_t protocol, const void *buf) {
    auto *self = (Lv2Instance *)c;
    if (protocol != 0 || size != sizeof(float) || port >= self->ports.size()) return;
    float v = *(const float *)buf;
    self->pending.push({port, v});
    for (uint32_t i = 0; i < self->paramPorts.size(); i++)
      if (self->paramPorts[i] == port && self->events.paramEdited) self->events.paramEdited(i, self->norm(port, v));
    if (self->events.dirty) self->events.dirty();
  }
  static int uiResize(LV2UI_Feature_Handle h, int w, int hgt) {
    auto *self = (Lv2Instance *)h;
    if (self->events.resizeRequest) self->events.resizeRequest(w, hgt);
    return 0;
  }
  bool hasEditor() override { return desc.editor; }
  bool editorOpen(void *parent, int &width, int &height) override {
    if (!inst) return false;
    LilvUIs *uis = L.lilv_plugin_get_uis(plugin);
    const LilvUI *found = nullptr;
    for (LilvIter *i = L.lilv_uis_begin(uis); !L.lilv_uis_is_end(uis, i); i = L.lilv_uis_next(uis, i))
      if (L.lilv_ui_is_a(L.lilv_uis_get(uis, i), N.x11ui)) {
        found = L.lilv_uis_get(uis, i);
        break;
      }
    if (!found) {
      L.lilv_uis_free(uis);
      return false;
    }
    std::string uiUri = str(L.lilv_ui_get_uri(found));
    char *bin = L.lilv_file_uri_parse(str(L.lilv_ui_get_binary_uri(found)).c_str(), nullptr);
    char *dir = L.lilv_file_uri_parse(str(L.lilv_ui_get_bundle_uri(found)).c_str(), nullptr);
    L.lilv_uis_free(uis);
    uiLib = bin ? dlopen(bin, RTLD_NOW | RTLD_LOCAL) : nullptr;
    if (bin) L.lilv_free(bin);
    if (!uiLib) {
      if (dir) L.lilv_free(dir);
      return false;
    }
    auto getDesc = (LV2UI_DescriptorFunction)dlsym(uiLib, "lv2ui_descriptor");
    for (uint32_t i = 0; getDesc; i++) {
      const LV2UI_Descriptor *d = getDesc(i);
      if (!d) break;
      if (uiUri == d->URI) {
        uiDesc = d;
        break;
      }
    }
    if (!uiDesc) {
      if (dir) L.lilv_free(dir);
      return false;
    }
    static LV2UI_Resize resize;
    resize.handle = this;
    resize.ui_resize = uiResize;
    LV2_Feature fParent{LV2_UI__parent, parent};
    LV2_Feature fResize{LV2_UI__resize, &resize};
    LV2_Feature fInstance{LV2_INSTANCE_ACCESS_URI, inst->lv2_handle};
    LV2_Feature fIdle{LV2_UI__idleInterface, nullptr};
    const LV2_Feature *uiFeatures[] = {&fMap, &fUnmap, &fParent, &fResize, &fInstance, &fIdle, &fOptions, nullptr};
    std::string uriStr = desc.uid;
    uiHandle = uiDesc->instantiate(uiDesc, uriStr.c_str(), dir ? dir : "", uiWrite, this, &uiWidget, uiFeatures);
    if (dir) L.lilv_free(dir);
    if (!uiHandle) return false;
    if (uiDesc->extension_data) uiIdle = (const LV2UI_Idle_Interface *)uiDesc->extension_data(LV2_UI__idleInterface);
    if (uiIdle) uiTimer = ui::addTimer(30, [this]() {
      if (uiIdle && uiHandle) uiIdle->idle(uiHandle);
    });
    // the UI hears every control as it stands
    for (auto &p : ports)
      if (p.kind == Port::Control && uiDesc->port_event)
        uiDesc->port_event(uiHandle, p.index, sizeof(float), 0, &controls[p.index]);
    width = uiWidth;
    height = uiHeight;
    return true;
  }
  void editorClose() override {
    if (uiTimer) ui::removeTimer(uiTimer);
    uiTimer = 0;
    if (uiHandle && uiDesc && uiDesc->cleanup) uiDesc->cleanup(uiHandle);
    uiHandle = nullptr;
    uiDesc = nullptr;
    uiIdle = nullptr;
  }
  bool editorSetSize(int &w, int &h) override {
    uiWidth = w;
    uiHeight = h;
    return uiHandle != nullptr;
  }
  bool editorCanResize() override { return false; }

  // ---- audio thread ----
  void process(hp_slot *s, float *const *in, uint32_t nIn, float *const *out, uint32_t nOut) override {
    auto &c = s->ctl;
    uint32_t frames = std::min<uint32_t>(c.frames, HP_BLOCK);
    if (!active || !inst) {
      for (uint32_t k = 0; k < nOut; k++) memset(out[k], 0, frames * sizeof(float));
      c.status = HP_ST_SILENT;
      return;
    }
    const auto *d = inst->lv2_descriptor;
    {
      Change ch;
      while (pending.pop(ch)) controls[ch.port] = ch.value;
    }
    // MIDI (and where it's wanted, the transport) as an atom sequence
    LV2_URID tSeq = urid(LV2_ATOM__Sequence), tMidi = urid(LV2_MIDI__MidiEvent), tChunk = urid(LV2_ATOM__Chunk);
    if (midiIn >= 0) {
      auto &buf = atomBufs[(size_t)midiIn];
      auto *seq = (LV2_Atom_Sequence *)buf.data();
      seq->atom.type = tSeq;
      seq->atom.size = sizeof(LV2_Atom_Sequence_Body);
      seq->body.unit = 0;
      seq->body.pad = 0;
      uint32_t cap = (uint32_t)buf.size() - sizeof(LV2_Atom);
      uint32_t ne = std::min<uint32_t>(c.n_events, HP_MAX_EVENTS);
      for (uint32_t i = 0; i < ne; i++) {
        const hp_event &ev = s->events[i];
        uint8_t msg[3];
        uint8_t ch = ev.channel & 15;
        uint32_t len = 3;
        switch (ev.type) {
          case HP_EV_NOTE_ON:
            msg[0] = (uint8_t)(0x90 | ch);
            msg[1] = (uint8_t)(ev.key & 127);
            msg[2] = (uint8_t)std::max(1, std::min(127, (int)std::lround(ev.value * 127)));
            break;
          case HP_EV_NOTE_OFF:
            msg[0] = (uint8_t)(0x80 | ch);
            msg[1] = (uint8_t)(ev.key & 127);
            msg[2] = (uint8_t)std::min(127, (int)std::lround(ev.value * 127));
            break;
          case HP_EV_CC:
            msg[0] = (uint8_t)(0xB0 | ch);
            msg[1] = (uint8_t)(ev.key & 127);
            msg[2] = (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127);
            break;
          case HP_EV_BEND: {
            int v = std::max(0, std::min(16383, (int)std::lround((ev.value + 1.f) * 8192.f)));
            msg[0] = (uint8_t)(0xE0 | ch);
            msg[1] = (uint8_t)(v & 127);
            msg[2] = (uint8_t)(v >> 7);
            break;
          }
          case HP_EV_PRESSURE:
            msg[0] = (uint8_t)(0xD0 | ch);
            msg[1] = (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127);
            len = 2;
            break;
          case HP_EV_PROGRAM:
            msg[0] = (uint8_t)(0xC0 | ch);
            msg[1] = (uint8_t)(ev.key & 127);
            len = 2;
            break;
          case HP_EV_ALL_OFF:
            msg[0] = (uint8_t)(0xB0 | ch);
            msg[1] = 123;
            msg[2] = 0;
            break;
          case HP_EV_MIDI:
            msg[0] = (uint8_t)(ev.data & 0xFF);
            msg[1] = (uint8_t)((ev.data >> 8) & 0x7F);
            msg[2] = (uint8_t)((ev.data >> 16) & 0x7F);
            break;
          default: continue;
        }
        uint32_t need = (uint32_t)sizeof(LV2_Atom_Event) + len;
        if (seq->atom.size + lv2_atom_pad_size(need) > cap) break;
        auto *e = (LV2_Atom_Event *)((uint8_t *)LV2_ATOM_BODY(&seq->atom) + seq->atom.size);
        e->time.frames = std::min<uint32_t>(ev.offset, frames - 1);
        e->body.type = tMidi;
        e->body.size = len;
        memcpy(LV2_ATOM_BODY(&e->body), msg, len);
        seq->atom.size += lv2_atom_pad_size(need);
      }
    }
    for (size_t k = 0; k < atomBufs.size(); k++) {
      if (atomBufs[k].empty() || ports[k].input) continue;
      auto *a = (LV2_Atom *)atomBufs[k].data();
      a->type = tChunk;
      a->size = (uint32_t)atomBufs[k].size() - sizeof(LV2_Atom);
    }
    // parameter changes at their frames: the block is run in pieces between them
    uint32_t np = std::min<uint32_t>(c.n_params, HP_MAX_PARAMS);
    uint32_t done = 0, ip = 0;
    std::vector<float> zero;
    while (done < frames) {
      while (ip < np && s->params[ip].offset <= done) {
        auto &p = s->params[ip++];
        if (p.index < paramPorts.size()) controls[paramPorts[p.index]] = plain(paramPorts[p.index], p.value);
      }
      uint32_t until = frames;
      if (ip < np) until = std::max(done + 1, std::min<uint32_t>(frames, s->params[ip].offset));
      for (size_t k = 0; k < audioIn.size(); k++)
        d->connect_port(inst->lv2_handle, audioIn[k], k < nIn ? in[k] + done : (zero.resize(HP_BLOCK, 0), zero.data()));
      for (size_t k = 0; k < audioOut.size(); k++) {
        static thread_local float scratch[HP_BLOCK];
        d->connect_port(inst->lv2_handle, audioOut[k], k < nOut ? out[k] + done : scratch);
      }
      d->run(inst->lv2_handle, until - done);
      // (later pieces of the block hear no MIDI twice: the sequence is emptied after the first)
      if (midiIn >= 0) {
        auto *seq = (LV2_Atom_Sequence *)atomBufs[(size_t)midiIn].data();
        seq->atom.size = sizeof(LV2_Atom_Sequence_Body);
      }
      done = until;
    }
    for (uint32_t k = (uint32_t)audioOut.size(); k < nOut; k++) memset(out[k], 0, frames * sizeof(float));
    // work the plugin asked for that has been done: its responses
    if (worker && worker->work_response) {
      std::vector<std::string> rs;
      {
        std::unique_lock<std::mutex> g(workLock, std::try_to_lock);
        if (g.owns_lock()) rs.swap(responses);
      }
      for (auto &r : rs) worker->work_response(inst->lv2_handle, (uint32_t)r.size(), r.data());
      if (worker->end_run) worker->end_run(inst->lv2_handle);
    }
    c.status = HP_ST_OK;
    c.sleep = 0;
    c.latency = latency();
    c.out_n_events = 0;
    c.out_n_params = 0;
  }
};

namespace {

class Lv2Format final : public Format {
 public:
  const char *id() const override { return "lv2"; }
  bool scan(const std::string &path, std::vector<PluginDesc> &found, std::string &error) override {
    if (!ready(error)) return false;
    for (auto *pl : pluginsIn(path)) {
      PluginDesc d;
      describe(pl, path, d);
      found.push_back(d);
    }
    return true;
  }
  std::unique_ptr<Instance> load(const std::string &path, const std::string &uid, std::string &error) override {
    if (!ready(error)) return nullptr;
    for (auto *pl : pluginsIn(path)) {
      if (str(L.lilv_plugin_get_uri(pl)) != uid) continue;
      auto inst = std::make_unique<Lv2Instance>();
      if (!inst->setUp(pl, path, error)) return nullptr;
      return inst;
    }
    error = "no plugin " + uid + " in " + path;
    return nullptr;
  }
};

}  // namespace

Format *lv2Format() {
  static Lv2Format f;
  return &f;
}

}  // namespace holo
