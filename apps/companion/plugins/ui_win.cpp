// holo-plugins on Windows: the main thread's message loop (control messages, plugins' timers, their
// windows) and top-level windows for plugin editors, per-monitor DPI aware.
#include <windows.h>
#include <dwmapi.h>
#include <ole2.h>

#include <algorithm>
#include <atomic>
#include <map>
#include <vector>

#include "common.h"
#include "ui.h"

#ifndef PW_RENDERFULLCONTENT
#define PW_RENDERFULLCONTENT 0x00000002
#endif

namespace holo {
namespace ui {

namespace {

HANDLE wakeEvent = nullptr;
std::atomic<bool> quitting{false};
DWORD mainThread = 0;
/*
 * A message-only window the helper is woken through too: a plugin that runs a loop of its own (a
 * progress dialog, a menu, its library loading on a click) dispatches messages to it, so the helper's
 * work (the Engine's requests, its timers) goes on inside that loop as well as in its own.
 */
HWND wakeWindow = nullptr;
std::atomic<bool> wakePosted{false};
std::function<void()> tickFn;
int tickEvery = 20;
/** Work under way (never run inside itself). */
int depth = 0;
const UINT WM_HOLO_WAKE = WM_APP + 1;

/** What may run inside a plugin's own loop while the tick is under way (setNested), and whether it is. */
std::function<void()> nestedFn;
bool nesting = false;

void runTick() {
  if (depth > 0) {
    // (the tick under way, and a plugin's own loop inside it dispatching: a dialog it opened, a menu)
    if (nestedFn && !nesting) {
      nesting = true;
      nestedFn();
      nesting = false;
    }
    return;
  }
  if (!tickFn) return;
  depth++;
  tickFn();
  depth--;
}

LRESULT CALLBACK wakeProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_HOLO_WAKE) {
    wakePosted = false;
    runTick();
    return 0;
  }
  if (msg == WM_TIMER) {
    runTick();
    return 0;
  }
  return DefWindowProcW(h, msg, wp, lp);
}

struct Timer {
  uint32_t every;
  ULONGLONG due;
  std::function<void()> fn;
};
std::map<int, Timer> timers;
int nextId = 1;

const wchar_t *CLASS_NAME = L"HoloPluginWindow";

std::wstring wide(const std::string &s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
  std::wstring w(n > 0 ? (size_t)n : 1, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, &w[0], n);
  if (!w.empty() && w.back() == L'\0') w.pop_back();
  return w;
}

typedef UINT(WINAPI *GetDpiForWindowFn)(HWND);
typedef BOOL(WINAPI *AdjustForDpiFn)(LPRECT, DWORD, BOOL, DWORD, UINT);
GetDpiForWindowFn getDpiForWindow = nullptr;
AdjustForDpiFn adjustForDpi = nullptr;

class WinWindow;

LRESULT CALLBACK windowProc(HWND h, UINT msg, WPARAM wp, LPARAM lp);

class WinWindow final : public Window {
 public:
  HWND hwnd = nullptr;
  WindowEvents events;
  int width = 400, height = 300;
  bool resizable = false;
  bool settingSize = false;

  WinWindow(const std::string &title, int w, int h, WindowEvents ev) : events(std::move(ev)), width(w), height(h) {
    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    RECT r{0, 0, w, h};
    AdjustWindowRectEx(&r, style, FALSE, 0);
    hwnd = CreateWindowExW(0, CLASS_NAME, wide(title).c_str(), style, CW_USEDEFAULT, CW_USEDEFAULT, r.right - r.left,
                           r.bottom - r.top, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)this);
  }
  ~WinWindow() override {
    if (hwnd) {
      SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
      DestroyWindow(hwnd);
    }
  }

  DWORD style() const { return (DWORD)GetWindowLongPtrW(hwnd, GWL_STYLE); }

