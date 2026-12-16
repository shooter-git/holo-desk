// holo-plugins: VST3, hosted through the VST3 SDK's interfaces (pluginterfaces, MIT since VST 3.8).
// Nothing else of the SDK: the host's side of each interface is here.
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstring>
#include <map>
#include <memory>
#include <vector>

#include "instance.h"
#include "lib.h"
#include "pluginterfaces/base/funknown.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/gui/iplugviewcontentscalesupport.h"
#include "pluginterfaces/vst/ivstattributes.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivsthostapplication.h"
#include "pluginterfaces/vst/ivstmessage.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "pluginterfaces/vst/ivstpluginterfacesupport.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "pluginterfaces/vst/ivstunits.h"
#include "ui.h"

#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#endif

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace holo {

class Vst3Instance;

namespace {

bool same(const TUID a, const TUID b) { return FUnknownPrivate::iidEqual(a, b); }

std::string str16(const char16 *s, size_t max) { return utf8((const char16_t *)s, max); }
void put16(String128 out, const std::string &s) {
  std::u16string w = utf16(s);
  size_t n = std::min<size_t>(w.size(), 127);
  memcpy(out, w.data(), n * sizeof(char16));
  out[n] = 0;
}

std::string uidOf(const TUID cid) {
  char buf[64] = {0};
  FUID::fromTUID(cid).toString(buf);
  return buf;
}

// ---- the host's side of the interfaces ----

// a stream over bytes in memory: states go in and out this way
class Stream final : public IBStream, public ISizeableStream {
 public:
  std::string data;
  int64 pos = 0;
  std::atomic<uint32> refs{1};
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IBStream::iid) || same(iid, FUnknown::iid)) {
      *obj = static_cast<IBStream *>(this);
      addRef();
      return kResultOk;
    }
    if (same(iid, ISizeableStream::iid)) {
      *obj = static_cast<ISizeableStream *>(this);
      addRef();
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return ++refs; }
  uint32 PLUGIN_API release() override { return --refs; }  // owned by whoever made it on the stack
  tresult PLUGIN_API read(void *buffer, int32 numBytes, int32 *numBytesRead) override {
    int64 n = std::max<int64>(0, std::min<int64>(numBytes, (int64)data.size() - pos));
    if (n > 0) memcpy(buffer, data.data() + pos, (size_t)n);
    pos += n;
    if (numBytesRead) *numBytesRead = (int32)n;
    return kResultOk;
  }
  tresult PLUGIN_API write(void *buffer, int32 numBytes, int32 *numBytesWritten) override {
    if (numBytes < 0) return kInvalidArgument;
    if ((size_t)(pos + numBytes) > data.size()) data.resize((size_t)(pos + numBytes));
    memcpy(&data[(size_t)pos], buffer, (size_t)numBytes);
    pos += numBytes;
    if (numBytesWritten) *numBytesWritten = numBytes;
    return kResultOk;
  }
  tresult PLUGIN_API seek(int64 p, int32 mode, int64 *result) override {
    int64 base = mode == kIBSeekSet ? 0 : mode == kIBSeekCur ? pos : (int64)data.size();
    int64 to = base + p;
    if (to < 0) return kInvalidArgument;
    pos = to;
    if (result) *result = pos;
    return kResultOk;
  }
  tresult PLUGIN_API tell(int64 *p) override {
    if (p) *p = pos;
    return kResultOk;
  }
  tresult PLUGIN_API getStreamSize(int64 &size) override {
    size = (int64)data.size();
    return kResultOk;
  }
  tresult PLUGIN_API setStreamSize(int64 size) override {
    data.resize((size_t)std::max<int64>(0, size));
    return kResultOk;
  }
};

// IAttributeList and IMessage, made for plugins that talk between their two halves
class Attributes final : public IAttributeList {
 public:
  std::atomic<uint32> refs{1};
  std::map<std::string, int64> ints;
  std::map<std::string, double> floats;
  std::map<std::string, std::u16string> strings;
  std::map<std::string, std::string> binaries;
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IAttributeList::iid) || same(iid, FUnknown::iid)) {
      *obj = this;
      addRef();
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return ++refs; }
  uint32 PLUGIN_API release() override {
    uint32 r = --refs;
    if (!r) delete this;
    return r;
  }
  tresult PLUGIN_API setInt(AttrID id, int64 v) override {
    ints[id] = v;
    return kResultOk;
  }
  tresult PLUGIN_API getInt(AttrID id, int64 &v) override {
    auto it = ints.find(id);
    if (it == ints.end()) return kResultFalse;
    v = it->second;
    return kResultOk;
  }
  tresult PLUGIN_API setFloat(AttrID id, double v) override {
    floats[id] = v;
    return kResultOk;
  }
  tresult PLUGIN_API getFloat(AttrID id, double &v) override {
    auto it = floats.find(id);
    if (it == floats.end()) return kResultFalse;
    v = it->second;
    return kResultOk;
  }
  tresult PLUGIN_API setString(AttrID id, const TChar *s) override {
    strings[id] = s ? std::u16string((const char16_t *)s) : std::u16string();
    return kResultOk;
  }
  tresult PLUGIN_API getString(AttrID id, TChar *s, uint32 bytes) override {
    auto it = strings.find(id);
    if (it == strings.end() || bytes < sizeof(TChar)) return kResultFalse;
    size_t n = std::min<size_t>(it->second.size(), bytes / sizeof(TChar) - 1);
    memcpy(s, it->second.data(), n * sizeof(TChar));
    s[n] = 0;
    return kResultOk;
  }
  tresult PLUGIN_API setBinary(AttrID id, const void *d, uint32 size) override {
    binaries[id] = std::string((const char *)d, size);
    return kResultOk;
  }
  tresult PLUGIN_API getBinary(AttrID id, const void *&d, uint32 &size) override {
    auto it = binaries.find(id);
    if (it == binaries.end()) return kResultFalse;
    d = it->second.data();
    size = (uint32)it->second.size();
    return kResultOk;
  }
};

