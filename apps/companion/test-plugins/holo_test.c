/*
 * HO[LO]'s test plugins, in CLAP: built in CI to test the Engine's plugin hosting, never shipped.
 *
 *   org.holo-desk.test.synth  a sine for each note (gain, detune, latency, preset), two stereo outputs,
 *                             a tick on each beat while the song plays, state, and a window with four
 *                             preset buttons and a "Load" button after which it asks to be bigger
 *   org.holo-desk.test.fx     gain, latency, and a side chain it mixes in
 *   org.holo-desk.test.caps   many ports and parameters, MIDI out (each note an octave up)
 *   org.holo-desk.test.crash  (built alone as holo-test-crash.clap) crashes or hangs where
 *                             HOLO_TEST_CRASH says: scan, load, process, editor, state, hang
 *
 * Everything it plays is a pure function of what it's given, so a test can say exactly what comes out.
 */
#include <clap/clap.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#include <windows.h>
#else
#include <unistd.h>
#endif
#if defined(__linux__)
#include <dlfcn.h>
#endif

#define PI 3.14159265358979323846

static const char *crash_mode(void) {
  const char *m = getenv("HOLO_TEST_CRASH");
  return m ? m : "";
}

static void crash_now(void) { __builtin_trap(); }

static void hang_forever(void) {
  for (;;) {
#if defined(_WIN32)
    Sleep(1000);
#else
    sleep(1);
#endif
  }
}

/* ---- the plugins' parameters ---- */

typedef struct {
  clap_id id;
  const char *name;
  double min, max, def;
  int stepped;
} param_def;

static const param_def SYNTH_PARAMS[] = {
    {1, "Gain", 0, 1, 0.5, 0},
    {2, "Detune", -100, 100, 0, 0},
    {3, "Latency", 0, 2048, 0, 1},
    {4, "Preset", 0, 3, 0, 1},
    {5, "Beat tick", 0, 1, 0, 1},
};
static const param_def FX_PARAMS[] = {
    {1, "Gain", 0, 2, 1, 0},
    {2, "Latency", 0, 2048, 0, 1},
    {3, "Side chain", 0, 1, 0, 0},
};
#define CAPS_PARAMS 200

enum { KIND_SYNTH, KIND_FX, KIND_CAPS, KIND_CRASH };

/* the four presets' gain and detune */
static const double PRESETS[4][2] = {{0.5, 0}, {0.25, 0}, {0.5, 50}, {0.75, -25}};

#define MAX_VOICES 32
#define MAX_DELAY 4096

typedef struct {
  int key, channel;
  double phase;
  int on;
} voice;

typedef struct gui gui;

typedef struct {
  clap_plugin_t plugin;
  const clap_host_t *host;
  const clap_host_state_t *host_state;
  const clap_host_latency_t *host_latency;
  const clap_host_gui_t *host_gui;
  const clap_host_params_t *host_params;
  const clap_host_timer_support_t *host_timer;
  const clap_host_posix_fd_support_t *host_fd;
  int kind;
  double rate;
  double values[CAPS_PARAMS];
  int nparams;
  const param_def *defs;
  voice voices[MAX_VOICES];
  float delay[4][MAX_DELAY];
  uint32_t delay_at;
  uint32_t reported_latency;
  uint64_t blocks;
  uint32_t loaded; /* the window's "Load" was pressed: it asks to be bigger */
  gui *ui;
} plug;

static double param_value(plug *p, clap_id id) {
  for (int i = 0; i < p->nparams; i++) {
    clap_id pid = p->defs ? p->defs[i].id : (clap_id)(i + 1);
    if (pid == id) return p->values[i];
  }
  return 0;
}

static void set_value(plug *p, clap_id id, double v) {
  for (int i = 0; i < p->nparams; i++) {
    clap_id pid = p->defs ? p->defs[i].id : (clap_id)(i + 1);
    if (pid != id) continue;
    double lo = p->defs ? p->defs[i].min : 0, hi = p->defs ? p->defs[i].max : 1;
    if (v < lo) v = lo;
    if (v > hi) v = hi;
    if (p->defs && p->defs[i].stepped) v = floor(v + 0.5);
    p->values[i] = v;
    if (p->kind == KIND_SYNTH && id == 4) {
      int k = (int)v & 3;
      p->values[0] = PRESETS[k][0];
      p->values[1] = PRESETS[k][1];
    }
  }
}

static uint32_t latency_param(plug *p) {
  if (p->kind == KIND_SYNTH) return (uint32_t)param_value(p, 3);
  if (p->kind == KIND_FX) return (uint32_t)param_value(p, 2);
  return 0;
}

/* ---- the window ---- */

#define GUI_W 320
#define GUI_H 200
#define GUI_LOADED_W 480
#define GUI_LOADED_H 300

