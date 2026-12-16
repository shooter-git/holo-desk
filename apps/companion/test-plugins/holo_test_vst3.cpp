// HO[LO]'s test plugins as VST3 (written against the VST3 SDK's interfaces, MIT): the same sound as
// holo_test.c's, so a test can say exactly what comes out. Built in CI, never shipped.
//
//   HO[LO] Test Synth  a sine for each note; Gain, Detune (pitch bend moves it), Latency, Preset, Beat tick;
//                      two stereo outputs (the second at half); a window with four preset buttons and a
//                      "Load" button after which it asks to be bigger
//   HO[LO] Test FX     Gain, Latency, Side chain (a second stereo input mixed in)
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "pluginterfaces/base/funknown.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

#if defined(_WIN32)
#include <windows.h>
#define EXPORT extern "C" __declspec(dllexport)
#else
#define EXPORT extern "C" __attribute__((visibility("default")))
#endif
#if defined(__linux__)
#include <dlfcn.h>
#endif

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

const double PI = 3.14159265358979323846;
static const FUID SYNTH_CID(0x484F4C4F, 0x54455354, 0x53594E54, 0x48000001);
static const FUID FX_CID(0x484F4C4F, 0x54455354, 0x46580000, 0x00000002);

enum { P_GAIN, P_DETUNE, P_LATENCY, P_PRESET, P_TICK, P_SIDE, N_PARAMS };
const double PRESETS[4][2] = {{0.5, 0}, {0.25, 0}, {0.5, 50}, {0.75, -25}};
const int GUI_W = 320, GUI_H = 200, LOADED_W = 480, LOADED_H = 300;

bool same(const TUID a, const TUID b) { return FUnknownPrivate::iidEqual(a, b); }
void put16(String128 out, const char *s) {
  size_t i = 0;
  for (; s[i] && i < 127; i++) out[i] = (char16)s[i];
  out[i] = 0;
}

class Plug;

#if defined(__linux__)
// X11 through dlopen, as the CLAP test plugin does
struct XLite {
  void *lib = nullptr;
  void *dpy = nullptr;
  unsigned long win = 0;
  void *gc = nullptr;
  void *(*XOpenDisplay)(const char *);
  int (*XCloseDisplay)(void *);
  unsigned long (*XCreateSimpleWindow)(void *, unsigned long, int, int, unsigned, unsigned, unsigned, unsigned long, unsigned long);
  int (*XMapWindow)(void *, unsigned long);
  int (*XDestroyWindow)(void *, unsigned long);
  int (*XSelectInput)(void *, unsigned long, long);
  int (*XPending)(void *);
  int (*XNextEvent)(void *, void *);
  int (*XFlush)(void *);
  int (*XConnectionNumber)(void *);
  void *(*XCreateGC)(void *, unsigned long, unsigned long, void *);
  int (*XFreeGC)(void *, void *);
  int (*XSetForeground)(void *, void *, unsigned long);
  int (*XFillRectangle)(void *, unsigned long, void *, int, int, unsigned, unsigned);
  int (*XResizeWindow)(void *, unsigned long, unsigned, unsigned);
};
#endif

class View final : public IPlugView
#if defined(__linux__)
    ,
                   public Linux::IEventHandler
#endif
{
 public:
  Plug *plug;
  IPlugFrame *frame = nullptr;
  ViewRect rect;
  int refs = 1;
#if defined(__linux__)
  XLite x;
  Linux::IRunLoop *loop = nullptr;
#elif defined(_WIN32)
  HWND hwnd = nullptr;
#endif
  explicit View(Plug *p);
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IPlugView::iid) || same(iid, FUnknown::iid)) {
      *obj = static_cast<IPlugView *>(this);
      addRef();
      return kResultOk;
    }
#if defined(__linux__)
    if (same(iid, Linux::IEventHandler::iid)) {
      *obj = static_cast<Linux::IEventHandler *>(this);
      addRef();
      return kResultOk;
    }
