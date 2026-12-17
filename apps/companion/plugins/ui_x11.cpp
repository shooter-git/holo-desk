// holo-plugins on Linux: a poll() loop (control messages, plugins' timers and file descriptors) and
// X11 windows for plugin editors. libX11 (and libXcomposite, to see a window that's covered) are
// loaded at run time, so a machine without a display or X libraries still hosts plugins.
#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <poll.h>
#include <time.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <map>
#include <mutex>
#include <vector>

#include "common.h"
#include "engine_icon.h"
#include "ui.h"

namespace holo {
namespace ui {

namespace {

// ---- libX11, found at run time ----
struct X11 {
  bool tried = false, ok = false;
  void *lib = nullptr, *comp = nullptr;
#define X11_CALLS(X)                                                                                         \
  X(Status, XInitThreads, (void))                                                                            \
  X(Display *, XOpenDisplay, (const char *))                                                                 \
  X(int, XCloseDisplay, (Display *))                                                                         \
  X(::Window, XCreateWindow,                                                                                   \
    (Display *, ::Window, int, int, unsigned, unsigned, unsigned, int, unsigned, Visual *, unsigned long,      \
     XSetWindowAttributes *))                                                                                \
  X(int, XDestroyWindow, (Display *, ::Window))                                                                \
  X(int, XMapWindow, (Display *, ::Window))                                                                    \
  X(int, XMapRaised, (Display *, ::Window))                                                                    \
  X(int, XStoreName, (Display *, ::Window, const char *))                                                     \
  X(int, XSelectInput, (Display *, ::Window, long))                                                            \
  X(int, XPending, (Display *))                                                                              \
  X(int, XNextEvent, (Display *, XEvent *))                                                                  \
  X(int, XFlush, (Display *))                                                                                \
  X(int, XSync, (Display *, Bool))                                                                           \
  X(int, XConnectionNumber, (Display *))                                                                     \
  X(Atom, XInternAtom, (Display *, const char *, Bool))                                                      \
  X(Status, XSetWMProtocols, (Display *, ::Window, Atom *, int))                                               \
  X(int, XResizeWindow, (Display *, ::Window, unsigned, unsigned))                                             \
  X(int, XMoveWindow, (Display *, ::Window, int, int))                                                         \
  X(Status, XGetWindowAttributes, (Display *, ::Window, XWindowAttributes *))                                  \
  X(Bool, XTranslateCoordinates, (Display *, ::Window, ::Window, int, int, int *, int *, ::Window *))              \
  X(XImage *, XGetImage, (Display *, Drawable, int, int, unsigned, unsigned, unsigned long, int))            \
  X(Status, XSendEvent, (Display *, ::Window, Bool, long, XEvent *))                                           \
  X(int, XRaiseWindow, (Display *, ::Window))                                                                  \
  X(int, XSetInputFocus, (Display *, ::Window, int, Time))                                                     \
  X(int, XChangeProperty, (Display *, ::Window, Atom, Atom, int, int, const unsigned char *, int))             \
  X(XSizeHints *, XAllocSizeHints, (void))                                                                   \
  X(void, XSetWMNormalHints, (Display *, ::Window, XSizeHints *))                                              \
  X(int, XFree, (void *))                                                                                    \
  X(KeyCode, XKeysymToKeycode, (Display *, KeySym))                                                          \
  X(KeySym, XStringToKeysym, (const char *))                                                                 \
  X(int, XSetErrorHandler, (int (*)(Display *, XErrorEvent *)))
#define X11_DECLARE(ret, name, args) ret(*name) args = nullptr;
  X11_CALLS(X11_DECLARE)
#undef X11_DECLARE
  // Xcomposite (optional): a covered window can still be seen
  Bool (*XCompositeQueryExtension)(Display *, int *, int *) = nullptr;
  void (*XCompositeRedirectWindow)(Display *, ::Window, int) = nullptr;

