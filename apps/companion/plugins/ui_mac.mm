// holo-plugins on macOS: the main thread's loop (AppKit's events, control messages, plugins' timers)
// and NSWindows for plugin editors. The helper is an accessory app: no Dock icon, no menu bar of its own.
#import <Cocoa/Cocoa.h>
#include <dlfcn.h>

#include <algorithm>
#include <atomic>
#include <map>
#include <vector>

#include "common.h"
#include "ui.h"

namespace holo {
namespace ui {
class MacWindow;
}
}  // namespace holo

@interface HoloWindowDelegate : NSObject <NSWindowDelegate>
@property(nonatomic, assign) holo::ui::MacWindow *owner;
@end

@interface HoloContentView : NSView
@end
@implementation HoloContentView
- (BOOL)isFlipped {
  return YES;
}
@end

namespace holo {
namespace ui {

namespace {

std::atomic<bool> quitting{false};
std::atomic<bool> woken{false};
bool appReady = false;

struct Timer {
  uint32_t every;
  double due;
  std::function<void()> fn;
};
std::map<int, Timer> timers;
int nextId = 1;

double nowMs() { return [[NSProcessInfo processInfo] systemUptime] * 1000.0; }

void ensureApp() {
  if (appReady) return;
  appReady = true;
  [NSApplication sharedApplication];
  [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
  [NSApp finishLaunching];
}

NSString *ns(const std::string &s) { return [NSString stringWithUTF8String:s.c_str()] ?: @""; }

}  // namespace

class MacWindow final : public Window {
 public:
  NSWindow *window = nil;
  HoloContentView *content = nil;
  HoloWindowDelegate *delegate = nil;
  WindowEvents events;
  bool resizable = false;
  bool settingSize = false;
  int width = 400, height = 300;