#endif
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return (uint32)++refs; }
  uint32 PLUGIN_API release() override {
    int r = --refs;
    if (!r) delete this;
    return (uint32)r;
  }
  tresult PLUGIN_API isPlatformTypeSupported(FIDString type) override {
#if defined(__linux__)
    return !strcmp(type, kPlatformTypeX11EmbedWindowID) ? kResultTrue : kResultFalse;
#elif defined(_WIN32)
    return !strcmp(type, kPlatformTypeHWND) ? kResultTrue : kResultFalse;
#else
    (void)type;
    return kResultFalse;
#endif
  }
  tresult PLUGIN_API attached(void *parent, FIDString type) override;
  tresult PLUGIN_API removed() override;
  tresult PLUGIN_API onWheel(float) override { return kResultFalse; }
  tresult PLUGIN_API onKeyDown(char16, int16, int16) override { return kResultFalse; }
  tresult PLUGIN_API onKeyUp(char16, int16, int16) override { return kResultFalse; }
  tresult PLUGIN_API getSize(ViewRect *size) override {
    *size = rect;
    return kResultOk;
  }
  tresult PLUGIN_API onSize(ViewRect *size) override;
  tresult PLUGIN_API onFocus(TBool) override { return kResultOk; }
  tresult PLUGIN_API setFrame(IPlugFrame *f) override {
    frame = f;
    return kResultOk;
  }
  tresult PLUGIN_API canResize() override { return kResultFalse; }
  tresult PLUGIN_API checkSizeConstraint(ViewRect *) override { return kResultOk; }
#if defined(__linux__)
  void PLUGIN_API onFDIsSet(Linux::FileDescriptor) override;
#endif
  void draw();
  void pressed(int px, int py);
};

class Plug final : public IComponent, public IAudioProcessor, public IEditController, public IMidiMapping {
 public:
  int refs = 1;
  bool fx;
  double values[N_PARAMS];  // plain values
  double rate = 48000;
  uint32 loaded = 0;
  uint32 reportedLatency = 0;
  struct Voice {
    int key, channel;
    double phase;
    bool on;
  } voices[32] = {};
  float delay[2][4096] = {};
  uint32 delayAt = 0;
  IComponentHandler *handler = nullptr;
  View *view = nullptr;

  explicit Plug(bool isFx) : fx(isFx) {
    values[P_GAIN] = fx ? 1 : 0.5;
    values[P_DETUNE] = 0;
    values[P_LATENCY] = 0;
    values[P_PRESET] = 0;
    values[P_TICK] = 0;
    values[P_SIDE] = 0;
  }

  // ---- the parameters ----
  int count() const { return fx ? 3 : 5; }
  // the fx's three: gain, latency, side chain
  int which(int i) const { return fx ? (i == 0 ? P_GAIN : i == 1 ? P_LATENCY : P_SIDE) : i; }
  void range(int p, double &lo, double &hi, int &steps) const {
    steps = 0;
    lo = 0;
    hi = 1;
    if (p == P_GAIN) hi = fx ? 2 : 1;
    if (p == P_DETUNE) {
      lo = -100;
      hi = 100;
    }
    if (p == P_LATENCY) {
      hi = 2048;
      steps = 2048;
    }
    if (p == P_PRESET) {
      hi = 3;
      steps = 3;
    }
    if (p == P_TICK) steps = 1;
  }
  double toNorm(int p, double v) const {
    double lo, hi;
    int st;
    range(p, lo, hi, st);
    return (v - lo) / (hi - lo);
  }
  double toPlain(int p, double n) const {
    double lo, hi;
    int st;
    range(p, lo, hi, st);
    double v = lo + std::fmin(1, std::fmax(0, n)) * (hi - lo);
    return st ? std::floor(v + 0.5) : v;
  }
  void setPlain(int p, double v) {
    values[p] = v;
    if (!fx && p == P_PRESET) {
      int k = (int)v & 3;
      values[P_GAIN] = PRESETS[k][0];
      values[P_DETUNE] = PRESETS[k][1];
    }
  }