class Message final : public IMessage {
 public:
  std::atomic<uint32> refs{1};
  std::string id;
  Attributes *attrs = new Attributes();
  ~Message() { attrs->release(); }
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IMessage::iid) || same(iid, FUnknown::iid)) {
      *obj = this;
      addRef();
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return ++refs; }
  uint32 PLUGIN_API release() override {
    uint32 r = --refs;
    if (!r) delete this;
    return r;
  }
  FIDString PLUGIN_API getMessageID() override { return id.c_str(); }
  void PLUGIN_API setMessageID(FIDString m) override { id = m ? m : ""; }
  IAttributeList *PLUGIN_API getAttributes() override { return attrs; }
};

class HostApp final : public IHostApplication, public IPlugInterfaceSupport {
 public:
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IHostApplication::iid) || same(iid, FUnknown::iid)) {
      *obj = static_cast<IHostApplication *>(this);
      return kResultOk;
    }
    if (same(iid, IPlugInterfaceSupport::iid)) {
      *obj = static_cast<IPlugInterfaceSupport *>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  tresult PLUGIN_API getName(String128 name) override {
    put16(name, "HO[LO] Engine");
    return kResultOk;
  }
  tresult PLUGIN_API createInstance(TUID cid, TUID iid, void **obj) override {
    if (same(cid, IMessage::iid) && same(iid, IMessage::iid)) {
      *obj = new Message();
      return kResultOk;
    }
    if (same(cid, IAttributeList::iid) && same(iid, IAttributeList::iid)) {
      *obj = new Attributes();
      return kResultOk;
    }
    *obj = nullptr;
    return kResultFalse;
  }
  tresult PLUGIN_API isPlugInterfaceSupported(const TUID iid) override {
    if (same(iid, IComponent::iid) || same(iid, IAudioProcessor::iid) || same(iid, IEditController::iid) ||
        same(iid, IConnectionPoint::iid) || same(iid, IMidiMapping::iid) || same(iid, IPlugView::iid) ||
        same(iid, IPlugViewContentScaleSupport::iid))
      return kResultTrue;
    return kResultFalse;
  }
};

FUnknown *hostApp() {
  static HostApp h;
  return static_cast<IHostApplication *>(&h);
}

// ---- events and parameter changes of a block ----

class Events final : public IEventList {
 public:
  Event items[HP_MAX_EVENTS + 64];
  int32 count = 0;
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IEventList::iid) || same(iid, FUnknown::iid)) {
      *obj = this;
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  int32 PLUGIN_API getEventCount() override { return count; }
  tresult PLUGIN_API getEvent(int32 index, Event &e) override {
    if (index < 0 || index >= count) return kInvalidArgument;
    e = items[index];
    return kResultOk;
  }
  tresult PLUGIN_API addEvent(Event &e) override {
    if (count >= (int32)(sizeof items / sizeof items[0])) return kOutOfMemory;
    items[count++] = e;
    return kResultOk;
  }
};

class Queue final : public IParamValueQueue {
 public:
  ParamID id = 0;
  int32 n = 0;
  int32 offsets[HP_BLOCK + 8];
  ParamValue values[HP_BLOCK + 8];
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IParamValueQueue::iid) || same(iid, FUnknown::iid)) {
      *obj = this;
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  ParamID PLUGIN_API getParameterId() override { return id; }
  int32 PLUGIN_API getPointCount() override { return n; }
  tresult PLUGIN_API getPoint(int32 i, int32 &offset, ParamValue &value) override {
    if (i < 0 || i >= n) return kInvalidArgument;
    offset = offsets[i];
    value = values[i];
    return kResultOk;
  }
  tresult PLUGIN_API addPoint(int32 offset, ParamValue value, int32 &index) override {
    // a later point at the same offset replaces the earlier
    if (n > 0 && offsets[n - 1] == offset) {
      values[n - 1] = value;
      index = n - 1;
      return kResultOk;
    }
    if (n > 0 && offset < offsets[n - 1]) offset = offsets[n - 1];
    if (n >= (int32)(sizeof offsets / sizeof offsets[0])) {
      values[n - 1] = value;
      index = n - 1;
      return kResultOk;
    }
    offsets[n] = offset;
    values[n] = value;
    index = n++;
    return kResultOk;
  }
};

class Changes final : public IParameterChanges {
 public:
  std::vector<Queue> queues;
  int32 count = 0;
  Changes() : queues(256) {}
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IParameterChanges::iid) || same(iid, FUnknown::iid)) {
      *obj = this;
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  int32 PLUGIN_API getParameterCount() override { return count; }
  IParamValueQueue *PLUGIN_API getParameterData(int32 i) override {
    return i >= 0 && i < count ? &queues[(size_t)i] : nullptr;
  }
  IParamValueQueue *PLUGIN_API addParameterData(const ParamID &id, int32 &index) override {
    for (int32 i = 0; i < count; i++)
      if (queues[(size_t)i].id == id) {
        index = i;
        return &queues[(size_t)i];
      }
    if (count >= (int32)queues.size()) return nullptr;
    index = count;
    Queue &q = queues[(size_t)count++];
    q.id = id;
    q.n = 0;
    return &q;
  }
  void clear() { count = 0; }
  void add(ParamID id, int32 offset, ParamValue v) {
    int32 index;
    if (auto *q = addParameterData(id, index)) q->addPoint(offset, v, index);
  }
};

