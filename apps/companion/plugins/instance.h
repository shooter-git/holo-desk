// holo-plugins: what every format gives the helper. A Format finds plugins in a file and makes
// Instances of them; an Instance is one plugin, loaded, with its sound, parameters, state and editor.
// The helper calls everything on the main thread except process(), which its audio thread calls.
#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "../native/plugin_ipc.h"
#include "common.h"

namespace holo {

struct Bus {
  std::string name;
  int channels = 2;
  bool main = true;
};

/** A plugin as a scan finds it: what the catalog lists. */
struct PluginDesc {
  std::string format;   // vst3, clap, au, lv2 (or a module's own)
  std::string uid;      // the format's own identity (VST3 class id, CLAP id, AU type:subtype:manufacturer, LV2 URI)
  std::string name, vendor, version;
  std::string kind;     // instrument, effect, midi
  std::string path;     // the file or bundle it's in
  std::string category; // the format's own words for what it is
  std::vector<Bus> ins, outs;
  bool midiIn = false, midiOut = false, editor = false, offline = false, noteExpression = false;
  bool realtimeOnly = false;
  std::vector<std::string> archs;
  Json extra = Json::object(); // anything else the format knows (a VST2 it replaces…)

  Json json() const;
};

struct ParamInfo {
  uint32_t id = 0;   // the format's own id (VST3 ParamID, CLAP id, AU parameter id, LV2 port index)
  std::string key;   // what a song names it by: the id as text (LV2: the port's symbol)
  std::string name, unit, group;
  double min = 0, max = 1, def = 0; // plain values
  int steps = 0;                     // 0: continuous
  bool automatable = true, hidden = false, readonly = false, bypass = false;
};

/** What a plugin tells the helper of itself, as it happens (on any thread: the helper sorts it out). */
struct InstanceEvents {
  std::function<void()> dirty;                       // its state changed (an edit in its window, a preset)
  std::function<void()> latencyChanged;
  std::function<void()> paramsChanged;               // its parameter list changed
  std::function<void(uint32_t, double)> paramEdited; // an edit by hand in its window (normalized)
  std::function<void(int, int)> resizeRequest;       // its editor wants this size
  std::function<void()> restartRequest;              // it needs to be activated again
  std::function<void()> mainCallback;                // CLAP: call on_main_thread() soon
};

class Instance {
 public:
  virtual ~Instance() = default;

  PluginDesc desc;
  InstanceEvents events;

  // ---- main thread ----
  virtual bool activate(double rate, uint32_t maxFrames, bool offline, std::string &error) = 0;
  virtual void deactivate() = 0;
  virtual std::vector<ParamInfo> params() = 0;
  /** Normalized 0-1, as it stands. */
  virtual double paramGet(uint32_t index) = 0;
  /** Normalized 0-1: heard from the next block. */
  virtual void paramSet(uint32_t index, double value) = 0;
  virtual std::string paramText(uint32_t index, double value) = 0;
  virtual bool stateGet(std::string &bytes) = 0;
  virtual bool stateSet(const std::string &bytes, std::string &error) = 0;
  virtual uint32_t latency() = 0;
  virtual uint32_t tail() { return 0; }
  /** Called on the main thread when the plugin asked for it (CLAP's request_callback), and now and then. */
  virtual void idle() {}

  // the editor: `parent` is the native window to open into (an HWND, an NSView*, an X11 window id)
  virtual bool hasEditor() { return false; }
  virtual bool editorOpen(void *parent, int &width, int &height) {
    (void)parent;
    (void)width;
    (void)height;
    return false;
  }
  virtual void editorClose() {}
  virtual bool editorCanResize() { return false; }
  /** The host wants this size: the plugin may adjust it (returns what it took). */
  virtual bool editorSetSize(int &width, int &height) {
    (void)width;
    (void)height;
    return false;
  }
  virtual void editorScale(double scale) { (void)scale; }

  // ---- audio thread ----
  /** One block: the slot's events, parameter changes and transport in; its outputs out. */
  virtual void process(hp_slot *slot, float *const *in, uint32_t nIn, float *const *out, uint32_t nOut) = 0;
  /** Audio thread, before process(): the block's settings changed (a reset). */
  virtual void reset() {}
};

class Format {
 public:
  virtual ~Format() = default;
  virtual const char *id() const = 0;
  /** Every plugin in this file or bundle (it may load it: scans run in a process of their own). */
  virtual bool scan(const std::string &path, std::vector<PluginDesc> &found, std::string &error) = 0;
  /** One plugin, loaded and initialized, not yet active. */
  virtual std::unique_ptr<Instance> load(const std::string &path, const std::string &uid, std::string &error) = 0;
};

/** The formats this helper carries. */
std::vector<Format *> formats();
Format *formatById(const std::string &id);

// helpers the formats share
namespace audio {
/** The main thread's id, and whether the caller is on it (CLAP's thread check, VST3's). */
bool onMainThread();
bool onAudioThread();
void markMainThread();
void markAudioThread();
}  // namespace audio

}  // namespace holo
