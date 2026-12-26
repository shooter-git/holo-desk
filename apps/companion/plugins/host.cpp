// holo-plugins host: the instances one helper process runs. Control messages come in on stdin, one
// JSON object a line ({"id": n, "op": …}), and answers and events go out on stdout; a block of sound
// goes through the shared memory (plugin_ipc.h). Started by HO[LO] Engine with
//   holo-plugins host --shm <name> --slots <n>
// and gone when its stdin closes (the Engine went away) or it's told to quit.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <functional>
#include <iostream>
#include <memory>
#include <mutex>
#include <thread>

#include "instance.h"
#include "shm.h"
#include "ui.h"

#if defined(_WIN32)
// clang-format off
#include <windows.h>
#include <avrt.h>
// clang-format on
#elif defined(__APPLE__)
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <pthread.h>
#else
#include <pthread.h>
#include <sched.h>
#endif

namespace holo {

bool encodeJpeg(const std::vector<uint8_t> &rgba, int width, int height, int quality, std::string &out);

namespace {

struct Slot {
  std::unique_ptr<Instance> inst;
  std::atomic<bool> ready{false};
  std::mutex lock;  // the audio thread while it runs the plugin; the main thread while it changes it
  double rate = 48000;
  uint32_t maxFrames = HP_BLOCK;
  bool offline = false;
  ui::Window *window = nullptr;
  bool editor = false;
  std::atomic<bool> wantsCallback{false};
  std::atomic<bool> dirtyPending{false}, latencyPending{false}, paramsPending{false}, restartPending{false};
  std::string title;
};

Shared shared;
std::unique_ptr<Slot[]> slots;
uint32_t slotCount = 0;
std::atomic<bool> running{true};

std::mutex queueLock;
std::deque<std::function<void()>> queue;
/** The Engine's requests, in the order they came (under queueLock). */
std::deque<Json> requests;
/**
 * The request being handled, and whether it's been answered: a plugin's own loop (its dialog, a menu)
 * that starts inside it has it answered there and then (input that opened one has done what it was
 * asked), and not again when it ends.
 */
const Json *current = nullptr;
bool currentAnswered = false;

void post(std::function<void()> fn) {
  {
    std::lock_guard<std::mutex> g(queueLock);
    queue.push_back(std::move(fn));
  }
  ui::wake();
}

void boostThread() {
#if defined(_WIN32)
  DWORD task = 0;
  HANDLE h = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
  if (h) AvSetMmThreadPriority(h, AVRT_PRIORITY_HIGH);
  else SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
#elif defined(__APPLE__)
  pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
  mach_timebase_info_data_t tb;
  mach_timebase_info(&tb);
  double toAbs = (double)tb.denom / (double)tb.numer * 1e6;  // ms → absolute time units
  thread_time_constraint_policy_data_t p;
  p.period = (uint32_t)(2.6 * toAbs);
  p.computation = (uint32_t)(1.0 * toAbs);
  p.constraint = (uint32_t)(2.6 * toAbs);
  p.preemptible = 1;
  thread_policy_set(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY, (thread_policy_t)&p,
                    THREAD_TIME_CONSTRAINT_POLICY_COUNT);
#else
  struct sched_param sp;
  sp.sched_priority = sched_get_priority_min(SCHED_FIFO) + 10;
  pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp);
#endif
}

/**
 * `seen`: the last block asked for before this thread was started. (Read here, on a busy computer, the
 * thread could get going only once the first block had been asked for, and take it for one it had run:
 * the Engine then waited for it, and asked for no other, until it took the helper for hung.)
 */
void audioLoop(uint32_t seen) {
  audio::markAudioThread();
  boostThread();
  hp_header *h = shared.header();
  float *inPtrs[HP_MAX_IN];
  float *outPtrs[HP_MAX_OUT];
  while (running.load()) {
    if (!waitGo(shared, seen, 500)) continue;
    uint32_t go = __atomic_load_n((uint32_t *)&h->go, __ATOMIC_ACQUIRE);
    seen = go;
    __atomic_add_fetch((uint32_t *)&h->beat, 1, __ATOMIC_RELEASE);
    uint32_t nJobs = std::min<uint32_t>(h->n_jobs, HP_MAX_SLOTS);
    hp_slot *prev = nullptr;
    for (uint32_t j = 0; j < nJobs; j++) {
      uint32_t i = h->jobs[j];
      if (i >= slotCount) continue;
      hp_slot *s = hp_slot_at(shared.base, i);
      auto &c = s->ctl;
      if (h->chain[j] && prev) {
        uint32_t n = std::min<uint32_t>(2, std::min<uint32_t>(prev->ctl.out_channels, HP_MAX_IN));
        for (uint32_t k = 0; k < n; k++) memcpy(s->in[k], prev->out[k], sizeof s->in[k]);
        c.in_channels = std::max<uint32_t>(c.in_channels, n);
      }
      uint32_t nIn = std::min<uint32_t>(c.in_channels, HP_MAX_IN);
      uint32_t nOut = std::min<uint32_t>(c.out_channels, HP_MAX_OUT);
      uint32_t frames = std::min<uint32_t>(c.frames, HP_BLOCK);
      for (uint32_t k = 0; k < nIn; k++) inPtrs[k] = s->in[k];
      for (uint32_t k = 0; k < nOut; k++) outPtrs[k] = s->out[k];
      Slot &slot = slots[i];
      bool ran = false;
      if (slot.ready.load(std::memory_order_acquire) && slot.lock.try_lock()) {
        if (slot.inst) {
          if (c.flags & HP_RUN_BYPASS) {
            for (uint32_t k = 0; k < nOut; k++) {
              if (k < nIn) memcpy(outPtrs[k], inPtrs[k], frames * sizeof(float));
              else memset(outPtrs[k], 0, frames * sizeof(float));
            }
            c.status = HP_ST_OK;
          } else
            slot.inst->process(s, inPtrs, nIn, outPtrs, nOut);
          ran = true;
        }
        slot.lock.unlock();
      }
      if (!ran) {
        for (uint32_t k = 0; k < nOut; k++) memset(outPtrs[k], 0, frames * sizeof(float));
        c.status = HP_ST_SILENT;
        c.out_n_events = 0;
        c.out_n_params = 0;
      }
      prev = s;
    }
    signalDone(shared, go);
  }
}

// ---- answers ----

Json reply(const Json &req) {
  Json r = Json::object();
  if (auto id = req.get("id")) r.set("id", *id);
  return r;
}
/** Whether this answer is the one the request gets (the request under way answered early isn't again). */
bool answering(const Json &req) {
  if (&req != current) return true;
  if (currentAnswered) return false;
  currentAnswered = true;
  return true;
}
void ok(const Json &req, Json r = Json::object()) {
  if (!answering(req)) return;
  if (auto id = req.get("id")) r.set("id", *id);
  r.set("ok", true);
  send(r);
}
void err(const Json &req, const std::string &why) {
  if (!answering(req)) return;
  Json r = reply(req);
  r.set("error", why);
  send(r);
}
void event(const char *name, uint32_t slot, Json extra = Json::object()) {
  extra.set("ev", name);
  extra.set("slot", (double)slot);
  send(extra);
}

Json paramsJson(Instance &inst) {
  Json list = Json::array();
  auto ps = inst.params();
  for (uint32_t i = 0; i < ps.size(); i++) {
    auto &p = ps[i];
    double v = inst.paramGet(i);
    Json j = Json::object();
    j.set("index", (double)i);
    j.set("id", (double)p.id);
    j.set("key", p.key);
    j.set("name", p.name);
    if (!p.unit.empty()) j.set("unit", p.unit);
    if (!p.group.empty()) j.set("group", p.group);
    j.set("min", p.min);
    j.set("max", p.max);
    j.set("default", p.max > p.min ? (p.def - p.min) / (p.max - p.min) : 0.0);
    if (p.steps) j.set("steps", (double)p.steps);
    if (!p.automatable) j.set("automatable", false);
    if (p.hidden) j.set("hidden", true);
    if (p.readonly) j.set("readonly", true);
    if (p.bypass) j.set("bypass", true);
    j.set("value", v);
    j.set("text", inst.paramText(i, v));
    list.push(j);
  }
  return list;
}

Slot *slotOf(const Json &req, std::string &why) {
  double n = req.num("slot", -1);
  if (n < 0 || n >= slotCount) {
    why = "no such slot";
    return nullptr;
  }
  return &slots[(size_t)n];
}

void wireEvents(Slot &slot, uint32_t index) {
  auto &e = slot.inst->events;
  e.dirty = [&slot]() {
    slot.dirtyPending = true;
    ui::wake();
  };
  e.latencyChanged = [&slot]() {
    slot.latencyPending = true;
    ui::wake();
  };
  e.paramsChanged = [&slot]() {
    slot.paramsPending = true;
    ui::wake();
  };
  e.paramEdited = [index](uint32_t p, double v) {
    Json j = Json::object();
    j.set("index", (double)p);
    j.set("value", v);
    event("param", index, j);
  };
  e.resizeRequest = [&slot, index](int w, int h) {
    post([&slot, index, w, h]() {
      if (!slot.window || !slot.inst) return;
      int ww = w, hh = h;
      slot.window->setContentSize(ww, hh);
      slot.inst->editorSetSize(ww, hh);
      Json j = Json::object();
      j.set("width", (double)ww);
      j.set("height", (double)hh);
      event("editor-resized", index, j);
    });
  };
  e.restartRequest = [&slot]() {
    slot.restartPending = true;
    ui::wake();
  };
  e.mainCallback = [&slot]() {
    slot.wantsCallback = true;
    ui::wake();
  };
}

void closeEditor(Slot &slot, uint32_t index, bool tell) {
  if (slot.editor && slot.inst) slot.inst->editorClose();
  slot.editor = false;
  if (slot.window) {
    ui::closeWindow(slot.window);
    slot.window = nullptr;
  }
  if (tell) event("editor-closed", index);
}

void unload(Slot &slot, uint32_t index) {
  closeEditor(slot, index, false);
  slot.ready = false;
  std::lock_guard<std::mutex> g(slot.lock);
  if (slot.inst) slot.inst->deactivate();
  slot.inst.reset();
}

void handle(const Json &req) {
  std::string op = req.str("op");
  std::string why;
  if (op == "hello") {
    Json r = Json::object();
    Json fs = Json::array();
    for (auto *f : formats()) fs.push(f->id());
    r.set("formats", fs);
    r.set("windows", ui::canOpenWindows());
    Json proto = Json::array();
    proto.push(HP_VERSION_MAJOR);
    proto.push(HP_VERSION_MINOR);
    r.set("protocol", proto);
    return ok(req, r);
  }
  if (op == "quit") {
    for (uint32_t i = 0; i < slotCount; i++) unload(slots[i], i);
    ok(req);
    running = false;
    ui::quit();
    return;
  }
  Slot *slot = slotOf(req, why);
  if (!slot) return err(req, why);
  uint32_t index = (uint32_t)req.num("slot");

  if (op == "load") {
    unload(*slot, index);
    Format *f = formatById(req.str("format"));
    if (!f) return err(req, "this helper doesn't host " + req.str("format"));
    std::string error;
    auto inst = f->load(req.str("path"), req.str("uid"), error);
    if (!inst) return err(req, error.empty() ? "couldn't load the plugin" : error);
    slot->rate = req.num("rate", 48000);
    slot->maxFrames = (uint32_t)req.num("block", HP_BLOCK);
    slot->offline = req.flag("offline");
    if (!inst->activate(slot->rate, slot->maxFrames, slot->offline, error))
      return err(req, error.empty() ? "the plugin wouldn't start" : error);
    {
      std::lock_guard<std::mutex> g(slot->lock);
      slot->inst = std::move(inst);
    }
    wireEvents(*slot, index);
    slot->ready = true;
    Json r = Json::object();
    r.set("plugin", slot->inst->desc.json());
    r.set("latency", (double)slot->inst->latency());
    r.set("editor", slot->inst->hasEditor());
    r.set("params", paramsJson(*slot->inst));
    return ok(req, r);
  }
  if (!slot->inst) return err(req, "nothing is loaded in that slot");
  Instance &inst = *slot->inst;

  if (op == "unload") {
    unload(*slot, index);
    return ok(req);
  }
  if (op == "activate") {
    std::string error;
    slot->ready = false;
    bool good;
    {
      std::lock_guard<std::mutex> g(slot->lock);
      slot->rate = req.num("rate", slot->rate);
      slot->maxFrames = (uint32_t)req.num("block", slot->maxFrames);
      slot->offline = req.flag("offline", slot->offline);
      inst.deactivate();
      good = inst.activate(slot->rate, slot->maxFrames, slot->offline, error);
    }
    slot->ready = good;
    if (!good) return err(req, error);
    Json r = Json::object();
    r.set("latency", (double)inst.latency());
    return ok(req, r);
  }
  if (op == "state-get") {
    std::string bytes;
    if (!inst.stateGet(bytes)) return err(req, "the plugin gave no state");
    Json r = Json::object();
    r.set("state", base64(bytes));
    return ok(req, r);
  }
  if (op == "state-set") {
    std::string bytes, error;
    if (!unbase64(req.str("state"), bytes)) return err(req, "the state isn't base64");
    bool good;
    {
      // a plugin can take a while over its state (a big library loading): the block goes silent meanwhile
      std::lock_guard<std::mutex> g(slot->lock);
      good = inst.stateSet(bytes, error);
    }
    if (!good) return err(req, error);
    return ok(req);
  }
  if (op == "params") {
    Json r = Json::object();
    r.set("params", paramsJson(inst));
    return ok(req, r);
  }
  if (op == "param-get" || op == "param-text") {
    uint32_t p = (uint32_t)req.num("index");
    double v = op == "param-text" ? req.num("value") : inst.paramGet(p);
    Json r = Json::object();
    r.set("value", v);
    r.set("text", inst.paramText(p, v));
    return ok(req, r);
  }
  if (op == "param-set") {
    inst.paramSet((uint32_t)req.num("index"), std::min(1.0, std::max(0.0, req.num("value"))));
    return ok(req);
  }
  if (op == "latency") {
    Json r = Json::object();
    r.set("latency", (double)inst.latency());
    r.set("tail", (double)inst.tail());
    return ok(req, r);
  }
  if (op == "editor-open") {
    if (!inst.hasEditor()) return err(req, "this plugin has no window of its own");
    if (!slot->window) {
      slot->title = req.str("title", inst.desc.name);
      ui::WindowEvents ev;
      ev.closed = [slot, index]() { post([slot, index]() { closeEditor(*slot, index, true); }); };
      ev.resized = [slot, index](int w, int h) {
        post([slot, index, w, h]() {
          if (!slot->inst || !slot->window) return;
          int ww = w, hh = h;
          if (slot->inst->editorSetSize(ww, hh) && (ww != w || hh != h)) slot->window->setContentSize(ww, hh);
        });
      };
      slot->window = ui::openWindow(slot->title, 400, 300, ev);
      if (!slot->window) return err(req, "no display to open windows on here");
      int w = 400, h = 300;
      inst.editorScale(slot->window->scale());
      if (!inst.editorOpen(slot->window->parent(), w, h)) {
        ui::closeWindow(slot->window);
        slot->window = nullptr;
        return err(req, "the plugin couldn't open its window");
      }
      slot->editor = true;
      slot->window->setContentSize(w, h);
      slot->window->setResizable(inst.editorCanResize());
      if (req.get("x") && req.get("y")) slot->window->moveTo((int)req.num("x"), (int)req.num("y"));
      slot->window->setPinned(req.flag("pin"));
      slot->window->show();
    }
    slot->window->front();
    int x = 0, y = 0, w = 0, h = 0;
    slot->window->frame(x, y, w, h);
    Json r = Json::object();
    r.set("x", (double)x);
    r.set("y", (double)y);
    r.set("width", (double)w);
    r.set("height", (double)h);
    return ok(req, r);
  }
  if (op == "editor-close") {
    closeEditor(*slot, index, false);
    return ok(req);
  }
  if (!slot->window) return err(req, "its window isn't open");
  if (op == "editor-front") {
    slot->window->front();
    return ok(req);
  }
  if (op == "editor-pin") {
    slot->window->setPinned(req.flag("on"));
    return ok(req);
  }
  if (op == "editor-frame") {
    int x = 0, y = 0, w = 0, h = 0;
    slot->window->frame(x, y, w, h);
    Json r = Json::object();
    r.set("x", (double)x);
    r.set("y", (double)y);
    r.set("width", (double)w);
    r.set("height", (double)h);
    return ok(req, r);
  }
  if (op == "look") {
    std::vector<uint8_t> rgba;
    int w = 0, h = 0;
    if (!slot->window->capture(rgba, w, h)) return err(req, "couldn't see the window");
    std::string jpeg;
    if (!encodeJpeg(rgba, w, h, (int)req.num("quality", 85), jpeg)) return err(req, "couldn't encode the picture");
    Json r = Json::object();
    r.set("width", (double)w);
    r.set("height", (double)h);
    r.set("jpeg", base64(jpeg));
    std::string dialog = slot->window->dialog();
    if (!dialog.empty()) r.set("dialog", dialog);
    return ok(req, r);
  }
  if (op == "input") {
    std::string kind = req.str("kind");
    int x = (int)req.num("x"), y = (int)req.num("y"), button = (int)req.num("button"), mods = (int)req.num("mods");
    bool good;
    if (kind == "click") {
      // a click (a double click: twice, quick enough to be one), here rather than one request a press
      int clicks = std::max(1, std::min(3, (int)req.num("clicks", 1)));
      good = slot->window->input("click", x, y, button, clicks, 0, "", mods);
      if (!good) {
        good = slot->window->input("move", x, y, button, 0, 0, "", mods);
        for (int i = 0; i < clicks && good; i++)
          good = slot->window->input("down", x, y, button, 0, 0, "", mods) &&
                 slot->window->input("up", x, y, button, 0, 0, "", mods);
      }
    } else
      good = slot->window->input(kind, x, y, button, req.num("dx"), req.num("dy"), req.str("key"), mods);
    if (!good) return err(req, "the window didn't take it");
    Json r = Json::object();
    // (not in front: the computer's own dialog may hold the screen, and a plugin may take a click
    // as only bringing it forward)
    r.set("front", slot->window->inFront());
    // (one of its own it opened, or has open: what's seen and clicked in now)
    std::string dialog = slot->window->dialog();
    if (!dialog.empty()) r.set("dialog", dialog);
    return ok(req, r);
  }
  err(req, "unknown op " + op);
}

/** One of the Engine's requests handled (what it's answered, and whether early, kept track of). */
void handleOne(const Json &req) {
  const Json *was = current;
  bool wasAnswered = currentAnswered;
  current = &req;
  currentAnswered = false;
  handle(req);
  current = was;
  currentAnswered = wasAnswered;
}

/** What may be done while a plugin's own loop runs: seeing its windows, input to them, where they are. */
bool safeInside(const Json &req) {
  std::string op = req.str("op");
  return op == "look" || op == "input" || op == "editor-frame" || op == "editor-front" || op == "editor-pin";
}

/**
 * A plugin's own loop (a dialog it opened, a menu) running inside the request under way: the input
 * that opened it is answered (it did what it was asked, and the answer says what's open), and the
 * requests that can't disturb that loop are handled; the rest wait, in order, until it ends.
 */
void nestedTick() {
  if (current && !currentAnswered && current->str("op") == "input") {
    Json r = Json::object();
    r.set("front", true);
    Slot *s = nullptr;
    std::string why;
    s = slotOf(*current, why);
    if (s && s->window) {
      std::string dialog = s->window->dialog();
      if (!dialog.empty()) r.set("dialog", dialog);
    }
    ok(*current, r);
  }
  std::deque<Json> now;
  {
    std::lock_guard<std::mutex> g(queueLock);
    std::deque<Json> later;
    for (auto &req : requests) (safeInside(req) ? now : later).push_back(std::move(req));
    requests.swap(later);
  }
  for (auto &req : now) handleOne(req);
}

void tick() {
  std::deque<std::function<void()>> now;
  size_t asked;
  {
    std::lock_guard<std::mutex> g(queueLock);
    now.swap(queue);
    asked = requests.size();
  }
  for (auto &fn : now) fn();
  // (one at a time, the rest left queued: a plugin's own loop that starts in one finds them there)
  for (size_t i = 0; i < asked; i++) {
    Json req;
    {
      std::lock_guard<std::mutex> g(queueLock);
      if (requests.empty()) break;
      req = std::move(requests.front());
      requests.pop_front();
    }
    handleOne(req);
  }
  for (uint32_t i = 0; i < slotCount; i++) {
    Slot &s = slots[i];
    if (!s.inst) continue;
    if (s.wantsCallback.exchange(false)) s.inst->idle();
    if (s.dirtyPending.exchange(false)) event("dirty", i);
    if (s.latencyPending.exchange(false)) {
      Json j = Json::object();
      j.set("latency", (double)s.inst->latency());
      event("latency", i, j);
    }
    if (s.paramsPending.exchange(false)) event("params-changed", i);
    if (s.restartPending.exchange(false)) {
      // reactivate at the same settings: the plugin changed its ports or asked to restart
      std::string error;
      s.ready = false;
      bool good;
      {
        std::lock_guard<std::mutex> g(s.lock);
        s.inst->deactivate();
        good = s.inst->activate(s.rate, s.maxFrames, s.offline, error);
      }
      s.ready = good;
      Json j = Json::object();
      j.set("latency", (double)s.inst->latency());
      if (!good) j.set("error", error);
      event("restarted", i, j);
    }
  }
}

}  // namespace

