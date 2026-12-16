// holo-plugins: Audio Units on macOS (version 2, and version 3 through the system's bridge), hosted with
// AudioToolbox. The system lists them all: one scan asks it for every instrument and effect.
#import <AudioToolbox/AudioToolbox.h>
#import <AudioUnit/AUCocoaUIView.h>
#import <AudioUnit/AudioUnit.h>
#import <Cocoa/Cocoa.h>
#import <CoreAudioKit/CoreAudioKit.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <map>
#include <mutex>
#include <vector>

#include "instance.h"
#include "ui.h"

namespace holo {

namespace {

std::string fourcc(OSType t) {
  char s[5] = {(char)(t >> 24), (char)(t >> 16), (char)(t >> 8), (char)t, 0};
  for (int i = 0; i < 4; i++)
    if (s[i] == 0) s[i] = ' ';
  return s;
}
OSType fromFourcc(const std::string &s) {
  if (s.size() < 4) return 0;
  return (OSType)((uint8_t)s[0] << 24 | (uint8_t)s[1] << 16 | (uint8_t)s[2] << 8 | (uint8_t)s[3]);
}
std::string uidOf(const AudioComponentDescription &d) {
  return fourcc(d.componentType) + ":" + fourcc(d.componentSubType) + ":" + fourcc(d.componentManufacturer);
}
bool descOf(const std::string &uid, AudioComponentDescription &d) {
  if (uid.size() != 14 || uid[4] != ':' || uid[9] != ':') return false;
  memset(&d, 0, sizeof d);
  d.componentType = fromFourcc(uid.substr(0, 4));
  d.componentSubType = fromFourcc(uid.substr(5, 4));
  d.componentManufacturer = fromFourcc(uid.substr(10, 4));
  return true;
}
std::string cf(CFStringRef s) {
  if (!s) return "";
  char buf[1024];
  if (CFStringGetCString(s, buf, sizeof buf, kCFStringEncodingUTF8)) return buf;
  return "";
}

const OSType TYPES[] = {kAudioUnitType_MusicDevice, kAudioUnitType_MusicEffect, kAudioUnitType_Effect,
                        kAudioUnitType_MIDIProcessor};

void describe(AudioComponent comp, PluginDesc &d) {
  AudioComponentDescription cd{};
  AudioComponentGetDescription(comp, &cd);
  CFStringRef name = nullptr;
  AudioComponentCopyName(comp, &name);
  std::string full = cf(name);
  if (name) CFRelease(name);
  // "Manufacturer: Name"
  size_t colon = full.find(": ");
  d.format = "au";
  d.uid = uidOf(cd);
  d.vendor = colon == std::string::npos ? fourcc(cd.componentManufacturer) : full.substr(0, colon);
  d.name = colon == std::string::npos ? full : full.substr(colon + 2);
  UInt32 version = 0;
  AudioComponentGetVersion(comp, &version);
  char v[32];
  snprintf(v, sizeof v, "%u.%u.%u", (version >> 16) & 0xFFFF, (version >> 8) & 0xFF, version & 0xFF);
  d.version = v;
  d.path = "*";
  d.category = fourcc(cd.componentType);
  bool instrument = cd.componentType == kAudioUnitType_MusicDevice;
  bool midiFx = cd.componentType == kAudioUnitType_MIDIProcessor;
  d.kind = instrument ? "instrument" : midiFx ? "midi" : "effect";
  d.midiIn = cd.componentType != kAudioUnitType_Effect;
  d.midiOut = midiFx;
  if (!instrument && !midiFx) d.ins.push_back({"Input", 2, true});
  if (!midiFx) d.outs.push_back({"Output", 2, true});
  d.editor = true;  // its own view, or the system's view of its parameters
  d.offline = true;
  if (AudioComponentGetDescription(comp, &cd) == noErr && (cd.componentFlags & kAudioComponentFlag_IsV3AudioUnit))
    d.extra.set("v3", true);
}

}  // namespace

class AuInstance final : public Instance {
 public:
  AudioComponent comp = nullptr;
  AudioUnit unit = nullptr;
  double rate = 48000;
  uint32_t maxFrames = HP_BLOCK;
  bool initialized = false;
  bool instrument = false, takesMidi = false;
  UInt32 outElements = 1, inElements = 0;
  std::vector<AudioUnitParameterID> ids;
  std::vector<AudioUnitParameterInfo> infos;
  std::map<AudioUnitParameterID, uint32_t> indexOf;
  double sampleTime = 0;
  std::atomic<uint32_t> latencyNow{0};
  AUEventListenerRef listener = nullptr;
  NSView *view = nil;
  id frameObserver = nil;