struct Vst3Module {
  Library lib;
  IPluginFactory *factory = nullptr;
  bool entered = false;
};
std::map<std::string, std::unique_ptr<Vst3Module>> modules;

Vst3Module *openModule(const std::string &path, std::string &error) {
  auto it = modules.find(path);
  if (it != modules.end()) return it->second.get();
  auto m = std::make_unique<Vst3Module>();
  std::string bin = vst3Binary(path);
  if (!m->lib.open(bin, error)) return nullptr;
#if defined(_WIN32)
  typedef bool (*InitDll)();
  if (auto init = (InitDll)m->lib.function("InitDll")) m->entered = init();
#elif defined(__APPLE__)
  typedef bool (*BundleEntry)(CFBundleRef);
  if (auto entry = (BundleEntry)m->lib.function("bundleEntry")) {
    if (!entry((CFBundleRef)m->lib.bundle())) {
      error = "the plugin's bundleEntry failed";
      return nullptr;
    }
    m->entered = true;
  }
#else
  typedef bool (*ModuleEntry)(void *);
  if (auto entry = (ModuleEntry)m->lib.function("ModuleEntry")) {
    if (!entry(m->lib.handle())) {
      error = "the plugin's ModuleEntry failed";
      return nullptr;
    }
    m->entered = true;
  }
#endif
  typedef IPluginFactory *(PLUGIN_API * GetFactory)();
  auto get = (GetFactory)m->lib.function("GetPluginFactory");
  if (!get) {
    error = "no GetPluginFactory in " + bin;
    return nullptr;
  }
  m->factory = get();
  if (!m->factory) {
    error = "the plugin gave no factory";
    return nullptr;
  }
  IPluginFactory3 *f3 = nullptr;
  if (m->factory->queryInterface(IPluginFactory3::iid, (void **)&f3) == kResultOk && f3) {
    f3->setHostContext(hostApp());
    f3->release();
  }
  auto *raw = m.get();
  modules[path] = std::move(m);
  return raw;
}

std::string kindOfSub(const std::string &sub) {
  std::string s = lower(sub);
  if (s.find("instrument") != std::string::npos || s.find("synth") != std::string::npos ||
      s.find("sampler") != std::string::npos || s.find("drum") != std::string::npos)
    return "instrument";
  if (s.find("fx") != std::string::npos) return "effect";
  return "effect";
}

void classes(Vst3Module *m, const std::string &path, std::vector<PluginDesc> &out,
             std::map<std::string, std::array<char, 16>> *ids = nullptr) {
  PFactoryInfo fi{};
  m->factory->getFactoryInfo(&fi);
  IPluginFactory2 *f2 = nullptr;
  m->factory->queryInterface(IPluginFactory2::iid, (void **)&f2);
  int32 n = m->factory->countClasses();
  for (int32 i = 0; i < n; i++) {
    PClassInfo ci{};
    if (m->factory->getClassInfo(i, &ci) != kResultOk) continue;
    if (strcmp(ci.category, kVstAudioEffectClass) != 0) continue;
    PluginDesc d;
    d.format = "vst3";
    d.uid = uidOf(ci.cid);
    d.name = ci.name;
    d.vendor = fi.vendor;
    d.path = path;
    d.kind = "effect";
    PClassInfo2 c2{};
    if (f2 && f2->getClassInfo2(i, &c2) == kResultOk) {
      if (c2.vendor[0]) d.vendor = c2.vendor;
      d.version = c2.version;
      d.category = c2.subCategories;
      d.kind = kindOfSub(c2.subCategories);
    }
    d.offline = true;
    d.archs.push_back(machineArchs(vst3Binary(path)));
    out.push_back(d);
    if (ids) memcpy((*ids)[d.uid].data(), ci.cid, sizeof(TUID));
  }
  if (f2) f2->release();
}

class Frame final : public IPlugFrame
#if defined(__linux__)
    ,
                    public Linux::IRunLoop
#endif
{
 public:
  Vst3Instance *owner = nullptr;
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IPlugFrame::iid) || same(iid, FUnknown::iid)) {
      *obj = static_cast<IPlugFrame *>(this);
      return kResultOk;
    }
#if defined(__linux__)
    if (same(iid, Linux::IRunLoop::iid)) {
      *obj = static_cast<Linux::IRunLoop *>(this);
      return kResultOk;
    }
#endif
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  tresult PLUGIN_API resizeView(IPlugView *view, ViewRect *size) override;
#if defined(__linux__)
  std::map<Linux::IEventHandler *, int> handlers;
  std::map<Linux::ITimerHandler *, int> timers;
  tresult PLUGIN_API registerEventHandler(Linux::IEventHandler *h, Linux::FileDescriptor fd) override {
    handlers[h] = ui::addFd(fd, 1, [h](int f, int) { h->onFDIsSet(f); });
    return kResultOk;
  }
  tresult PLUGIN_API unregisterEventHandler(Linux::IEventHandler *h) override {
    auto it = handlers.find(h);
    if (it == handlers.end()) return kResultFalse;
    ui::removeFd(it->second);
    handlers.erase(it);
    return kResultOk;
  }
  tresult PLUGIN_API registerTimer(Linux::ITimerHandler *h, Linux::TimerInterval ms) override {
    timers[h] = ui::addTimer((uint32_t)std::max<uint64>(10, ms), [h]() { h->onTimer(); });
    return kResultOk;
  }
  tresult PLUGIN_API unregisterTimer(Linux::ITimerHandler *h) override {
    auto it = timers.find(h);
    if (it == timers.end()) return kResultFalse;
    ui::removeTimer(it->second);
    timers.erase(it);
    return kResultOk;
  }
  ~Frame() {
    for (auto &h : handlers) ui::removeFd(h.second);
    for (auto &t : timers) ui::removeTimer(t.second);
  }
