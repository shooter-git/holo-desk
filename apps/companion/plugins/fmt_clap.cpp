// holo-plugins: CLAP (MIT, free-audio/clap), hosted as its headers define it.
#include <clap/clap.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <map>
#include <mutex>

#include "instance.h"
#include "lib.h"
#include "ui.h"

namespace holo {

namespace {

struct ClapModule {
  Library lib;
  const clap_plugin_entry_t *entry = nullptr;
  const clap_plugin_factory_t *factory = nullptr;
};

// a file's entry is initialized once per helper and kept (plugins may not survive deinit and init again)
std::map<std::string, std::unique_ptr<ClapModule>> modules;

ClapModule *openModule(const std::string &path, std::string &error) {
  auto it = modules.find(path);
  if (it != modules.end()) return it->second.get();
  auto m = std::make_unique<ClapModule>();
  if (!m->lib.open(path, error)) return nullptr;
  m->entry = (const clap_plugin_entry_t *)m->lib.data("clap_entry");
  if (!m->entry) {
    error = "no clap_entry in " + path;
    return nullptr;
  }
  if (!clap_version_is_compatible(m->entry->clap_version)) {
    error = "a CLAP version this host doesn't know";
    return nullptr;
  }
  if (!m->entry->init(path.c_str())) {
    error = "the plugin's entry refused to start";
    return nullptr;
  }
  m->factory = (const clap_plugin_factory_t *)m->entry->get_factory(CLAP_PLUGIN_FACTORY_ID);
  if (!m->factory) {
    error = "no plugin factory";
    return nullptr;
  }
  auto *raw = m.get();
  modules[path] = std::move(m);
  return raw;
}

std::string kindOf(const clap_plugin_descriptor_t *d) {
  bool inst = false, fx = false, midi = false;
  for (const char *const *f = d->features; f && *f; f++) {
    if (!strcmp(*f, CLAP_PLUGIN_FEATURE_INSTRUMENT)) inst = true;
    if (!strcmp(*f, CLAP_PLUGIN_FEATURE_AUDIO_EFFECT)) fx = true;
    if (!strcmp(*f, CLAP_PLUGIN_FEATURE_NOTE_EFFECT)) midi = true;
    if (!strcmp(*f, CLAP_PLUGIN_FEATURE_NOTE_DETECTOR)) midi = true;
  }
  return inst ? "instrument" : midi && !fx ? "midi" : "effect";
}

// ---- the input and output event lists of a block ----

struct EventStore {
  // every event of a block, each in a union big enough for any of the kinds we send
  union Any {
    clap_event_header_t header;
    clap_event_note_t note;
    clap_event_midi_t midi;
    clap_event_param_value_t param;
    clap_event_transport_t transport;
  };
  Any items[HP_MAX_EVENTS + HP_MAX_PARAMS + 64];
  uint32_t count = 0;
};

uint32_t CLAP_ABI inSize(const clap_input_events_t *list) { return ((const EventStore *)list->ctx)->count; }
const clap_event_header_t *CLAP_ABI inGet(const clap_input_events_t *list, uint32_t index) {
  auto *s = (const EventStore *)list->ctx;
  return index < s->count ? &s->items[index].header : nullptr;
}

}  // namespace

class ClapInstance final : public Instance {
 public:
  ClapModule *module = nullptr;
  const clap_plugin_t *plugin = nullptr;
  clap_host_t host{};
  const clap_plugin_params_t *extParams = nullptr;
  const clap_plugin_state_t *extState = nullptr;
  const clap_plugin_latency_t *extLatency = nullptr;
  const clap_plugin_tail_t *extTail = nullptr;
  const clap_plugin_gui_t *extGui = nullptr;
  const clap_plugin_audio_ports_t *extAudio = nullptr;
  const clap_plugin_note_ports_t *extNotes = nullptr;
  const clap_plugin_timer_support_t *extTimer = nullptr;
  const clap_plugin_posix_fd_support_t *extFd = nullptr;
  const clap_plugin_render_t *extRender = nullptr;

  bool active = false, processing = false, guiCreated = false;
  const char *guiApi = nullptr;
  double rate = 48000;
  int64_t steady = 0;
  std::atomic<uint32_t> latencyNow{0};
  bool noteDialectClap = true, noteDialectMidi = false;
  uint32_t noteDialectPrefer = CLAP_NOTE_DIALECT_CLAP;

  std::vector<clap_param_info_t> paramList;
  std::map<clap_id, uint32_t> paramIndex;
  struct Change {
    uint32_t index;
    double value;
  };
  Ring<Change, 1024> pending;
  std::vector<double> pendingValue;  // what was set by hand and not yet heard (NAN: none)

  std::map<clap_id, int> timers;  // the plugin's timer id → the loop's
  std::map<int, int> fds;         // fd → the loop's