static void gui_pressed(plug *p, int x, int y) {
  /* four preset buttons along the top, then "Load" */
  if (y >= 20 && y < 60) {
    int k = (x - 20) / 70;
    if (x >= 20 && k >= 0 && k < 4) {
      set_value(p, 4, k);
      if (p->host_state) p->host_state->mark_dirty(p->host);
    }
  } else if (y >= 90 && y < 130 && x >= 20 && x < 140) {
    p->loaded = 1;
    if (p->host_state) p->host_state->mark_dirty(p->host);
    if (p->host_gui) p->host_gui->request_resize(p->host, GUI_LOADED_W, GUI_LOADED_H);
  }
}

#if defined(__linux__)
/* X11 through dlopen, so the test plugin needs nothing at build time */
typedef struct _XDisplay Display;
typedef unsigned long XID;
typedef struct {
  int type;
  unsigned long serial;
  int send_event;
  Display *display;
  XID window;
  XID root, subwindow;
  unsigned long time;
  int x, y, x_root, y_root;
  unsigned int state, button;
  int same_screen;
} XButtonEventLite;
typedef union {
  int type;
  XButtonEventLite xbutton;
  long pad[24];
} XEventLite;
struct gui {
  void *lib;
  Display *dpy;
  XID win;
  void *gc;
  int width, height;
  clap_id fd_timer;
  Display *(*XOpenDisplay)(const char *);
  int (*XCloseDisplay)(Display *);
  XID (*XCreateSimpleWindow)(Display *, XID, int, int, unsigned, unsigned, unsigned, unsigned long, unsigned long);
  int (*XMapWindow)(Display *, XID);
  int (*XDestroyWindow)(Display *, XID);
  int (*XSelectInput)(Display *, XID, long);
  int (*XPending)(Display *);
  int (*XNextEvent)(Display *, XEventLite *);
  int (*XFlush)(Display *);
  int (*XConnectionNumber)(Display *);
  void *(*XCreateGC)(Display *, XID, unsigned long, void *);
  int (*XFreeGC)(Display *, void *);
  int (*XSetForeground)(Display *, void *, unsigned long);
  int (*XFillRectangle)(Display *, XID, void *, int, int, unsigned, unsigned);
  int (*XResizeWindow)(Display *, XID, unsigned, unsigned);
};

static void gui_draw(plug *p) {
  gui *g = p->ui;
  if (!g || !g->win) return;
  g->XSetForeground(g->dpy, g->gc, 0x202830);
  g->XFillRectangle(g->dpy, g->win, g->gc, 0, 0, (unsigned)g->width, (unsigned)g->height);
  int preset = (int)param_value(p, 4);
  for (int k = 0; k < 4; k++) {
    g->XSetForeground(g->dpy, g->gc, k == preset ? 0xF0C040 : 0x6080A0);
    g->XFillRectangle(g->dpy, g->win, g->gc, 20 + k * 70, 20, 60, 40);
  }
  g->XSetForeground(g->dpy, g->gc, p->loaded ? 0x40C060 : 0xA04040);
  g->XFillRectangle(g->dpy, g->win, g->gc, 20, 90, 120, 40);
  g->XFlush(g->dpy);
}

static void gui_pump(plug *p) {
  gui *g = p->ui;
  if (!g) return;
  int redraw = 0;
  while (g->XPending(g->dpy)) {
    XEventLite e;
    g->XNextEvent(g->dpy, &e);
    if (e.type == 4 /* ButtonPress */ && e.xbutton.window == g->win) {
      gui_pressed(p, e.xbutton.x, e.xbutton.y);
      redraw = 1;
    } else if (e.type == 12 /* Expose */)
      redraw = 1;
  }
  if (redraw) gui_draw(p);
}

static int gui_open(plug *p, unsigned long parent) {
  gui *g = calloc(1, sizeof *g);
  g->lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!g->lib) {
    free(g);
    return 0;
  }
#define SYM(n) *(void **)&g->n = dlsym(g->lib, #n)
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
  g->dpy = g->XOpenDisplay(NULL);
  if (!g->dpy) {
    free(g);
    return 0;
  }
  g->width = p->loaded ? GUI_LOADED_W : GUI_W;
  g->height = p->loaded ? GUI_LOADED_H : GUI_H;
  g->win = g->XCreateSimpleWindow(g->dpy, parent, 0, 0, (unsigned)g->width, (unsigned)g->height, 0, 0, 0x202830);
  g->XSelectInput(g->dpy, g->win, (1L << 2) | (1L << 15) /* ButtonPress | Exposure */);
  g->gc = g->XCreateGC(g->dpy, g->win, 0, NULL);
  g->XMapWindow(g->dpy, g->win);
  g->XFlush(g->dpy);
  p->ui = g;
  if (p->host_fd) p->host_fd->register_fd(p->host, g->XConnectionNumber(g->dpy), CLAP_POSIX_FD_READ);
  else if (p->host_timer) p->host_timer->register_timer(p->host, 20, &g->fd_timer);
  gui_draw(p);
  return 1;
}