  bool load() {
    if (tried) return ok;
    tried = true;
    lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);
    if (!lib) return false;
#define X11_LOAD(ret, name, args)                       \
  name = (ret(*) args)dlsym(lib, #name);               \
  if (!name) return false;
    X11_CALLS(X11_LOAD)
#undef X11_LOAD
    comp = dlopen("libXcomposite.so.1", RTLD_NOW | RTLD_GLOBAL);
    if (comp) {
      XCompositeQueryExtension = (Bool(*)(Display *, int *, int *))dlsym(comp, "XCompositeQueryExtension");
      XCompositeRedirectWindow = (void (*)(Display *, ::Window, int))dlsym(comp, "XCompositeRedirectWindow");
    }
    // plugins draw from threads of their own: Xlib must expect that before anything else touches it
    XInitThreads();
    ok = true;
    return true;
  }
} X;

Display *display = nullptr;
bool composite = false;
Atom wmDelete = 0, wmProtocols = 0;

int quietErrors(Display *, XErrorEvent *e) {
  logf("X11 error %d (request %d)", e->error_code, e->request_code);
  return 0;
}

bool openDisplay() {
  if (display) return true;
  if (!getenv("DISPLAY") || !X.load()) return false;
  display = X.XOpenDisplay(nullptr);
  if (!display) return false;
  X.XSetErrorHandler(quietErrors);
  wmDelete = X.XInternAtom(display, "WM_DELETE_WINDOW", False);
  wmProtocols = X.XInternAtom(display, "WM_PROTOCOLS", False);
  int ev = 0, er = 0;
  composite = X.XCompositeQueryExtension && X.XCompositeRedirectWindow && X.XCompositeQueryExtension(display, &ev, &er);
  return true;
}

// ---- the loop ----
int wakeRead = -1, wakeWrite = -1;
std::atomic<bool> quitting{false};

double nowMs() {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}

struct Timer {
  uint32_t every;
  double due;
  std::function<void()> fn;
};
std::map<int, Timer> timers;
struct Fd {
  int fd, flags;
  std::function<void(int, int)> fn;
};
std::map<int, Fd> fds;
int nextId = 1;

class XWindow;
std::map<::Window, XWindow *> windows;

class XWindow final : public Window {
 public:
  ::Window win = 0;
  WindowEvents events;
  int width = 400, height = 300;
  bool resizable = false;
  bool shown = false;

  XWindow(const std::string &title, int w, int h, WindowEvents ev) : events(std::move(ev)), width(w), height(h) {
    int screen = DefaultScreen(display);
    XSetWindowAttributes a{};
    a.background_pixel = BlackPixel(display, screen);
    a.event_mask = StructureNotifyMask | ExposureMask;
    win = X.XCreateWindow(display, RootWindow(display, screen), 0, 0, (unsigned)w, (unsigned)h, 0, CopyFromParent,
                          InputOutput, CopyFromParent, CWBackPixel | CWEventMask, &a);
    X.XSelectInput(display, win, StructureNotifyMask | ExposureMask | FocusChangeMask);
    X.XSetWMProtocols(display, win, &wmDelete, 1);
    setTitle(title);
    setIcon();
    if (composite) X.XCompositeRedirectWindow(display, win, 0 /* CompositeRedirectAutomatic */);
    windows[win] = this;
    X.XFlush(display);
  }
  ~XWindow() override {
    windows.erase(win);
    X.XDestroyWindow(display, win);
    X.XFlush(display);
  }