  // ---- FUnknown ----
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, FUnknown::iid) || same(iid, IPluginBase::iid) || same(iid, IComponent::iid))
      *obj = static_cast<IComponent *>(this);
    else if (same(iid, IAudioProcessor::iid))
      *obj = static_cast<IAudioProcessor *>(this);
    else if (same(iid, IEditController::iid))
      *obj = static_cast<IEditController *>(this);
    else if (same(iid, IMidiMapping::iid) && !fx)
      *obj = static_cast<IMidiMapping *>(this);
    else {
      *obj = nullptr;
      return kNoInterface;
    }
    addRef();
    return kResultOk;
  }
  uint32 PLUGIN_API addRef() override { return (uint32)++refs; }
  uint32 PLUGIN_API release() override {
    int r = --refs;
    if (!r) delete this;
    return (uint32)r;
  }

  // ---- IPluginBase ----
  tresult PLUGIN_API initialize(FUnknown *) override { return kResultOk; }
  tresult PLUGIN_API terminate() override { return kResultOk; }

  // ---- IComponent ----
  tresult PLUGIN_API getControllerClassId(TUID) override { return kNotImplemented; }
  tresult PLUGIN_API setIoMode(IoMode) override { return kResultOk; }
  int32 PLUGIN_API getBusCount(MediaType type, BusDirection dir) override {
    if (type == kEvent) return !fx && dir == kInput ? 1 : 0;
    if (fx) return dir == kInput ? 2 : 1;
    return dir == kInput ? 0 : 2;
  }
  tresult PLUGIN_API getBusInfo(MediaType type, BusDirection dir, int32 index, BusInfo &bus) override {
    if (index < 0 || index >= getBusCount(type, dir)) return kInvalidArgument;
    bus.mediaType = type;
    bus.direction = dir;
    bus.flags = index == 0 ? BusInfo::kDefaultActive : 0;
    if (type == kEvent) {
      bus.channelCount = 16;
      bus.busType = kMain;
      put16(bus.name, "Notes");
      return kResultOk;
    }
    bus.channelCount = 2;
    bus.busType = index == 0 ? kMain : kAux;
    put16(bus.name, dir == kInput ? (index ? "Side chain" : "Input") : (index ? "Aux" : "Main"));
    return kResultOk;
  }
  tresult PLUGIN_API getRoutingInfo(RoutingInfo &, RoutingInfo &) override { return kNotImplemented; }
  tresult PLUGIN_API activateBus(MediaType, BusDirection, int32, TBool) override { return kResultOk; }
  tresult PLUGIN_API setActive(TBool state) override {
    if (state) {
      memset(voices, 0, sizeof voices);
      memset(delay, 0, sizeof delay);
      delayAt = 0;
      reportedLatency = (uint32)values[P_LATENCY];
    }
    return kResultOk;
  }
  tresult PLUGIN_API setState(IBStream *s) override {
    uint32 head[3];
    int32 got = 0;
    if (s->read(head, sizeof head, &got) != kResultOk || got != (int32)sizeof head || head[0] != 0x484F4C56) return kResultFalse;
    double v[N_PARAMS];
    if (s->read(v, sizeof v, &got) != kResultOk || got != (int32)sizeof v) return kResultFalse;
    memcpy(values, v, sizeof v);
    loaded = head[2];
    reportedLatency = (uint32)values[P_LATENCY];
    if (view) view->draw();
    return kResultOk;
  }
  tresult PLUGIN_API getState(IBStream *s) override {
    uint32 head[3] = {0x484F4C56, N_PARAMS, loaded};
    s->write(head, sizeof head, nullptr);
    s->write(values, sizeof values, nullptr);
    return kResultOk;
  }

  // ---- IAudioProcessor ----
  tresult PLUGIN_API setBusArrangements(SpeakerArrangement *ins, int32 nIn, SpeakerArrangement *outs, int32 nOut) override {
    for (int32 i = 0; i < nIn; i++)
      if (ins[i] != SpeakerArr::kStereo) return kResultFalse;
    for (int32 i = 0; i < nOut; i++)
      if (outs[i] != SpeakerArr::kStereo) return kResultFalse;
    return kResultTrue;
  }
  tresult PLUGIN_API getBusArrangement(BusDirection, int32, SpeakerArrangement &arr) override {
    arr = SpeakerArr::kStereo;
    return kResultOk;
  }
  tresult PLUGIN_API canProcessSampleSize(int32 size) override { return size == kSample32 ? kResultTrue : kResultFalse; }
  uint32 PLUGIN_API getLatencySamples() override { return reportedLatency; }
  tresult PLUGIN_API setupProcessing(ProcessSetup &setup) override {
    rate = setup.sampleRate;
    return kResultOk;
  }
  tresult PLUGIN_API setProcessing(TBool) override { return kResultOk; }
  uint32 PLUGIN_API getTailSamples() override { return 0; }

  void noteOn(int key, int ch) {
    for (auto &v : voices)
      if (!v.on) {
        v = {key, ch, 0, true};
        return;
      }
  }
  void noteOff(int key, int ch) {
    for (auto &v : voices)
      if (v.on && v.key == key && v.channel == ch) v.on = false;
  }

  tresult PLUGIN_API process(ProcessData &d) override {
    // parameter changes, each point heard from its own frame
    struct Point {
      int32 offset;
      int param;
      double value;
    } points[512];
    int np = 0;
    if (d.inputParameterChanges) {
      int32 n = d.inputParameterChanges->getParameterCount();
      for (int32 i = 0; i < n; i++) {
        IParamValueQueue *q = d.inputParameterChanges->getParameterData(i);
        if (!q) continue;
        int p = (int)q->getParameterId();
        if (p < 0 || p >= N_PARAMS) continue;
        for (int32 k = 0; k < q->getPointCount() && np < 512; k++) {
          int32 off;
          ParamValue v;
          if (q->getPoint(k, off, v) == kResultOk) points[np++] = {off, p, v};
        }
      }
    }
    int32 nev = d.inputEvents ? d.inputEvents->getEventCount() : 0;
    int32 ei = 0;
    float *oL = d.numOutputs > 0 ? d.outputs[0].channelBuffers32[0] : nullptr;
    float *oR = d.numOutputs > 0 ? d.outputs[0].channelBuffers32[1] : nullptr;
    bool playing = d.processContext && (d.processContext->state & ProcessContext::kPlaying);
    double beat0 = d.processContext ? d.processContext->projectTimeMusic : 0;
    double tempo = d.processContext && d.processContext->tempo > 0 ? d.processContext->tempo : 120;
    for (int32 i = 0; i < d.numSamples; i++) {
      for (int k = 0; k < np; k++)
        if (points[k].offset == i) setPlain(points[k].param, toPlain(points[k].param, points[k].value));
      while (ei < nev) {
        Event e;
        if (d.inputEvents->getEvent(ei, e) != kResultOk) {
          ei++;
          continue;
        }
        if (e.sampleOffset > i) break;
        if (e.type == Event::kNoteOnEvent) noteOn(e.noteOn.pitch, e.noteOn.channel);
        else if (e.type == Event::kNoteOffEvent) noteOff(e.noteOff.pitch, e.noteOff.channel);
        ei++;
      }
      double l = 0, r = 0;
      double gain = values[P_GAIN];
      if (!fx) {
        for (auto &v : voices) {
          if (!v.on) continue;
          double f = 440.0 * std::pow(2.0, (v.key - 69) / 12.0) * std::pow(2.0, values[P_DETUNE] / 1200.0);
          double smp = std::sin(v.phase) * gain;
          v.phase += 2 * PI * f / rate;
          if (v.phase > 2 * PI) v.phase -= 2 * PI;
          l += smp;
          r += smp;
        }
        if (values[P_TICK] > 0.5 && playing) {
          double beat = beat0 + i * tempo / 60.0 / rate;
          if ((beat - std::floor(beat)) * 60.0 / tempo * rate < 32) {
            l += 0.25;
            r += 0.25;
          }
        }
      } else {
        float *iL = d.numInputs > 0 ? d.inputs[0].channelBuffers32[0] : nullptr;
        float *iR = d.numInputs > 0 ? d.inputs[0].channelBuffers32[1] : nullptr;
        float *sL = d.numInputs > 1 ? d.inputs[1].channelBuffers32[0] : nullptr;
        float *sR = d.numInputs > 1 ? d.inputs[1].channelBuffers32[1] : nullptr;
        l = (iL ? iL[i] : 0) * gain + (sL ? sL[i] * values[P_SIDE] : 0);
        r = (iR ? iR[i] : 0) * gain + (sR ? sR[i] * values[P_SIDE] : 0);
      }
      uint32 lat = reportedLatency;
      if (lat > 0 && lat < 4096) {
        uint32 w = delayAt % 4096;
        delay[0][w] = (float)l;
        delay[1][w] = (float)r;
        uint32 rd = (delayAt + 4096 - lat) % 4096;
        l = delay[0][rd];
        r = delay[1][rd];
        delayAt++;
      }
      if (oL) oL[i] = (float)l;
      if (oR) oR[i] = (float)r;
      if (d.numOutputs > 1) {
        d.outputs[1].channelBuffers32[0][i] = (float)(l * 0.5);
        d.outputs[1].channelBuffers32[1][i] = (float)(r * 0.5);
      }
    }
    if ((uint32)values[P_LATENCY] != reportedLatency && handler) {
      // asked for on the main thread by the host (restartComponent is the controller's to call)
    }
    return kResultOk;
  }

  // ---- IEditController ----
  tresult PLUGIN_API setComponentState(IBStream *) override { return kResultOk; }
  int32 PLUGIN_API getParameterCount() override { return count(); }
  tresult PLUGIN_API getParameterInfo(int32 index, ParameterInfo &info) override {
    if (index < 0 || index >= count()) return kInvalidArgument;
    int p = which(index);
    memset(&info, 0, sizeof info);
    info.id = (ParamID)p;
    const char *names[] = {"Gain", "Detune", "Latency", "Preset", "Beat tick", "Side chain"};
    put16(info.title, names[p]);
    put16(info.shortTitle, names[p]);
    if (p == P_DETUNE) put16(info.units, "ct");
    double lo, hi;
    int st;
    range(p, lo, hi, st);
    info.stepCount = st;
    info.defaultNormalizedValue = toNorm(p, p == P_GAIN ? (fx ? 1 : 0.5) : 0);
    info.flags = ParameterInfo::kCanAutomate;
    return kResultOk;
  }
  tresult PLUGIN_API getParamStringByValue(ParamID id, ParamValue v, String128 s) override {
    char buf[64];
    double plain = toPlain((int)id, v);
    if (id == P_PRESET) snprintf(buf, sizeof buf, "Preset %d", (int)plain + 1);
    else snprintf(buf, sizeof buf, "%.3f", plain);
    put16(s, buf);
    return kResultOk;
  }
  tresult PLUGIN_API getParamValueByString(ParamID, TChar *, ParamValue &) override { return kResultFalse; }
  ParamValue PLUGIN_API normalizedParamToPlain(ParamID id, ParamValue v) override { return toPlain((int)id, v); }
  ParamValue PLUGIN_API plainParamToNormalized(ParamID id, ParamValue v) override { return toNorm((int)id, v); }
  ParamValue PLUGIN_API getParamNormalized(ParamID id) override {
    return id < N_PARAMS ? toNorm((int)id, values[id]) : 0;
  }
  tresult PLUGIN_API setParamNormalized(ParamID id, ParamValue v) override {
    if (id >= N_PARAMS) return kInvalidArgument;
    // the controller's copy is the processor's own here (one object): the processor hears it from the
    // host's parameter changes, as any VST3 does; this keeps what the controller reports in step
    values[id] = toPlain((int)id, v);
    if (view) view->draw();
    return kResultOk;
  }
  tresult PLUGIN_API setComponentHandler(IComponentHandler *h) override {
    handler = h;
    return kResultOk;
  }
  IPlugView *PLUGIN_API createView(FIDString name) override {
    if (fx || strcmp(name, ViewType::kEditor) != 0) return nullptr;
    view = new View(this);
    return view;
  }

  // ---- IMidiMapping: pitch bend moves Detune ----
  tresult PLUGIN_API getMidiControllerAssignment(int32 bus, int16 channel, CtrlNumber cc, ParamID &id) override {
    if (bus == 0 && channel == 0 && cc == kPitchBend) {
      id = P_DETUNE;
      return kResultTrue;
    }
    return kResultFalse;
  }

  void pressed(int px, int py) {
    if (py >= 20 && py < 60 && px >= 20) {
      int k = (px - 20) / 70;
      if (k >= 0 && k < 4) {
        setPlain(P_PRESET, k);
        if (handler) {
          // the host hears it, as a hand on the control
          handler->beginEdit(P_PRESET);
          handler->performEdit(P_PRESET, toNorm(P_PRESET, k));
          handler->endEdit(P_PRESET);
        }
      }
    } else if (py >= 90 && py < 130 && px >= 20 && px < 140) {
      loaded = 1;
      IComponentHandler2 *h2 = nullptr;
      if (handler && handler->queryInterface(IComponentHandler2::iid, (void **)&h2) == kResultOk && h2) {
        h2->setDirty(true);
        h2->release();
      }
      if (view && view->frame) {
        ViewRect r(0, 0, LOADED_W, LOADED_H);
        view->frame->resizeView(view, &r);
      }
    }
  }
};