static void gui_close(plug *p) {
  gui *g = p->ui;
  if (!g) return;
  if (p->host_fd) p->host_fd->unregister_fd(p->host, g->XConnectionNumber(g->dpy));
  else if (p->host_timer) p->host_timer->unregister_timer(p->host, g->fd_timer);
  g->XFreeGC(g->dpy, g->gc);
  g->XDestroyWindow(g->dpy, g->win);
  g->XCloseDisplay(g->dpy);
  free(g);
  p->ui = NULL;
}

static void gui_resize(plug *p, int w, int h) {
  gui *g = p->ui;
  if (!g) return;
  g->width = w;
  g->height = h;
  g->XResizeWindow(g->dpy, g->win, (unsigned)w, (unsigned)h);
  gui_draw(p);
}

static void fd_ready(const clap_plugin_t *pl, int fd, clap_posix_fd_flags_t flags) {
  (void)fd;
  (void)flags;
  gui_pump((plug *)pl->plugin_data);
}
static void timer_fired(const clap_plugin_t *pl, clap_id id) {
  (void)id;
  gui_pump((plug *)pl->plugin_data);
}
#define GUI_API CLAP_WINDOW_API_X11

#elif defined(_WIN32)
struct gui {
  HWND hwnd;
  int width, height;
};
static LRESULT CALLBACK gui_proc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  plug *p = (plug *)GetWindowLongPtrW(h, GWLP_USERDATA);
  if (msg == WM_LBUTTONDOWN && p) {
    gui_pressed(p, (short)LOWORD(lp), (short)HIWORD(lp));
    InvalidateRect(h, NULL, FALSE);
    return 0;
  }
  if (msg == WM_PAINT && p) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(h, &ps);
    RECT r = {0, 0, p->ui->width, p->ui->height};
    HBRUSH bg = CreateSolidBrush(RGB(0x20, 0x28, 0x30));
    FillRect(dc, &r, bg);
    DeleteObject(bg);
    int preset = (int)param_value(p, 4);
    for (int k = 0; k < 4; k++) {
      HBRUSH b = CreateSolidBrush(k == preset ? RGB(0xF0, 0xC0, 0x40) : RGB(0x60, 0x80, 0xA0));
      RECT br = {20 + k * 70, 20, 80 + k * 70, 60};
      FillRect(dc, &br, b);
      DeleteObject(b);
    }
    HBRUSH lb = CreateSolidBrush(p->loaded ? RGB(0x40, 0xC0, 0x60) : RGB(0xA0, 0x40, 0x40));
    RECT lr = {20, 90, 140, 130};
    FillRect(dc, &lr, lb);
    DeleteObject(lb);
    EndPaint(h, &ps);
    return 0;
  }
  return DefWindowProcW(h, msg, wp, lp);
}
static int gui_open(plug *p, void *parent) {
  static int registered = 0;
  if (!registered) {
    WNDCLASSW wc = {0};
    wc.lpfnWndProc = gui_proc;
    wc.hInstance = GetModuleHandleW(NULL);
    wc.lpszClassName = L"HoloTestPluginView";
    wc.hCursor = LoadCursor(NULL, IDC_ARROW);
    RegisterClassW(&wc);
    registered = 1;
  }
  gui *g = calloc(1, sizeof *g);
  g->width = p->loaded ? GUI_LOADED_W : GUI_W;
  g->height = p->loaded ? GUI_LOADED_H : GUI_H;
  g->hwnd = CreateWindowExW(0, L"HoloTestPluginView", L"", WS_CHILD | WS_VISIBLE, 0, 0, g->width, g->height,
                            (HWND)parent, NULL, GetModuleHandleW(NULL), NULL);
  if (!g->hwnd) {
    free(g);
    return 0;
  }
  SetWindowLongPtrW(g->hwnd, GWLP_USERDATA, (LONG_PTR)p);
  p->ui = g;
  return 1;
}
static void gui_close(plug *p) {
  if (!p->ui) return;
  DestroyWindow(p->ui->hwnd);
  free(p->ui);
  p->ui = NULL;
}
static void gui_resize(plug *p, int w, int h) {
  if (!p->ui) return;
  p->ui->width = w;
  p->ui->height = h;
  SetWindowPos(p->ui->hwnd, NULL, 0, 0, w, h, SWP_NOZORDER | SWP_NOMOVE);
  InvalidateRect(p->ui->hwnd, NULL, FALSE);
}
#define GUI_API CLAP_WINDOW_API_WIN32

#elif defined(__APPLE__)
/* holo_test_mac.m */
struct gui {
  void *view;
  int width, height;
};
void *holo_test_view_new(void *parent, int w, int h, void *ctx, void (*pressed)(void *, int, int),
                         int (*preset)(void *), int (*loaded)(void *));