  void *parent() override { return (void *)(uintptr_t)win; }
  void setContentSize(int w, int h) override {
    width = std::max(1, w);
    height = std::max(1, h);
    hints();
    X.XResizeWindow(display, win, (unsigned)width, (unsigned)height);
    X.XFlush(display);
  }
  void hints() {
    XSizeHints *sh = X.XAllocSizeHints();
    if (!sh) return;
    if (!resizable) {
      sh->flags = PMinSize | PMaxSize;
      sh->min_width = sh->max_width = width;
      sh->min_height = sh->max_height = height;
    } else {
      sh->flags = PMinSize;
      sh->min_width = 64;
      sh->min_height = 48;
    }
    X.XSetWMNormalHints(display, win, sh);
    X.XFree(sh);
  }
  void setResizable(bool r) override {
    resizable = r;
    hints();
  }
  void show() override {
    X.XMapWindow(display, win);
    X.XFlush(display);
    shown = true;
  }
  void netWmState(bool add, const char *what) {
    XEvent e{};
    e.xclient.type = ClientMessage;
    e.xclient.window = win;
    e.xclient.message_type = X.XInternAtom(display, "_NET_WM_STATE", False);
    e.xclient.format = 32;
    e.xclient.data.l[0] = add ? 1 : 0;
    e.xclient.data.l[1] = (long)X.XInternAtom(display, what, False);
    e.xclient.data.l[3] = 1;
    X.XSendEvent(display, RootWindow(display, DefaultScreen(display)), False,
                 SubstructureRedirectMask | SubstructureNotifyMask, &e);
  }
  void front() override {
    X.XRaiseWindow(display, win);
    XEvent e{};
    e.xclient.type = ClientMessage;
    e.xclient.window = win;
    e.xclient.message_type = X.XInternAtom(display, "_NET_ACTIVE_WINDOW", False);
    e.xclient.format = 32;
    e.xclient.data.l[0] = 1;
    X.XSendEvent(display, RootWindow(display, DefaultScreen(display)), False,
                 SubstructureRedirectMask | SubstructureNotifyMask, &e);
    X.XFlush(display);
  }
  void setPinned(bool on) override {
    netWmState(on, "_NET_WM_STATE_ABOVE");
    X.XFlush(display);
  }
  // HO[LO] Engine's icon, for the taskbar and the title bar (format 32 is a long per value, on 64 bits too)
  void setIcon() {
    static const std::vector<unsigned long> icon(std::begin(ENGINE_ICON), std::end(ENGINE_ICON));
    X.XChangeProperty(display, win, X.XInternAtom(display, "_NET_WM_ICON", False), XA_CARDINAL, 32, PropModeReplace,
                      (const unsigned char *)icon.data(), (int)icon.size());
  }
  void setTitle(const std::string &title) override {
    X.XStoreName(display, win, title.c_str());
    Atom utf8 = X.XInternAtom(display, "UTF8_STRING", False);
    X.XChangeProperty(display, win, X.XInternAtom(display, "_NET_WM_NAME", False), utf8, 8, PropModeReplace,
                      (const unsigned char *)title.c_str(), (int)title.size());
  }
  bool frame(int &x, int &y, int &w, int &h) override {
    XWindowAttributes a{};
    if (!X.XGetWindowAttributes(display, win, &a)) return false;
    ::Window child;
    X.XTranslateCoordinates(display, win, a.root, 0, 0, &x, &y, &child);
    w = a.width;
    h = a.height;
    return true;
  }
  void moveTo(int x, int y) override {
    X.XMoveWindow(display, win, x, y);
    X.XFlush(display);
  }
  bool capture(std::vector<uint8_t> &rgba, int &w, int &h) override {
    XWindowAttributes a{};
    if (!X.XGetWindowAttributes(display, win, &a) || a.map_state != IsViewable) return false;
    w = a.width;
    h = a.height;
    X.XSync(display, False);
    XImage *img = X.XGetImage(display, win, 0, 0, (unsigned)w, (unsigned)h, AllPlanes, ZPixmap);
    if (!img) return false;
    rgba.resize((size_t)w * (size_t)h * 4);
    for (int yy = 0; yy < h; yy++)
      for (int xx = 0; xx < w; xx++) {
        unsigned long p = img->f.get_pixel(img, xx, yy);
        uint8_t *o = &rgba[((size_t)yy * (size_t)w + (size_t)xx) * 4];
        o[0] = (uint8_t)((p & img->red_mask) >> __builtin_ctzl(img->red_mask ? img->red_mask : 1));
        o[1] = (uint8_t)((p & img->green_mask) >> __builtin_ctzl(img->green_mask ? img->green_mask : 1));
        o[2] = (uint8_t)((p & img->blue_mask) >> __builtin_ctzl(img->blue_mask ? img->blue_mask : 1));
        o[3] = 255;
      }
    img->f.destroy_image(img);
    return true;
  }
  /** The deepest window at a point of ours, and the point in its own coordinates. */
  ::Window target(int x, int y, int &tx, int &ty) {
    ::Window at = win, child = 0;
    tx = x;
    ty = y;
    for (int depth = 0; depth < 16; depth++) {
      int nx = 0, ny = 0;
      if (!X.XTranslateCoordinates(display, win, at, x, y, &nx, &ny, &child)) break;
      tx = nx;
      ty = ny;
      if (!child) break;
      at = child;
    }
    return at;
  }
  bool input(const std::string &kind, int x, int y, int button, double dx, double dy, const std::string &key,
             int mods) override {
    int tx = 0, ty = 0;
    ::Window to = target(x, y, tx, ty);
    int rx = 0, ry = 0;
    ::Window child;
    X.XTranslateCoordinates(display, win, RootWindow(display, DefaultScreen(display)), x, y, &rx, &ry, &child);
    unsigned state = 0;
    if (mods & 1) state |= ShiftMask;
    if (mods & 2) state |= ControlMask;
    if (mods & 4) state |= Mod1Mask;
    XEvent e{};
    auto send = [&](long mask) {
      X.XSendEvent(display, to, True, mask, &e);
      X.XFlush(display);
    };
    unsigned btn = button == 1 ? Button2 : button == 2 ? Button3 : Button1;
    auto pointer = [&](int type, unsigned b, long mask) {
      memset(&e, 0, sizeof e);
      e.xbutton.type = type;
      e.xbutton.display = display;
      e.xbutton.window = to;
      e.xbutton.root = RootWindow(display, DefaultScreen(display));
      e.xbutton.x = tx;
      e.xbutton.y = ty;
      e.xbutton.x_root = rx;
      e.xbutton.y_root = ry;
      e.xbutton.state = state;
      e.xbutton.button = b;
      e.xbutton.same_screen = True;
      e.xbutton.time = CurrentTime;
      send(mask);
    };
    if (kind == "move") {
      memset(&e, 0, sizeof e);
      e.xmotion.type = MotionNotify;
      e.xmotion.display = display;
      e.xmotion.window = to;
      e.xmotion.root = RootWindow(display, DefaultScreen(display));
      e.xmotion.x = tx;
      e.xmotion.y = ty;
      e.xmotion.x_root = rx;
      e.xmotion.y_root = ry;
      e.xmotion.state = state;
      e.xmotion.same_screen = True;
      send(PointerMotionMask);
      return true;
    }
    if (kind == "down") {
      pointer(ButtonPress, btn, ButtonPressMask);
      return true;
    }
    if (kind == "up") {
      pointer(ButtonRelease, btn, ButtonReleaseMask);
      return true;
    }
    if (kind == "wheel") {
      unsigned b = dy < 0 ? Button4 : dy > 0 ? Button5 : dx < 0 ? 6 : 7;
      pointer(ButtonPress, b, ButtonPressMask);
      pointer(ButtonRelease, b, ButtonReleaseMask);
      return true;
    }
    if (kind == "key-down" || kind == "key-up" || kind == "text") {
      auto press = [&](KeySym sym, bool down) {
        memset(&e, 0, sizeof e);
        e.xkey.type = down ? KeyPress : KeyRelease;
        e.xkey.display = display;
        e.xkey.window = to;
        e.xkey.root = RootWindow(display, DefaultScreen(display));
        e.xkey.x = tx;
        e.xkey.y = ty;
        e.xkey.state = state;
        e.xkey.keycode = X.XKeysymToKeycode(display, sym);
        e.xkey.same_screen = True;
        send(down ? KeyPressMask : KeyReleaseMask);
      };
      if (kind == "text") {
        for (char c : key) {
          char s[2] = {c, 0};
          KeySym sym = c == ' ' ? XK_space : X.XStringToKeysym(s);
          if (!sym) continue;
          press(sym, true);
          press(sym, false);
        }
        return true;
      }
      // (a key by the name a browser gives it, as every platform takes them; X's own names too)
      static const std::map<std::string, std::string> named = {
          {"Enter", "Return"},   {"Backspace", "BackSpace"}, {"ArrowLeft", "Left"}, {"ArrowRight", "Right"},
          {"ArrowUp", "Up"},     {"ArrowDown", "Down"},      {"PageUp", "Prior"},  {"PageDown", "Next"},
          {" ", "space"}};
      auto it = named.find(key);
      KeySym sym = X.XStringToKeysym(it != named.end() ? it->second.c_str() : key.c_str());
      if (!sym) return false;
      press(sym, kind == "key-down");
      return true;
    }
    return false;
  }
  double scale() override { return 1.0; }