  void *parent() override { return hwnd; }
  void setContentSize(int w, int h) override {
    width = std::max(1, w);
    height = std::max(1, h);
    RECT r{0, 0, width, height};
    if (adjustForDpi && getDpiForWindow) adjustForDpi(&r, style(), FALSE, 0, getDpiForWindow(hwnd));
    else AdjustWindowRectEx(&r, style(), FALSE, 0);
    settingSize = true;
    SetWindowPos(hwnd, nullptr, 0, 0, r.right - r.left, r.bottom - r.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
    settingSize = false;
  }
  void setResizable(bool r) override {
    resizable = r;
    LONG_PTR s = GetWindowLongPtrW(hwnd, GWL_STYLE);
    if (r) s |= WS_THICKFRAME | WS_MAXIMIZEBOX;
    else s &= ~(LONG_PTR)(WS_THICKFRAME | WS_MAXIMIZEBOX);
    SetWindowLongPtrW(hwnd, GWL_STYLE, s);
    setContentSize(width, height);
  }
  void show() override { ShowWindow(hwnd, SW_SHOWNORMAL); }
  void front() override {
    // (a dialog of its own open over it: that comes to the front, the window it's for behind it)
    HWND own = ownFront();
    HWND w = own ? own : hwnd;
    // Windows hands the foreground only to the app that has it: join its input for a moment
    HWND fg = GetForegroundWindow();
    DWORD fgThread = fg ? GetWindowThreadProcessId(fg, nullptr) : 0;
    DWORD me = GetCurrentThreadId();
    bool joined = fgThread && fgThread != me && AttachThreadInput(me, fgThread, TRUE);
    if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
    SetWindowPos(w, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
    BringWindowToTop(w);
    SetForegroundWindow(w);
    if (!own) SetFocus(hwnd);
    if (joined) AttachThreadInput(me, fgThread, FALSE);
    if (GetForegroundWindow() != w) {
      // still not in front: its taskbar button flashes until it's chosen
      FLASHWINFO fi{sizeof fi, hwnd, FLASHW_TRAY | FLASHW_TIMERNOFG, 3, 0};
      FlashWindowEx(&fi);
    }
  }
  bool inFront() override {
    HWND own = ownFront();
    return GetForegroundWindow() == (own ? own : hwnd);
  }
  void setPinned(bool on) override {
    SetWindowPos(hwnd, on ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  }
  void setTitle(const std::string &title) override { SetWindowTextW(hwnd, wide(title).c_str()); }
  bool frame(int &x, int &y, int &w, int &h) override {
    RECT r;
    if (!GetWindowRect(hwnd, &r)) return false;
    x = r.left;
    y = r.top;
    w = r.right - r.left;
    h = r.bottom - r.top;
    return true;
  }
  void moveTo(int x, int y) override {
    // never off every screen (a monitor unplugged since)
    POINT p{x + 40, y + 10};
    if (!MonitorFromPoint(p, MONITOR_DEFAULTTONULL)) return;
    SetWindowPos(hwnd, nullptr, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
  }
  /**
   * A window of the plugin's own in front of this one: a dialog it opened (owned by this window, or
   * enabled while this one isn't), or a menu it shows while this window is in front. Null: none.
   */
  HWND ownFront() const {
    struct Find {
      HWND self;
      HWND found;
    } f{hwnd, nullptr};
    EnumThreadWindows(
        GetCurrentThreadId(),
        [](HWND w, LPARAM p) -> BOOL {
          auto *f = (Find *)p;
          if (w == f->self || !IsWindowVisible(w)) return TRUE;
          wchar_t cls[64] = {0};
          GetClassNameW(w, cls, 64);
          if (!wcscmp(cls, CLASS_NAME) || !wcscmp(cls, L"HoloPluginsWake")) return TRUE;
          HWND fg = GetForegroundWindow();
          bool mine = !wcscmp(cls, L"#32768")
                          ? fg == f->self || GetAncestor(fg, GA_ROOTOWNER) == f->self
                          : GetAncestor(w, GA_ROOTOWNER) == f->self || (!IsWindowEnabled(f->self) && IsWindowEnabled(w));
          if (!mine) return TRUE;
          f->found = w;
          return FALSE;
        },
        (LPARAM)&f);
    return f.found;
  }
  std::string dialog() override {
    HWND own = ownFront();
    if (!own) return "";
    wchar_t cls[64] = {0};
    GetClassNameW(own, cls, 64);
    if (!wcscmp(cls, L"#32768")) return "a menu";
    wchar_t t[256] = {0};
    GetWindowTextW(own, t, 256);
    int n = WideCharToMultiByte(CP_UTF8, 0, t, -1, nullptr, 0, nullptr, nullptr);
    std::string out(n > 0 ? (size_t)n : 1, '\0');
    WideCharToMultiByte(CP_UTF8, 0, t, -1, &out[0], n, nullptr, nullptr);
    if (!out.empty() && out.back() == '\0') out.pop_back();
    return out.empty() ? "a window of its own" : out;
  }
  /** A window of the plugin's own, all of it (its title bar too), as it draws itself. */
  static bool captureWhole(HWND of, std::vector<uint8_t> &rgba, int &w, int &h) {
    RECT wr;
    if (!GetWindowRect(of, &wr)) return false;
    w = wr.right - wr.left;
    h = wr.bottom - wr.top;
    if (w <= 0 || h <= 0) return false;
    HDC screen = GetDC(nullptr);
    HDC mem = CreateCompatibleDC(screen);
    BITMAPINFO bi{};
    bi.bmiHeader.biSize = sizeof bi.bmiHeader;
    bi.bmiHeader.biWidth = w;
    bi.bmiHeader.biHeight = -h;
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    void *bits = nullptr;
    HBITMAP bmp = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
    HGDIOBJ old = SelectObject(mem, bmp);
    BOOL ok = PrintWindow(of, mem, PW_RENDERFULLCONTENT);
    if (ok && bits) {
      rgba.resize((size_t)w * (size_t)h * 4);
      const uint8_t *src = (const uint8_t *)bits;
      for (size_t i = 0; i < (size_t)w * (size_t)h; i++) {
        rgba[i * 4] = src[i * 4 + 2];
        rgba[i * 4 + 1] = src[i * 4 + 1];
        rgba[i * 4 + 2] = src[i * 4];
        rgba[i * 4 + 3] = 255;
      }
    }
    SelectObject(mem, old);
    DeleteObject(bmp);
    DeleteDC(mem);
    ReleaseDC(nullptr, screen);
    return ok != 0;
  }
  /**
   * Where input at x, y goes: the plugin's own window in front of this one (from its top-left corner,
   * as its picture is), else this one's content. The point on the screen, and that window.
   */
  POINT onScreen(int x, int y, HWND &base) const {
    base = ownFront();
    if (base) {
      RECT r;
      GetWindowRect(base, &r);
      return POINT{r.left + x, r.top + y};
    }
    base = hwnd;
    POINT p{x, y};
    ClientToScreen(hwnd, &p);
    return p;
  }
  bool capture(std::vector<uint8_t> &rgba, int &w, int &h) override {
    // (a dialog of its own in front: that's what there is to see, and to click in)
    if (HWND own = ownFront()) return captureWhole(own, rgba, w, h);
    RECT rc;
    if (!GetClientRect(hwnd, &rc)) return false;
    w = rc.right - rc.left;
    h = rc.bottom - rc.top;
    if (w <= 0 || h <= 0) return false;
    HDC screen = GetDC(nullptr);
    HDC mem = CreateCompatibleDC(screen);
    BITMAPINFO bi{};
    bi.bmiHeader.biSize = sizeof bi.bmiHeader;
    bi.bmiHeader.biWidth = w;
    bi.bmiHeader.biHeight = -h;  // top row first
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    void *bits = nullptr;
    HBITMAP bmp = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
    HGDIOBJ old = SelectObject(mem, bmp);
    // the window as it draws itself, covered or not (GPU-drawn content too): whole, then its inside
    // taken out of it (a plugin's own child windows are only all there in the whole window's picture)
    RECT wr;
    GetWindowRect(hwnd, &wr);
    POINT origin{0, 0};
    ClientToScreen(hwnd, &origin);
    int ww = wr.right - wr.left, wh = wr.bottom - wr.top;
    // (in front, all on its screen and nothing over it: the screen's own pixels, which have what any
    // plugin drew, its windows of other kinds too; else the window's picture of itself. Never another
    // window's pixels in it)
    MONITORINFO mi{sizeof mi};
    HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
    bool shown = GetForegroundWindow() == hwnd && mon && GetMonitorInfoW(mon, &mi) && origin.x >= mi.rcMonitor.left &&
                 origin.y >= mi.rcMonitor.top && origin.x + w <= mi.rcMonitor.right && origin.y + h <= mi.rcMonitor.bottom &&
                 !covered(RECT{origin.x, origin.y, origin.x + w, origin.y + h});
    BOOL ok = FALSE;
    if (shown) ok = BitBlt(mem, 0, 0, w, h, screen, origin.x, origin.y, SRCCOPY | CAPTUREBLT);
    if (!ok) {
      HDC whole = CreateCompatibleDC(screen);
      HBITMAP wbmp = CreateCompatibleBitmap(screen, ww, wh);
      HGDIOBJ wold = SelectObject(whole, wbmp);
      ok = PrintWindow(hwnd, whole, PW_RENDERFULLCONTENT);
      if (ok) BitBlt(mem, 0, 0, w, h, whole, origin.x - wr.left, origin.y - wr.top, SRCCOPY);
      else ok = PrintWindow(hwnd, mem, PW_CLIENTONLY | PW_RENDERFULLCONTENT);
      SelectObject(whole, wold);
      DeleteObject(wbmp);
      DeleteDC(whole);
    }
    if (ok && bits) {
      rgba.resize((size_t)w * (size_t)h * 4);
      const uint8_t *src = (const uint8_t *)bits;
      for (size_t i = 0; i < (size_t)w * (size_t)h; i++) {
        rgba[i * 4] = src[i * 4 + 2];
        rgba[i * 4 + 1] = src[i * 4 + 1];
        rgba[i * 4 + 2] = src[i * 4];
        rgba[i * 4 + 3] = 255;
      }
    }
    SelectObject(mem, old);
    DeleteObject(bmp);
    DeleteDC(mem);
    ReleaseDC(nullptr, screen);
    return ok != 0;
  }
  /** The deepest child window at a point of the content, and the point in its coordinates. */
  /**
   * Whether anything else shows over any of `r` (on the screen): a window above this one (its own
   * popups aside), or one of the system's above every app (its dialogs, the on-screen keyboard), which
   * z-order doesn't list. Each point of a grid over it is asked what window it is.
   */
  bool covered(const RECT &r) {
    for (HWND above = GetWindow(hwnd, GW_HWNDPREV); above; above = GetWindow(above, GW_HWNDPREV)) {
      if (!IsWindowVisible(above) || IsIconic(above) || GetAncestor(above, GA_ROOTOWNER) == hwnd) continue;
      DWORD cloaked = 0;
      DwmGetWindowAttribute(above, DWMWA_CLOAKED, &cloaked, sizeof cloaked);
      if (cloaked) continue;
      RECT ar, both;
      if (FAILED(DwmGetWindowAttribute(above, DWMWA_EXTENDED_FRAME_BOUNDS, &ar, sizeof ar))) GetWindowRect(above, &ar);
      if (IntersectRect(&both, &ar, &r)) return true;
    }
    const int step = 16;
    for (int y = r.top; y < r.bottom; y += step)
      for (int x = r.left; x < r.right; x += step) {
        HWND at = WindowFromPoint(POINT{x, y});
        if (at && at != hwnd && GetAncestor(at, GA_ROOTOWNER) != hwnd) return true;
      }
    return false;
  }
  HWND target(int x, int y, POINT &local) {
    HWND at = hwnd;
    POINT p = onScreen(x, y, at);
    ScreenToClient(at, &p);
    for (int depth = 0; depth < 16; depth++) {
      HWND child = ChildWindowFromPointEx(at, p, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT);
      if (!child || child == at) break;
      MapWindowPoints(at, child, &p, 1);
      at = child;
    }
    local = p;
    return at;
  }
  /**
   * Real input, as a hand gives it: many plugins read the mouse and keyboard as they are (their
   * frameworks ask Windows where the pointer is and what's held), not the messages they're sent. Its
   * window comes to the front, the pointer goes there for the click and comes back. False when the
   * point isn't its window's (another covers it): then messages are posted instead.
   */
  bool realInput(const std::string &kind, int x, int y, int button, double dx, double dy, const std::string &key) {
    // (a move is real only while a button's held: a drag)
    if (kind == "move" && !held) return false;
    // (no desktop taking input, as on a service's or a locked computer: messages it is)
    HDESK desk = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
    if (!desk) return false;
    CloseDesktop(desk);
    HWND base = hwnd;
    POINT screen = onScreen(x, y, base);
    if (GetForegroundWindow() != base) front();
    HWND under = WindowFromPoint(screen);
    bool ours = kind == "text" || kind == "key-down" || kind == "key-up" ? GetForegroundWindow() == base
                                                                          : under == base || IsChild(base, under);
    if (!ours) return false;
    if (kind == "move") return SetCursorPos(screen.x, screen.y) != 0;
    std::vector<INPUT> in;
    auto mouse = [&](DWORD flags, DWORD data = 0) {
      INPUT i{};
      i.type = INPUT_MOUSE;
      i.mi.dwFlags = flags;
      i.mi.mouseData = data;
      in.push_back(i);
    };
    auto keyIn = [&](WORD vk, WORD scan, DWORD flags) {
      INPUT i{};
      i.type = INPUT_KEYBOARD;
      i.ki.wVk = vk;
      i.ki.wScan = scan;
      i.ki.dwFlags = flags;
      in.push_back(i);
    };
    if (kind == "down" || kind == "up" || kind == "wheel" || kind == "click") {
      // (the pointer there, and back where it was once the button's up or the wheel turned)
      if (kind != "up" || !held) GetCursorPos(&before);
      SetCursorPos(screen.x, screen.y);
      if (kind == "click") {
        // (each press and release seen by the plugin before the next, all well inside the double-click
        // time: a double click is one to the plugin)
        DWORD dn = button == 2 ? MOUSEEVENTF_RIGHTDOWN : button == 1 ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_LEFTDOWN;
        DWORD up = button == 2 ? MOUSEEVENTF_RIGHTUP : button == 1 ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_LEFTUP;
        int clicks = std::max(1, std::min(3, (int)dx));
        for (int i = 0; i < clicks; i++) {
          for (DWORD f : {dn, up}) {
            in.clear();
            mouse(f);
            if (!SendInput(1, in.data(), sizeof(INPUT))) {
              SetCursorPos(before.x, before.y);
              return false;
            }
            pump(f == dn ? 25 : 50);
          }
        }
        held = false;
        SetCursorPos(before.x, before.y);
        return true;
      } else if (kind == "wheel") {
        int delta = (int)(-(dy != 0 ? dy : dx) * WHEEL_DELTA);
        if (delta == 0) delta = dy < 0 ? WHEEL_DELTA : -WHEEL_DELTA;
        mouse(dy != 0 ? MOUSEEVENTF_WHEEL : MOUSEEVENTF_HWHEEL, (DWORD)delta);
      } else {
        bool down = kind == "down";
        DWORD f = button == 2 ? (down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP)
                  : button == 1 ? (down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP)
                                : (down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP);
        mouse(f);
        held = down;
      }
      if (!SendInput((UINT)in.size(), in.data(), sizeof(INPUT))) {
        held = false;
        SetCursorPos(before.x, before.y);
        return false;
      }
      if (kind != "down") {
        Sleep(15);
        SetCursorPos(before.x, before.y);
      }
      return true;
    }
    if (kind == "key-down" || kind == "key-up") {
      UINT vk = keyOf(key);
      if (!vk) return false;
      keyIn((WORD)vk, (WORD)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC), kind == "key-up" ? KEYEVENTF_KEYUP : 0);
      return SendInput((UINT)in.size(), in.data(), sizeof(INPUT)) != 0;
    }
    if (kind == "text") {
      for (wchar_t c : wide(key)) {
        keyIn(0, c, KEYEVENTF_UNICODE);
        keyIn(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
      }
      return SendInput((UINT)in.size(), in.data(), sizeof(INPUT)) != 0;
    }
    return false;
  }
  POINT before{};
  bool held = false;
  /** The plugin's messages handled for a moment (what it's given, it sees before what comes next). */
  static void pump(int ms) {
    ULONGLONG end = GetTickCount64() + (ULONGLONG)ms;
    MSG m;
    while (GetTickCount64() < end) {
      while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) {
        TranslateMessage(&m);
        DispatchMessageW(&m);
      }
      Sleep(1);
    }
  }
  /** A key by the name a browser gives it ("Enter", "ArrowDown", "a"): its virtual-key code, or 0. */
  static UINT keyOf(const std::string &key) {
    static const std::map<std::string, UINT> named = {
        {"Enter", VK_RETURN}, {"Escape", VK_ESCAPE}, {"Backspace", VK_BACK}, {"Tab", VK_TAB},
        {"Delete", VK_DELETE}, {"ArrowLeft", VK_LEFT}, {"ArrowRight", VK_RIGHT}, {"ArrowUp", VK_UP},
        {"ArrowDown", VK_DOWN}, {"Home", VK_HOME}, {"End", VK_END}, {"PageUp", VK_PRIOR},
        {"PageDown", VK_NEXT}, {" ", VK_SPACE}};
    auto it = named.find(key);
    if (it != named.end()) return it->second;
    if (key.size() == 1) return (UINT)(VkKeyScanW((wchar_t)key[0]) & 0xFF);
    return 0;
  }

  bool input(const std::string &kind, int x, int y, int button, double dx, double dy, const std::string &key,
             int mods) override {
    // (as a hand would, where it can: else, messages)
    if (realInput(kind, x, y, button, dx, dy, key)) return true;
    POINT local;
    HWND to = target(x, y, local);
    WPARAM keys = 0;
    if (mods & 1) keys |= MK_SHIFT;
    if (mods & 2) keys |= MK_CONTROL;
    LPARAM at = MAKELPARAM(local.x, local.y);
    if (kind == "move") return PostMessageW(to, WM_MOUSEMOVE, keys, at) != 0;
    if (kind == "down" || kind == "up") {
      bool down = kind == "down";
      UINT msg = button == 2 ? (down ? WM_RBUTTONDOWN : WM_RBUTTONUP)
                 : button == 1 ? (down ? WM_MBUTTONDOWN : WM_MBUTTONUP)
                               : (down ? WM_LBUTTONDOWN : WM_LBUTTONUP);
      if (down) keys |= button == 2 ? MK_RBUTTON : button == 1 ? MK_MBUTTON : MK_LBUTTON;
      PostMessageW(to, WM_MOUSEMOVE, keys, at);
      return PostMessageW(to, msg, keys, at) != 0;
    }
    if (kind == "wheel") {
      HWND base = hwnd;
      POINT screen = onScreen(x, y, base);
      int delta = (int)(-(dy != 0 ? dy : dx) * WHEEL_DELTA);
      if (delta == 0) delta = dy < 0 ? WHEEL_DELTA : -WHEEL_DELTA;
      UINT msg = dy != 0 ? WM_MOUSEWHEEL : WM_MOUSEHWHEEL;
      return PostMessageW(to, msg, MAKEWPARAM(keys, (WORD)(short)delta), MAKELPARAM(screen.x, screen.y)) != 0;
    }
    if (kind == "text") {
      std::wstring w = wide(key);
      for (wchar_t c : w) PostMessageW(to, WM_CHAR, (WPARAM)c, 1);
      return true;
    }
    if (kind == "key-down" || kind == "key-up") {
      UINT vk = keyOf(key);
      if (!vk) return false;
      bool down = kind == "key-down";
      return PostMessageW(to, down ? WM_KEYDOWN : WM_KEYUP, vk, down ? 1 : (LPARAM)0xC0000001) != 0;
    }
    return false;
  }
  double scale() override { return getDpiForWindow ? getDpiForWindow(hwnd) / 96.0 : 1.0; }

  LRESULT handle(UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
      case WM_CLOSE:
        if (events.closed) events.closed();
        return 0;
      case WM_SIZE:
        if (!settingSize && wp != SIZE_MINIMIZED) {
          int w = LOWORD(lp), h = HIWORD(lp);
          if ((w != width || h != height) && resizable) {
            width = w;
            height = h;
            if (events.resized) events.resized(w, h);
          }
        }
        return 0;
      case WM_DPICHANGED: {
        RECT *r = (RECT *)lp;
        SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
      }
      case WM_ERASEBKGND:
        return 1;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
  }
};

LRESULT CALLBACK windowProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  auto *w = (WinWindow *)GetWindowLongPtrW(h, GWLP_USERDATA);
  if (w) return w->handle(msg, wp, lp);
  return DefWindowProcW(h, msg, wp, lp);
}

}  // namespace

void init() {
  mainThread = GetCurrentThreadId();
  wakeEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  HMODULE user = GetModuleHandleW(L"user32.dll");
  // per-monitor DPI awareness (v2): plugins draw sharp on every screen and get told its scale
  typedef BOOL(WINAPI * SetCtx)(HANDLE);
  if (auto set = (SetCtx)(void *)GetProcAddress(user, "SetProcessDpiAwarenessContext"))
    set((HANDLE)-4 /* DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 */);
  getDpiForWindow = (GetDpiForWindowFn)(void *)GetProcAddress(user, "GetDpiForWindow");
  adjustForDpi = (AdjustForDpiFn)(void *)GetProcAddress(user, "AdjustWindowRectExForDpi");
  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = windowProc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = CLASS_NAME;
  wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
  wc.hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH);
  // HO[LO] Engine's icon (icon 1, put in by build.mjs), at the sizes the taskbar and the title bar use
  wc.hIcon = (HICON)LoadImageW(wc.hInstance, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXICON),
                               GetSystemMetrics(SM_CYICON), LR_DEFAULTCOLOR);
  wc.hIconSm = (HICON)LoadImageW(wc.hInstance, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON),
                                 GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR);
  RegisterClassExW(&wc);
  WNDCLASSW wk{};
  wk.lpfnWndProc = wakeProc;
  wk.hInstance = GetModuleHandleW(nullptr);
  wk.lpszClassName = L"HoloPluginsWake";
  RegisterClassW(&wk);
  wakeWindow = CreateWindowExW(0, wk.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, wk.hInstance, nullptr);
  // a COM apartment on the main thread: plugins' windows use OLE (drag and drop, some file dialogs)
  OleInitialize(nullptr);
}

