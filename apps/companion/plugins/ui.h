// holo-plugins: the main thread's loop and the windows plugins draw in, one implementation per
// system (ui_win.cpp, ui_mac.mm, ui_x11.cpp). The loop runs the control messages, the plugins' timers
// and file descriptors (Linux), and the windows' events.
#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace holo {
namespace ui {

/** Set up the loop on the main thread (the windowing system is reached only when a window opens). */
void init();
/** Run until quit(): `tick` runs whenever wake() was called, and at least every `everyMs`. */
void run(const std::function<void()> &tick, int everyMs);
void quit();
/** From any thread: run the tick soon. */
void wake();
/**
 * What may run while the tick is under way and a plugin's own loop (its dialog, a menu it shows) runs
 * inside it: woken there as the tick is. Where the platform runs no such loops through the helper's own
 * messages, never.
 */
void setNested(std::function<void()> fn);

/** Timers and file descriptors plugins ask for (CLAP's timer and fd support, VST3's IRunLoop). */
int addTimer(uint32_t ms, std::function<void()> fn);
void removeTimer(int id);
/** flags: 1 read, 2 write, 4 error. */
int addFd(int fd, int flags, std::function<void(int fd, int flags)> fn);
void removeFd(int id);

struct WindowEvents {
  std::function<void()> closed;           // the user closed it
  std::function<void(int, int)> resized;  // the user resized it: the content's new size
};

class Window {
 public:
  virtual ~Window() = default;
  /** What a plugin's editor is opened into: an HWND, an NSView*, an X11 window id. */
  virtual void *parent() = 0;
  /** The content's size (the plugin's editor), in the system's units. */
  virtual void setContentSize(int width, int height) = 0;
  virtual void setResizable(bool resizable) = 0;
  virtual void show() = 0;
  /** Bring it in front of every other window and give it the keyboard. */
  virtual void front() = 0;
  virtual void setPinned(bool onTop) = 0;
  virtual void setTitle(const std::string &title) = 0;
  /** Its place on the screen and size (to remember), and to put it back. */
  virtual bool frame(int &x, int &y, int &width, int &height) = 0;
  virtual void moveTo(int x, int y) = 0;
  /** The content as pixels, RGBA, top row first: what the studio and the agent see of it. */
  virtual bool capture(std::vector<uint8_t> &rgba, int &width, int &height) = 0;
  /**
   * A pointer, wheel or key event in content coordinates, delivered to the plugin's own window
   * (kind: down, up, move, wheel, key-down, key-up, text). button: 0 left, 1 middle, 2 right.
   * kind click: a press and release at x, y, dx times (2: a double click), all at once, where the
   * platform gives it so; false otherwise (the helper then sends downs and ups).
   */
  virtual bool input(const std::string &kind, int x, int y, int button, double dx, double dy,
                     const std::string &key, int modifiers) = 0;
  /** Whether it's the window in front, taking the keyboard (a system dialog can keep it from that). */
  virtual bool inFront() { return true; }
  /**
   * A window of the plugin's own in front of this one (a dialog it opened, a menu): its title ("a menu"
   * for a menu), or "" for none. While there's one, capture() is of it (all of it, its title bar too)
   * and input() goes to it, in its coordinates.
   */
  virtual std::string dialog() { return ""; }
  /** The display's scale for this window (2 on a Retina display or a 200% Windows screen). */
  virtual double scale() = 0;
};

/** A new top-level window, hidden until show(). Null where there's no display. */
Window *openWindow(const std::string &title, int width, int height, WindowEvents events);
void closeWindow(Window *w);
/** Whether windows can be opened at all here (a display, a desktop session). */
bool canOpenWindows();

}  // namespace ui
}  // namespace holo