  MacWindow(const std::string &title, int w, int h, WindowEvents ev) : events(std::move(ev)), width(w), height(h) {
    NSRect r = NSMakeRect(200, 200, w, h);
    window = [[NSWindow alloc] initWithContentRect:r
                                         styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                   NSWindowStyleMaskMiniaturizable
                                           backing:NSBackingStoreBuffered
                                             defer:NO];
    window.releasedWhenClosed = NO;
    window.title = ns(title);
    content = [[HoloContentView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
    window.contentView = content;
    delegate = [HoloWindowDelegate new];
    delegate.owner = this;
    window.delegate = delegate;
    [window center];
  }
  ~MacWindow() override {
    window.delegate = nil;
    delegate.owner = nullptr;
    [window orderOut:nil];
    [window close];
  }

  void *parent() override { return (__bridge void *)content; }
  void setContentSize(int w, int h) override {
    width = std::max(1, w);
    height = std::max(1, h);
    settingSize = true;
    // the top left stays where it is
    NSRect f = window.frame;
    NSRect c = [window contentRectForFrameRect:f];
    CGFloat top = NSMaxY(c);
    c.size = NSMakeSize(width, height);
    c.origin.y = top - height;
    [window setFrame:[window frameRectForContentRect:c] display:YES];
    settingSize = false;
  }
  void setResizable(bool r) override {
    resizable = r;
    NSWindowStyleMask m = window.styleMask;
    if (r) m |= NSWindowStyleMaskResizable;
    else m &= ~NSWindowStyleMaskResizable;
    window.styleMask = m;
  }
  void show() override { [window makeKeyAndOrderFront:nil]; }
  void front() override {
    [NSApp activateIgnoringOtherApps:YES];
    [window makeKeyAndOrderFront:nil];
    [window orderFrontRegardless];
  }
  void setPinned(bool on) override { window.level = on ? NSFloatingWindowLevel : NSNormalWindowLevel; }
  void setTitle(const std::string &title) override { window.title = ns(title); }
  bool frame(int &x, int &y, int &w, int &h) override {
    NSRect f = window.frame;
    NSScreen *s = window.screen ?: [NSScreen mainScreen];
    CGFloat sh = s ? NSMaxY(s.frame) : 0;
    x = (int)f.origin.x;
    y = (int)(sh - NSMaxY(f));  // from the top, as on other systems
    w = (int)f.size.width;
    h = (int)f.size.height;
    return true;
  }
  void moveTo(int x, int y) override {
    NSScreen *s = [NSScreen mainScreen];
    CGFloat sh = s ? NSMaxY(s.frame) : 0;
    NSPoint top = NSMakePoint(x, sh - y);
    for (NSScreen *scr in [NSScreen screens])
      if (NSPointInRect(NSMakePoint(top.x + 40, top.y - 10), scr.frame)) {
        [window setFrameTopLeftPoint:top];
        return;
      }
  }
  bool capture(std::vector<uint8_t> &rgba, int &w, int &h) override {
    // the window's own pixels: CGWindowListCreateImage takes this process's windows without asking
    // (found at run time: newer SDKs no longer declare it); else AppKit's own drawing of the view
    typedef CGImageRef (*ListImage)(CGRect, uint32_t, uint32_t, uint32_t);
    static ListImage listImage = (ListImage)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    CGImageRef img = nullptr;
    if (listImage)
      img = listImage(CGRectNull, 8 /* kCGWindowListOptionIncludingWindow */, (uint32_t)window.windowNumber,
                      1 | 8 /* kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution */);
    NSBitmapImageRep *rep = nil;
    if (img) {
      rep = [[NSBitmapImageRep alloc] initWithCGImage:img];
      CGImageRelease(img);
    } else {
      rep = [content bitmapImageRepForCachingDisplayInRect:content.bounds];
      if (rep) [content cacheDisplayInRect:content.bounds toBitmapImageRep:rep];
    }
    if (!rep) return false;
    w = (int)rep.pixelsWide;
    h = (int)rep.pixelsHigh;
    // the title bar isn't the plugin's: only the content, at the content's scale
    NSRect c = [window contentRectForFrameRect:window.frame];
    double scale = rep.pixelsWide / std::max(1.0, (double)window.frame.size.width);
    int top = img ? (int)std::lround((window.frame.size.height - c.size.height) * scale) : 0;
    int ch = std::max(0, h - top);
    rgba.resize((size_t)w * (size_t)ch * 4);
    for (int yy = 0; yy < ch; yy++)
      for (int xx = 0; xx < w; xx++) {
        NSColor *col = [rep colorAtX:xx y:yy + top];
        uint8_t *o = &rgba[((size_t)yy * (size_t)w + (size_t)xx) * 4];
        CGFloat r = 0, g = 0, b = 0, a = 1;
        [[col colorUsingColorSpace:[NSColorSpace sRGBColorSpace]] getRed:&r green:&g blue:&b alpha:&a];
        o[0] = (uint8_t)std::lround(r * 255);
        o[1] = (uint8_t)std::lround(g * 255);
        o[2] = (uint8_t)std::lround(b * 255);
        o[3] = 255;
      }
    h = ch;
    return true;
  }
  bool input(const std::string &kind, int x, int y, int button, double dx, double dy, const std::string &key,
             int mods) override {
    // content coordinates (from the top left) → the window's (from the bottom left)
    NSRect c = [window contentRectForFrameRect:window.frame];
    NSPoint at = NSMakePoint(x, c.size.height - y);
    NSEventModifierFlags flags = 0;
    if (mods & 1) flags |= NSEventModifierFlagShift;
    if (mods & 2) flags |= NSEventModifierFlagControl;
    if (mods & 4) flags |= NSEventModifierFlagOption;
    if (mods & 8) flags |= NSEventModifierFlagCommand;
    NSTimeInterval t = [[NSProcessInfo processInfo] systemUptime];
    auto mouse = [&](NSEventType type) {
      NSEvent *e = [NSEvent mouseEventWithType:type
                                      location:at
                                 modifierFlags:flags
                                     timestamp:t
                                  windowNumber:window.windowNumber
                                       context:nil
                                   eventNumber:0
                                    clickCount:1
                                      pressure:type == NSEventTypeLeftMouseUp ? 0 : 1];
      [window sendEvent:e];
    };
    if (kind == "move") {
      mouse(NSEventTypeMouseMoved);
      return true;
    }
    if (kind == "down") {
      mouse(button == 2 ? NSEventTypeRightMouseDown : button == 1 ? NSEventTypeOtherMouseDown : NSEventTypeLeftMouseDown);
      return true;
    }
    if (kind == "up") {
      mouse(button == 2 ? NSEventTypeRightMouseUp : button == 1 ? NSEventTypeOtherMouseUp : NSEventTypeLeftMouseUp);
      return true;
    }
    if (kind == "wheel") {
      CGEventRef ce = CGEventCreateScrollWheelEvent(nullptr, kCGScrollEventUnitLine, 2, (int32_t)std::lround(-dy),
                                                    (int32_t)std::lround(-dx));
      if (!ce) return false;
      NSPoint screen = [window convertPointToScreen:at];
      CGFloat sh = NSMaxY([NSScreen mainScreen].frame);
      CGEventSetLocation(ce, CGPointMake(screen.x, sh - screen.y));
      NSEvent *e = [NSEvent eventWithCGEvent:ce];
      CFRelease(ce);
      [window sendEvent:e];
      return true;
    }
    if (kind == "text" || kind == "key-down" || kind == "key-up") {
      NSString *chars = ns(key);
      static const std::map<std::string, unichar> named = {{"Enter", 13}, {"Escape", 27}, {"Backspace", 127},
                                                           {"Tab", 9}, {"ArrowLeft", NSLeftArrowFunctionKey},
                                                           {"ArrowRight", NSRightArrowFunctionKey},
                                                           {"ArrowUp", NSUpArrowFunctionKey},
                                                           {"ArrowDown", NSDownArrowFunctionKey}};
      auto it = named.find(key);
      if (it != named.end()) chars = [NSString stringWithCharacters:&it->second length:1];
      auto press = [&](NSString *s, bool down) {
        NSEvent *e = [NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp
                                      location:at
                                 modifierFlags:flags
                                     timestamp:t
                                  windowNumber:window.windowNumber
                                       context:nil
                                    characters:s
                   charactersIgnoringModifiers:s
                                     isARepeat:NO
                                       keyCode:0];
        [window sendEvent:e];
      };
      if (kind == "text") {
        for (NSUInteger i = 0; i < chars.length; i++) {
          NSString *one = [chars substringWithRange:NSMakeRange(i, 1)];
          press(one, true);
          press(one, false);
        }
      } else
        press(chars, kind == "key-down");
      return true;
    }
    return false;
  }
  double scale() override { return window.backingScaleFactor; }

  void closedByUser() {
    if (events.closed) events.closed();
  }
  void resizedByUser() {
    if (settingSize || !resizable) return;
    NSRect c = [window contentRectForFrameRect:window.frame];
    int w = (int)c.size.width, h = (int)c.size.height;
    if (w == width && h == height) return;
    width = w;
    height = h;
    if (events.resized) events.resized(w, h);
  }
};

void init() { ensureApp(); }

void wake() {
  woken = true;
  // an event of our own wakes the loop's wait (posting one is safe from any thread)
  dispatch_async(dispatch_get_main_queue(), ^{
    NSEvent *e = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                    location:NSZeroPoint
                               modifierFlags:0
                                   timestamp:0
                                windowNumber:0
                                     context:nil
                                     subtype:0
                                       data1:0
                                       data2:0];
    [NSApp postEvent:e atStart:NO];
  });
}

void quit() {
  quitting = true;
  wake();
}

// (a plugin's own loops here don't run through the helper's messages: nothing runs in them)
void setNested(std::function<void()>) {}

void run(const std::function<void()> &tick, int everyMs) {
  ensureApp();
  double nextTick = nowMs();
  while (!quitting) {
    @autoreleasepool {
      double now = nowMs();
      double due = nextTick;
      for (auto &t : timers) due = std::min(due, t.second.due);
      double wait = std::max(0.0, std::min(1000.0, due - now)) / 1000.0;
      NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskAny
                                      untilDate:[NSDate dateWithTimeIntervalSinceNow:wait]
                                         inMode:NSDefaultRunLoopMode
                                        dequeue:YES];
      if (e && e.type != NSEventTypeApplicationDefined) [NSApp sendEvent:e];
      // anything else the run loop has waiting (dispatch to the main queue among it)
      while ((e = [NSApp nextEventMatchingMask:NSEventMaskAny
                                      untilDate:[NSDate distantPast]
                                         inMode:NSDefaultRunLoopMode
                                        dequeue:YES]))
        if (e.type != NSEventTypeApplicationDefined) [NSApp sendEvent:e];
      now = nowMs();
      std::vector<int> dueIds;
      for (auto &t : timers)
        if (t.second.due <= now) dueIds.push_back(t.first);
      for (int id : dueIds) {
        auto it = timers.find(id);
        if (it == timers.end()) continue;
        it->second.due = now + it->second.every;
        auto fn = it->second.fn;
        fn();
      }
      if (woken.exchange(false) || now >= nextTick) {
        nextTick = now + everyMs;
        tick();
      }
    }
  }
}

int addTimer(uint32_t ms, std::function<void()> fn) {
  int id = nextId++;
  timers[id] = {ms, nowMs() + ms, std::move(fn)};
  return id;
}
void removeTimer(int id) { timers.erase(id); }
int addFd(int, int, std::function<void(int, int)>) { return 0; }
void removeFd(int) {}

bool canOpenWindows() {
  ensureApp();
  return [NSScreen screens].count > 0;
}

Window *openWindow(const std::string &title, int width, int height, WindowEvents events) {
  if (!canOpenWindows()) return nullptr;
  return new MacWindow(title, width, height, std::move(events));
}

void closeWindow(Window *w) { delete w; }

}  // namespace ui
}  // namespace holo

@implementation HoloWindowDelegate
- (BOOL)windowShouldClose:(NSWindow *)sender {
  (void)sender;
  if (self.owner) self.owner->closedByUser();
  return NO;  // the helper closes it, once the plugin has let go of its view
}
- (void)windowDidResize:(NSNotification *)n {
  (void)n;
  if (self.owner) self.owner->resizedByUser();
}
@end