#endif
};

class Handler final : public IComponentHandler, public IComponentHandler2 {
 public:
  Vst3Instance *owner = nullptr;
  tresult PLUGIN_API queryInterface(const TUID iid, void **obj) override {
    if (same(iid, IComponentHandler::iid) || same(iid, FUnknown::iid)) {
      *obj = static_cast<IComponentHandler *>(this);
      return kResultOk;
    }
    if (same(iid, IComponentHandler2::iid)) {
      *obj = static_cast<IComponentHandler2 *>(this);
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }
  tresult PLUGIN_API beginEdit(ParamID) override { return kResultOk; }
  tresult PLUGIN_API performEdit(ParamID id, ParamValue v) override;
  tresult PLUGIN_API endEdit(ParamID) override { return kResultOk; }
  tresult PLUGIN_API restartComponent(int32 flags) override;
  tresult PLUGIN_API setDirty(TBool) override;
  tresult PLUGIN_API requestOpenEditor(FIDString) override { return kResultFalse; }
  tresult PLUGIN_API startGroupEdit() override { return kResultOk; }
  tresult PLUGIN_API finishGroupEdit() override { return kResultOk; }
};

}  // namespace

class Vst3Instance final : public Instance {
 public:
  Vst3Module *module = nullptr;
  IComponent *component = nullptr;
  IAudioProcessor *processor = nullptr;
  IEditController *controller = nullptr;
  IMidiMapping *midiMapping = nullptr;
  IConnectionPoint *cpComponent = nullptr, *cpController = nullptr;
  bool separateController = false;
  IPlugView *view = nullptr;
  Frame frame;
  Handler handler;
  bool active = false, processing = false;
  double rate = 48000;
  bool offline = false;
  std::atomic<uint32_t> latencyNow{0};

  std::vector<ParameterInfo> paramList;
  std::map<ParamID, uint32_t> paramIndex;
  int programParam = -1;
  // a controller number (0-127, 128 aftertouch, 129 pitch bend) on a channel → the parameter it moves
  std::vector<int64_t> ccMap;  // 16 × 130, -1 where none

  struct Change {
    ParamID id;
    double value;
  };
  Ring<Change, 1024> toProcessor;   // set here or in the editor: heard from the next block
  Ring<Change, 1024> toController;  // automation and the processor's own changes: shown in the editor

  // per block, audio thread
  Events inEvents, outEvents;
  Changes inChanges, outChanges;
  ProcessContext context{};
  std::vector<AudioBusBuffers> inBufs, outBufs;
  std::vector<std::vector<float *>> inPtrs, outPtrs;
  std::vector<float> silence;
  std::vector<std::vector<float>> scratch;
  std::vector<BusInfo> inInfo, outInfo;

  ~Vst3Instance() override {
    editorClose();
    deactivate();
    if (cpComponent && cpController) {
      cpComponent->disconnect(cpController);
      cpController->disconnect(cpComponent);
    }
    if (cpComponent) cpComponent->release();
    if (cpController) cpController->release();
    if (midiMapping) midiMapping->release();
    if (controller) {
      controller->setComponentHandler(nullptr);
      if (separateController) controller->terminate();
      controller->release();
    }
    if (processor) processor->release();
    if (component) {
      component->terminate();
      component->release();
    }
  }

  bool setUp(Vst3Module *m, const std::string &uid, std::string &error) {
    module = m;
    frame.owner = this;
    handler.owner = this;
    std::vector<PluginDesc> all;
    std::map<std::string, std::array<char, 16>> ids;
    classes(m, desc.path, all, &ids);
    auto it = ids.find(uid);
    if (it == ids.end()) {
      error = "no class " + uid + " in this plugin";
      return false;
    }
    for (auto &d : all)
      if (d.uid == uid) desc = d;
    TUID cid;
    memcpy(cid, it->second.data(), sizeof cid);
    if (m->factory->createInstance(cid, IComponent::iid, (void **)&component) != kResultOk || !component) {
      error = "the factory made no component";
      return false;
    }
    if (component->initialize(hostApp()) != kResultOk) {
      error = "the component didn't start";
      return false;
    }
    if (component->queryInterface(IAudioProcessor::iid, (void **)&processor) != kResultOk || !processor) {
      error = "not an audio processor";
      return false;
    }
    if (component->queryInterface(IEditController::iid, (void **)&controller) != kResultOk || !controller) {
      controller = nullptr;
      TUID ccid;
      if (component->getControllerClassId(ccid) == kResultOk &&
          m->factory->createInstance(ccid, IEditController::iid, (void **)&controller) == kResultOk && controller) {
        if (controller->initialize(hostApp()) != kResultOk) {
          controller->release();
          controller = nullptr;
        } else
          separateController = true;
      }
    }
    if (controller) {
      controller->setComponentHandler(&handler);
      if (separateController) {
        component->queryInterface(IConnectionPoint::iid, (void **)&cpComponent);
        controller->queryInterface(IConnectionPoint::iid, (void **)&cpController);
        if (cpComponent && cpController) {
          cpComponent->connect(cpController);
          cpController->connect(cpComponent);
        }
        Stream s;
        if (component->getState(&s) == kResultOk) {
          s.pos = 0;
          controller->setComponentState(&s);
        }
      }
      controller->queryInterface(IMidiMapping::iid, (void **)&midiMapping);
    }
    readBuses();
    loadParams();
    desc.editor = controller != nullptr;
    return true;
  }