void holo_test_view_free(void *view);
void holo_test_view_resize(void *view, int w, int h);
static void mac_pressed(void *ctx, int x, int y) { gui_pressed((plug *)ctx, x, y); }
static int mac_preset(void *ctx) { return (int)param_value((plug *)ctx, 4); }
static int mac_loaded(void *ctx) { return (int)((plug *)ctx)->loaded; }
static int gui_open(plug *p, void *parent) {
  gui *g = calloc(1, sizeof *g);
  g->width = p->loaded ? GUI_LOADED_W : GUI_W;
  g->height = p->loaded ? GUI_LOADED_H : GUI_H;
  g->view = holo_test_view_new(parent, g->width, g->height, p, mac_pressed, mac_preset, mac_loaded);
  if (!g->view) {
    free(g);
    return 0;
  }
  p->ui = g;
  return 1;
}
static void gui_close(plug *p) {
  if (!p->ui) return;
  holo_test_view_free(p->ui->view);
  free(p->ui);
  p->ui = NULL;
}
static void gui_resize(plug *p, int w, int h) {
  if (!p->ui) return;
  p->ui->width = w;
  p->ui->height = h;
  holo_test_view_resize(p->ui->view, w, h);
}
#define GUI_API CLAP_WINDOW_API_COCOA
#endif

/* ---- the plugin ---- */

static plug *of(const clap_plugin_t *pl) { return (plug *)pl->plugin_data; }

static bool p_init(const clap_plugin_t *pl) {
  plug *p = of(pl);
  if (p->kind == KIND_CRASH && !strcmp(crash_mode(), "load")) crash_now();
  p->host_state = p->host->get_extension(p->host, CLAP_EXT_STATE);
  p->host_latency = p->host->get_extension(p->host, CLAP_EXT_LATENCY);
  p->host_gui = p->host->get_extension(p->host, CLAP_EXT_GUI);
  p->host_params = p->host->get_extension(p->host, CLAP_EXT_PARAMS);
  p->host_timer = p->host->get_extension(p->host, CLAP_EXT_TIMER_SUPPORT);
  p->host_fd = p->host->get_extension(p->host, CLAP_EXT_POSIX_FD_SUPPORT);
  for (int i = 0; i < p->nparams; i++) p->values[i] = p->defs ? p->defs[i].def : 0.5;
  return true;
}

static void p_destroy(const clap_plugin_t *pl) {
  plug *p = of(pl);
#if defined(__linux__) || defined(_WIN32) || defined(__APPLE__)
  gui_close(p);
#endif
  free(p);
}

static bool p_activate(const clap_plugin_t *pl, double rate, uint32_t minf, uint32_t maxf) {
  (void)minf;
  (void)maxf;
  plug *p = of(pl);
  p->rate = rate;
  memset(p->voices, 0, sizeof p->voices);
  memset(p->delay, 0, sizeof p->delay);
  p->delay_at = 0;
  p->reported_latency = latency_param(p);
  return true;
}
static void p_deactivate(const clap_plugin_t *pl) { (void)pl; }
static bool p_start(const clap_plugin_t *pl) {
  (void)pl;
  return true;
}
static void p_stop(const clap_plugin_t *pl) { (void)pl; }
static void p_reset(const clap_plugin_t *pl) {
  plug *p = of(pl);
  memset(p->voices, 0, sizeof p->voices);
}

static void note_on(plug *p, int key, int channel) {
  for (int i = 0; i < MAX_VOICES; i++)
    if (!p->voices[i].on) {
      p->voices[i].on = 1;
      p->voices[i].key = key;
      p->voices[i].channel = channel;
      p->voices[i].phase = 0;
      return;
    }
}
static void note_off(plug *p, int key, int channel) {
  for (int i = 0; i < MAX_VOICES; i++)
    if (p->voices[i].on && p->voices[i].key == key && (channel < 0 || p->voices[i].channel == channel))
      p->voices[i].on = 0;
}

static void take_event(plug *p, const clap_event_header_t *h, const clap_output_events_t *out) {
  if (h->space_id != CLAP_CORE_EVENT_SPACE_ID) return;
  switch (h->type) {
    case CLAP_EVENT_NOTE_ON: {
      const clap_event_note_t *n = (const void *)h;
      note_on(p, n->key, n->channel);
      if (p->kind == KIND_CAPS && out) {
        clap_event_note_t o = *n;
        o.key = n->key + 12 > 127 ? 127 : n->key + 12;
        out->try_push(out, &o.header);
      }
      break;
    }
    case CLAP_EVENT_NOTE_OFF: {
      const clap_event_note_t *n = (const void *)h;
      note_off(p, n->key, n->channel);
      if (p->kind == KIND_CAPS && out) {
        clap_event_note_t o = *n;
        o.key = n->key + 12 > 127 ? 127 : n->key + 12;
        out->try_push(out, &o.header);
      }
      break;
    }
    case CLAP_EVENT_NOTE_CHOKE: memset(p->voices, 0, sizeof p->voices); break;
    case CLAP_EVENT_MIDI: {
      const clap_event_midi_t *m = (const void *)h;
      int st = m->data[0] & 0xF0, ch = m->data[0] & 0x0F;
      if (st == 0x90 && m->data[2]) note_on(p, m->data[1], ch);
      else if (st == 0x80 || (st == 0x90 && !m->data[2])) note_off(p, m->data[1], ch);
      else if (st == 0xB0 && m->data[1] == 123) memset(p->voices, 0, sizeof p->voices);
      break;
    }
    case CLAP_EVENT_PARAM_VALUE: {
      const clap_event_param_value_t *v = (const void *)h;
      set_value(p, v->param_id, v->value);
      break;
    }
    default: break;
  }
}