  // per block, audio thread
  EventStore inStore;
  clap_event_transport_t transportEv{};
  clap_input_events_t inEvents{&inStore, inSize, inGet};
  clap_output_events_t outEvents{};
  hp_slot *outSlot = nullptr;
  std::vector<clap_audio_buffer_t> inBufs, outBufs;
  std::vector<std::vector<float *>> inPtrs, outPtrs;
  std::vector<float> silence;
  std::vector<std::vector<float>> scratch;

  ~ClapInstance() override {
    if (!plugin) return;
    if (guiCreated && extGui) extGui->destroy(plugin);
    deactivate();
    for (auto &t : timers) ui::removeTimer(t.second);
    for (auto &f : fds) ui::removeFd(f.second);
    plugin->destroy(plugin);
  }

  // ---- the host the plugin sees ----
  static ClapInstance *of(const clap_host_t *h) { return (ClapInstance *)h->host_data; }

  static void CLAP_ABI hostLog(const clap_host_t *h, clap_log_severity sev, const char *msg) {
    (void)h;
    if (sev >= CLAP_LOG_WARNING) logf("clap: %s", msg ? msg : "");
  }
  static bool CLAP_ABI isMain(const clap_host_t *) { return audio::onMainThread(); }
  static bool CLAP_ABI isAudio(const clap_host_t *) { return audio::onAudioThread(); }
  static void CLAP_ABI paramsRescan(const clap_host_t *h, clap_param_rescan_flags) {
    auto *self = of(h);
    self->loadParams();
    if (self->events.paramsChanged) self->events.paramsChanged();
  }
  static void CLAP_ABI paramsClear(const clap_host_t *, clap_id, clap_param_clear_flags) {}
  static void CLAP_ABI paramsFlush(const clap_host_t *h) {
    // we process every block the Engine plays, so pending changes are taken soon enough
    (void)h;
  }
  static void CLAP_ABI stateDirty(const clap_host_t *h) {
    auto *self = of(h);
    if (self->events.dirty) self->events.dirty();
  }
  static void CLAP_ABI latencyChanged(const clap_host_t *h) {
    auto *self = of(h);
    if (self->events.latencyChanged) self->events.latencyChanged();
  }
  static void CLAP_ABI tailChanged(const clap_host_t *) {}
  static void CLAP_ABI guiHintsChanged(const clap_host_t *) {}
  static bool CLAP_ABI guiRequestResize(const clap_host_t *h, uint32_t w, uint32_t hgt) {
    auto *self = of(h);
    if (self->events.resizeRequest) self->events.resizeRequest((int)w, (int)hgt);
    return true;
  }
  static bool CLAP_ABI guiRequestShow(const clap_host_t *) { return false; }
  static bool CLAP_ABI guiRequestHide(const clap_host_t *) { return false; }
  static void CLAP_ABI guiClosed(const clap_host_t *, bool) {}
  static bool CLAP_ABI timerRegister(const clap_host_t *h, uint32_t ms, clap_id *id) {
    auto *self = of(h);
    static clap_id next = 1;
    clap_id mine = next++;
    int loopId = ui::addTimer(ms < 10 ? 10 : ms, [self, mine]() {
      if (self->extTimer) self->extTimer->on_timer(self->plugin, mine);
    });
    self->timers[mine] = loopId;
    *id = mine;
    return true;
  }
  static bool CLAP_ABI timerUnregister(const clap_host_t *h, clap_id id) {
    auto *self = of(h);
    auto it = self->timers.find(id);
    if (it == self->timers.end()) return false;
    ui::removeTimer(it->second);
    self->timers.erase(it);
    return true;
  }
  static bool CLAP_ABI fdRegister(const clap_host_t *h, int fd, clap_posix_fd_flags_t flags) {
    auto *self = of(h);
    int loopId = ui::addFd(fd, (int)flags, [self](int f, int fl) {
      if (self->extFd) self->extFd->on_fd(self->plugin, f, (clap_posix_fd_flags_t)fl);
    });
    self->fds[fd] = loopId;
    return true;
  }
  static bool CLAP_ABI fdModify(const clap_host_t *h, int fd, clap_posix_fd_flags_t flags) {
    fdUnregister(h, fd);
    return fdRegister(h, fd, flags);
  }
  static bool CLAP_ABI fdUnregister(const clap_host_t *h, int fd) {
    auto *self = of(h);
    auto it = self->fds.find(fd);
    if (it == self->fds.end()) return false;
    ui::removeFd(it->second);
    self->fds.erase(it);
    return true;
  }
  static uint32_t CLAP_ABI notesDialects(const clap_host_t *) {
    return CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
  }
  static void CLAP_ABI notesRescan(const clap_host_t *h, uint32_t) { of(h)->readNotePorts(); }
  static bool CLAP_ABI audioRescanSupported(const clap_host_t *, uint32_t) { return true; }
  static void CLAP_ABI audioRescan(const clap_host_t *h, uint32_t) {
    auto *self = of(h);
    if (self->events.restartRequest) self->events.restartRequest();
  }