View::View(Plug *p) : plug(p), rect(0, 0, p->loaded ? LOADED_W : GUI_W, p->loaded ? LOADED_H : GUI_H) {}

void View::pressed(int px, int py) {
  plug->pressed(px, py);
  draw();
}

#if defined(__linux__)
struct XButtonLite {
  int type;
  unsigned long serial;
  int send_event;
  void *display;
  unsigned long window, root, subwindow, time;
  int x, y, x_root, y_root;
  unsigned state, button;
  int same_screen;
};

tresult PLUGIN_API View::attached(void *parent, FIDString) {
  x.lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!x.lib) return kResultFalse;
#define SYM(n) *(void **)&x.n = dlsym(x.lib, #n)
  SYM(XOpenDisplay);
  SYM(XCloseDisplay);
  SYM(XCreateSimpleWindow);
  SYM(XMapWindow);
  SYM(XDestroyWindow);
  SYM(XSelectInput);
  SYM(XPending);
  SYM(XNextEvent);
  SYM(XFlush);
  SYM(XConnectionNumber);
  SYM(XCreateGC);
  SYM(XFreeGC);
  SYM(XSetForeground);
  SYM(XFillRectangle);
  SYM(XResizeWindow);
#undef SYM
  x.dpy = x.XOpenDisplay(nullptr);
  if (!x.dpy) return kResultFalse;
  x.win = x.XCreateSimpleWindow(x.dpy, (unsigned long)(uintptr_t)parent, 0, 0, (unsigned)rect.getWidth(),
                                (unsigned)rect.getHeight(), 0, 0, 0x202830);
  x.XSelectInput(x.dpy, x.win, (1L << 2) | (1L << 15));
  x.gc = x.XCreateGC(x.dpy, x.win, 0, nullptr);
  x.XMapWindow(x.dpy, x.win);
  if (frame && frame->queryInterface(Linux::IRunLoop::iid, (void **)&loop) == kResultOk && loop)
    loop->registerEventHandler(this, x.XConnectionNumber(x.dpy));
  draw();
  return kResultOk;
}
tresult PLUGIN_API View::removed() {
  if (loop) {
    loop->unregisterEventHandler(this);
    loop->release();
    loop = nullptr;
  }
  if (x.dpy) {
    x.XFreeGC(x.dpy, x.gc);
    x.XDestroyWindow(x.dpy, x.win);
    x.XCloseDisplay(x.dpy);
    x.dpy = nullptr;
  }
  plug->view = nullptr;
  return kResultOk;
}
void PLUGIN_API View::onFDIsSet(Linux::FileDescriptor) {
  bool redraw = false;
  while (x.dpy && x.XPending(x.dpy)) {
    long ev[24];
    x.XNextEvent(x.dpy, ev);
    auto *b = (XButtonLite *)ev;
    if (b->type == 4 && b->window == x.win) pressed(b->x, b->y);
    else if (b->type == 12) redraw = true;
  }
  if (redraw) draw();
}
void View::draw() {
  if (!x.dpy) return;
  x.XSetForeground(x.dpy, x.gc, 0x202830);
  x.XFillRectangle(x.dpy, x.win, x.gc, 0, 0, (unsigned)rect.getWidth(), (unsigned)rect.getHeight());
  for (int k = 0; k < 4; k++) {
    x.XSetForeground(x.dpy, x.gc, k == (int)plug->values[P_PRESET] ? 0xF0C040 : 0x6080A0);
    x.XFillRectangle(x.dpy, x.win, x.gc, 20 + k * 70, 20, 60, 40);
  }
  x.XSetForeground(x.dpy, x.gc, plug->loaded ? 0x40C060 : 0xA04040);
  x.XFillRectangle(x.dpy, x.win, x.gc, 20, 90, 120, 40);
  x.XFlush(x.dpy);
}
tresult PLUGIN_API View::onSize(ViewRect *size) {
  rect = *size;
  if (x.dpy) x.XResizeWindow(x.dpy, x.win, (unsigned)rect.getWidth(), (unsigned)rect.getHeight());
  draw();
  return kResultOk;
}
#elif defined(_WIN32)
LRESULT CALLBACK viewProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  View *v = (View *)GetWindowLongPtrW(h, GWLP_USERDATA);
  if (msg == WM_LBUTTONDOWN && v) {
    v->pressed((short)LOWORD(lp), (short)HIWORD(lp));
    return 0;
  }
  if (msg == WM_PAINT && v) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(h, &ps);
    RECT r = {0, 0, v->rect.getWidth(), v->rect.getHeight()};
    HBRUSH bg = CreateSolidBrush(RGB(0x20, 0x28, 0x30));
    FillRect(dc, &r, bg);
    DeleteObject(bg);
    for (int k = 0; k < 4; k++) {
      HBRUSH b = CreateSolidBrush(k == (int)v->plug->values[P_PRESET] ? RGB(0xF0, 0xC0, 0x40) : RGB(0x60, 0x80, 0xA0));
      RECT br = {20 + k * 70, 20, 80 + k * 70, 60};
      FillRect(dc, &br, b);
      DeleteObject(b);
    }
    HBRUSH lb = CreateSolidBrush(v->plug->loaded ? RGB(0x40, 0xC0, 0x60) : RGB(0xA0, 0x40, 0x40));
    RECT lr = {20, 90, 140, 130};
    FillRect(dc, &lr, lb);
    DeleteObject(lb);
    EndPaint(h, &ps);
    return 0;
  }
  return DefWindowProcW(h, msg, wp, lp);
}
tresult PLUGIN_API View::attached(void *parent, FIDString) {
  static bool registered = false;
  if (!registered) {
    WNDCLASSW wc = {};
    wc.lpfnWndProc = viewProc;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpszClassName = L"HoloTestVst3View";
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    RegisterClassW(&wc);
    registered = true;
  }
  hwnd = CreateWindowExW(0, L"HoloTestVst3View", L"", WS_CHILD | WS_VISIBLE, 0, 0, rect.getWidth(), rect.getHeight(),
                         (HWND)parent, nullptr, GetModuleHandleW(nullptr), nullptr);
  if (!hwnd) return kResultFalse;
  SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)this);
  return kResultOk;
}
tresult PLUGIN_API View::removed() {
  if (hwnd) DestroyWindow(hwnd);
  hwnd = nullptr;
  plug->view = nullptr;
  return kResultOk;
}
void View::draw() {
  if (hwnd) InvalidateRect(hwnd, nullptr, FALSE);
}
tresult PLUGIN_API View::onSize(ViewRect *size) {
  rect = *size;
  if (hwnd) SetWindowPos(hwnd, nullptr, 0, 0, rect.getWidth(), rect.getHeight(), SWP_NOZORDER | SWP_NOMOVE);
  draw();
  return kResultOk;
}
#else
// macOS: the test VST3 has no window (the CLAP test plugin's and Apple's own AUs test windows there)
tresult PLUGIN_API View::attached(void *, FIDString) { return kResultFalse; }
tresult PLUGIN_API View::removed() {
  plug->view = nullptr;
  return kResultOk;
}
void View::draw() {}
tresult PLUGIN_API View::onSize(ViewRect *size) {
  rect = *size;
  return kResultOk;
}
#endif