  void readBuses() {
    inInfo.clear();
    outInfo.clear();
    desc.ins.clear();
    desc.outs.clear();
    for (int dir = 0; dir < 2; dir++) {
      BusDirection d = dir == 0 ? kInput : kOutput;
      int32 n = component->getBusCount(kAudio, d);
      for (int32 i = 0; i < n; i++) {
        BusInfo bi{};
        if (component->getBusInfo(kAudio, d, i, bi) != kResultOk) continue;
        (dir == 0 ? inInfo : outInfo).push_back(bi);
        Bus b;
        b.name = str16(bi.name, 128);
        b.channels = bi.channelCount;
        b.main = bi.busType == kMain;
        (dir == 0 ? desc.ins : desc.outs).push_back(b);
      }
    }
    desc.midiIn = component->getBusCount(kEvent, kInput) > 0;
    desc.midiOut = component->getBusCount(kEvent, kOutput) > 0;
  }

  void loadParams() {
    paramList.clear();
    paramIndex.clear();
    programParam = -1;
    if (!controller) return;
    int32 n = controller->getParameterCount();
    for (int32 i = 0; i < n; i++) {
      ParameterInfo pi{};
      if (controller->getParameterInfo(i, pi) != kResultOk) continue;
      if ((pi.flags & ParameterInfo::kIsProgramChange) && programParam < 0) programParam = (int)paramList.size();
      paramIndex[pi.id] = (uint32_t)paramList.size();
      paramList.push_back(pi);
    }
    ccMap.assign(16 * 130, -1);
    if (midiMapping)
      for (int ch = 0; ch < 16; ch++)
        for (int cc = 0; cc < 130; cc++) {
          ParamID id;
          if (midiMapping->getMidiControllerAssignment(0, (int16)ch, (CtrlNumber)cc, id) == kResultOk)
            ccMap[(size_t)(ch * 130 + cc)] = id;
        }
  }

  // ---- activation ----
  bool activate(double r, uint32_t maxFrames, bool off, std::string &error) override {
    deactivate();
    rate = r;
    offline = off;
    // buses: the main ones and side chains in, every output (HO[LO] takes as many pairs as it asks for)
    std::vector<SpeakerArrangement> ins, outs;
    for (size_t i = 0; i < inInfo.size(); i++) {
      SpeakerArrangement a = 0;
      processor->getBusArrangement(kInput, (int32)i, a);
      ins.push_back(a);
    }
    for (size_t i = 0; i < outInfo.size(); i++) {
      SpeakerArrangement a = 0;
      processor->getBusArrangement(kOutput, (int32)i, a);
      outs.push_back(a);
    }
    // stereo where it's offered as one of the choices
    if (!ins.empty() && inInfo[0].busType == kMain) ins[0] = SpeakerArr::kStereo;
    if (!outs.empty()) outs[0] = SpeakerArr::kStereo;
    if (processor->setBusArrangements(ins.data(), (int32)ins.size(), outs.data(), (int32)outs.size()) != kResultOk) {
      // the plugin's own arrangement then
      for (size_t i = 0; i < ins.size(); i++) processor->getBusArrangement(kInput, (int32)i, ins[i]);
      for (size_t i = 0; i < outs.size(); i++) processor->getBusArrangement(kOutput, (int32)i, outs[i]);
    }
    readBuses();
    for (size_t i = 0; i < inInfo.size(); i++) component->activateBus(kAudio, kInput, (int32)i, true);
    for (size_t i = 0; i < outInfo.size(); i++) component->activateBus(kAudio, kOutput, (int32)i, true);
    if (component->getBusCount(kEvent, kInput) > 0) component->activateBus(kEvent, kInput, 0, true);
    if (component->getBusCount(kEvent, kOutput) > 0) component->activateBus(kEvent, kOutput, 0, true);
    ProcessSetup setup{};
    setup.processMode = off ? kOffline : kRealtime;
    setup.symbolicSampleSize = kSample32;
    setup.maxSamplesPerBlock = (int32)maxFrames;
    setup.sampleRate = r;
    if (processor->setupProcessing(setup) != kResultOk) {
      error = "the plugin refused this rate or block size";
      return false;
    }
    if (component->setActive(true) != kResultOk) {
      error = "the plugin didn't start";
      return false;
    }
    active = true;
    latencyNow = processor->getLatencySamples();
    prepareBuffers();
    return true;
  }

  void prepareBuffers() {
    auto make = [](const std::vector<BusInfo> &info, std::vector<AudioBusBuffers> &bufs,
                   std::vector<std::vector<float *>> &ptrs) {
      bufs.assign(info.size(), AudioBusBuffers());
      ptrs.clear();
      for (auto &b : info) ptrs.emplace_back((size_t)std::max(0, b.channelCount), nullptr);
      for (size_t i = 0; i < info.size(); i++) {
        bufs[i].numChannels = info[i].channelCount;
        bufs[i].channelBuffers32 = ptrs[i].data();
      }
    };
    make(inInfo, inBufs, inPtrs);
    make(outInfo, outBufs, outPtrs);
    silence.assign(HP_BLOCK, 0.f);
    size_t outs = 0;
    for (auto &p : outPtrs) outs += p.size();
    scratch.assign(outs + 4, std::vector<float>(HP_BLOCK, 0.f));
  }

  void deactivate() override {
    if (!active) return;
    if (processing) {
      processor->setProcessing(false);
      processing = false;
    }
    component->setActive(false);
    active = false;
  }