  struct Change {
    uint32_t index;
    double value;
  };
  Ring<Change, 1024> pending;

  // per block, audio thread
  float *const *curIn = nullptr;
  uint32_t curNIn = 0;
  hp_transport curTransport{};
  AudioBufferList *bufs = nullptr;

  ~AuInstance() override {
    editorClose();
    if (listener) AUListenerDispose(listener);
    deactivate();
    if (unit) AudioComponentInstanceDispose(unit);
    free(bufs);
  }

  static OSStatus renderInput(void *ref, AudioUnitRenderActionFlags *, const AudioTimeStamp *, UInt32 bus, UInt32 frames,
                              AudioBufferList *io) {
    auto *self = (AuInstance *)ref;
    for (UInt32 c = 0; c < io->mNumberBuffers; c++) {
      uint32_t k = bus * 2 + c;
      float *dst = (float *)io->mBuffers[c].mData;
      if (!dst) continue;
      if (k < self->curNIn && self->curIn[k]) memcpy(dst, self->curIn[k], frames * sizeof(float));
      else memset(dst, 0, frames * sizeof(float));
    }
    return noErr;
  }
  static OSStatus beatAndTempo(void *ref, Float64 *beat, Float64 *tempo) {
    auto *self = (AuInstance *)ref;
    if (beat) *beat = self->curTransport.ppq;
    if (tempo) *tempo = self->curTransport.tempo > 0 ? self->curTransport.tempo : 120;
    return noErr;
  }
  static OSStatus musicalTime(void *ref, UInt32 *deltaNext, Float32 *num, UInt32 *den, Float64 *downbeat) {
    auto *self = (AuInstance *)ref;
    if (deltaNext) *deltaNext = 0;
    if (num) *num = self->curTransport.num > 0 ? self->curTransport.num : 4;
    if (den) *den = self->curTransport.den > 0 ? (UInt32)self->curTransport.den : 4;
    if (downbeat) *downbeat = self->curTransport.bar_ppq;
    return noErr;
  }
  static OSStatus transportState(void *ref, Boolean *playing, Boolean *recording, Boolean *changed, Float64 *sample,
                                 Boolean *cycling, Float64 *cycleStart, Float64 *cycleEnd) {
    auto *self = (AuInstance *)ref;
    auto &t = self->curTransport;
    if (playing) *playing = (t.flags & HP_TR_PLAYING) != 0;
    if (recording) *recording = (t.flags & HP_TR_RECORDING) != 0;
    if (changed) *changed = false;
    if (sample) *sample = t.frame;
    if (cycling) *cycling = (t.flags & HP_TR_CYCLE) != 0;
    if (cycleStart) *cycleStart = t.cycle_start;
    if (cycleEnd) *cycleEnd = t.cycle_end;
    return noErr;
  }
  static void listened(void *ref, void *obj, const AudioUnitEvent *e, UInt64, AudioUnitParameterValue v) {
    (void)obj;
    auto *self = (AuInstance *)ref;
    if (e->mEventType == kAudioUnitEvent_ParameterValueChange) {
      auto it = self->indexOf.find(e->mArgument.mParameter.mParameterID);
      if (it != self->indexOf.end() && self->events.paramEdited) self->events.paramEdited(it->second, self->norm(it->second, v));
      if (self->events.dirty) self->events.dirty();
    } else if (e->mEventType == kAudioUnitEvent_PropertyChange) {
      AudioUnitPropertyID p = e->mArgument.mProperty.mPropertyID;
      if (p == kAudioUnitProperty_Latency && self->events.latencyChanged) self->events.latencyChanged();
      if (p == kAudioUnitProperty_ParameterList && self->events.paramsChanged) self->events.paramsChanged();
      if ((p == kAudioUnitProperty_PresentPreset || p == kAudioUnitProperty_ClassInfo) && self->events.dirty) self->events.dirty();
    }
  }