static clap_process_status p_process(const clap_plugin_t *pl, const clap_process_t *pr) {
  plug *p = of(pl);
  p->blocks++;
  if (p->kind == KIND_CRASH) {
    const char *m = crash_mode();
    const char *after = getenv("HOLO_TEST_CRASH_AFTER");
    uint64_t n = after ? (uint64_t)atoi(after) : 10;
    if (!strcmp(m, "process") && p->blocks > n) crash_now();
    if (!strcmp(m, "hang") && p->blocks > n) hang_forever();
  }
  uint32_t frames = pr->frames_count;
  uint32_t nev = pr->in_events->size(pr->in_events);
  uint32_t ei = 0;
  double gain = param_value(p, 1);
  double detune = p->kind == KIND_SYNTH ? param_value(p, 2) : 0;
  int tick = p->kind == KIND_SYNTH && param_value(p, 5) > 0.5 && pr->transport &&
             (pr->transport->flags & CLAP_TRANSPORT_IS_PLAYING);
  double beat0 = pr->transport ? (double)pr->transport->song_pos_beats / CLAP_BEATTIME_FACTOR : 0;
  double tempo = pr->transport && pr->transport->tempo > 0 ? pr->transport->tempo : 120;
  float *outL = pr->audio_outputs_count ? pr->audio_outputs[0].data32[0] : NULL;
  float *outR = pr->audio_outputs_count && pr->audio_outputs[0].channel_count > 1 ? pr->audio_outputs[0].data32[1] : outL;
  for (uint32_t i = 0; i < frames; i++) {
    while (ei < nev) {
      const clap_event_header_t *h = pr->in_events->get(pr->in_events, ei);
      if (h->time > i) break;
      take_event(p, h, pr->out_events);
      ei++;
      gain = param_value(p, 1);
      detune = p->kind == KIND_SYNTH ? param_value(p, 2) : 0;
    }
    double l = 0, r = 0;
    if (p->kind == KIND_SYNTH || p->kind == KIND_CRASH || p->kind == KIND_CAPS) {
      for (int v = 0; v < MAX_VOICES; v++) {
        voice *vo = &p->voices[v];
        if (!vo->on) continue;
        double f = 440.0 * pow(2.0, (vo->key - 69) / 12.0) * pow(2.0, detune / 1200.0);
        double s = sin(vo->phase) * (p->kind == KIND_CAPS ? 0.5 : gain);
        vo->phase += 2 * PI * f / p->rate;
        if (vo->phase > 2 * PI) vo->phase -= 2 * PI;
        l += s;
        r += s;
      }
      if (tick) {
        double beat = beat0 + i * tempo / 60.0 / p->rate;
        double frac = beat - floor(beat);
        if (frac * 60.0 / tempo * p->rate < 32) {
          l += 0.25;
          r += 0.25;
        }
      }
    } else if (p->kind == KIND_FX) {
      float *inL = pr->audio_inputs_count ? pr->audio_inputs[0].data32[0] : NULL;
      float *inR = pr->audio_inputs_count && pr->audio_inputs[0].channel_count > 1 ? pr->audio_inputs[0].data32[1] : inL;
      double side = param_value(p, 3);
      float *sL = pr->audio_inputs_count > 1 ? pr->audio_inputs[1].data32[0] : NULL;
      float *sR = pr->audio_inputs_count > 1 && pr->audio_inputs[1].channel_count > 1 ? pr->audio_inputs[1].data32[1] : sL;
      l = (inL ? inL[i] : 0) * gain + (sL ? sL[i] * side : 0);
      r = (inR ? inR[i] : 0) * gain + (sR ? sR[i] * side : 0);
    }
    /* the latency it reports: its output comes that many frames late */
    uint32_t lat = p->reported_latency;
    if (lat > 0 && lat < MAX_DELAY) {
      uint32_t w = p->delay_at % MAX_DELAY;
      p->delay[0][w] = (float)l;
      p->delay[1][w] = (float)r;
      uint32_t rd = (p->delay_at + MAX_DELAY - lat) % MAX_DELAY;
      l = p->delay[0][rd];
      r = p->delay[1][rd];
      p->delay_at++;
    }
    if (outL) outL[i] = (float)l;
    if (outR && outR != outL) outR[i] = (float)r;
    /* the second pair: half of the first */
    if (pr->audio_outputs_count > 1) {
      const clap_audio_buffer_t *b = &pr->audio_outputs[1];
      for (uint32_t c = 0; c < b->channel_count; c++) b->data32[c][i] = (float)((c ? r : l) * 0.5);
    }
    if (pr->audio_outputs_count > 2) {
      const clap_audio_buffer_t *b = &pr->audio_outputs[2];
      for (uint32_t c = 0; c < b->channel_count; c++) b->data32[c][i] = (float)((l + r) * 0.25);
    }
  }
  while (ei < nev) take_event(p, pr->in_events->get(pr->in_events, ei++), pr->out_events);
  /* a latency parameter that moved: the host is told, and takes it at its next activation */
  if (latency_param(p) != p->reported_latency && p->host_latency) {
    p->host->request_callback(p->host);
  }
  return CLAP_PROCESS_CONTINUE;
}