  // ---- parameters ----
  std::vector<ParamInfo> params() override {
    std::vector<ParamInfo> out;
    for (auto &p : paramList) {
      ParamInfo i;
      i.id = p.id;
      i.key = std::to_string(p.id);
      i.name = str16(p.title, 128);
      i.unit = str16(p.units, 128);
      i.min = 0;
      i.max = p.stepCount > 0 ? p.stepCount : 1;
      i.def = p.defaultNormalizedValue * i.max;
      i.steps = p.stepCount;
      i.automatable = (p.flags & ParameterInfo::kCanAutomate) != 0;
      i.hidden = (p.flags & ParameterInfo::kIsHidden) != 0;
      i.readonly = (p.flags & ParameterInfo::kIsReadOnly) != 0;
      i.bypass = (p.flags & ParameterInfo::kIsBypass) != 0;
      out.push_back(i);
    }
    return out;
  }
  double paramGet(uint32_t index) override {
    if (index >= paramList.size() || !controller) return 0;
    return controller->getParamNormalized(paramList[index].id);
  }
  void paramSet(uint32_t index, double v) override {
    if (index >= paramList.size() || !controller) return;
    ParamID id = paramList[index].id;
    controller->setParamNormalized(id, v);
    toProcessor.push({id, v});
  }
  std::string paramText(uint32_t index, double v) override {
    if (index >= paramList.size() || !controller) return "";
    String128 s{};
    if (controller->getParamStringByValue(paramList[index].id, v, s) == kResultOk) {
      std::string t = str16(s, 128);
      std::string u = str16(paramList[index].units, 128);
      return u.empty() ? t : t + " " + u;
    }
    char buf[32];
    snprintf(buf, sizeof buf, "%.3f", v);
    return buf;
  }

  // ---- state: the component's, then the controller's, in a small container of ours ----
  bool stateGet(std::string &bytes) override {
    Stream a, b;
    if (component->getState(&a) != kResultOk) return false;
    if (controller && separateController) controller->getState(&b);
    bytes = "HV3S";
    auto put32 = [&](uint32_t v) {
      for (int k = 0; k < 4; k++) bytes.push_back((char)((v >> (8 * k)) & 0xFF));
    };
    put32(1);
    put32((uint32_t)a.data.size());
    bytes += a.data;
    put32((uint32_t)b.data.size());
    bytes += b.data;
    return true;
  }
  bool stateSet(const std::string &bytes, std::string &error) override {
    if (bytes.size() < 16 || bytes.compare(0, 4, "HV3S") != 0) {
      error = "not a VST3 state HO[LO] saved";
      return false;
    }
    auto get32 = [&](size_t at) -> uint32_t {
      uint32_t v = 0;
      for (int k = 0; k < 4; k++) v |= (uint32_t)(unsigned char)bytes[at + (size_t)k] << (8 * k);
      return v;
    };
    size_t at = 8;
    uint32_t na = get32(at);
    at += 4;
    if (at + na + 4 > bytes.size()) {
      error = "the state is cut short";
      return false;
    }
    Stream a;
    a.data = bytes.substr(at, na);
    at += na;
    uint32_t nb = get32(at);
    at += 4;
    if (at + nb > bytes.size()) {
      error = "the state is cut short";
      return false;
    }
    Stream b;
    b.data = bytes.substr(at, nb);
    if (component->setState(&a) != kResultOk) {
      error = "the plugin refused its state";
      return false;
    }
    if (controller) {
      a.pos = 0;
      controller->setComponentState(&a);
      if (separateController && nb) controller->setState(&b);
    }
    return true;
  }

  uint32_t latency() override {
    if (active) latencyNow = processor->getLatencySamples();
    return latencyNow;
  }
  uint32_t tail() override { return processor->getTailSamples(); }

  void idle() override {
    Change c;
    while (toController.pop(c))
      if (controller) controller->setParamNormalized(c.id, c.value);
  }

  // ---- editor ----
  const char *platform() const {
#if defined(_WIN32)
    return kPlatformTypeHWND;
#elif defined(__APPLE__)
    return kPlatformTypeNSView;
#else
    return kPlatformTypeX11EmbedWindowID;
#endif
  }
  bool hasEditor() override { return controller != nullptr; }
  bool editorOpen(void *parent, int &width, int &height) override {
    if (!controller) return false;
    if (!view) {
      view = controller->createView(ViewType::kEditor);
      if (!view) return false;
      if (view->isPlatformTypeSupported(platform()) != kResultTrue) {
        view->release();
        view = nullptr;
        return false;
      }
      view->setFrame(&frame);
    }
    if (view->attached(parent, platform()) != kResultOk) return false;
    ViewRect r{};
    if (view->getSize(&r) == kResultOk) {
      width = r.getWidth();
      height = r.getHeight();
    }
    return true;
  }
  void editorClose() override {
    if (!view) return;
    view->removed();
    view->setFrame(nullptr);
    view->release();
    view = nullptr;
  }
  bool editorCanResize() override { return view && view->canResize() == kResultTrue; }
  bool editorSetSize(int &width, int &height) override {
    if (!view) return false;
    ViewRect r(0, 0, width, height);
    if (view->canResize() == kResultTrue) {
      view->checkSizeConstraint(&r);
    } else {
      ViewRect cur{};
      if (view->getSize(&cur) == kResultOk) r = cur;
    }
    view->onSize(&r);
    width = r.getWidth();
    height = r.getHeight();
    return true;
  }
  void editorScale(double scale) override {
#if !defined(__APPLE__)
    if (!view) return;
    IPlugViewContentScaleSupport *cs = nullptr;
    if (view->queryInterface(IPlugViewContentScaleSupport::iid, (void **)&cs) == kResultOk && cs) {
      cs->setContentScaleFactor((IPlugViewContentScaleSupport::ScaleFactor)scale);
      cs->release();
    }
#else
    (void)scale;
#endif
  }