  bool setUp(AudioComponent c, std::string &error) {
    comp = c;
    describe(comp, desc);
    AudioComponentDescription cd{};
    AudioComponentGetDescription(comp, &cd);
    instrument = cd.componentType == kAudioUnitType_MusicDevice;
    takesMidi = cd.componentType != kAudioUnitType_Effect;
    // made the asynchronous way (a version 3 unit may load out of process), the run loop turning meanwhile
    __block AudioUnit made = nullptr;
    __block OSStatus result = noErr;
    __block bool done = false;
    AudioComponentInstantiate(comp, 0, ^(AudioComponentInstance inst, OSStatus err) {
      made = inst;
      result = err;
      done = true;
    });
    for (int i = 0; i < 3000 && !done; i++) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.01, true);
    if (!done || result != noErr || !made) {
      error = "the Audio Unit didn't start";
      return false;
    }
    unit = made;
    UInt32 size = sizeof outElements;
    AudioUnitGetProperty(unit, kAudioUnitProperty_ElementCount, kAudioUnitScope_Output, 0, &outElements, &size);
    size = sizeof inElements;
    AudioUnitGetProperty(unit, kAudioUnitProperty_ElementCount, kAudioUnitScope_Input, 0, &inElements, &size);
    outElements = std::max<UInt32>(1, std::min<UInt32>(outElements, HP_MAX_OUT / 2));
    inElements = std::min<UInt32>(inElements, HP_MAX_IN / 2);
    desc.outs.clear();
    for (UInt32 e = 0; e < outElements; e++) desc.outs.push_back({e ? "Output " + std::to_string(e + 1) : "Output", 2, e == 0});
    desc.ins.clear();
    if (!instrument)
      for (UInt32 e = 0; e < inElements; e++) desc.ins.push_back({e ? "Side chain" : "Input", 2, e == 0});
    loadParams();
    AUEventListenerCreate(listened, this, CFRunLoopGetMain(), kCFRunLoopDefaultMode, 0.05, 0.05, &listener);
    for (AudioUnitParameterID id : ids) {
      AudioUnitEvent e{};
      e.mEventType = kAudioUnitEvent_ParameterValueChange;
      e.mArgument.mParameter.mAudioUnit = unit;
      e.mArgument.mParameter.mParameterID = id;
      e.mArgument.mParameter.mScope = kAudioUnitScope_Global;
      AUEventListenerAddEventType(listener, this, &e);
    }
    for (AudioUnitPropertyID p : {kAudioUnitProperty_Latency, kAudioUnitProperty_ParameterList,
                                  kAudioUnitProperty_PresentPreset, kAudioUnitProperty_ClassInfo}) {
      AudioUnitEvent e{};
      e.mEventType = kAudioUnitEvent_PropertyChange;
      e.mArgument.mProperty.mAudioUnit = unit;
      e.mArgument.mProperty.mPropertyID = p;
      e.mArgument.mProperty.mScope = kAudioUnitScope_Global;
      AUEventListenerAddEventType(listener, this, &e);
    }
    return true;
  }

  void loadParams() {
    ids.clear();
    infos.clear();
    indexOf.clear();
    UInt32 size = 0;
    if (AudioUnitGetPropertyInfo(unit, kAudioUnitProperty_ParameterList, kAudioUnitScope_Global, 0, &size, nullptr) != noErr)
      return;
    std::vector<AudioUnitParameterID> list(size / sizeof(AudioUnitParameterID));
    if (list.empty()) return;
    AudioUnitGetProperty(unit, kAudioUnitProperty_ParameterList, kAudioUnitScope_Global, 0, list.data(), &size);
    for (auto id : list) {
      AudioUnitParameterInfo info{};
      UInt32 s = sizeof info;
      if (AudioUnitGetProperty(unit, kAudioUnitProperty_ParameterInfo, kAudioUnitScope_Global, id, &info, &s) != noErr)
        continue;
      indexOf[id] = (uint32_t)ids.size();
      ids.push_back(id);
      infos.push_back(info);
    }
  }