static void p_on_main(const clap_plugin_t *pl) {
  plug *p = of(pl);
  if (latency_param(p) != p->reported_latency) {
    p->reported_latency = latency_param(p);
    if (p->host_latency) p->host_latency->changed(p->host);
    p->host->request_restart(p->host);
  }
}

/* ---- extensions ---- */

static uint32_t params_count(const clap_plugin_t *pl) { return (uint32_t)of(pl)->nparams; }
static bool params_info(const clap_plugin_t *pl, uint32_t i, clap_param_info_t *info) {
  plug *p = of(pl);
  if ((int)i >= p->nparams) return false;
  memset(info, 0, sizeof *info);
  if (p->defs) {
    const param_def *d = &p->defs[i];
    info->id = d->id;
    snprintf(info->name, sizeof info->name, "%s", d->name);
    info->min_value = d->min;
    info->max_value = d->max;
    info->default_value = d->def;
    info->flags = CLAP_PARAM_IS_AUTOMATABLE | (d->stepped ? CLAP_PARAM_IS_STEPPED : 0);
  } else {
    info->id = i + 1;
    snprintf(info->name, sizeof info->name, "Param %u", i + 1);
    snprintf(info->module, sizeof info->module, "Group %u", i / 50 + 1);
    info->max_value = 1;
    info->default_value = 0.5;
    info->flags = CLAP_PARAM_IS_AUTOMATABLE;
  }
  return true;
}
static bool params_get(const clap_plugin_t *pl, clap_id id, double *out) {
  *out = param_value(of(pl), id);
  return true;
}
static bool params_text(const clap_plugin_t *pl, clap_id id, double v, char *buf, uint32_t size) {
  plug *p = of(pl);
  if (p->kind == KIND_SYNTH && id == 2) snprintf(buf, size, "%+.0f ct", v);
  else if (p->kind == KIND_SYNTH && id == 4) snprintf(buf, size, "Preset %d", (int)v + 1);
  else snprintf(buf, size, "%.3f", v);
  return true;
}
static bool params_from_text(const clap_plugin_t *pl, clap_id id, const char *t, double *out) {
  (void)pl;
  (void)id;
  *out = atof(t);
  return true;
}
static void params_flush(const clap_plugin_t *pl, const clap_input_events_t *in, const clap_output_events_t *out) {
  (void)out;
  plug *p = of(pl);
  uint32_t n = in->size(in);
  for (uint32_t i = 0; i < n; i++) take_event(p, in->get(in, i), NULL);
}
static const clap_plugin_params_t PARAMS = {params_count, params_info, params_get, params_text, params_from_text, params_flush};

#define STATE_MAGIC 0x484F4C54u /* HOLT */
static bool state_save(const clap_plugin_t *pl, const clap_ostream_t *s) {
  plug *p = of(pl);
  if (p->kind == KIND_CRASH && !strcmp(crash_mode(), "state")) crash_now();
  uint32_t head[3] = {STATE_MAGIC, (uint32_t)p->nparams, p->loaded};
  if (s->write(s, head, sizeof head) != (int64_t)sizeof head) return false;
  int64_t bytes = (int64_t)(sizeof(double) * (size_t)p->nparams);
  return s->write(s, p->values, (uint64_t)bytes) == bytes;
}
static bool state_load(const clap_plugin_t *pl, const clap_istream_t *s) {
  plug *p = of(pl);
  if (p->kind == KIND_CRASH && !strcmp(crash_mode(), "state")) crash_now();
  uint32_t head[3];
  if (s->read(s, head, sizeof head) != (int64_t)sizeof head || head[0] != STATE_MAGIC || (int)head[1] != p->nparams)
    return false;
  int64_t bytes = (int64_t)(sizeof(double) * (size_t)p->nparams);
  if (s->read(s, p->values, (uint64_t)bytes) != bytes) return false;
  p->loaded = head[2];
  p->reported_latency = latency_param(p);
  return true;
}
static const clap_plugin_state_t STATE = {state_save, state_load};

static uint32_t latency_get(const clap_plugin_t *pl) { return of(pl)->reported_latency; }
static const clap_plugin_latency_t LATENCY = {latency_get};