  // ---- audio thread ----
  void addParam(ParamID id, int32 offset, double v) {
    inChanges.add(id, offset, v);
    toController.push({id, v});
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
      processor->setProcessing(true);
      processing = true;
    }
    inEvents.count = 0;
    outEvents.count = 0;
    inChanges.clear();
    outChanges.clear();
    {
      Change ch;
      while (toProcessor.pop(ch)) inChanges.add(ch.id, 0, ch.value);
    }
    uint32_t np = std::min<uint32_t>(c.n_params, HP_MAX_PARAMS);
    for (uint32_t i = 0; i < np; i++) {
      auto &p = s->params[i];
      if (p.index < paramList.size()) addParam(paramList[p.index].id, (int32)std::min<uint32_t>(p.offset, frames - 1), p.value);
    }
    uint32_t ne = std::min<uint32_t>(c.n_events, HP_MAX_EVENTS);
    for (uint32_t i = 0; i < ne; i++) {
      const hp_event &ev = s->events[i];
      int32 off = (int32)std::min<uint32_t>(ev.offset, frames - 1);
      uint8_t ch = ev.channel & 15;
      Event e{};
      e.busIndex = 0;
      e.sampleOffset = off;
      switch (ev.type) {
        case HP_EV_NOTE_ON:
          e.type = Event::kNoteOnEvent;
          e.noteOn.channel = ch;
          e.noteOn.pitch = ev.key & 127;
          e.noteOn.velocity = ev.value;
          e.noteOn.noteId = ev.note_id;
          e.noteOn.length = 0;
          e.noteOn.tuning = 0;
          inEvents.addEvent(e);
          break;
        case HP_EV_NOTE_OFF:
          e.type = Event::kNoteOffEvent;
          e.noteOff.channel = ch;
          e.noteOff.pitch = ev.key & 127;
          e.noteOff.velocity = ev.value;
          e.noteOff.noteId = ev.note_id;
          inEvents.addEvent(e);
          break;
        case HP_EV_POLY:
          e.type = Event::kPolyPressureEvent;
          e.polyPressure.channel = ch;
          e.polyPressure.pitch = ev.key & 127;
          e.polyPressure.pressure = ev.value;
          e.polyPressure.noteId = ev.note_id;
          inEvents.addEvent(e);
          break;
        case HP_EV_CC:
        case HP_EV_BEND:
        case HP_EV_PRESSURE: {
          // VST3 has no controllers: the plugin says which parameter each one moves
          int cc = ev.type == HP_EV_CC ? (ev.key & 127) : ev.type == HP_EV_BEND ? kPitchBend : kAfterTouch;
          int64_t id = ccMap.empty() ? -1 : ccMap[(size_t)(ch * 130 + cc)];
          double v = ev.type == HP_EV_BEND ? (ev.value + 1.0) / 2.0 : ev.value;
          if (id >= 0) addParam((ParamID)id, off, std::min(1.0, std::max(0.0, v)));
          break;
        }
        case HP_EV_PROGRAM:
          if (programParam >= 0) {
            auto &pp = paramList[(size_t)programParam];
            double v = pp.stepCount > 0 ? (double)(ev.key & 127) / pp.stepCount : 0;
            addParam(pp.id, off, std::min(1.0, v));
          }
          break;
        case HP_EV_ALL_OFF: {
          // every note this channel has, off
          for (int k = 0; k < 128; k++) {
            Event o{};
            o.busIndex = 0;
            o.sampleOffset = off;
            o.type = Event::kNoteOffEvent;
            o.noteOff.channel = ch;
            o.noteOff.pitch = (int16)k;
            o.noteOff.noteId = -1;
            inEvents.addEvent(o);
          }
          break;
        }
        default: break;
      }
    }
    // the context: where the song is and how fast
    auto &tr = c.transport;
    memset(&context, 0, sizeof context);
    context.sampleRate = rate;
    context.projectTimeSamples = (TSamples)tr.frame;
    context.state = ProcessContext::kProjectTimeMusicValid | ProcessContext::kBarPositionValid;
    if (tr.flags & HP_TR_TEMPO) context.state |= ProcessContext::kTempoValid | ProcessContext::kTimeSigValid;
    if (tr.flags & HP_TR_PLAYING) context.state |= ProcessContext::kPlaying;
    if (tr.flags & HP_TR_RECORDING) context.state |= ProcessContext::kRecording;
    if (tr.flags & HP_TR_CYCLE) context.state |= ProcessContext::kCycleActive | ProcessContext::kCycleValid;
    context.tempo = tr.tempo > 0 ? tr.tempo : 120;
    context.timeSigNumerator = tr.num > 0 ? tr.num : 4;
    context.timeSigDenominator = tr.den > 0 ? tr.den : 4;
    context.projectTimeMusic = tr.ppq;
    context.barPositionMusic = tr.bar_ppq;
    context.cycleStartMusic = tr.cycle_start;
    context.cycleEndMusic = tr.cycle_end;