class Factory final : public IPluginFactory2 {
 public:
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, FUnknown::iid) || same(iid, IPluginFactory::iid) || same(iid, IPluginFactory2::iid)) {
      *obj = this;
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  tresult PLUGIN_API getFactoryInfo(PFactoryInfo *info) override {
    *info = PFactoryInfo();
    strcpy(info->vendor, "HO[LO] Desk");
    strcpy(info->url, "https://github.com/shooter-git/holo-desk");
    info->flags = PFactoryInfo::kUnicode;
    return kResultOk;
  }
  int32 PLUGIN_API countClasses() override { return 2; }
  tresult PLUGIN_API getClassInfo(int32 i, PClassInfo *info) override {
    if (i < 0 || i > 1) return kInvalidArgument;
    *info = PClassInfo();
    (i == 0 ? SYNTH_CID : FX_CID).toTUID(info->cid);
    info->cardinality = PClassInfo::kManyInstances;
    strcpy(info->category, kVstAudioEffectClass);
    strcpy(info->name, i == 0 ? "HO[LO] Test Synth" : "HO[LO] Test FX");
    return kResultOk;
  }
  tresult PLUGIN_API getClassInfo2(int32 i, PClassInfo2 *info) override {
    if (i < 0 || i > 1) return kInvalidArgument;
    *info = PClassInfo2();
    (i == 0 ? SYNTH_CID : FX_CID).toTUID(info->cid);
    info->cardinality = PClassInfo::kManyInstances;
    strcpy(info->category, kVstAudioEffectClass);
    strcpy(info->name, i == 0 ? "HO[LO] Test Synth" : "HO[LO] Test FX");
    strcpy(info->subCategories, i == 0 ? "Instrument|Synth" : "Fx");
    strcpy(info->vendor, "HO[LO] Desk");
    strcpy(info->version, "1.0.0");
    strcpy(info->sdkVersion, "VST 3.8");
    return kResultOk;
  }
  tresult PLUGIN_API createInstance(FIDString cid, FIDString iid, void **obj) override {
    bool synth = FUnknownPrivate::iidEqual(cid, SYNTH_CID.toTUID());
    bool fx = FUnknownPrivate::iidEqual(cid, FX_CID.toTUID());
    if (!synth && !fx) {
      *obj = nullptr;
      return kResultFalse;
    }
    Plug *p = new Plug(fx);
    tresult r = p->queryInterface(iid, obj);
    p->release();
    return r;
  }
};

}  // namespace

EXPORT IPluginFactory *PLUGIN_API GetPluginFactory() {
  static Factory f;
  return &f;
}
#if defined(_WIN32)
EXPORT bool InitDll() { return true; }
EXPORT bool ExitDll() { return true; }
#elif defined(__APPLE__)
EXPORT bool bundleEntry(void *) { return true; }
EXPORT bool bundleExit() { return true; }
#else
EXPORT bool ModuleEntry(void *) { return true; }
EXPORT bool ModuleExit() { return true; }
#endif