int hostMain(const std::string &name, uint32_t count) {
  audio::markMainThread();
  ui::init();
  std::string error;
  if (!createShared(name, count, shared, error)) {
    logf("holo-plugins: %s", error.c_str());
    return 2;
  }
  slotCount = count;
  slots.reset(new Slot[count]);
  std::thread audioThread(audioLoop, __atomic_load_n((uint32_t *)&shared.header()->go, __ATOMIC_ACQUIRE));
  std::thread reader([]() {
    std::string line;
    while (std::getline(std::cin, line)) {
      if (line.empty()) continue;
      Json req;
      std::string perr;
      if (!Json::parse(line, req, &perr)) {
        Json r = Json::object();
        r.set("error", "unreadable message: " + perr);
        send(r);
        continue;
      }
      {
        std::lock_guard<std::mutex> g(queueLock);
        requests.push_back(req);
      }
      ui::wake();
    }
    // the Engine is gone
    post([]() {
      running = false;
      ui::quit();
    });
  });
  reader.detach();
  Json ready = Json::object();
  ready.set("ev", "ready");
  ready.set("shm", name);
  ready.set("bytes", (double)shared.bytes);
  ready.set("slots", (double)count);
  send(ready);
  ui::setNested(nestedTick);
  ui::run(tick, 30);
  running = false;
  // the audio thread wakes within half a second and sees it's over
  audioThread.join();
  for (uint32_t i = 0; i < slotCount; i++) unload(slots[i], i);
  destroyShared(shared);
  return 0;
}

}  // namespace holo
