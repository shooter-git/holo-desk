/*
 * HO[LO]'s test synth as LV2: the same sine for each note as holo_test.c's, with Gain and Detune and a
 * latency it reports (0). Built in CI to test LV2 hosting on Linux, never shipped.
 */
#include <lv2/atom/atom.h>
#include <lv2/atom/util.h>
#include <lv2/core/lv2.h>
#include <lv2/midi/midi.h>
#include <lv2/urid/urid.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define PLUGIN_URI "urn:holo-desk:test:synth"
#define PI 3.14159265358979323846
enum { P_MIDI, P_GAIN, P_DETUNE, P_LATENCY, P_LEFT, P_RIGHT };

typedef struct {
  int key, on;
  double phase;
} voice;

typedef struct {
  const LV2_Atom_Sequence *midi;
  const float *gain, *detune;
  float *latency, *left, *right;
  double rate;
  LV2_URID midiEvent;
  voice voices[32];
} plug;

static LV2_Handle instantiate(const LV2_Descriptor *d, double rate, const char *path, const LV2_Feature *const *features) {
  (void)d;
  (void)path;
  plug *p = calloc(1, sizeof *p);
  p->rate = rate;
  for (int i = 0; features && features[i]; i++)
    if (!strcmp(features[i]->URI, LV2_URID__map)) {
      LV2_URID_Map *m = features[i]->data;
      p->midiEvent = m->map(m->handle, LV2_MIDI__MidiEvent);
    }
  return p;
}

static void connect(LV2_Handle h, uint32_t port, void *data) {
  plug *p = h;
  switch (port) {
    case P_MIDI: p->midi = data; break;
    case P_GAIN: p->gain = data; break;
    case P_DETUNE: p->detune = data; break;
    case P_LATENCY: p->latency = data; break;
    case P_LEFT: p->left = data; break;
    case P_RIGHT: p->right = data; break;
  }
}

static void activate(LV2_Handle h) { memset(((plug *)h)->voices, 0, sizeof((plug *)h)->voices); }

static void note(plug *p, const uint8_t *m) {
  int st = m[0] & 0xF0;
  if (st == 0x90 && m[2]) {
    for (int i = 0; i < 32; i++)
      if (!p->voices[i].on) {
        p->voices[i].on = 1;
        p->voices[i].key = m[1];
        p->voices[i].phase = 0;
        return;
      }
  } else if (st == 0x80 || (st == 0x90 && !m[2])) {
    for (int i = 0; i < 32; i++)
      if (p->voices[i].on && p->voices[i].key == m[1]) p->voices[i].on = 0;
  } else if (st == 0xB0 && m[1] == 123)
    memset(p->voices, 0, sizeof p->voices);
}

static void run(LV2_Handle h, uint32_t n) {
  plug *p = h;
  if (p->latency) *p->latency = 0;
  const LV2_Atom_Event *ev = p->midi ? lv2_atom_sequence_begin(&p->midi->body) : NULL;
  double gain = p->gain ? *p->gain : 0.5, detune = p->detune ? *p->detune : 0;
  for (uint32_t i = 0; i < n; i++) {
    while (ev && !lv2_atom_sequence_is_end(&p->midi->body, p->midi->atom.size, ev) && ev->time.frames <= i) {
      if (ev->body.type == p->midiEvent) note(p, (const uint8_t *)(ev + 1));
      ev = lv2_atom_sequence_next(ev);
    }
    double s = 0;
    for (int v = 0; v < 32; v++) {
      voice *vo = &p->voices[v];
      if (!vo->on) continue;
      double f = 440.0 * pow(2.0, (vo->key - 69) / 12.0) * pow(2.0, detune / 1200.0);
      s += sin(vo->phase) * gain;
      vo->phase += 2 * PI * f / p->rate;
      if (vo->phase > 2 * PI) vo->phase -= 2 * PI;
    }
    if (p->left) p->left[i] = (float)s;
    if (p->right) p->right[i] = (float)s;
  }
}

static void cleanup(LV2_Handle h) { free(h); }

static const LV2_Descriptor DESCRIPTOR = {PLUGIN_URI, instantiate, connect, activate, run, NULL, cleanup, NULL};

LV2_SYMBOL_EXPORT const LV2_Descriptor *lv2_descriptor(uint32_t index) { return index == 0 ? &DESCRIPTOR : NULL; }