  bool activate(double r, uint32_t mf, bool offline, std::string &error) override {
    deactivate();
    rate = r;
    maxFrames = mf;
    AudioStreamBasicDescription f{};
    f.mSampleRate = r;
    f.mFormatID = kAudioFormatLinearPCM;
    f.mFormatFlags = kAudioFormatFlagsNativeFloatPacked | kAudioFormatFlagIsNonInterleaved;
    f.mBytesPerPacket = 4;
    f.mFramesPerPacket = 1;
    f.mBytesPerFrame = 4;
    f.mChannelsPerFrame = 2;
    f.mBitsPerChannel = 32;
    for (UInt32 e = 0; e < outElements; e++)
      AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, e, &f, sizeof f);
    for (UInt32 e = 0; e < inElements; e++) {
      AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, e, &f, sizeof f);
      AURenderCallbackStruct cb{renderInput, this};
      AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, e, &cb, sizeof cb);
    }
    UInt32 frames = mf;
    AudioUnitSetProperty(unit, kAudioUnitProperty_MaximumFramesPerSlice, kAudioUnitScope_Global, 0, &frames, sizeof frames);
    UInt32 off = offline ? 1 : 0;
    AudioUnitSetProperty(unit, kAudioUnitProperty_OfflineRender, kAudioUnitScope_Global, 0, &off, sizeof off);
    HostCallbackInfo hc{};
    hc.hostUserData = this;
    hc.beatAndTempoProc = beatAndTempo;
    hc.musicalTimeLocationProc = musicalTime;
    hc.transportStateProc2 = transportState;
    AudioUnitSetProperty(unit, kAudioUnitProperty_HostCallbacks, kAudioUnitScope_Global, 0, &hc, sizeof hc);
    OSStatus st = AudioUnitInitialize(unit);
    if (st != noErr) {
      error = "the Audio Unit didn't start at this rate (" + std::to_string((int)st) + ")";
      return false;
    }
    initialized = true;
    free(bufs);
    bufs = (AudioBufferList *)calloc(1, sizeof(AudioBufferList) + sizeof(AudioBuffer) * 2);
    latency();
    return true;
  }
  void deactivate() override {
    if (!initialized) return;
    AudioUnitUninitialize(unit);
    initialized = false;
  }

  std::vector<ParamInfo> params() override {
    std::vector<ParamInfo> out;
    for (size_t i = 0; i < ids.size(); i++) {
      auto &in = infos[i];
      ParamInfo p;
      p.id = ids[i];
      p.key = std::to_string(ids[i]);
      p.name = (in.flags & kAudioUnitParameterFlag_HasCFNameString) && in.cfNameString ? cf(in.cfNameString) : in.name;
      p.min = in.minValue;
      p.max = in.maxValue;
      p.def = in.defaultValue;
      p.steps = in.unit == kAudioUnitParameterUnit_Indexed || in.unit == kAudioUnitParameterUnit_Boolean
                    ? (int)std::lround(in.maxValue - in.minValue)
                    : 0;
      p.automatable = (in.flags & kAudioUnitParameterFlag_NonRealTime) == 0;
      p.readonly = (in.flags & kAudioUnitParameterFlag_IsWritable) == 0;
      out.push_back(p);
    }
    return out;
  }
  double norm(uint32_t index, double plain) const {
    auto &in = infos[index];
    double span = in.maxValue - in.minValue;
    return span > 0 ? std::min(1.0, std::max(0.0, (plain - in.minValue) / span)) : 0;
  }
  double plain(uint32_t index, double n) const {
    auto &in = infos[index];
    double v = in.minValue + std::min(1.0, std::max(0.0, n)) * (in.maxValue - in.minValue);
    if (in.unit == kAudioUnitParameterUnit_Indexed || in.unit == kAudioUnitParameterUnit_Boolean) v = std::round(v);
    return v;
  }
  double paramGet(uint32_t index) override {
    if (index >= ids.size()) return 0;
    AudioUnitParameterValue v = 0;
    AudioUnitGetParameter(unit, ids[index], kAudioUnitScope_Global, 0, &v);
    return norm(index, v);
  }
  void paramSet(uint32_t index, double value) override {
    if (index >= ids.size()) return;
    if (!initialized) AudioUnitSetParameter(unit, ids[index], kAudioUnitScope_Global, 0, (AudioUnitParameterValue)plain(index, value), 0);
    else pending.push({index, value});
  }
  std::string paramText(uint32_t index, double value) override {
    if (index >= ids.size()) return "";
    AudioUnitParameterValue pv = (AudioUnitParameterValue)plain(index, value);
    AudioUnitParameterStringFromValue s{ids[index], &pv, nullptr};
    UInt32 size = sizeof s;
    if (AudioUnitGetProperty(unit, kAudioUnitProperty_ParameterStringFromValue, kAudioUnitScope_Global, 0, &s, &size) ==
            noErr &&
        s.outString) {
      std::string t = cf(s.outString);
      CFRelease(s.outString);
      return t;
    }
    char buf[32];
    snprintf(buf, sizeof buf, "%g", pv);
    return buf;
  }

  bool stateGet(std::string &bytes) override {
    CFPropertyListRef plist = nullptr;
    UInt32 size = sizeof plist;
    if (AudioUnitGetProperty(unit, kAudioUnitProperty_ClassInfo, kAudioUnitScope_Global, 0, &plist, &size) != noErr ||
        !plist)
      return false;
    CFDataRef data = CFPropertyListCreateData(nullptr, plist, kCFPropertyListBinaryFormat_v1_0, 0, nullptr);
    CFRelease(plist);
    if (!data) return false;
    bytes.assign((const char *)CFDataGetBytePtr(data), (size_t)CFDataGetLength(data));
    CFRelease(data);
    return true;
  }
  bool stateSet(const std::string &bytes, std::string &error) override {
    CFDataRef data = CFDataCreate(nullptr, (const UInt8 *)bytes.data(), (CFIndex)bytes.size());
    CFPropertyListRef plist = CFPropertyListCreateWithData(nullptr, data, kCFPropertyListImmutable, nullptr, nullptr);
    CFRelease(data);
    if (!plist) {
      error = "not an Audio Unit state";
      return false;
    }
    OSStatus st = AudioUnitSetProperty(unit, kAudioUnitProperty_ClassInfo, kAudioUnitScope_Global, 0, &plist, sizeof plist);
    CFRelease(plist);
    if (st != noErr) {
      error = "the Audio Unit refused its state";
      return false;
    }
    // everyone (its view among them) hears that every parameter may have moved
    AudioUnitParameter all{unit, kAUParameterListener_AnyParameter, kAudioUnitScope_Global, 0};
    AUParameterListenerNotify(nullptr, nullptr, &all);
    return true;
  }
  uint32_t latency() override {
    Float64 s = 0;
    UInt32 size = sizeof s;
    if (AudioUnitGetProperty(unit, kAudioUnitProperty_Latency, kAudioUnitScope_Global, 0, &s, &size) == noErr)
      latencyNow = (uint32_t)std::lround(s * rate);
    return latencyNow;
  }
  uint32_t tail() override {
    Float64 s = 0;
    UInt32 size = sizeof s;
    if (AudioUnitGetProperty(unit, kAudioUnitProperty_TailTime, kAudioUnitScope_Global, 0, &s, &size) != noErr) return 0;
    return std::isinf(s) ? 0xFFFFFFFFu : (uint32_t)std::lround(s * rate);
  }

  // ---- editor: its own Cocoa view, else the system's view of its parameters ----
  bool hasEditor() override { return true; }
  bool editorOpen(void *parent, int &width, int &height) override {
    NSView *container = (__bridge NSView *)parent;
    NSView *v = nil;
    UInt32 size = 0;
    if (AudioUnitGetPropertyInfo(unit, kAudioUnitProperty_CocoaUI, kAudioUnitScope_Global, 0, &size, nullptr) == noErr &&
        size >= sizeof(AudioUnitCocoaViewInfo)) {
      std::vector<uint8_t> buf(size);
      auto *info = (AudioUnitCocoaViewInfo *)buf.data();
      if (AudioUnitGetProperty(unit, kAudioUnitProperty_CocoaUI, kAudioUnitScope_Global, 0, info, &size) == noErr) {
        NSURL *url = (__bridge NSURL *)info->mCocoaAUViewBundleLocation;
        NSString *cls = (__bridge NSString *)info->mCocoaAUViewClass[0];
        NSBundle *b = url ? [NSBundle bundleWithURL:url] : nil;
        Class factoryClass = b ? [b classNamed:cls] : nil;
        if (factoryClass && [factoryClass conformsToProtocol:@protocol(AUCocoaUIBase)]) {
          id<AUCocoaUIBase> factory = [[factoryClass alloc] init];
          v = [factory uiViewForAudioUnit:unit withSize:NSZeroSize];
        }
        if (info->mCocoaAUViewBundleLocation) CFRelease(info->mCocoaAUViewBundleLocation);
        for (UInt32 i = 0; i < (size - sizeof(CFURLRef)) / sizeof(CFStringRef); i++)
          if (info->mCocoaAUViewClass[i]) CFRelease(info->mCocoaAUViewClass[i]);
      }
    }
    if (!v) v = [[AUGenericView alloc] initWithAudioUnit:unit];
    if (!v) return false;
    view = v;
    [container addSubview:v];
    v.frameOrigin = NSZeroPoint;
    width = (int)v.frame.size.width;
    height = (int)v.frame.size.height;
    v.postsFrameChangedNotifications = YES;
    AuInstance *self = this;
    frameObserver = [[NSNotificationCenter defaultCenter] addObserverForName:NSViewFrameDidChangeNotification
                                                                      object:v
                                                                       queue:nil
                                                                  usingBlock:^(NSNotification *n) {
                                                                    (void)n;
                                                                    // its view grew or shrank (a page changed): the window follows
                                                                    if (self->events.resizeRequest)
                                                                      self->events.resizeRequest((int)self->view.frame.size.width,
                                                                                                 (int)self->view.frame.size.height);
                                                                  }];
    return true;
  }
  void editorClose() override {
    if (frameObserver) [[NSNotificationCenter defaultCenter] removeObserver:frameObserver];
    frameObserver = nil;
    [view removeFromSuperview];
    view = nil;
  }
  bool editorCanResize() override { return view && [view isKindOfClass:[AUGenericView class]]; }
  bool editorSetSize(int &width, int &height) override {
    if (!view) return false;
    if (editorCanResize()) [view setFrameSize:NSMakeSize(width, height)];
    width = (int)view.frame.size.width;
    height = (int)view.frame.size.height;
    return true;
  }

  // ---- audio thread ----
  void process(hp_slot *s, float *const *in, uint32_t nIn, float *const *out, uint32_t nOut) override {
    auto &c = s->ctl;
    uint32_t frames = std::min<uint32_t>(c.frames, HP_BLOCK);
    if (!initialized) {
      for (uint32_t k = 0; k < nOut; k++) memset(out[k], 0, frames * sizeof(float));
      c.status = HP_ST_SILENT;
      return;
    }
    curIn = in;
    curNIn = nIn;
    curTransport = c.transport;
    if (c.flags & HP_RUN_RESET) AudioUnitReset(unit, kAudioUnitScope_Global, 0);
    {
      Change ch;
      while (pending.pop(ch))
        AudioUnitSetParameter(unit, ids[ch.index], kAudioUnitScope_Global, 0, (AudioUnitParameterValue)plain(ch.index, ch.value), 0);
    }
    uint32_t np = std::min<uint32_t>(c.n_params, HP_MAX_PARAMS);
    for (uint32_t i = 0; i < np; i++) {
      auto &p = s->params[i];
      if (p.index < ids.size())
        AudioUnitSetParameter(unit, ids[p.index], kAudioUnitScope_Global, 0, (AudioUnitParameterValue)plain(p.index, p.value),
                              std::min<uint32_t>(p.offset, frames - 1));
    }
    if (takesMidi) {
      uint32_t ne = std::min<uint32_t>(c.n_events, HP_MAX_EVENTS);
      for (uint32_t i = 0; i < ne; i++) {
        const hp_event &ev = s->events[i];
        UInt32 off = std::min<uint32_t>(ev.offset, frames - 1);
        uint8_t ch = ev.channel & 15;
        auto midi = [&](uint8_t a, uint8_t b, uint8_t cc) { MusicDeviceMIDIEvent(unit, a, b, cc, off); };
        switch (ev.type) {
          case HP_EV_NOTE_ON: midi(0x90 | ch, ev.key & 127, (uint8_t)std::max(1, std::min(127, (int)std::lround(ev.value * 127)))); break;
          case HP_EV_NOTE_OFF: midi(0x80 | ch, ev.key & 127, (uint8_t)std::min(127, (int)std::lround(ev.value * 127))); break;
          case HP_EV_CC: midi(0xB0 | ch, ev.key & 127, (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127)); break;
          case HP_EV_BEND: {
            int v = std::max(0, std::min(16383, (int)std::lround((ev.value + 1.f) * 8192.f)));
            midi(0xE0 | ch, v & 127, v >> 7);
            break;
          }
          case HP_EV_PRESSURE: midi(0xD0 | ch, (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127), 0); break;
          case HP_EV_POLY: midi(0xA0 | ch, ev.key & 127, (uint8_t)std::lround(std::min(1.f, std::max(0.f, ev.value)) * 127)); break;
          case HP_EV_PROGRAM: midi(0xC0 | ch, ev.key & 127, 0); break;
          case HP_EV_ALL_OFF: midi(0xB0 | ch, 123, 0); break;
          case HP_EV_MIDI: midi(ev.data & 0xFF, (ev.data >> 8) & 0x7F, (ev.data >> 16) & 0x7F); break;
        }
      }
    }
    AudioTimeStamp ts{};
    ts.mSampleTime = sampleTime;
    ts.mFlags = kAudioTimeStampSampleTimeValid;
    bool good = true;
    for (UInt32 e = 0; e < outElements; e++) {
      uint32_t k = e * 2;
      bufs->mNumberBuffers = 2;
      for (int ch = 0; ch < 2; ch++) {
        static thread_local float scratch[HP_BLOCK];
        float *dst = k + ch < nOut ? out[k + ch] : scratch;
        bufs->mBuffers[ch].mNumberChannels = 1;
        bufs->mBuffers[ch].mDataByteSize = frames * sizeof(float);
        bufs->mBuffers[ch].mData = dst;
      }
      AudioUnitRenderActionFlags flags = 0;
      if (AudioUnitRender(unit, &flags, &ts, e, frames, bufs) != noErr) good = false;
      // a unit may answer with buffers of its own: the sound is copied where it belongs
      for (int ch = 0; ch < 2; ch++)
        if (k + ch < nOut && bufs->mBuffers[ch].mData != out[k + ch])
          memcpy(out[k + ch], bufs->mBuffers[ch].mData, frames * sizeof(float));
    }
    for (uint32_t k = outElements * 2; k < nOut; k++) memset(out[k], 0, frames * sizeof(float));
    sampleTime += frames;
    c.status = good ? HP_ST_OK : HP_ST_ERROR;
    c.sleep = 0;
    c.latency = latencyNow.load();
    c.out_n_events = 0;
    c.out_n_params = 0;
  }
};

namespace {

class AuFormat final : public Format {
 public:
  const char *id() const override { return "au"; }
  bool scan(const std::string &path, std::vector<PluginDesc> &found, std::string &error) override {
    (void)path;
    (void)error;
    for (OSType type : TYPES) {
      AudioComponentDescription d{};
      d.componentType = type;
      AudioComponent c = nullptr;
      while ((c = AudioComponentFindNext(c, &d))) {
        PluginDesc p;
        describe(c, p);
        found.push_back(p);
      }
    }
    return true;
  }
  std::unique_ptr<Instance> load(const std::string &path, const std::string &uid, std::string &error) override {
    (void)path;
    AudioComponentDescription d{};
    if (!descOf(uid, d)) {
      error = "not an Audio Unit's identity: " + uid;
      return nullptr;
    }
    AudioComponent c = AudioComponentFindNext(nullptr, &d);
    if (!c) {
      error = "no such Audio Unit here";
      return nullptr;
    }
    auto inst = std::make_unique<AuInstance>();
    if (!inst->setUp(c, error)) return nullptr;
    return inst;
  }
};

}  // namespace

Format *auFormat() {
  static AuFormat f;
  return &f;
}

}  // namespace holo