  static const void *CLAP_ABI getExtension(const clap_host_t *h, const char *id) {
    (void)h;
    static const clap_host_log_t log{hostLog};
    static const clap_host_thread_check_t threads{isMain, isAudio};
    static const clap_host_params_t params{paramsRescan, paramsClear, paramsFlush};
    static const clap_host_state_t state{stateDirty};
    static const clap_host_latency_t latency{latencyChanged};
    static const clap_host_tail_t tail{tailChanged};
    static const clap_host_gui_t gui{guiHintsChanged, guiRequestResize, guiRequestShow, guiRequestHide, guiClosed};
    static const clap_host_timer_support_t timer{timerRegister, timerUnregister};
    static const clap_host_posix_fd_support_t fd{fdRegister, fdModify, fdUnregister};
    static const clap_host_note_ports_t notes{notesDialects, notesRescan};
    static const clap_host_audio_ports_t audioPorts{audioRescanSupported, audioRescan};
    if (!strcmp(id, CLAP_EXT_LOG)) return &log;
    if (!strcmp(id, CLAP_EXT_THREAD_CHECK)) return &threads;
    if (!strcmp(id, CLAP_EXT_PARAMS)) return &params;
    if (!strcmp(id, CLAP_EXT_STATE)) return &state;
    if (!strcmp(id, CLAP_EXT_LATENCY)) return &latency;
    if (!strcmp(id, CLAP_EXT_TAIL)) return &tail;
    if (!strcmp(id, CLAP_EXT_GUI)) return &gui;
    if (!strcmp(id, CLAP_EXT_TIMER_SUPPORT)) return &timer;
#if !defined(_WIN32)
    if (!strcmp(id, CLAP_EXT_POSIX_FD_SUPPORT)) return &fd;
#endif
    if (!strcmp(id, CLAP_EXT_NOTE_PORTS)) return &notes;
    if (!strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &audioPorts;
    return nullptr;
  }
  static void CLAP_ABI requestRestart(const clap_host_t *h) {
    auto *self = of(h);
    if (self->events.restartRequest) self->events.restartRequest();
  }
  static void CLAP_ABI requestProcess(const clap_host_t *) {}
  static void CLAP_ABI requestCallback(const clap_host_t *h) {
    auto *self = of(h);
    if (self->events.mainCallback) self->events.mainCallback();
  }

  static bool CLAP_ABI pushOut(const clap_output_events_t *list, const clap_event_header_t *ev) {
    auto *self = (ClapInstance *)list->ctx;
    hp_slot *s = self->outSlot;
    if (!s || ev->space_id != CLAP_CORE_EVENT_SPACE_ID) return true;
    auto &c = s->ctl;
    if (ev->type == CLAP_EVENT_PARAM_VALUE) {
      auto *p = (const clap_event_param_value_t *)ev;
      auto it = self->paramIndex.find(p->param_id);
      if (it != self->paramIndex.end() && c.out_n_params < HP_MAX_OUT_PARAMS) {
        auto &info = self->paramList[it->second];
        double span = info.max_value - info.min_value;
        hp_param &o = s->out_params[c.out_n_params++];
        o.offset = ev->time;
        o.index = it->second;
        o.value = span > 0 ? (p->value - info.min_value) / span : 0;
      }
    } else if (c.out_n_events < HP_MAX_OUT_EVENTS) {
      hp_event &o = s->out_events[c.out_n_events];
      memset(&o, 0, sizeof o);
      o.offset = ev->time;
      o.note_id = -1;
      if (ev->type == CLAP_EVENT_NOTE_ON || ev->type == CLAP_EVENT_NOTE_OFF) {
        auto *n = (const clap_event_note_t *)ev;
        o.type = ev->type == CLAP_EVENT_NOTE_ON ? HP_EV_NOTE_ON : HP_EV_NOTE_OFF;
        o.channel = (uint8_t)(n->channel < 0 ? 0 : n->channel);
        o.key = (uint16_t)(n->key < 0 ? 0 : n->key);
        o.value = (float)n->velocity;
        o.note_id = n->note_id;
        c.out_n_events++;
      } else if (ev->type == CLAP_EVENT_MIDI) {
        auto *m = (const clap_event_midi_t *)ev;
        o.type = HP_EV_MIDI;
        o.data = (uint32_t)m->data[0] | (uint32_t)m->data[1] << 8 | (uint32_t)m->data[2] << 16;
        c.out_n_events++;
      }
    }
    return true;
  }

  bool setUp(ClapModule *m, const std::string &uid, std::string &error) {
    module = m;
    host.clap_version = CLAP_VERSION;
    host.host_data = this;
    host.name = "HO[LO] Engine";
    host.vendor = "HO[LO] Desk";
    host.url = "https://github.com/shooter-git/holo-desk";
    host.version = "1";
    host.get_extension = getExtension;
    host.request_restart = requestRestart;
    host.request_process = requestProcess;
    host.request_callback = requestCallback;
    outEvents.ctx = this;
    outEvents.try_push = pushOut;
    plugin = m->factory->create_plugin(m->factory, &host, uid.c_str());
    if (!plugin) {
      error = "the factory made no plugin for " + uid;
      return false;
    }
    if (!plugin->init(plugin)) {
      plugin->destroy(plugin);
      plugin = nullptr;
      error = "the plugin didn't start";
      return false;
    }
    auto ext = [&](const char *id) { return plugin->get_extension(plugin, id); };
    extParams = (const clap_plugin_params_t *)ext(CLAP_EXT_PARAMS);
    extState = (const clap_plugin_state_t *)ext(CLAP_EXT_STATE);
    extLatency = (const clap_plugin_latency_t *)ext(CLAP_EXT_LATENCY);
    extTail = (const clap_plugin_tail_t *)ext(CLAP_EXT_TAIL);
    extGui = (const clap_plugin_gui_t *)ext(CLAP_EXT_GUI);
    extAudio = (const clap_plugin_audio_ports_t *)ext(CLAP_EXT_AUDIO_PORTS);
    extNotes = (const clap_plugin_note_ports_t *)ext(CLAP_EXT_NOTE_PORTS);
    extTimer = (const clap_plugin_timer_support_t *)ext(CLAP_EXT_TIMER_SUPPORT);
    extFd = (const clap_plugin_posix_fd_support_t *)ext(CLAP_EXT_POSIX_FD_SUPPORT);
    extRender = (const clap_plugin_render_t *)ext(CLAP_EXT_RENDER);
    describe(desc, plugin->desc, extAudio, extNotes, extGui, extRender, plugin);
    readNotePorts();
    loadParams();
    return true;
  }

  static void describe(PluginDesc &d, const clap_plugin_descriptor_t *pd, const clap_plugin_audio_ports_t *audio,
                       const clap_plugin_note_ports_t *notes, const clap_plugin_gui_t *gui,
                       const clap_plugin_render_t *render, const clap_plugin_t *plugin) {
    d.format = "clap";
    d.uid = pd->id ? pd->id : "";
    d.name = pd->name ? pd->name : d.uid;
    d.vendor = pd->vendor ? pd->vendor : "";
    d.version = pd->version ? pd->version : "";
    d.kind = kindOf(pd);
    std::string cat;
    for (const char *const *f = pd->features; f && *f; f++) cat += (cat.empty() ? "" : ",") + std::string(*f);
    d.category = cat;
    if (!plugin) return;
    d.ins.clear();
    d.outs.clear();
    if (audio) {
      for (int dir = 0; dir < 2; dir++) {
        uint32_t n = audio->count(plugin, dir == 0);
        for (uint32_t i = 0; i < n; i++) {
          clap_audio_port_info_t info{};
          if (!audio->get(plugin, i, dir == 0, &info)) continue;
          Bus b;
          b.name = info.name;
          b.channels = (int)info.channel_count;
          b.main = (info.flags & CLAP_AUDIO_PORT_IS_MAIN) != 0;
          (dir == 0 ? d.ins : d.outs).push_back(b);
        }
      }
    }
    if (notes) {
      d.midiIn = notes->count(plugin, true) > 0;
      d.midiOut = notes->count(plugin, false) > 0;
    }
    d.editor = gui != nullptr;
    d.offline = true;
    if (render && render->has_hard_realtime_requirement && render->has_hard_realtime_requirement(plugin))
      d.realtimeOnly = true;
  }

  void readNotePorts() {
    noteDialectClap = true;
    noteDialectMidi = false;
    noteDialectPrefer = CLAP_NOTE_DIALECT_CLAP;
    if (!extNotes || extNotes->count(plugin, true) == 0) return;
    clap_note_port_info_t info{};
    if (!extNotes->get(plugin, 0, true, &info)) return;
    noteDialectClap = (info.supported_dialects & CLAP_NOTE_DIALECT_CLAP) != 0;
    noteDialectMidi = (info.supported_dialects & (CLAP_NOTE_DIALECT_MIDI | CLAP_NOTE_DIALECT_MIDI_MPE)) != 0;
    noteDialectPrefer = info.preferred_dialect;
  }

  void loadParams() {
    paramList.clear();
    paramIndex.clear();
    if (!extParams) return;
    uint32_t n = extParams->count(plugin);
    for (uint32_t i = 0; i < n; i++) {
      clap_param_info_t info{};
      if (!extParams->get_info(plugin, i, &info)) continue;
      paramIndex[info.id] = (uint32_t)paramList.size();
      paramList.push_back(info);
    }
    pendingValue.assign(paramList.size(), NAN);
  }

  // ---- Instance ----
  bool activate(double r, uint32_t maxFrames, bool offline, std::string &error) override {
    deactivate();
    rate = r;
    if (extRender && extRender->set) extRender->set(plugin, offline ? CLAP_RENDER_OFFLINE : CLAP_RENDER_REALTIME);
    if (!plugin->activate(plugin, rate, 1, maxFrames)) {
      error = "the plugin couldn't start at this rate";
      return false;
    }
    active = true;
    latencyNow = extLatency ? extLatency->get(plugin) : 0;
    prepareBuffers();
    return true;
  }

  void prepareBuffers() {
    auto ports = [&](bool input, std::vector<clap_audio_buffer_t> &bufs, std::vector<std::vector<float *>> &ptrs) {
      bufs.clear();
      ptrs.clear();
      uint32_t n = extAudio ? extAudio->count(plugin, input) : 0;
      for (uint32_t i = 0; i < n; i++) {
        clap_audio_port_info_t info{};
        if (!extAudio->get(plugin, i, input, &info)) continue;
        ptrs.emplace_back(info.channel_count, nullptr);
        clap_audio_buffer_t b{};
        b.channel_count = info.channel_count;
        bufs.push_back(b);
      }
      for (size_t i = 0; i < bufs.size(); i++) bufs[i].data32 = ptrs[i].data();
    };
    ports(true, inBufs, inPtrs);
    ports(false, outBufs, outPtrs);
    silence.assign(HP_BLOCK, 0.f);
    size_t outs = 0;
    for (auto &p : outPtrs) outs += p.size();
    scratch.assign(outs + 4, std::vector<float>(HP_BLOCK, 0.f));
  }

  void deactivate() override {
    if (!active) return;
    if (processing) {
      plugin->stop_processing(plugin);
      processing = false;
    }
    plugin->deactivate(plugin);
    active = false;
  }

  std::vector<ParamInfo> params() override {
    std::vector<ParamInfo> out;
    for (auto &p : paramList) {
      ParamInfo i;
      i.id = p.id;
      i.key = std::to_string(p.id);
      i.name = p.name;
      i.group = p.module;
      i.min = p.min_value;
      i.max = p.max_value;
      i.def = p.default_value;
      i.steps = (p.flags & CLAP_PARAM_IS_STEPPED) ? (int)std::lround(p.max_value - p.min_value) : 0;
      i.automatable = (p.flags & CLAP_PARAM_IS_AUTOMATABLE) != 0;
      i.hidden = (p.flags & CLAP_PARAM_IS_HIDDEN) != 0;
      i.readonly = (p.flags & CLAP_PARAM_IS_READONLY) != 0;
      i.bypass = (p.flags & CLAP_PARAM_IS_BYPASS) != 0;
      out.push_back(i);
    }
    return out;
  }

  double toNorm(uint32_t index, double plain) const {
    auto &p = paramList[index];
    double span = p.max_value - p.min_value;
    return span > 0 ? std::min(1.0, std::max(0.0, (plain - p.min_value) / span)) : 0;
  }
  double toPlain(uint32_t index, double norm) const {
    auto &p = paramList[index];
    double v = p.min_value + std::min(1.0, std::max(0.0, norm)) * (p.max_value - p.min_value);
    if (p.flags & CLAP_PARAM_IS_STEPPED) v = std::round(v);
    return v;
  }

  double paramGet(uint32_t index) override {
    if (index >= paramList.size()) return 0;
    if (!std::isnan(pendingValue[index])) return pendingValue[index];
    double v = 0;
    if (extParams && extParams->get_value(plugin, paramList[index].id, &v)) return toNorm(index, v);
    return toNorm(index, paramList[index].default_value);
  }

  void paramSet(uint32_t index, double value) override {
    if (index >= paramList.size()) return;
    pendingValue[index] = value;
    pending.push({index, value});
    if (!active && extParams && extParams->flush) {
      // not playing: the plugin takes it now
      inStore.count = 0;
      Change c;
      while (pending.pop(c)) addParam(c.index, c.value, 0);
      extParams->flush(plugin, &inEvents, &outEvents);
      inStore.count = 0;
      std::fill(pendingValue.begin(), pendingValue.end(), NAN);
    }
  }

  std::string paramText(uint32_t index, double value) override {
    if (index >= paramList.size()) return "";
    double plain = toPlain(index, value);
    char buf[256] = {0};
    if (extParams && extParams->value_to_text && extParams->value_to_text(plugin, paramList[index].id, plain, buf, sizeof buf))
      return buf;
    snprintf(buf, sizeof buf, "%g", plain);
    return buf;
  }

  struct Writer {
    std::string *out;
  };
  static int64_t CLAP_ABI streamWrite(const clap_ostream_t *s, const void *buf, uint64_t size) {
    ((Writer *)s->ctx)->out->append((const char *)buf, (size_t)size);
    return (int64_t)size;
  }
  struct Reader {
    const std::string *in;
    size_t at;
  };
  static int64_t CLAP_ABI streamRead(const clap_istream_t *s, void *buf, uint64_t size) {
    auto *r = (Reader *)s->ctx;
    size_t n = std::min((size_t)size, r->in->size() - r->at);
    memcpy(buf, r->in->data() + r->at, n);
    r->at += n;
    return (int64_t)n;
  }

  bool stateGet(std::string &bytes) override {
    bytes.clear();
    if (!extState) return false;
    Writer w{&bytes};
    clap_ostream_t s{&w, streamWrite};
    return extState->save(plugin, &s);
  }

  bool stateSet(const std::string &bytes, std::string &error) override {
    if (!extState) {
      error = "this plugin keeps no state";
      return false;
    }
    Reader r{&bytes, 0};
    clap_istream_t s{&r, streamRead};
    if (!extState->load(plugin, &s)) {
      error = "the plugin refused its state";
      return false;
    }
    std::fill(pendingValue.begin(), pendingValue.end(), NAN);
    return true;
  }

  uint32_t latency() override {
    if (extLatency && active) latencyNow = extLatency->get(plugin);
    return latencyNow;
  }
  uint32_t tail() override { return extTail ? extTail->get(plugin) : 0; }
  void idle() override { plugin->on_main_thread(plugin); }

  // ---- editor ----
  const char *windowApi() const {
#if defined(_WIN32)
    return CLAP_WINDOW_API_WIN32;
#elif defined(__APPLE__)
    return CLAP_WINDOW_API_COCOA;
#else
    return CLAP_WINDOW_API_X11;
#endif
  }
  bool hasEditor() override { return extGui && extGui->is_api_supported(plugin, windowApi(), false); }
  bool editorOpen(void *parent, int &width, int &height) override {
    if (!hasEditor()) return false;
    if (!guiCreated) {
      if (!extGui->create(plugin, windowApi(), false)) return false;
      guiCreated = true;
    }
    clap_window_t w{};
    w.api = windowApi();
#if defined(_WIN32)
    w.win32 = parent;
#elif defined(__APPLE__)
    w.cocoa = parent;
#else
    w.x11 = (clap_xwnd)(uintptr_t)parent;
#endif
    if (!extGui->set_parent(plugin, &w)) return false;
    uint32_t pw = 0, ph = 0;
    if (extGui->get_size(plugin, &pw, &ph)) {
      width = (int)pw;
      height = (int)ph;
    }
    extGui->show(plugin);
    return true;
  }
  void editorClose() override {
    if (!guiCreated) return;
    extGui->hide(plugin);
    extGui->destroy(plugin);
    guiCreated = false;
  }
  bool editorCanResize() override { return guiCreated && extGui->can_resize(plugin); }
  bool editorSetSize(int &width, int &height) override {
    if (!guiCreated) return false;
    uint32_t w = (uint32_t)std::max(1, width), h = (uint32_t)std::max(1, height);
    if (extGui->can_resize(plugin)) {
      extGui->adjust_size(plugin, &w, &h);
      if (!extGui->set_size(plugin, w, h)) return false;
    } else if (!extGui->get_size(plugin, &w, &h))
      return false;
    width = (int)w;
    height = (int)h;
    return true;
  }
  void editorScale(double scale) override {
    if (guiCreated) extGui->set_scale(plugin, scale);
  }

  // ---- audio thread ----
  void addParam(uint32_t index, double norm, uint32_t time) {
    if (inStore.count >= sizeof inStore.items / sizeof inStore.items[0]) return;
    auto &e = inStore.items[inStore.count++].param;
    memset(&e, 0, sizeof e);
    e.header.size = sizeof e;
    e.header.time = time;
    e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
    e.header.type = CLAP_EVENT_PARAM_VALUE;
    e.param_id = paramList[index].id;
    e.cookie = paramList[index].cookie;
    e.note_id = -1;
    e.port_index = -1;
    e.channel = -1;
    e.key = -1;
    e.value = toPlain(index, norm);
  }

  void addMidi(uint32_t time, uint8_t a, uint8_t b, uint8_t c) {
    if (!noteDialectMidi || inStore.count >= sizeof inStore.items / sizeof inStore.items[0]) return;
    auto &e = inStore.items[inStore.count++].midi;
    memset(&e, 0, sizeof e);
    e.header.size = sizeof e;
    e.header.time = time;
    e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
    e.header.type = CLAP_EVENT_MIDI;
    e.port_index = 0;
    e.data[0] = a;
    e.data[1] = b;
    e.data[2] = c;
  }

  void addEvent(const hp_event &ev) {
    if (inStore.count >= sizeof inStore.items / sizeof inStore.items[0]) return;
    uint32_t t = ev.offset;
    uint8_t ch = ev.channel & 15;
    bool asClap = noteDialectClap && (noteDialectPrefer == CLAP_NOTE_DIALECT_CLAP || !noteDialectMidi);
    switch (ev.type) {
      case HP_EV_NOTE_ON:
      case HP_EV_NOTE_OFF:
        if (asClap) {
          auto &e = inStore.items[inStore.count++].note;
          memset(&e, 0, sizeof e);
          e.header.size = sizeof e;
          e.header.time = t;
          e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
          e.header.type = ev.type == HP_EV_NOTE_ON ? CLAP_EVENT_NOTE_ON : CLAP_EVENT_NOTE_OFF;
          e.note_id = ev.note_id;
          e.port_index = 0;
          e.channel = ch;
          e.key = ev.key & 127;
          e.velocity = ev.value;
        } else {
          int vel = (int)std::lround(ev.value * 127);
          if (ev.type == HP_EV_NOTE_ON) addMidi(t, (uint8_t)(0x90 | ch), (uint8_t)(ev.key & 127), (uint8_t)std::max(1, std::min(127, vel)));
          else addMidi(t, (uint8_t)(0x80 | ch), (uint8_t)(ev.key & 127), (uint8_t)std::min(127, vel));
        }
        break;
      case HP_EV_CC:
        addMidi(t, (uint8_t)(0xB0 | ch), (uint8_t)(ev.key & 127), (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127));
        break;
      case HP_EV_BEND: {
        int v = (int)std::lround((std::min(1.f, std::max(-1.f, ev.value)) + 1.f) * 8192.f);
        v = std::max(0, std::min(16383, v));
        addMidi(t, (uint8_t)(0xE0 | ch), (uint8_t)(v & 127), (uint8_t)(v >> 7));
        break;
      }
      case HP_EV_PRESSURE:
        addMidi(t, (uint8_t)(0xD0 | ch), (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127), 0);
        break;
      case HP_EV_POLY:
        addMidi(t, (uint8_t)(0xA0 | ch), (uint8_t)(ev.key & 127), (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127));
        break;
      case HP_EV_PROGRAM: addMidi(t, (uint8_t)(0xC0 | ch), (uint8_t)(ev.key & 127), 0); break;
      case HP_EV_MIDI:
        addMidi(t, (uint8_t)(ev.data & 0xFF), (uint8_t)((ev.data >> 8) & 0x7F), (uint8_t)((ev.data >> 16) & 0x7F));
        break;
      case HP_EV_ALL_OFF:
        if (asClap) {
          auto &e = inStore.items[inStore.count++].note;
          memset(&e, 0, sizeof e);
          e.header.size = sizeof e;
          e.header.time = t;
          e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
          e.header.type = CLAP_EVENT_NOTE_CHOKE;
          e.note_id = -1;
          e.port_index = -1;
          e.channel = -1;
          e.key = -1;
        }
        addMidi(t, (uint8_t)(0xB0 | ch), 123, 0);
        break;
      default: break;
    }
  }

  void process(hp_slot *s, float *const *in, uint32_t nIn, float *const *out, uint32_t nOut) override {
    auto &c = s->ctl;
    uint32_t frames = std::min<uint32_t>(c.frames, HP_BLOCK);
    if (!active) {
      for (uint32_t k = 0; k < nOut; k++) memset(out[k], 0, frames * sizeof(float));
      c.status = HP_ST_SILENT;
      return;
    }
    if (!processing) {
      if (!plugin->start_processing(plugin)) {
        for (uint32_t k = 0; k < nOut; k++) memset(out[k], 0, frames * sizeof(float));
        c.status = HP_ST_SILENT;
        return;
      }
      processing = true;
    }
    if (c.flags & HP_RUN_RESET) plugin->reset(plugin);

    // events: the transport, then the block's notes and parameter changes in time order
    inStore.count = 0;
    {
      auto &tr = c.transport;
      auto &e = transportEv;
      memset(&e, 0, sizeof e);
      e.header.size = sizeof e;
      e.header.time = 0;
      e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
      e.header.type = CLAP_EVENT_TRANSPORT;
      uint32_t f = 0;
      if (tr.flags & HP_TR_TEMPO) f |= CLAP_TRANSPORT_HAS_TEMPO | CLAP_TRANSPORT_HAS_TIME_SIGNATURE | CLAP_TRANSPORT_HAS_BEATS_TIMELINE | CLAP_TRANSPORT_HAS_SECONDS_TIMELINE;
      if (tr.flags & HP_TR_PLAYING) f |= CLAP_TRANSPORT_IS_PLAYING;
      if (tr.flags & HP_TR_RECORDING) f |= CLAP_TRANSPORT_IS_RECORDING;
      if (tr.flags & HP_TR_CYCLE) f |= CLAP_TRANSPORT_IS_LOOP_ACTIVE;
      e.flags = f;
      e.song_pos_beats = (clap_beattime)std::llround(tr.ppq * (double)CLAP_BEATTIME_FACTOR);
      e.song_pos_seconds = (clap_sectime)std::llround(tr.frame / rate * (double)CLAP_SECTIME_FACTOR);
      e.tempo = tr.tempo > 0 ? tr.tempo : 120;
      e.loop_start_beats = (clap_beattime)std::llround(tr.cycle_start * (double)CLAP_BEATTIME_FACTOR);
      e.loop_end_beats = (clap_beattime)std::llround(tr.cycle_end * (double)CLAP_BEATTIME_FACTOR);
      e.bar_start = (clap_beattime)std::llround(tr.bar_ppq * (double)CLAP_BEATTIME_FACTOR);
      e.tsig_num = (uint16_t)(tr.num > 0 ? tr.num : 4);
      e.tsig_denom = (uint16_t)(tr.den > 0 ? tr.den : 4);
      double beatsPerBar = e.tsig_num * 4.0 / e.tsig_denom;
      e.bar_number = (int32_t)std::floor(tr.bar_ppq / beatsPerBar);
    }
    {
      Change ch;
      while (pending.pop(ch)) addParam(ch.index, ch.value, 0);
    }
    uint32_t ne = std::min<uint32_t>(c.n_events, HP_MAX_EVENTS), np = std::min<uint32_t>(c.n_params, HP_MAX_PARAMS);
    uint32_t ie = 0, ip = 0;
    while (ie < ne || ip < np) {
      bool takeParam = ip < np && (ie >= ne || s->params[ip].offset <= s->events[ie].offset);
      if (takeParam) {
        auto &p = s->params[ip++];
        if (p.index < paramList.size()) addParam(p.index, p.value, std::min<uint32_t>(p.offset, frames - 1));
      } else {
        hp_event ev = s->events[ie++];
        ev.offset = std::min<uint32_t>(ev.offset, frames - 1);
        addEvent(ev);
      }
    }

    // audio: HO[LO]'s channels in order across the plugin's ports
    uint32_t k = 0;
    for (auto &p : inPtrs)
      for (auto &ptr : p) ptr = k < nIn ? in[k++] : silence.data();
    k = 0;
    size_t sc = 0;
    for (auto &p : outPtrs)
      for (auto &ptr : p) ptr = k < nOut ? out[k++] : scratch[sc++ % scratch.size()].data();
    for (auto &b : inBufs) {
      b.latency = 0;
      b.constant_mask = 0;
    }
    for (auto &b : outBufs) {
      b.latency = 0;
      b.constant_mask = 0;
    }

    clap_process_t pr{};
    pr.steady_time = steady;
    pr.frames_count = frames;
    pr.transport = &transportEv;
    pr.audio_inputs = inBufs.data();
    pr.audio_inputs_count = (uint32_t)inBufs.size();
    pr.audio_outputs = outBufs.data();
    pr.audio_outputs_count = (uint32_t)outBufs.size();
    pr.in_events = &inEvents;
    pr.out_events = &outEvents;
    outSlot = s;
    c.out_n_events = 0;
    c.out_n_params = 0;
    clap_process_status st = plugin->process(plugin, &pr);
    outSlot = nullptr;
    steady += frames;
    // anything this plugin doesn't have an output for is silence
    for (uint32_t j = k; j < nOut; j++) memset(out[j], 0, frames * sizeof(float));
    c.status = st == CLAP_PROCESS_ERROR ? HP_ST_ERROR : HP_ST_OK;
    c.sleep = st == CLAP_PROCESS_SLEEP ? 1 : 0;
    c.latency = latencyNow.load();
  }
};

namespace {

class ClapFormat final : public Format {
 public:
  const char *id() const override { return "clap"; }