  void onEvent(XEvent &e) {
    if (e.type == ClientMessage && (Atom)e.xclient.data.l[0] == wmDelete) {
      if (events.closed) events.closed();
    } else if (e.type == ConfigureNotify) {
      if (e.xconfigure.width != width || e.xconfigure.height != height) {
        width = e.xconfigure.width;
        height = e.xconfigure.height;
        if (resizable && events.resized) events.resized(width, height);
      }
    }
  }
};

void pumpX() {
  if (!display) return;
  while (X.XPending(display)) {
    XEvent e;
    X.XNextEvent(display, &e);
    auto it = windows.find(e.xany.window);
    if (it != windows.end()) it->second->onEvent(e);
  }
}

}  // namespace

void init() {
  int p[2];
  if (pipe(p) == 0) {
    wakeRead = p[0];
    wakeWrite = p[1];
    fcntl(wakeRead, F_SETFL, O_NONBLOCK);
    fcntl(wakeWrite, F_SETFL, O_NONBLOCK);
  }
}

void wake() {
  char c = 1;
  if (wakeWrite >= 0) (void)!write(wakeWrite, &c, 1);
}

void quit() {
  quitting = true;
  wake();
}

// (a plugin's own loops here don't run through the helper's messages: nothing runs in them)
void setNested(std::function<void()>) {}

void run(const std::function<void()> &tick, int everyMs) {
  double nextTick = nowMs();
  while (!quitting) {
    std::vector<pollfd> polls;
    polls.push_back({wakeRead, POLLIN, 0});
    if (display) polls.push_back({X.XConnectionNumber(display), POLLIN, 0});
    std::vector<int> ids;
    for (auto &f : fds) {
      short ev = 0;
      if (f.second.flags & 1) ev |= POLLIN;
      if (f.second.flags & 2) ev |= POLLOUT;
      polls.push_back({f.second.fd, ev, 0});
      ids.push_back(f.first);
    }
    double now = nowMs();
    double due = nextTick;
    for (auto &t : timers) due = std::min(due, t.second.due);
    int timeout = (int)std::max(0.0, std::min(1000.0, due - now));
    if (display && X.XPending(display)) timeout = 0;
    poll(polls.data(), polls.size(), timeout);
    bool woke = false;
    if (polls[0].revents & POLLIN) {
      char buf[256];
      while (read(wakeRead, buf, sizeof buf) > 0) {
      }
      woke = true;
    }
    pumpX();
    size_t base = display ? 2 : 1;
    for (size_t i = 0; i < ids.size(); i++) {
      auto &pf = polls[base + i];
      if (!pf.revents) continue;
      auto it = fds.find(ids[i]);
      if (it == fds.end()) continue;
      int flags = 0;
      if (pf.revents & POLLIN) flags |= 1;
      if (pf.revents & POLLOUT) flags |= 2;
      if (pf.revents & (POLLERR | POLLHUP)) flags |= 4;
      auto fn = it->second.fn;
      fn(it->second.fd, flags);
    }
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
    if (woke || now >= nextTick) {
      nextTick = now + everyMs;
      tick();
    }
    pumpX();
  }
}

int addTimer(uint32_t ms, std::function<void()> fn) {
  int id = nextId++;
  timers[id] = {ms, nowMs() + ms, std::move(fn)};
  return id;
}
void removeTimer(int id) { timers.erase(id); }
int addFd(int fd, int flags, std::function<void(int, int)> fn) {
  int id = nextId++;
  fds[id] = {fd, flags, std::move(fn)};
  return id;
}
void removeFd(int id) { fds.erase(id); }

bool canOpenWindows() { return openDisplay(); }

Window *openWindow(const std::string &title, int width, int height, WindowEvents events) {
  if (!openDisplay()) return nullptr;
  return new XWindow(title, width, height, std::move(events));
}

void closeWindow(Window *w) { delete w; }

}  // namespace ui
}  // namespace holo