static uint32_t audio_count(const clap_plugin_t *pl, bool input) {
  plug *p = of(pl);
  if (p->kind == KIND_FX) return input ? 2 : 1;
  if (p->kind == KIND_CAPS) return input ? 1 : 3;
  return input ? 0 : 2;
}
static bool audio_get(const clap_plugin_t *pl, uint32_t i, bool input, clap_audio_port_info_t *info) {
  plug *p = of(pl);
  if (i >= audio_count(pl, input)) return false;
  memset(info, 0, sizeof *info);
  info->id = i;
  info->channel_count = (p->kind == KIND_CAPS && !input && i == 2) ? 1 : 2;
  info->flags = i == 0 ? CLAP_AUDIO_PORT_IS_MAIN : 0;
  info->port_type = info->channel_count == 1 ? CLAP_PORT_MONO : CLAP_PORT_STEREO;
  info->in_place_pair = CLAP_INVALID_ID;
  if (input) snprintf(info->name, sizeof info->name, i ? "Side chain" : "Input");
  else snprintf(info->name, sizeof info->name, i == 0 ? "Main" : i == 1 ? "Aux" : "Mono");
  return true;
}
static const clap_plugin_audio_ports_t AUDIO = {audio_count, audio_get};

static uint32_t notes_count(const clap_plugin_t *pl, bool input) {
  plug *p = of(pl);
  if (input) return p->kind == KIND_FX ? 0 : 1;
  return p->kind == KIND_CAPS ? 1 : 0;
}
static bool notes_get(const clap_plugin_t *pl, uint32_t i, bool input, clap_note_port_info_t *info) {
  (void)pl;
  (void)input;
  if (i) return false;
  memset(info, 0, sizeof *info);
  info->id = 0;
  info->supported_dialects = CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
  info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
  snprintf(info->name, sizeof info->name, "Notes");
  return true;
}
static const clap_plugin_note_ports_t NOTES = {notes_count, notes_get};

#if defined(GUI_API)
static bool gui_supported(const clap_plugin_t *pl, const char *api, bool floating) {
  (void)pl;
  return !floating && !strcmp(api, GUI_API);
}
static bool gui_preferred(const clap_plugin_t *pl, const char **api, bool *floating) {
  (void)pl;
  *api = GUI_API;
  *floating = false;
  return true;
}
static bool gui_create(const clap_plugin_t *pl, const char *api, bool floating) {
  plug *p = of(pl);
  if (p->kind == KIND_CRASH && !strcmp(crash_mode(), "editor")) crash_now();
  return !floating && !strcmp(api, GUI_API);
}
static void gui_destroy(const clap_plugin_t *pl) { gui_close(of(pl)); }
static bool gui_scale(const clap_plugin_t *pl, double s) {
  (void)pl;
  (void)s;
  return false;
}
static bool gui_size(const clap_plugin_t *pl, uint32_t *w, uint32_t *h) {
  plug *p = of(pl);
  *w = p->ui ? (uint32_t)p->ui->width : (p->loaded ? GUI_LOADED_W : GUI_W);
  *h = p->ui ? (uint32_t)p->ui->height : (p->loaded ? GUI_LOADED_H : GUI_H);
  return true;
}
static bool gui_can_resize(const clap_plugin_t *pl) { return of(pl)->kind == KIND_CAPS; }
static bool gui_hints(const clap_plugin_t *pl, clap_gui_resize_hints_t *h) {
  (void)pl;
  memset(h, 0, sizeof *h);
  return false;
}
static bool gui_adjust(const clap_plugin_t *pl, uint32_t *w, uint32_t *h) {
  plug *p = of(pl);
  if (p->kind == KIND_CAPS) {
    if (*w < 200) *w = 200;
    if (*h < 150) *h = 150;
    return true;
  }
  return gui_size(pl, w, h);
}
static bool gui_set_size(const clap_plugin_t *pl, uint32_t w, uint32_t h) {
  plug *p = of(pl);
  gui_resize(p, (int)w, (int)h);
  return true;
}
static bool gui_parent(const clap_plugin_t *pl, const clap_window_t *w) {
  plug *p = of(pl);
#if defined(__linux__)
  return gui_open(p, (unsigned long)w->x11);
#elif defined(_WIN32)
  return gui_open(p, w->win32);
#else
  return gui_open(p, w->cocoa);
#endif
}
static bool gui_transient(const clap_plugin_t *pl, const clap_window_t *w) {
  (void)pl;
  (void)w;
  return false;
}
static void gui_title(const clap_plugin_t *pl, const char *t) {
  (void)pl;
  (void)t;
}
static bool gui_show(const clap_plugin_t *pl) {
  (void)pl;
  return true;
}
static bool gui_hide(const clap_plugin_t *pl) {
  (void)pl;
  return true;
}
static const clap_plugin_gui_t GUI = {gui_supported, gui_preferred, gui_create, gui_destroy, gui_scale,
                                      gui_size,      gui_can_resize, gui_hints, gui_adjust,   gui_set_size,
                                      gui_parent,    gui_transient,  gui_title, gui_show,     gui_hide};
#endif

#if defined(__linux__)
static const clap_plugin_posix_fd_support_t FD = {fd_ready};
static const clap_plugin_timer_support_t TIMER = {timer_fired};
#endif