    uint32_t k = 0;
    for (size_t b = 0; b < inPtrs.size(); b++) {
      for (auto &ptr : inPtrs[b]) ptr = k < nIn ? in[k++] : silence.data();
      inBufs[b].silenceFlags = 0;
    }
    k = 0;
    size_t sc = 0;
    for (size_t b = 0; b < outPtrs.size(); b++) {
      for (auto &ptr : outPtrs[b]) ptr = k < nOut ? out[k++] : scratch[sc++ % scratch.size()].data();
      outBufs[b].silenceFlags = 0;
    }
    ProcessData data;
    data.processMode = offline ? kOffline : kRealtime;
    data.symbolicSampleSize = kSample32;
    data.numSamples = (int32)frames;
    data.numInputs = (int32)inBufs.size();
    data.numOutputs = (int32)outBufs.size();
    data.inputs = inBufs.empty() ? nullptr : inBufs.data();
    data.outputs = outBufs.empty() ? nullptr : outBufs.data();
    data.inputParameterChanges = &inChanges;
    data.outputParameterChanges = &outChanges;
    data.inputEvents = &inEvents;
    data.outputEvents = &outEvents;
    data.processContext = &context;
    tresult r = processor->process(data);
    for (uint32_t j = k; j < nOut; j++) memset(out[j], 0, frames * sizeof(float));

    // what the plugin changed itself, and the notes it played
    c.out_n_params = 0;
    for (int32 i = 0; i < outChanges.count && c.out_n_params < HP_MAX_OUT_PARAMS; i++) {
      Queue &q = outChanges.queues[(size_t)i];
      if (!q.n) continue;
      auto it = paramIndex.find(q.id);
      if (it == paramIndex.end()) continue;
      hp_param &o = s->out_params[c.out_n_params++];
      o.offset = (uint32_t)q.offsets[q.n - 1];
      o.index = it->second;
      o.value = q.values[q.n - 1];
      toController.push({q.id, q.values[q.n - 1]});
    }
    c.out_n_events = 0;
    for (int32 i = 0; i < outEvents.count && c.out_n_events < HP_MAX_OUT_EVENTS; i++) {
      Event &e = outEvents.items[i];
      hp_event &o = s->out_events[c.out_n_events];
      memset(&o, 0, sizeof o);
      o.offset = (uint32_t)std::max(0, e.sampleOffset);
      o.note_id = -1;
      if (e.type == Event::kNoteOnEvent) {
        o.type = HP_EV_NOTE_ON;
        o.channel = (uint8_t)(e.noteOn.channel & 15);
        o.key = (uint16_t)(e.noteOn.pitch & 127);
        o.value = e.noteOn.velocity;
      } else if (e.type == Event::kNoteOffEvent) {
        o.type = HP_EV_NOTE_OFF;
        o.channel = (uint8_t)(e.noteOff.channel & 15);
        o.key = (uint16_t)(e.noteOff.pitch & 127);
        o.value = e.noteOff.velocity;
      } else
        continue;
      c.out_n_events++;
    }
    c.status = r == kResultOk || r == kResultTrue ? HP_ST_OK : HP_ST_ERROR;
    c.sleep = 0;
    c.latency = latencyNow.load();
  }
};

namespace {

tresult PLUGIN_API Frame::resizeView(IPlugView *view, ViewRect *size) {
  (void)view;
  if (!owner || !size) return kInvalidArgument;
  if (owner->events.resizeRequest) owner->events.resizeRequest(size->getWidth(), size->getHeight());
  return kResultOk;
}

tresult PLUGIN_API Handler::performEdit(ParamID id, ParamValue v) {
  if (!owner) return kResultFalse;
  owner->toProcessor.push({id, v});
  auto it = owner->paramIndex.find(id);
  if (it != owner->paramIndex.end() && owner->events.paramEdited) owner->events.paramEdited(it->second, v);
  if (owner->events.dirty) owner->events.dirty();
  return kResultOk;
}

tresult PLUGIN_API Handler::restartComponent(int32 flags) {
  if (!owner) return kResultFalse;
  if ((flags & kLatencyChanged) && owner->events.latencyChanged) owner->events.latencyChanged();
  if (flags & (kParamValuesChanged | kParamTitlesChanged)) {
    if (owner->events.paramsChanged) owner->events.paramsChanged();
    if (owner->events.dirty) owner->events.dirty();
  }
  if ((flags & (kReloadComponent | kIoChanged | kLatencyChanged)) && owner->events.restartRequest)
    owner->events.restartRequest();
  return kResultOk;
}

tresult PLUGIN_API Handler::setDirty(TBool state) {
  if (state && owner && owner->events.dirty) owner->events.dirty();
  return kResultOk;
}

class Vst3Format final : public Format {
 public:
  const char *id() const override { return "vst3"; }

  bool scan(const std::string &path, std::vector<PluginDesc> &found, std::string &error) override {
    Vst3Module *m = openModule(path, error);
    if (!m) return false;
    std::vector<PluginDesc> list;
    classes(m, path, list);
    for (auto &d : list) {
      // made, to read its buses and whether it has an editor (a scan runs in a process of its own)
      auto inst = std::make_unique<Vst3Instance>();
      inst->desc.path = path;
      std::string err;
      if (inst->setUp(m, d.uid, err)) {
        // whether it really has a window: some controllers make none
        if (inst->controller) {
          IPlugView *v = inst->controller->createView(ViewType::kEditor);
          inst->desc.editor = v != nullptr;
          if (v) v->release();
        }
        found.push_back(inst->desc);
      } else
        found.push_back(d);
    }
    return true;
  }

  std::unique_ptr<Instance> load(const std::string &path, const std::string &uid, std::string &error) override {
    Vst3Module *m = openModule(path, error);
    if (!m) return nullptr;
    auto inst = std::make_unique<Vst3Instance>();
    inst->desc.path = path;
    if (!inst->setUp(m, uid, error)) return nullptr;
    return inst;
  }
};

}  // namespace

Format *vst3Format() {
  static Vst3Format f;
  return &f;
}

}  // namespace holo
