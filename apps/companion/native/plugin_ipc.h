/*
 * How HO[LO] Engine and a plugin helper (holo-plugins, or any format module) exchange a block of
 * sound: one shared memory region per helper, made by the helper, mapped by the Engine's render
 * thread. Every 128-frame block the Engine writes each instance's events, parameter changes,
 * transport and input, lists the instances to run (`jobs`), bumps `go` and wakes the helper; the
 * helper runs them in order, writes their output, sets `done` to `go` and wakes the Engine. Nothing
 * is buffered on either side, so a plugin is heard in the same block as HO[LO]'s own instruments.
 *
 * The waking: a futex on `go` and `done` (Linux), __ulock on the same words (macOS), a named
 * auto-reset event `<name>-go` / `<name>-done` (Windows). Whoever waits checks the word first and
 * after every wake, so a wake that arrives early or twice is harmless.
 *
 * This header is part of the helper protocol (docs/plugins.md): a format module implements it to be
 * hosted like the built-in formats. HP_VERSION's major part changes only when an old module could
 * no longer be read; new fields go where the reserved ones are.
 */
#ifndef HOLO_PLUGIN_IPC_H
#define HOLO_PLUGIN_IPC_H

#include <stdint.h>

#define HP_MAGIC 0x504C4F48u /* "HOLP", little-endian */
#define HP_VERSION_MAJOR 1
#define HP_VERSION_MINOR 0
#define HP_BLOCK 128
#define HP_MAX_SLOTS 64
#define HP_MAX_EVENTS 512
#define HP_MAX_PARAMS 512
#define HP_MAX_OUT_EVENTS 256
#define HP_MAX_OUT_PARAMS 128
/* audio channels in (main pair, side chain pair, room for more) and out (32 stereo pairs) */
#define HP_MAX_IN 8
#define HP_MAX_OUT 64

/* event types */
#define HP_EV_NOTE_ON 1
#define HP_EV_NOTE_OFF 2
#define HP_EV_CC 3        /* key: controller number, value 0-1 */
#define HP_EV_BEND 4      /* value -1..1 */
#define HP_EV_PRESSURE 5  /* channel pressure, value 0-1 */
#define HP_EV_POLY 6      /* key pressure: key, value 0-1 */
#define HP_EV_PROGRAM 7   /* key: program number */
#define HP_EV_EXPRESSION 8 /* per-note expression (reserved: data is the kind, value the amount) */
#define HP_EV_MIDI 9      /* raw bytes in data (status | d1 << 8 | d2 << 16) */
#define HP_EV_ALL_OFF 10  /* every note on the channel off (panic) */

typedef struct {
  uint32_t offset;  /* frame in the block */
  uint16_t type;
  uint8_t channel;  /* 0-15 */
  uint8_t port;     /* note or MIDI port */
  int32_t note_id;  /* -1: none (reserved for per-note expression) */
  uint16_t key;
  uint16_t reserved;
  float value;      /* velocity 0-1, controller 0-1, bend -1..1 */
  uint32_t data;
  uint32_t reserved2[2];
} hp_event; /* 32 bytes */

typedef struct {
  uint32_t offset;
  uint32_t index; /* the parameter's place in the list the helper gave (`params`) */
  double value;   /* normalized 0-1 */
} hp_param; /* 16 bytes */

#define HP_TR_PLAYING 1u
#define HP_TR_RECORDING 2u
#define HP_TR_CYCLE 4u
#define HP_TR_TEMPO 8u /* tempo and meter are known */

typedef struct {
  double tempo;        /* quarter notes a minute */
  double ppq;          /* song position at the block's first frame, in quarter notes */
  double bar_ppq;      /* where the bar it's in starts */
  double frame;        /* song position in frames */
  double cycle_start;  /* quarter notes */
  double cycle_end;
  int32_t num, den;    /* meter */
  uint32_t flags;
  uint32_t reserved[5];
} hp_transport; /* 80 bytes */

/* the instance's flags for this block */
#define HP_RUN_BYPASS 1u  /* pass the input through (an effect) or play nothing (an instrument) */
#define HP_RUN_RESET 2u   /* forget what's sounding first (a jump, a stop) */
#define HP_RUN_OFFLINE 4u /* a render, not live */

/* what the helper says of the block */
#define HP_ST_OK 0
#define HP_ST_SILENT 1 /* not loaded yet, or crashed: the output is silence */
#define HP_ST_ERROR 2

typedef struct {
  /* from the Engine */
  uint32_t frames;
  uint32_t n_events;
  uint32_t n_params;
  uint32_t flags;
  uint32_t in_channels;
  uint32_t out_channels;
  uint32_t reserved_in[10];
  hp_transport transport;
  /* from the helper */
  int32_t status;
  uint32_t latency;     /* frames, as the plugin reports it now */
  uint32_t tail;        /* frames it rings on after its input stops (0xffffffff: forever) */
  uint32_t sleep;       /* 1: nothing will come out until something goes in (it may rest) */
  uint32_t out_n_events;
  uint32_t out_n_params;
  uint32_t silent;      /* output pairs that are silent this block, a bit each (first 32 pairs) */
  uint32_t reserved_out[9];
} hp_slot_ctl;

typedef struct {
  hp_slot_ctl ctl;
  hp_event events[HP_MAX_EVENTS];
  hp_param params[HP_MAX_PARAMS];
  hp_event out_events[HP_MAX_OUT_EVENTS];
  hp_param out_params[HP_MAX_OUT_PARAMS];
  float in[HP_MAX_IN][HP_BLOCK];
  float out[HP_MAX_OUT][HP_BLOCK];
} hp_slot;

typedef struct {
  uint32_t magic;
  uint16_t major, minor;
  uint32_t slots;      /* how many hp_slot follow */
  uint32_t slot_bytes; /* sizeof(hp_slot) */
  uint32_t header_bytes;
  uint32_t pid;        /* the helper's process */
  uint32_t reserved0[2];
  /* counters, each on its own cache line */
  volatile uint32_t go;   /* bumped by the Engine: run the jobs */
  uint32_t pad0[15];
  volatile uint32_t done; /* set to go by the helper when they've run */
  uint32_t pad1[15];
  volatile uint32_t beat; /* bumped by the helper's audio thread each time it wakes (it's alive) */
  uint32_t pad2[15];
  /* the jobs, in order: a slot, and 1 when it takes the previous job's output as its input */
  uint32_t n_jobs;
  uint16_t jobs[HP_MAX_SLOTS];
  uint8_t chain[HP_MAX_SLOTS];
  uint32_t reserved1[16];
} hp_header;

#define HP_HEADER_BYTES ((uint32_t)((sizeof(hp_header) + 63u) & ~63u))
#define HP_SLOT_BYTES ((uint32_t)((sizeof(hp_slot) + 63u) & ~63u))
#define HP_BYTES(slots) ((uint64_t)HP_HEADER_BYTES + (uint64_t)HP_SLOT_BYTES * (uint64_t)(slots))

static inline hp_slot *hp_slot_at(void *base, uint32_t i) {
  return (hp_slot *)((char *)base + HP_HEADER_BYTES + (uint64_t)HP_SLOT_BYTES * i);
}

#endif