static const void *p_ext(const clap_plugin_t *pl, const char *id) {
  plug *p = of(pl);
  if (!strcmp(id, CLAP_EXT_PARAMS)) return &PARAMS;
  if (!strcmp(id, CLAP_EXT_STATE)) return &STATE;
  if (!strcmp(id, CLAP_EXT_LATENCY)) return &LATENCY;
  if (!strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &AUDIO;
  if (!strcmp(id, CLAP_EXT_NOTE_PORTS)) return &NOTES;
#if defined(GUI_API)
  if (!strcmp(id, CLAP_EXT_GUI) && p->kind != KIND_FX) return &GUI;
#endif
#if defined(__linux__)
  if (!strcmp(id, CLAP_EXT_POSIX_FD_SUPPORT)) return &FD;
  if (!strcmp(id, CLAP_EXT_TIMER_SUPPORT)) return &TIMER;
#endif
  (void)p;
  return NULL;
}

/* ---- the factory ---- */

static const char *const SYNTH_FEATURES[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, NULL};
static const char *const FX_FEATURES[] = {CLAP_PLUGIN_FEATURE_AUDIO_EFFECT, NULL};
static const char *const CAPS_FEATURES[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, NULL};

#define DESC(id_, name_, features_)                                                                      \
  {CLAP_VERSION_INIT, id_, name_, "HO[LO] Desk", "https://github.com/shooter-git/holo-desk", "", "",      \
   "1.0.0", "HO[LO]'s test plugin", features_}

#if defined(HOLO_TEST_CRASH_ONLY)
__attribute__((unused)) static const char *const *const UNUSED_FEATURES[] = {FX_FEATURES, CAPS_FEATURES};
static const clap_plugin_descriptor_t DESCS[] = {DESC("org.holo-desk.test.crash", "HO[LO] Test Crash", SYNTH_FEATURES)};
#else
static const clap_plugin_descriptor_t DESCS[] = {
    DESC("org.holo-desk.test.synth", "HO[LO] Test Synth", SYNTH_FEATURES),
    DESC("org.holo-desk.test.fx", "HO[LO] Test FX", FX_FEATURES),
    DESC("org.holo-desk.test.caps", "HO[LO] Test Caps", CAPS_FEATURES),
};
#endif
#define NDESCS (sizeof DESCS / sizeof DESCS[0])

static uint32_t f_count(const clap_plugin_factory_t *f) {
  (void)f;
  return (uint32_t)NDESCS;
}
static const clap_plugin_descriptor_t *f_desc(const clap_plugin_factory_t *f, uint32_t i) {
  (void)f;
  return i < NDESCS ? &DESCS[i] : NULL;
}
static const clap_plugin_t *f_create(const clap_plugin_factory_t *f, const clap_host_t *host, const char *id) {
  (void)f;
  for (uint32_t i = 0; i < NDESCS; i++) {
    if (strcmp(id, DESCS[i].id)) continue;
    plug *p = calloc(1, sizeof *p);
    p->host = host;
    if (!strcmp(id, "org.holo-desk.test.synth")) {
      p->kind = KIND_SYNTH;
      p->defs = SYNTH_PARAMS;
      p->nparams = (int)(sizeof SYNTH_PARAMS / sizeof SYNTH_PARAMS[0]);
    } else if (!strcmp(id, "org.holo-desk.test.fx")) {
      p->kind = KIND_FX;
      p->defs = FX_PARAMS;
      p->nparams = (int)(sizeof FX_PARAMS / sizeof FX_PARAMS[0]);
    } else if (!strcmp(id, "org.holo-desk.test.caps")) {
      p->kind = KIND_CAPS;
      p->nparams = CAPS_PARAMS;
    } else {
      p->kind = KIND_CRASH;
      p->defs = SYNTH_PARAMS;
      p->nparams = (int)(sizeof SYNTH_PARAMS / sizeof SYNTH_PARAMS[0]);
    }
    p->plugin.desc = &DESCS[i];
    p->plugin.plugin_data = p;
    p->plugin.init = p_init;
    p->plugin.destroy = p_destroy;
    p->plugin.activate = p_activate;
    p->plugin.deactivate = p_deactivate;
    p->plugin.start_processing = p_start;
    p->plugin.stop_processing = p_stop;
    p->plugin.reset = p_reset;
    p->plugin.process = p_process;
    p->plugin.get_extension = p_ext;
    p->plugin.on_main_thread = p_on_main;
    return &p->plugin;
  }
  return NULL;
}
static const clap_plugin_factory_t FACTORY = {f_count, f_desc, f_create};

static bool e_init(const char *path) {
  (void)path;
#if defined(HOLO_TEST_CRASH_ONLY)
  if (!strcmp(crash_mode(), "scan")) crash_now();
  if (!strcmp(crash_mode(), "scan-hang")) hang_forever();
#endif
  return true;
}
static void e_deinit(void) {}
static const void *e_factory(const char *id) { return !strcmp(id, CLAP_PLUGIN_FACTORY_ID) ? &FACTORY : NULL; }

CLAP_EXPORT const clap_plugin_entry_t clap_entry = {CLAP_VERSION_INIT, e_init, e_deinit, e_factory};