void setNested(std::function<void()> fn) { nestedFn = std::move(fn); }

void wake() {
  if (wakeEvent) SetEvent(wakeEvent);
  if (wakeWindow && !wakePosted.exchange(true)) PostMessageW(wakeWindow, WM_HOLO_WAKE, 0, 0);
}

void quit() {
  quitting = true;
  wake();
}

void run(const std::function<void()> &tick, int everyMs) {
  tickFn = tick;
  tickEvery = everyMs;
  // (now and then inside a plugin's own loop too)
  if (wakeWindow) SetTimer(wakeWindow, 1, (UINT)std::max(10, everyMs), nullptr);
  ULONGLONG nextTick = GetTickCount64();
  while (!quitting) {
    ULONGLONG now = GetTickCount64();
    ULONGLONG due = nextTick;
    for (auto &t : timers) due = std::min(due, t.second.due);
    DWORD timeout = due > now ? (DWORD)std::min<ULONGLONG>(1000, due - now) : 0;
    DWORD r = MsgWaitForMultipleObjectsEx(1, &wakeEvent, timeout, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    MSG msg;
    while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
    now = GetTickCount64();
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
    if (r == WAIT_OBJECT_0 || now >= nextTick) {
      nextTick = now + (ULONGLONG)everyMs;
      runTick();
    }
  }
}

int addTimer(uint32_t ms, std::function<void()> fn) {
  int id = nextId++;
  timers[id] = {ms, GetTickCount64() + ms, std::move(fn)};
  return id;
}
void removeTimer(int id) { timers.erase(id); }
int addFd(int, int, std::function<void(int, int)>) { return 0; }
void removeFd(int) {}

bool canOpenWindows() {
  // a desktop to draw on (a service in session 0 has none that anyone sees)
  HDESK d = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  if (!d) return false;
  CloseDesktop(d);
  return true;
}

Window *openWindow(const std::string &title, int width, int height, WindowEvents events) {
  auto *w = new WinWindow(title, width, height, std::move(events));
  if (!w->hwnd) {
    delete w;
    return nullptr;
  }
  return w;
}

void closeWindow(Window *w) { delete w; }

}  // namespace ui
}  // namespace holo