  bool scan(const std::string &path, std::vector<PluginDesc> &found, std::string &error) override {
    ClapModule *m = openModule(path, error);
    if (!m) return false;
    uint32_t n = m->factory->get_plugin_count(m->factory);
    for (uint32_t i = 0; i < n; i++) {
      const clap_plugin_descriptor_t *d = m->factory->get_plugin_descriptor(m->factory, i);
      if (!d || !d->id) continue;
      // made, to read its ports and editor (a scan runs in a process of its own)
      auto inst = std::make_unique<ClapInstance>();
      std::string err;
      PluginDesc desc;
      if (inst->setUp(m, d->id, err)) desc = inst->desc;
      else ClapInstance::describe(desc, d, nullptr, nullptr, nullptr, nullptr, nullptr);
      desc.path = path;
      desc.archs.push_back(machineArchs(path));
      found.push_back(desc);
    }
    return true;
  }

  std::unique_ptr<Instance> load(const std::string &path, const std::string &uid, std::string &error) override {
    ClapModule *m = openModule(path, error);
    if (!m) return nullptr;
    auto inst = std::make_unique<ClapInstance>();
    if (!inst->setUp(m, uid, error)) return nullptr;
    inst->desc.path = path;
    return inst;
  }
};

}  // namespace

Format *clapFormat() {
  static ClapFormat f;
  return &f;
}

}  // namespace holo
