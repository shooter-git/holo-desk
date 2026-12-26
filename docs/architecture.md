# How HO[LO] Desk works

```
 your devices (Chrome, Edge, Firefox)                       this machine
 ┌──────────────────────────────────────────┐   HTTPS    ┌───────────────────────────────┐
 │ the studio (React)                       │  tailnet   │ HO[LO] server (Node, Fastify)    │
 │   ops ──► session ──► engine.sync() ─┐   │◄──────────►│   projects (SQLite, history)   │
 │   Web MIDI ──► shared ring ─────────┐│   │  /api      │   sample packs (files, maps)   │
 │                                     ▼▼   │  /packs    │   live channel (WebSocket)     │
 │   AudioWorklet: the whole studio        │  /api/live │   creations (session files)    │
 │   MIDI FX → instruments → strips →      │            └──────────────▲────────────────┘
 │   buses → master → your headphones      │                           │ /api
 └──────────────────────────────────────────┘                  holo (the CLI) ◄── Claude
```

## One engine

Everything HO[LO] plays is made by one engine, `packages/engine` (`@holo/engine`): the instruments,
the MIDI and audio effects, the mixer, and the song's compiler. The same code runs in three places:

- **the studio's audio thread** (and, rendering ahead, its worker threads), live, at your sound
  device's rate;
- **the studio's Bounce**, in a worker, at the song's rate (`sampleRate` in the session, 48 kHz unless
  set); or, for a device that asks (a phone or a tablet, unless Settings › Audio says otherwise),
  on the host, the same way from the same files (below);
- **headless**, on the host: `holo render-audio`, the server, or a creation's build, with no browser.

A bounce and a headless render read samples and audio files with the same WAV decoder (a song's audio
files are kept as WAV for this: the host makes a FLAC or AIFF sent to it a WAV) and the same
resampler, start from the same state and add up in the same order, so they are the same numbers: a
song bounced in the studio and rendered by `holo render-audio` give byte-identical files. That is what
lets a creation ship exactly what you heard and approved in the studio.

Plugins that look ahead report how late their sound comes out, and the mixer delays every other path
into the same bus (or the master) by the difference (plugin delay compensation); a render starts that
much later and keeps from where the song begins, so it lines up with the song to the sample.

A plugin with a **side chain** (`settings.sidechain`, on the plugins that can take one) listens to
another track or bus in place of its own sound. At the end of every block the mixer copies what that
strip played, before its fader and its mute, into the plugin's two side-chain channels (`keyPass` in
`core.ts`), so the plugin hears it one block (128 frames) behind, whichever of the two strips the
mixer plays first and whichever thread plays each: one engine, a bounce split over threads and the
studio's worker threads give the same numbers. Where the plugin's own strip is further behind the
song (a look-ahead before it), the side chain waits to meet it. Rendering ahead, a side chain is one
more connection between engines (kind 3 in `ahead.ts`): a worker's strip is always handed over (the
audio thread's twin of the listening strip hears it too), and the strips are laid out so one is never
played later than what listens to it, as with what it feeds. An inactive source is silence.

An open plugin window can show **readings** from its plugin (a tuner's pitch, the analyzer's spectrum
and loudness, each band's reduction): the plugin keeps them in `Effect.scope`, and the engine that
plays the watched strip copies them into the last 256 floats of the meters, marked with a number made
from the plugin's id (`scopeTag`), so a window only ever draws its own plugin's. Strips are numbered
below those floats' place (`METER_STRIPS`).

The effects Hallowed Lanterns' music is made with are ported from its own code and checked against it:
Parametric EQ, Transient Softener, Stereo Width, the compressor's linear detector and Convolution Reverb
(with Hallowed Lanterns' halls) agree with its code's output to within 140 dB; Shimmer too, with
Look-ahead on; Tape Warmth exactly but for a constant offset any low cut takes out; and Wow & Flutter
plays Hallowed Lanterns' own drift when the creation hands it over as a curve.

## The audio thread

The live mixer is the engine in one `AudioWorkletProcessor` (`apps/web/src/audio/worklet/processor.ts`
wraps `EngineCore` from `@holo/engine`):

- **Live MIDI** arrives through a lock-free ring in a `SharedArrayBuffer`, read at the start of
  every 128-frame block. A note you press sounds in the next block, whatever the page is doing.
  Without cross-origin isolation (an insecure page) it falls back to messages.
- **The song** plays from event lists the main thread compiles per track (`@holo/engine`'s `compile.ts`). It's sent
  only when a track's regions change, and played sample-accurately by the audio thread, so a busy
  screen can't make the song stumble. A mixer setting being moved (a fader, a balance, a mute, a
  send's level, a plugin's knob) goes to the engines alone, a few dozen bytes a frame; the whole
  mix is said again only when its strips, plugins, routing or lanes change.
- **Each track** runs its MIDI effects (arpeggiator, harmonizer…), then its instruments (sampler,
  synth, drum kit; one per articulation), splitting the block at each event. Then come its inserts,
  fader and balance, and its sends to buses. Buses, then the master, follow.
- **An inactive track isn't there.** The engines play the song as `performed()` (`@holo/session`'s
  `form.ts`) gives it, and that leaves inactive tracks out: no strip, instrument, plugin or send is
  built for one, and nothing of it is loaded (its samples, recordings, spaces, note patches). A mute,
  by contrast, only closes the fader. Switched on again, it's a new track to the engines.
- **Where the song stops or jumps, it fades.** Stopped, located while it plays, or around a cycle,
  what was playing (its recordings, a planned part's voices) goes on from where it was for 15 ms,
  fading out, and a recording already under way where the song lands fades in over the same, so
  neither a stop nor a jump clicks; an A/B's passes go from one to the next the same way, the next
  version's sound from its first frame. Stop pressed again silences what is still fading at once. A
  take ends where Stop was pressed, as ever. The engines that play live turn this on
  (`transportFades`); a bounce and a headless render never stop part way, and a loop's jump there
  is the music's own, so they play as they always have.
- **Meters and the playhead** come back through shared memory, read by the screen every frame. The
  screen draws in one frame loop (`apps/web/src/ui/frame.ts`) that rests when nothing moves, and skips
  what's out of sight: on a phone held upright, the views under the agent's page are hidden and their
  frames skipped (`FramePause`) until it closes or is held to see through, while the transport's display
  keeps going. Each draws what it has to on its first frame back.
- **With shared memory, the song itself is played ahead** by worker threads on the other cores, and
  the audio thread plays the master and whatever comes in live (see Scaling, below).
- Nothing allocates on the audio thread except a voice object per note. All buffers are preallocated,
  and the per-sample helpers pass their numbers through fields and typed arrays rather than returning
  them: a call the JavaScript engine doesn't inline boxes every raw double it takes or returns, and the
  garbage that makes costs a collection pause every few blocks.
- **A generated hall is made once on a device.** A Convolution Reverb's space (or a Shimmer's) is a few
  seconds of work: the studio makes a song's halls on up to three workers, side by side, and keeps
  each prepared response in the device's cache under the engine that made it, so a song opened again
  has its halls at once.
- **A recording's note edits play as they're made.** Each stretch the edits change is a patch, keyed
  by what it sounds like (`@holo/engine`'s `notes/plan.ts`). The studio renders the song's patches on
  up to three workers, from the recording in shared memory (`apps/web/src/audio/patches.ts`): the
  region shown in the Audio Editor first, then what the playhead comes to next. Until a patch is
  ready, the recording plays there as it was. Once it is, the track's clips are sent again with a
  `fade`: the engine plays the old and new lists together for 20 ms, crossfading, with nothing
  allocated. The two are one voice at two pitches, so the crossfade starts where they agree best
  within the next 250 ms (where they're out of phase, a crossfade dips), and one that comes while
  another is under way waits for it to end. Patches are kept by the memory they take (256 MB, 96 MB on a phone), so an undo
  or a redo is heard at once. They're kept on the device too (`patch-store.ts`, in the browser's cache
  under the engine that rendered them, 512 MB, 128 MB on a phone, and no more than a quarter of what
  the device allows, the least lately used going first): a patch's key says everything its sound
  depends on, so one found there is always right, and a song opened again, or undone to an earlier
  state after a reload, plays its edits at once. It's read before a patch is rendered and written
  after; where storage is refused or full, nothing is kept. A bounce renders every patch first and
  never fades.
- **A recording's notes are edited from one list.** The Audio Editor's Notes view
  (`apps/web/src/ui/AudioNotes.tsx`, its tools' arithmetic in `note-tools.ts`) makes every edit
  through `@holo/session`'s `NOTE_EDITS`, as the agent's `audio_notes` and `holo notes` do, and a
  test fails when an edit there has no control in the studio. A drag shows its result as it goes and
  is one undo step when it's let go; a region's first edit keeps the notes found in its recording,
  pruned to what it plays (as a split keeps them), so the studio and the agent number them alike. The
  Macros dialog (`NoteMacros.tsx`) is made from the macros' arguments in the same list, previews
  through a gesture and applies as one undo step; Level reads each note's level from the curve the
  notes were found with (`noteLevel`), as the host reads it for the agent.
- **Regions copied are the regions themselves.** The timeline's clipboard (`region-clipboard.ts`, in
  memory, the tab's own) holds the regions as they were, each copied track a lane, with the
  articulations their notes were on and how long each recording lasts. The paste is
  `@holo/agent/edits`' `pasteRegions`, which the agent's `regions` tool makes its copies with: new ids,
  each note on the same articulation of the track it lands on (added there when its pack has it, and
  said when it hasn't), a recording as long in seconds at the tempo it lands in, and one batch of
  edits, so one undo step. Regions of another song have their recordings copied into this one's files
  first. What was copied last, notes or regions, is what Ctrl V pastes (`last-copied.ts`).
- **A note copied is the note itself; a linked edit is the same edits again.** The Notes view's
  clipboard (`note-clipboard.ts`, in memory, the tab's own) holds the note copied and its recording;
  `paste` and `copy-settings` take it as their context's `source`, so a paste is self-contained
  wherever it's made (the agent hands them the note `from` numbers). With Link on, every set of notes
  `runEdit` makes remembers the notes and the edit it was made from, so a commit knows the edits that
  made it and `@holo/session`'s `linkedNoteEdits` makes them again in each other region playing the
  recording (on the notes found at the same place, where that region plays them), all one batch:
  the agent's and `holo notes`' `linked` go through the same function.
- **A note is heard as it's pressed.** With Hear notes on (the Notes view's bar, kept on the device),
  a press plays the note through its track's channel, as edited, from 30 ms before it starts to its
  end (`audio/audition.ts`): an `audition` message gives the engine the pieces to play, cut as the
  song cuts them (the recording, or a patch where one is rendered; the recording there while it
  isn't, and nothing waits for it). It fades in over 10 ms (its start is often in the middle of the
  note before) and out over 10 ms at the note's end. The core plays them once on a voice each track
  has from the start, nothing allocated, a new one taking over from the last, which fades out over
  10 ms (a held note cut over a ms or two clicks); the audio thread plays it (a twin, where a worker
  renders the track ahead), and so does HO[LO] Engine. Never while the song plays. While a note is
  dragged, the patches of where the drag has got to are rendered before anything else, one at a time
  for the region and only the latest wanted after it, and the note goes on as they come in, from
  where it has got to, crossfaded into its new sound (from the top once it has ended); they're the
  patches the song plays once it's let go, under the same keys, so its sound is usually there
  already. The engine's click measure (`analysis/clicks.ts`) is what the tests hold these to. Hearing and the device's patches are listening aids, not
  note edits: the agent and `holo notes` hear an edit through `measure take`, and need neither.
- **Convolution is spread over the period.** A hall's long partitions take their forward transform,
  the sum over the spectrum and the inverse transform in about-equal pieces, one or two per block,
  so no single block pays for a 32768-point transform; the output lands in the same block as before,
  so the numbers don't change.
- **The heaviest loops run on WebAssembly SIMD, to the same numbers.** Convolution, sample-rate
  conversion, the long transforms a generated hall is made with, Shimmer's low pass, a Performance
  note's reading of its sample and numpy's normal draws (Glass's breath) are in
  `packages/engine/wasm/kernel.ts` (AssemblyScript), compiled into `src/simd-kernel.ts` by
  `node tools/wasm.mjs` (run it after changing the kernel, and commit both). Each is the plain
  JavaScript's own arithmetic, the same products and sums in the same order, two doubles at a time where
  they don't depend on each other: never a fused multiply-add or a sum in another order, which would be
  faster and change the sound. The plain code stays, for anywhere without SIMD, and
  `test/simd.test.ts` compares the two to the byte. What a loop works on lives in the module's own
  memory (`src/simd.ts`, one a thread): copied in and out for each call, most of the gain goes. The
  convolver takes a third of the time it did.
- **Planned parts are planned in workers.** A Glass or Performance part is planned whole when its
  notes change, which takes a second or more for a long one, so the studio does it off the page's
  thread (`apps/web/src/audio/planner.ts`). Samples the device keeps are read in workers too
  (`kept-reader.ts`): a big song's come to hundreds of megabytes.

## Scaling

A bounce or a headless render can be any size: it takes as long as it takes. Live playing is
different: each block of 128 frames must be done before the sound card needs it, 2.7 ms at 48 kHz.
One thread can't do that for a big mix, so the studio plays the song on several (below). Two things
measure how close a song comes:

- **The DSP meter** (the control bar, and Audio & MIDI settings) shows the busier of the audio
  thread and the busiest worker: the share of each block's time it takes. Its tooltip and the
  settings give each thread's share, the audio thread's recent peak, and how many blocks overran or
  had to wait for the workers. Where a browser's audio thread has no fine clock, it shows the
  average only. Its colour says how playback is going (`ui/playback-watch.ts`): amber once the load
  has stayed at 80% or more for a second (near the limit: the sound may crackle, and the song slows,
  since it waits for blocks that are late), red for 5 seconds after the sound broke up (a block
  overran, the song waited for the workers, or HO[LO] Engine's sound card ran short) while the song
  played or the mix sounded. Where the bar has no room for the meter (a phone, a narrow window, a
  tablet), a gauge in the same amber or red stands in for it, only while playback isn't fine; a tap
  opens Audio settings.
- **`pnpm bench`** runs the same engine headless on made-up songs of growing size (built-in synths
  playing chords, plugins and automation lanes on every track, sends to convolution halls) on one
  thread; `--ahead 6` renders them ahead on six worker threads, laid out by the studio's own pool
  (`--paced` plays them in real time and counts the blocks the audio thread had to wait for;
  `--trace` sets each worker's time against its strips'); `--session FILE` takes a real song, its
  samples from the data folder; `--no-rest` plays every strip through, as a bounce does.

### Rendering ahead

`packages/engine/src/ahead.ts` (the engine's side, with the pool that lays out who plays what),
`apps/web/src/audio/ahead.ts` (the page's workers) and `apps/companion/src/ahead.ts` (HO[LO]
Engine's, as Node threads):

- **Workers** (the device's cores but two, at most six) each hold the whole engine and take in
  every message the audio thread does, before the same block: the first worker (the leader) opens
  each block, saying how many messages come before it, and the others and the audio thread follow.
  So every thread agrees on the song, the mixer and the transport, block by block.
- **Each strip** (track or bus) is played by one worker. What leaves it for a strip another thread
  plays is handed over through a ring of blocks in a `SharedArrayBuffer`, with the gains it's sent
  at, and added where it goes in the engine's own order, so the mix is the same numbers as one engine
  playing it all. A test plays a song with halls, a bus into a bus, a stage, look-ahead, automation,
  a recording and a planned part on one engine and split between threads (its strips scattered at
  random among them), through an edit, a jump and a cycle, and compares them to the byte.
- **The audio thread** plays the master, and every live note: each strip has a twin there that plays
  only what comes in live (your keys, the AI's notes, an armed track's input) through the strip's own
  plugins and on to the master, and sleeps while there's nothing to play. A note you play sounds in
  the next block, as before.
- **The song is 85 ms ahead** (32 blocks), so a change to it (a fader, a mute, an edit), a stop or a
  jump is heard that much later. When the workers keep the audio thread waiting (they are ordinary
  threads, and a busy machine holds them up now and then), they go further ahead, up to 128 ms, and
  come back after a quiet half minute. A song starting from a stop doesn't wait: the audio thread
  skips the stop the workers had played ahead, and starts once they have the song's first few blocks.
- **Who plays what** is worked out where the workers are started: on the page, or in HO[LO] Engine,
  which lays its own out from the messages the studio sends it (the studio sends no more than it
  sends its own audio thread). Each strip's share of a block is timed where it plays: a track while
  it has something to play, a bus while it sounds, with the time it takes to fetch what other
  threads send it. Only timings taken while the song plays and the workers keep up count (a song
  being loaded, or workers far behind, time a strip at several times what it takes), and the
  engines time their strips afresh each time the song starts. A strip not timed yet goes by a guess
  (its plugins, and for a track its notes or its planned part's plans), brought to this computer's
  speed by how its timings have run against the guesses so far. The studio keeps that, and each song's timings, on the device, so a song is
  laid out by what its strips took the last time it played there. The strips are packed so the
  busiest worker has as little as can be, and so a strip's sound only ever goes to its own worker or
  a later one (a worker never waits on one after it). While playing, strips keep their workers (one
  that moves starts afresh, its notes and its reverb's tail cut, its hall built again): the layout
  changes when the song starts, and while it plays only when the audio thread has been kept waiting
  two looks running (a look every two seconds), at most every half minute.
- **A strip with nothing to play rests.** Playing live, a track with no note, clip or input and
  nothing ringing, and a bus nothing is sent to, are skipped whole (plugins and all) once they have
  been silent, below -140 dB before the fader, for four seconds; a note, a clip, an input or a send
  wakes them in the same block. A stopped song, or a quiet stretch of one, costs next to nothing.
  A planned part (Performance, Glass) rests between its notes as any other. A strip that plays but
  has made nothing but zeros this block isn't mixed or handed to another thread, in a bounce too.
  A bounce or a headless render plays every strip through every block, to the same numbers as ever;
  live, the difference is the tails given up, under -120 dB in the mix.
- **Samples, recordings and halls** are in shared memory: every thread plays the same copy.
- **Samples and a phone's recordings are held as 16-bit**, half the memory of floats. A sample whose
  file is 16-bit stays so on every device (taken straight from the file's bytes when it's at the
  engine's rate), played at a 32768th a step, exactly as its floats would be. On a phone or a
  tablet a recording is held that way too (`apps/web/src/audio/compact.ts`), fitted to the take:
  its loudest frame decides what one step is worth, always a power of two, so the engine plays the
  frames exactly as the floats they stand for; a take that wasn't 16-bit to begin with is rounded
  to the nearest step, with no dither. It's the copy that device listens to: a bounce and a
  headless render read the files, and a computer holds floats as ever. A recording whose notes are
  edited is held as floats everywhere (its patches are rendered from them and join them to the
  sample): one held as 16-bit is decoded again as floats the first time its notes are edited, or
  pressed in the Notes view. A plugin's data in the song's files (a drift curve) is never held as
  16-bit, nor anything while HO[LO] Engine plays.
- **Recordings can be played from the device's storage** (`packages/engine/src/stream.ts`), read a
  page (64 KB) at a time as they play instead of every frame held: a `stream` message stands for an
  `audio` one, naming the store's number for the recording's file. The pages go through slots in
  shared memory, each engine its own share, which it alone hands out: it asks for a page by writing
  the file and page into a free slot, and whoever reads the store fills it and marks it ready (one
  writer and one reader a slot, so nothing is read while it's written). A worker asks for the pages
  a second or two ahead of where it plays its tracks (and where the song goes around a cycle, and
  what the transport's tail plays out), nearest first, until its share is full; a page still not
  there when it's needed is waited for, and the worker is only slow: the audio thread, short of its
  block, plays silence and the song waits, as for any late worker. Those stalls are counted apart
  (`AheadLink.ioStalls`): a worker waiting for the storage is no reason to move strips between
  workers. The audio thread never waits: an audition starts once its pages are there, and a block of
  a track it plays itself (one numbered past the workers' room) is played once its pages are
  (`streamReady`; the song waits meanwhile). The frames read are the frames written, so a recording
  played this way is the same numbers as one held, wherever a clip is read: the tests
  (`packages/engine/test/stream.test.ts`, and `stream-threads.test.ts` with the workers and the store
  on threads, the store late at random and hanging a moment) compare every block to the byte.
  In the studio, **Settings › Audio, Play recordings from** chooses it on each device: Automatic is
  the device's storage on a phone or a tablet, where memory is short, and memory on a computer. The store is a worker of its own (`apps/web/src/audio/store.worker.ts`), the only
  code that touches the browser's private storage (its origin private file system, in a folder
  `holo-recordings`): the first time a song is opened on a device, each recording is decoded as ever
  (one at a time) and written there a few MB at a time from the decoder's own frames, then let go of;
  the next time, the file is opened and nothing is fetched or decoded. A file is named after what its
  frames depend on (the song and file, its stretch, the rate, and the engine for a stretched one; not
  the browser: a device keeps what it decoded through a browser update), its header written last as
  complete; the store finds a file by what it holds, so those named before (with the browser in the
  name) are found as they are. Each is opened with a sync access handle and kept open while it plays;
  the worker fills the engines' slots from it, straight into their memory. A clip held in memory is
  read from its file too when one is kept (`AudioFiles.load`), so the choice can change without a
  download. What it takes (`stream-policy.ts`): rendering ahead (shared memory and a worker), the
  browser's storage read from a worker (asked once as the studio starts), the browser's own audio
  (HO[LO] Engine holds what it plays), and for each clip a plain recording (not a plugin's data, nor one
  whose notes are edited: that one is held while it has edits, and played from the store again after)
  on tracks a worker plays. Anything else holds it as ever (16-bit on a phone). A file another tab (or a
  page reloaded a moment ago) still has open is tried again, for a minute on a phone (a few seconds
  elsewhere), before the recording is held instead.
- **What a device keeps of songs' audio** looks after itself (`apps/web/src/app/device-audio.ts`, deciding
  in the pure `apps/web/src/audio/kept-audio.ts`). Two places hold it: the cache (each file's download, and
  its peaks) and the store above (its copy). The host keeps every file, so everything here is a cache:
  - Only the songs in use: the song open here, songs open in other tabs (each tab says which it has in
    localStorage every 30 s), the song opened before (`holo:recent`), and songs with unsaved changes.
    Counted in songs, not bytes.
  - Only what a song can play: a file goes once neither the song nor its undo history names it
    (`app/audio-refs.ts`, the studio's copy of the host's `songAudioIds` without the bare file list).
  - One of each: a streamed file keeps its copy, not its download (unless something reads the file
    itself: note edits, a Sampler, a plugin's data); a held one keeps its copy if it has one, else its
    download.
  - The cache is never listed nor opened to be sized: Safari reads every body in a cache to list it, and
    a few GB of downloads crash its storage process (taking the page's storage and its connection to the
    host with it). Each download and its peaks are written down as they're kept, in localStorage
    (`holo:downloads`, `apps/web/src/audio/download-index.ts`); a cache that index doesn't know (from
    before it, or whose index the device cleared) is deleted whole, unread, as a page starts with it.
  - It runs at the start (songs not in use), once the open song is in, 30 s after edits, and at once when
    the storage is full, before the write is tried again; should that not be enough, the studio asks
    (open without those tracks here, or hold them in memory). Settings › Audio says what's kept and has
    Clear (everything the open song isn't playing now, instruments it doesn't play too). The host sends
    song files with `no-store`, so the browser's own cache keeps no third copy.
- **HO[LO] Engine** runs the same pool on `worker_threads`, started and warmed up with the app and
  given each studio's song as it starts its engine; its render thread plays the master and live
  notes as the studio's audio thread does, and renders each block when the device asks for it, as
  before. Its DSP load and the threads' come back to the studio with its stats.
- **Bounces and headless renders** are as before: one engine, one thread, byte for byte the same.
  The host's bounce alone may be split over threads (A bounce on the host), and is still that file
  to the byte.

### The numbers

On a 2014 server CPU (Intel Xeon E5-2620 v3, 2.4 GHz; 8 threads, in a virtual machine), with the
desktop and other work running (a load of 5 to 10 threads besides):

| Song | One thread: load (mean) | Ahead on 6 threads: audio thread | busiest worker | speed |
|---|---|---|---|---|
| 8 synth tracks, 4 voices each, 2 plugins each, no halls | 70% | 4% | 44% | 2.7× |
| 16 tracks, 6 voices, 3 plugins, 1 hall | 236% | 4% | 64% | 1.5× |
| 32 tracks, 8 voices, 4 plugins, 2 halls | 643% | 10% | 150% | 0.6× |
| 128 tracks, 16 voices, 6 plugins, 6 halls | 4692% | 37% | 1040% | 0.1× |
| An experience's orchestral loop: 29 sampled and Glass tracks, 5 halls and a Shimmer, at 44.1 kHz | 182% | 4% | 50% | in time |

Speed is how much faster than real time the workers play (above 1× they keep up). The orchestral loop,
played in real time for a minute (`--paced`), kept the audio thread waiting for 5 blocks, all in its
first second. A song keeps up when its work spreads: the made-up songs put the same few synths on
every track, so the bigger ones outgrow six threads, while the loop's work is a dozen strips of 10 to
55% each. A strip can't be split, so the heaviest sets a floor: the loop's Shimmer alone takes about
half a block.

In the studio (Chrome, the same machine), the loop used to take 220% of the audio thread, and its
playhead fell behind. Now the audio thread takes about 2% and the busiest worker 50 to 65% (the DSP
meter's mean over 40 seconds of playing: 57%), and the playhead keeps time (39.8 seconds of song in
40). With the machine this busy, the workers kept the audio thread waiting for 50 blocks in those 40
seconds (0.13 s in all), and for 5 in the first 20 seconds of a first play.

Through HO[LO] Engine (the same machine, its null sound device at 48 kHz, 30 seconds of the loop from
bar 9, the song handed over as the studio hands it): on one thread (`--threads 0`) the render thread
took 202% of each block, the device ran short 5,619 times and 14.7 seconds of song played in 29.7.
On six threads the render thread takes 3% (its peak 10%), the busiest worker 86%, the song keeps time
(29.65 seconds in 29.71), and the device ran short 5 times, the render thread waiting for the workers
for 19 blocks, in a passage where that worker was over its block's time.

Since those were measured, SIMD and silent strips costing nothing have cut what a song with halls
takes. The heaviest passage of a 52-track song, rendered ahead on 6 threads, went from 1.8× real time to
3.2×. Passages of four real songs, bounced on one engine beside the old one, took 42 to 68% of the
time, loading included, and came out the same file to the byte.

What comes next, in this order:

1. **Freeze tracks** (built: "Frozen tracks", below): render a track, with its plugins, to an audio
   clip it plays instead. The cheapest way past what all the cores can do, and past the heaviest
   strip's floor. On a 54-track song's heaviest passage, freezing its 14 heaviest tracks took one
   render worker from 116% to 65%.
2. **WebAssembly SIMD** for more of the DSP. Convolution, which took the most by far, is done (above);
   what's left is spread thin, each plugin and synth a few percent of a real song's time, and most of it
   filters whose every sample needs the one before, which SIMD can't take two at a time.
3. **Smarter sample memory**: stream long samples and recordings. Recordings can be played from the
   device's storage (above), by default on phones and tablets; samples are next. (A render already loads only the samples its song can sound, below; a phone's
   studio loads those of the keys its song plays.)

## A song too big for a phone

A phone's or a tablet's browser allows a page far less than a computer's (Safari ends one at about
1.3 GB), and a song past that ended the page as it loaded, again each time it opened (a grand piano's
samples on three tracks came to about 1.7 GB). So on a touch device a song is weighed before anything
of it loads (`apps/web/src/app/heavy-songs.ts`, `audio/phone-budget.ts`):
- **What it would hold.** The samples of the keys it plays on each sampled instrument (as a phone loads
  them), at the engine's rate, and its recordings when they're held in memory (16-bit), or the
  stream's slots when they play from the device's storage. What each sample holds comes with its
  instrument's map (`held`, a size a zone, read from the files' headers on the host: 2 bytes a frame a
  channel for a 16-bit WAV, 4 for anything else). Nothing plays or loads meanwhile
  (`engine.setHeldBack('all')`).
- **Past `PHONE_BUDGET`** (950 MB), the studio asks: **Freeze them** (the heaviest instruments' tracks,
  on the host; silent here until their renders land), **Open without them**, or **Load anyway**.
- **A track left out** plays on this device as an inactive track would (`engine.playedHere`: nothing of
  it loaded, heard or routed), the song itself as it is. It's remembered for the song on the device, so
  a page that ends anyway opens it without them next time (said, in a toast); its menu's **Load on this
  device** brings it back, and its header says "not loaded here". One frozen to a current render is
  let go of: its render costs next to nothing.

## Frozen tracks

A frozen track plays a render of itself, made on the host, instead of its instrument, MIDI effects and
plugins: what the song file says of it is in docs/session-format.md (`frozen: {file, key, rate}`), and
how the host renders it under "A bounce on the host" below.
- **How it plays.** `performed()` (`packages/session/src/form.ts`), which every player reads (the
  studio's engines, a render, what's loaded), swaps each frozen track whose key is current for an audio
  track of the same id and channel number, playing its render from the song's start, with no
  instrument, MIDI effects or plugins, and only the automation the render didn't take in (its plugins'
  lanes went into it). So nothing of its instrument loads, and a plugin keyed to it still finds it.
  One whose key isn't current (edited since), or whose render isn't among the song's files, plays live.
  `playedEnd` measures the song with its frozen tracks thawed: a render's tail never lengthens a bounce.
- **The key** (`freezeKey`, `packages/session/src/freeze.ts`) hashes what the render was made from, put
  in order and through validate's normalisers, so a reload or the host never reads a current one as out
  of date: the track as it plays (not its name, colour or ids), the tempo, meter, keys, form and rate,
  the song's end for a track that plays on its own, and the same of every track its plugins listen to.
  It's kept against the very objects it was made from, so a fader drag doesn't hash anything.
- **The studio** (`apps/web/src/app/freeze-actions.ts`): Freeze, Unfreeze and Freeze again in a
  track's menu and the bar, and a stack's tracks from its menu; a snowflake on a frozen track's header
  (lit, dashed when out of date, turning while it renders). On its Mixer strip the slots baked into its
  render are frosted (its instrument, its MIDI effects, its plugins; dashed when out of date, striped
  while it renders) and the snowflake sits inside its top slot as the slot's own button, the
  instrument's or the input's (whose headphones step aside while it plays its render), pulsing while
  the host renders it, and a small one on its name bar; the strip's button row stays as it is. While a track plays
  its render nothing comes in on it (`playsLive`, `capture.ts`): live MIDI, the Piano Roll's keys,
  Capture, recording and its audio input pass it over, and its Record and monitoring are off. When it
  plays live again its engines are sent empty clips for it (`engine.ts`), or the render would go on
  under the live instrument. A freeze it didn't ask for (the agent's, the command line's, another
  device's) is followed the same way: the host tells the studios with the song open (`freezing` on
  the live channel), and a studio opening the song or back after a moment away asks what's under way
  (`GET /api/projects/:id/freezes`). The header's line says the state first (frozen, out of date,
  freezing and how far), never cut: what the track plays gives way.
- **Old renders.** A render the song lets go of leaves its files in the same step (Undo brings it
  back), and the host deletes the file 30 days after the song stops naming it (`host-renders.ts`: only
  files it wrote as renders, listed in `data/audio/<song>/.renders.json`; swept as it starts and each
  hour). An Undo or a revision brought back after that finds the render gone: the track plays live,
  marked out of date, until it's frozen again.
- **The agents** (docs/agent.md, "Frozen tracks"): `track_set`'s `freeze`, `stack`'s `freeze` and
  `unfreeze`, `holo freeze`. Every change that takes a frozen track out of date says so, and the agents
  are asked to freeze it again once they're done editing it.

## Track stacks in the tracks pane

The song's side of stacks (what they are, the one-block rule, that they route nothing) is in
`docs/session-format.md`. In the studio a stack's header is a row of the track list, as tall as a
track's, so a row's place is still its number times a row's height and nothing that lays out, draws
or hit-tests the pane had to learn a second geometry. The pane works from a song whose `tracks` are
its rows (`rowsSong` in `apps/web/src/app/track-rows.ts`): each header is a stand-in track there,
with the stack's name and colour and nothing to play, and `stackRow` tells it from a track. The
header's own lane draws its tracks' regions as thin strips; presses in it do nothing.

Whether a stack is open is this device's own, kept by song (the last twenty songs'), and never an
undo step. The tracks folded away are left out of what the pane shows (`shownTracks`), so the arrow
keys step past them and the selection moves to the nearest track showing when a stack closes around
it.

A dragged row becomes one operation (`planDrop`): a track lands in a stack when it's dropped under
its open header or among its tracks, leaves its own when it's dropped outside it, and stays as it
was at a stack's lower edge; a header moves its whole stack. The studio adds the routing in that
same step where the stack has a bus, and says so in a toast.

The Mixer lists the same rows (`trackRows`): a stack is a narrow tab before its strips, standing
through the strips' shared grid of rows, and a closed stack's strips are left out. A strip dragged
in the Mixer moves among the strips shown and stays in the stack it's in. On a phone on its side
(`phone-landscape`) the Mixer is a list instead: `Strip` and `StackTab` with `row` lay the same
parts side by side, every row in the same columns so the faders, lying down, line up; the list
scrolls up and down only, and a finger's drag on a fader, a knob or a send goes sideways
(`touch-action: pan-y`, `sidewaysOnly` in slop.ts). A row's FX button opens its slots, sends,
stage and output under it, one row at a time. HO[LO] Remote is told the
stacks in the studio's report (`stacks`, and each track's `stack`) and lays its own lists out with
`remoteRows`; which stacks are closed there is that device's own.

## The Step Grid

A drum part shown as steps is the track's own notes: nothing is stored for a step. Reading
(`readSteps` in `packages/agent/src/edits/steps.ts`) gives each note to the step it's nearest and
keeps how far it is from it, so a part played by hand opens as it was played and stays that way
until a step is changed; several notes of one pitch on a step (a flam) are one lit step. Every edit
is in that file too (`STEP_EDITS`: set, clear, velocity, fill, euclid, shift, humanize, copy, swing,
clear-row, write), each a function from the track's part to operations on it, and three things call
them: the studio's grid (`apps/web/src/ui/StepGrid.tsx`), the agent's `steps` tool and `holo steps`.
Tests hold all three to the list: an edit added there without a control in the studio or an action in
the tool fails. A step lit where the part has no region gets one over the free part of that bar,
joined to its neighbours made in the same edit.

The grid is a view of the notes editor, beside the Piano Roll and the Score, offered for a kit (a drum
synth, or a sampled instrument whose map names pads or says it isn't played by pitch); any other
track shows its Piano Roll, whatever was last chosen (`apps/web/src/app/note-view.ts`). It draws
with elements, not a canvas: a page is at most four bars of steps, and the steps' swell as they're
lit or struck is the browser's own animation, left out where motion is to be spared.

## A bounce on the host

A studio renders its own bounce in the page, its instruments' samples loaded there as floats (those
the song can sound: see Samples): more than a phone's browser holds for a big song. So a device can have the host make it
(`apps/server/src/host-bounce.ts`): the page sends the song as it has it, the stretch to bounce and
the tail (`POST /api/projects/:id/bounces/host`), then asks how far it has got
(`GET /api/bounce-jobs/:id`). When it's done, a computer downloads the file straight from the host,
never holding it. The host renders as the studio's worker does, with the same options, its samples and
recordings read from the data folder, so the file is the one that studio would have made (a test
compares them to the byte).

**In either format.** A bounce (and each stem) is a 24-bit WAV, or a 24-bit FLAC (Settings › Audio ›
Bounce as, kept on each device; `format: "flac"` on the request). The FLAC is written by one encoder,
`packages/music/src/flac-encode.ts` (RFC 9639: fixed predictors, partitioned Rice residuals, the
smallest of four stereo pairs, no LPC yet), from the same floats the WAV is written from and quantized
exactly as `encodeWav`'s `pcm24`, so it decodes to the WAV's very integers. It imports nothing (its MD5,
RFC 1321, is its own), so the studio's render worker (as `@holo/music/flac-encode`, the only part of
`@holo/music` the page takes) and the host's bounce process run the same code: still one file to the
byte, its tags too (title, the song's artist and album, `ENCODER` HO[LO] Desk and its version), which a
device bouncing itself asks the host for (`GET /api/projects/:id/bounce-tags`). It encodes a block at a
time from the render into pages of a megabyte, so a phone holds the floats and the FLAC, never a WAV of
them besides. The encoder is outside HO[LO] Engine's code (`liveSource`): it plays nothing. A FLAC
is kept, listed (its length from STREAMINFO), saved, deleted and measured as a WAV is; the device names
the file it uploads (`<title>.flac`), and the host never tells the kind from the bytes.

**A song's stems are made the same way, by the host only** (`stems: true` on the same request; a
device has no path of its own for them, so a small host is slower and nothing falls back). What a
stem is is worked out in one place, `packages/agent/src/edits/stems.ts`, which the studio's dialog,
the host's job, the agent's offer and `holo render-audio --stems` all read: the song rendered with
every other track inactive (not played, its instruments not loaded) and without the song's finish,
for each track that's on, not muted (or soloed, while any is) and has something to play. So a stem
carries its own share of every bus it's sent to, and the stems added together are the mix before
the finish; a test renders a song both ways and compares them to within the 24 bits each is written
at. That sum is exact unless something reacts to the level of the whole (a limiter on Stereo Out,
a compressor on a bus several tracks reach, the finish): `stemWarnings` says which, and the dialog
shows it before anything is made. With `by: 'stacks'` (`stems: "stacks"` on the request) a stem is a
track stack, its tracks rendered together, and each track in no stack has its own; a bus that reacts to
level is then a warning only when stems of more than one group reach it. The job renders the stems one after another, each split over
threads as a bounce is, into one ZIP written entry by entry (`packages/music/src/zip-write.ts`:
stored, ZIP64 when it's needed), so it costs the memory of one bounce; it has a bounce's time for
each stem. The ZIP is kept, listed, saved and deleted as a bounce is, and is told from one by its
name (`.zip`); measuring a song's newest bounce never takes it for the mix.

**On a host with cores to spare, the bounce is rendered on several of them**, and is the same
file to the byte (`RenderOptions.split` in `packages/engine/src/render.ts`, `renderThreads` in the
engine's `node.ts`; `packages/engine/test/render-split.test.ts` compares them on real threads).
It uses the render-ahead pool (Rendering ahead), run as playing live never is: every engine has
the whole song before the first block (the threads hold what they're sent until told to go), who
plays which strip is laid out once and never again (a strip that changes hands starts afresh), no
strip rests and nothing fades at the transport (a render's own settings), and the mixing thread
waits for each block instead of playing silence. If a thread's engine reports an error, a thread
stops, or no block comes for two minutes, the same process renders the song again on one engine:
slower, never another file, never stuck.

- **How many threads:** one fewer than the cores the server may use (`renderWorkersFor`), six at
  most, never more than the song has strips; with fewer than three cores, one engine as before,
  since one thread beside the mixer costs more than it saves. `HOLO_BOUNCE_THREADS` is a ceiling
  for a host shared with other work (`1`: one engine).
- **How the strips are shared out:** by what each cost the last time the song was bounced here
  (its share of a block's time, averaged over the render), kept in `data/bounces/.render/`; a
  song bounced for the first time goes by the pool's guesses, brought to this host's speed by its
  last bounce of any song. The layout only decides how soon the file is made, never what's in it.
- **What it gains:** the mixing, shared between the threads. Loading the samples and mastering
  stay on one, so a song that is mostly loading gains little, and none loses. On 4 cores of a 2019
  desktop CPU, three threads, seconds for the whole bounce (one engine, then the first bounce on
  threads, then later ones):

  | Song | One engine | First | Later |
  |---|---|---|---|
  | 4:07, 23 tracks, 4 buses (a Shimmer a third of the work by itself), mastered | 145 | 97 | 80 |
  | 2:43, 29 Performance and Glass tracks, 13 buses, 5 halls, mastered | 122 | 67 | 69 |
  | 2:02, 13 tracks, 6 halls | 43 | 26 | 26 |
  | 2:48, 31 sampled tracks, one bus | 26 | 23 | 21 |
  | 0:50, 8 tracks (mostly loading) | 20 | 17 | 17 |
  | 3:19, 4 recordings | 6 | 6 | 6 |

  It holds about a fifth more memory at its peak (each engine its own mixer; the samples are
  shared). Given fewer cores than threads it is still no slower than one engine with two, and a
  tenth slower with one (where it isn't used).

One bounce at a time, each in a process of its own at the lowest priority, forked when its turn
comes and gone when it ends: a long render never holds up the server, a small host is slow at it
and nothing worse, and on Linux the system stops that process, not the server, should memory run
out. What Node compiles of it is kept in the data folder (`.compiled`, as the agent's measuring
processes' is), so the next starts sooner. A few may wait their turn. `/api/health` says the host is busy while one waits or runs, so an
update waits for it. When the host can't take a bounce (one from before it made any, too many
waiting, started again meanwhile), the device makes it as it always has. A bounce the host tried
and couldn't make (a pack that isn't installed, out of memory) is said to have failed, with why.
**Settings › Audio, Bounce on** chooses, on each device: Automatic (the host on a phone or a
tablet, this device elsewhere), This device, or The host.

**A track is frozen on the host too** (`POST /api/projects/:id/freeze`, a track's id or a stack's):
each in the same queue (one render at a time, which the host's update waits for), in the bounce's
process, rendered alone through its instrument, MIDI effects and plugins (`@holo/agent/edits`
`freezeCopy`: the song as it's heard, the track at 0 dB and centred with no sends, the tracks its
side chains listen to playing unheard, a master with nothing on it), from the song's start to where
its tail falls silent (30 s past the music at most), at the song's rate, as a 32-bit float WAV written
as one of the song's audio files (`data/audio/<song>/aud_<id>.wav`, whole or not at all). Once it's
done, the host freezes the track to it (`setFrozen`, through the studio that has the song open, as a
step you can undo; else on the host). A track changed while it rendered isn't frozen (the op refuses
its key) and its render goes. Freezes have their own room in the queue (64 may wait, a stack's
tracks together; a bounce keeps its four), and a track asked for while it renders follows the same
render, or has a new one in its place when it has changed since. `DELETE /api/bounce-jobs/:id` stops
a freeze or a bounce, waiting or under way. A song written into a creation plays its frozen tracks live there and leaves their renders
behind: a creation's build has its own pinned engine and packs.

**A phone or a tablet saves a bounce from a tap** (`apps/web/src/app/bounce-save.ts`). Its line
stays when the bounce is done ("Bounced 4:07 of …", with Save), until it's saved or put away, and
nothing downloads by itself: an installed iPhone or iPad app has no browser around it, and a link
to a download takes it to a page of the file with no way back. There, Save hands the file to the
share sheet (Save to Files, AirDrop…), which opens only straight from a tap, so the file is
fetched as the line appears and held until then; on other touch devices Save follows the link.
The bounce a device asked for is kept on it (`apps/web/src/app/host-bounce.ts`): one still being
made is followed again after a reload, and on a phone or a tablet a finished one is there, with
its line, when the app is closed and opened again. A host that was started again meanwhile has
forgotten its jobs but not their files: the page finds the bounce among the song's
(`GET /api/projects/:id/bounces`), by its name and by when the host began it.

**A song's bounces are listed in Songs while it's open** (`KeptBounces` in
`apps/web/src/ui/Songs.tsx`), in the open song's Export, under its audio and its files, so the list of
songs stays a list of songs (the open song's card on top says how many). Each shows with what it's of,
when it was made, its length and its size, the newest first, to save on this device again or to delete for good (asked first, in its row).
`GET /api/projects/:id/bounces` answers `{file, bytes, url, made, seconds?}` for each (`made`: the
file's time, ms; `seconds` when the file says its length), and `DELETE
/api/projects/:id/bounces/:file` removes one. Saving from the list is saving from the line: a
computer and a browser on a phone download from the tap, and in an installed iPhone or iPad app
the bounce becomes the one whose line is showing (the one file held is its), its row saying when
Save can be pressed. A studio's own bounce is uploaded under a name no list matches
(`.up_….part`) and takes its own when it's whole, as the host's are, so one on its way is never
listed, saved or measured half written.

**A device with the agent's notices on is told when its bounce is done** (docs/agent.md, Notices
outside HO[LO]): it sends its agent token with the request, and the host, when the bounce ends,
sends it a notice by the rule the agent's follow. A tap opens HO[LO] on the song, with the bounce's
line waiting.

## A song as a file

**Export song** writes the song, its own audio files and what it plays of your own packs as one ZIP
(`.holo`, docs/session-format.md): each audio file and sample streamed in (`ZipWriter.addFile`: read
once for its CRC, then copied in pieces), in a folder of its own under the data folder, sent and then
removed. A pack is yours when it's installed and `packs.lock.json` doesn't pin it; HO[LO]'s own never go
in. A song whose audio and samples are more than a song file carries (4 GB) isn't written: the studio
asks first (`/song/check`) and says why in a toast, and
the download never takes the page's place. **Import** saves the upload there (refused past 4 GB, by the
studio and `holo import-song` before they send it, and by the server as it comes: a refusal while it's
still arriving, too big or out of room, closes the connection, and what's still coming is read and let
go meanwhile, so the one sending hears it at once), checks it before
anything is unpacked, unpacks its audio files beside it under new ids, and moves them into the new
song's folder only as the song is saved (`apps/server/src/song-file.ts`, reading the ZIP through
`zip-read.ts`, which a sample pack's import uses too). The packs of your own it carries
(`apps/server/src/song-packs.ts`) are unpacked and hashed there too, and then where each goes is
decided before anything moves: a new pack of your own (`mine-…`), the same pack here added to (by its
`uid`, which every pack an import makes now gets and every carried pack has, one made before there were
uids given one at its first song file, worked out from its files' sha256 outside the packs' turn and
kept in its map in the turn, `ensureOwnUid`; never one another pack here has; a pack here without one only when
something carried is in it already, the same), or a different one left alone and the carried pack
installed under `<id>-2`, the song changed to name it. An export puts each file at its path as every
computer keeps it (`portablePaths`, which a pack's import writes with now: a path that isn't kept
everywhere named from itself alone, so what else a pack gains never moves it), the pack itself untouched.
From deciding where its packs go to saving the song, one import runs at a time per data folder
(`packsTurn`, which the Library's pack import and removal take too, and an export that may give a pack
its uid; an import carrying no packs never waits, and the unpacking and hashing come first), the folders
here looked at again then, a pack's folder made and marked as it's chosen (another process's import
passes over it and takes the next; one a stop left marked, without a map, is removed at start, once the
process the mark names, by its id and its start, has gone, or a day has). The
packs each song names are kept beside it (`song_packs` in `db.ts`: found in its saved text as it's
saved, `packsInText`, and in the background for songs saved before, a couple of megabytes of them a
turn, each turn one transaction), so the songs here that name a pack are looked up (`Store.namesPack`),
none read whole; one not kept yet is looked through as text, a few megabytes at a time, the server
answering between them, and nothing is worked out as it's asked. (A song's length as it plays and its
tracks are kept the same way, in `song_stats`, for Songs to say; the size it says is of the song's own
folder of audio, `SongSizes` in `song-stats.ts`, looked at again only when that folder changes.) The packs are moved in just before the song is saved (a rename
Windows refuses for a moment tried again), and taken back (a new pack removed, one added to put back as
it was) if it isn't; the library then reads its
packs again (never a folder whose name starts with a dot), and the studio asks for its list, and
forgets the instruments that couldn't load, before it opens the song. An export holds itself to the
limits an import reads within, so a file HO[LO] writes is one it reads. A body that isn't a file to stream (another
content type) is refused (415) before anything is made, here as for a pack's ZIP and an audio upload. A
refused file, or an import a stop cut short, leaves nothing behind.

## A recording's waveform

A recording is drawn from its peaks: the lowest and the highest value of every 256 frames. The host
makes them from the WAV, read a piece at a time and one file at a time (`apps/server/src/peaks.ts`),
the first time a studio asks (`GET /api/projects/:id/files/:file/peaks`), and keeps them beside the
file; the studio keeps them on the device too. So a device draws a long take without decoding it:
before its audio has started, and for an inactive track, whose recording it never loads. A file the
host doesn't read (an MP3), or a host that doesn't answer, leaves a device where it was before the
host made any: the peaks are taken from its own decoding of the file.

## Sessions and operations

A song is one JSON document (`packages/session`, [format](session-format.md)). Every change is an
**operation** (`ops.ts`): add a track, set notes, move a region, change a plugin parameter. The
studio, the server and the CLI all apply operations through the same function, so the AI's change
and yours behave identically. In the studio each one is an undo step; the studio saves after a short
pause. The server keeps every revision a few minutes apart, so earlier versions can be recovered.

The undo history is kept on the device too (`apps/web/src/app/kept-history.ts`, in the browser's
IndexedDB), with the revision it leads up to, a moment after each save: a reload, or the song opened
there again later, brings back Undo and Redo as they were. It comes back only when the song opens at
that same revision. Once the song has been saved somewhere else (another device, a creation, a scan
read on the host), the history no longer lines up and starts afresh; so it does after an update that
changed the code for songs (the session and engine's fingerprint), as its steps hold songs as the code
before wrote them. A step holds the whole song from before it, but an edit shares every part of the
song it didn't change, and the database stores a shared part once, so a long history costs about one
song and what its steps changed. The last 20 songs' histories are kept.

So are the song's changes the host doesn't have yet: until they're saved (the studio saves a moment
after an edit, and can't while the host is out of reach or the song was changed somewhere else), the
song as it is, its history and the revision they were made on, with the song as it was at that
revision, are kept on the device a tenth of a second after each change (within a second while a
control is held), and when the page is hidden. A browser drops what a page writes as it goes,
so they're written while it's still there. When the song opens there again (after a reload, a closed
tab, a phone that let the page go, or another song opened), it opens with them and saves them: on the
revision they were made on, or, the song changed somewhere else since, asking which version to keep.
If the host already has the song as they left it (their save got there just before the page went),
they're let go and the history comes back. Another song opened before a save is saved in the
background, after a save of it on its way. Unsaved changes are never let go to make room. A page that's
hidden saves to the host too, while it still runs; a save with no answer within 30 s and the time
to send the song at 20 KB/s (a page frozen with it on its way) is given up and made again, given
twice as long each time after till the host answers (a slow network gets there in the end), and one
refused because the host already has that very song is taken as saved.

A song moved to the bin (Songs › ⋯ › Move to the bin: its row kept, its recordings and scans deleted)
isn't saved again: the host turns a save of it away (410, `binned`), since a save would bring it back
without its recordings. The studio that moved it, if it had it open, opens a new, empty song in its
place (Songs stays open on it); the host tells the other studios with it open (`binned` on the live
channel, with its title), and each says it went and does the same, as one does whose save is turned away.

A page that opens again on the song it was on is put back where it was, too: a browser may reload a
page by itself (a phone's does when the page takes more memory than it allows), and the page that
comes back shouldn't have lost the user's place. The playhead, the selected track and regions and
the tracks area's scroll are kept in the browser's storage a moment after each move, and as the page
is hidden (`kept-place.ts`: the open song's, one place); the studio's first song opens there, unless
a link named a bar. What was selected in changes the host didn't have (a track made just before the
page went) is selected again once they're back. And what's typed to the agent is kept as it's typed
(`kept-words.ts`, by song, with the agent on): it's back in the field when the bar next opens on that
song, whether the page went or the bar was only closed to look something up in the studio. Sending
it, running a command or emptying the field lets it go. A request sent is kept until the host answers; one never answered is looked for in the song's
conversation as the bar opens, and if the host doesn't have it either, its words go back in the field
to be sent again (the field says so; the files that went with it are added again). Nothing is sent
again by itself.

The agent may have saved its changes on the host while the page was away (docs/agent.md, "The studio
that asked, away"). Then the history comes back with them as their job's step on top, and changes kept
on the device go onto them, as if they had come while the page was there. Where they can't be put
together, or the song they were made on isn't known for certain, the song is as the host has it and
they're one Undo away, and a notice says so.

## The live channel

The open studio connects to `/api/live`. It reports its playhead, selection and devices a few times
a second, and receives:

- `ops` from the AI or the CLI: applied as an undo step, saved, then acknowledged with the revision;
- `transport` commands (play, stop, locate, cycle);
- `play-notes` (the AI playing something now) and `midi` (a device on the network).

`GET /api/live/listen` collects what you play for a few seconds, which is how the AI answers you.

The runner (`pnpm runner`) connects to the same channel and takes renders. When its hello carries the
key in the data folder (`runner.key`), it also takes the agent's jobs, and once the server says the agent
is on (`agent-on`) it looks for the harnesses; with the agent off it runs none and fetches nothing. With
the agent on, a studio whose
hello carries an allowed device's token also hears the agent's messages: a job's changes (`agent-ops`,
grouped into one undo step), how a job is going (`agent-status`), and requests to save now, to say what
was just played, to play some bars before and after, and to show that it's listening. The agent's tools
don't use the channel: they call the job's own routes, `/api/agent/jobs/:job/*`, with the job's token.
[agent.md](agent.md) has the contract.

The channel and `/api/agent/*` are behind an Origin and Host check (`apps/server/src/guard.ts`). A page
from another site, or a request for a name that isn't HO[LO]'s (this computer, the local network, a
tailnet, or one in `HOLO_ALLOWED_HOSTS`), is refused; a site that points its own name at this computer
(DNS rebinding) still sends that name as the Host. A request with no Origin, like the `holo` command's,
passes.

## The agent

The agent is off by default and turned on in Settings › Agent. A request typed in the studio's bar
(on a phone or a tablet, its page) goes this way:

```
the bar ──► server ──► runner ──► harness ──► HO[LO]'s MCP server
                                                               │
the studio that asked ◄── server ◄── /api/agent/jobs/:job/* ◄──┘
```

- **The server** (`apps/server/src/agent`) checks the device and that its studio has the song open,
  and runs one job per song. It has that studio save, takes a restore point, and writes the prompt:
  the agent's rules (`packages/agent/AGENT.md`), what changed since its last reply, what the studio
  shows (view, selection, playhead, cycle, an open scan), what was attached, then the request. It hands
  the job, with a token of its own, to a runner that said the key.
- **The runner** (`packages/agent/src/runner.ts`) starts the harness chosen in Settings (Claude Code,
  Codex, Cursor or Antigravity) in the conversation's workspace, `${XDG_CACHE_HOME:-~/.cache}/holo/agent/<thread>`
(an installed copy's own `agent/<thread>`: `HOLO_AGENT_DIR`),
  with HO[LO]'s MCP server (`packages/agent/src/mcp.ts`) as its only tools, the prompt on stdin and the
  token in a file there. Each harness's command line is in [agent-harnesses.md](agent-harnesses.md).
  Tripwires stop the run at the first tool that isn't HO[LO]'s.
- **The tools** (`packages/agent/src/tools`) call the job's routes, which check the token, that the job
  is running and, for what needs the studio, that the studio that asked still has the song open.
  Changes go only to that studio, as batches it groups into one undo step, "Agent: …". While it's away
  (a phone switched to another app, the tab closed) they're saved on the host, and it picks them up as
  that step when it's back. Listening, what was just played and before and after are asked of that
  studio too, and wait for the reply's buttons while it's away. Asking a permission (installing a pack, sending the song to its
  creation, a screenshot, a photo, the microphone) ends the turn; the user's click starts the next one.
- **The terminal** has all of it too: `holo regions`, `timeline`, `measure`, `played`, `details`,
  `import`, `packs` and `holo tool NAME` run the same tools on the song from a terminal, through the
  command line's own routes instead of a job's (docs/agent.md, "What doesn't change, and the terminal").
- **A job ends** with the agent's `finish` (a label for the undo step and a reply of a sentence or
  two), or when it's stopped: Stop (at any time), the studio undoing the job's
  change while it runs, the device removed, the agent turned off, the runner gone for 15 s, 15 minutes
  without a word from it (a tool call under way counts until it answers), or 2 hours however busy it is
  (3 for reading a scan). Its token stops working then. Opening another song doesn't end it: its
  changes are saved on the host from then on, and the studio picks them up as its one undo step when
  the song opens there again, so a device may have a request at work on each of several songs (two
  run at a time on the runner; more wait their turn). docs/agent.md, "Several songs at once".
- **Threads** (`apps/server/src/agent/threads.ts`). Each song has one conversation: the harness's own
  session, carried on from request to request, the song as the agent last saw it, and what the user did
  since (undo, redo, their own steps). The next prompt has a "since your last reply" part, so the agent
  hears what was undone or changed. The conversation stays the song's when the harness changes: each harness keeps a session of its own in it, and one that wasn't there is told what was asked and answered without it ([agent.md](agent.md), "Threads"). *Start a new conversation with the agent* starts a new thread.

A scan can also be read in without the agent, by the recognition engines (Audiveris and homr, on by
default): the Scan window writes their reading (`packages/score/src/scan/reading.ts`) into the song as
one undo step. In Docker they're a container beside the studio's (the image CI publishes from
`deploy/omr`, pulled with the studio's), on a network with no way out. Run without Docker, the server
runs the same image itself (`apps/server/src/omr-docker.ts`) the first time a scan wants it, in a
container with no network at all, and talks to it through `docker exec`. `pnpm omr off` turns them off.

## Samples

A pack is a folder with `holo-pack.json`: every sample's key and velocity range, its measured root
pitch, its leveling gain, its start, end and loop. The studio fetches an instrument's files when a
track uses it, decodes them at the device's sample rate, trims them to their measured start and end,
and hands them to the audio thread (transferred, not copied). Files are kept in the browser's cache
storage, so the next load needs no network. Zones that play the same stretch of one file (a drum on two
pads) share one copy.

**What a device keeps of a pack**, and by what, so it never plays one file's bytes as another's, and
never fetches again a file it has. Every pack's files are known by their sha256, and a file is asked
for at `?h=<sha256>`, as each instrument's map says it. A pinned pack's come from the pinned map the
installed one was written from (`installedPinnedFiles` in `apps/server/src/pack-install.ts`: the
lock's own, or an older lock's, found through an index of the maps' folder read once). Any other's (a
pack of your own, or a pinned pack with no pinned map of it here) are worked out on the server
(`apps/server/src/pack-hashes.ts`): by the importers as they write them (a song file's packs and the
Library's import, hashed as they're unpacked, so they're known when the import answers; `pnpm packs
import`, before it ends), and the rest by a background reader off the server's thread
(`hash-worker.ts`), one file at a time with a rest after each, an instrument just asked for first.
Nothing waits for it: a file whose sha256 isn't known yet is left out of its instrument's map (a
device fetches it as it is and keeps nothing of it), the packs' list never waits, and a pinned file is
served without being read through for it (the device checks the bytes it gets). They're kept beside
the packs, a file per pack named by its folder (`pack-hashes/<folder>.jsonl`), by each file's path in
the pack, appended to (a line cut short by a stop costs only itself), written whole again only once it
holds many more lines than files, and removed with the pack. A file's sha256 holds while its size and
write time do (a copy or a move of the data folder keeps them); a file whose change time has changed
too (its inode isn't asked: some network file systems number files afresh at each mount), or that was
read just as it changed, is read again in the background, and read through as it's served (one file,
ahead of everything else) before an address of it is answered. At start, the packs are read again
after their maps are checked only if a map changed or a pinned pack was read before its map was here. Nothing is written to a pack for it. An address that is a file's sha256, known for a
file nothing has written to since, is answered for good (`immutable`). One that isn't the file's now (a
page still on an older map, or a file written since) is refused (409): the page asks for the list again
(`library.refresh`, at most a few times a minute for a pack) rather than keep those bytes under it.

The studio (`apps/web/src/audio/pack-fetch.ts` and `pack-files.ts`, the same code in the bounce's
worker) keeps each install of a pack in a cache of its own, `holo-pack:<id>@<gen>`, each file by its
sha256 alone, so a file renamed is still the one kept. The install (`gen`) is a pinned pack's set of
files' sha256 (the same through a map brought up to date), a pack of your own's uid, else its map's
hash. A file is kept only once its bytes are checked against its sha256, and bytes asked for by a sha256
they aren't are never played as it, kept or not: the server saying they're that sha256's refuses them
(the list is asked for again); saying they're other bytes (a pinned pack installed from a folder of
other files), or not knowing yet, plays them and keeps nothing. Bytes the server vouches for are put as
they come (and taken out again should they not check); any other, only once checked. Fetches use `no-store`, so the browser's
own cache keeps no second copy. Nothing is copied that needn't be: the first to ask for a file takes its
bytes (only someone asking meanwhile gets a copy), what's kept is put as the response it came in, and
only so many bytes are being kept at once. Another install of a pack has what's still the same moved
over from the old install's cache as it's asked for; that cache is deleted, by its name, two months
after it stopped being the one listed, as are a pack's caches two months after the library stopped
listing it (a list without it may be a moment's), or sooner, the longest gone first, while the device's
storage for the studio is more than 80% full. A pack removed here has its caches deleted at once, and a bounce's
worker never makes a cache again. Deleting is always by the cache's name, never by looking through
what's in it (Chromium can't list a cache of some 16,000 entries or more). The server tells every open
studio when its packs may have changed (`packs`, after each scan), and the studio asks for the list
again then, and whenever its live connection opens again (a phone back from the background). What a
page holds is let go of instrument by instrument: an instrument whose stamp changed (its map, or its
files) has its map, its decoded files and the audio thread's instrument let go, and loads again; the
others of its pack are left alone (one added by a song file, or a uid written, changes none of them). A
pack that comes (installed from another device) has what failed of it while it wasn't here loaded
again, and the line saying it isn't installed goes. A pack the list doesn't name has only what the page
holds let go. What a device kept before (`holo-samples-v1`, by plain addresses) is taken over once,
file by file as it's asked for, never looked through, and only if its bytes are the file's sha256's (a
file whose sha256 isn't known yet is played from it if the server says it's the file there now: asked
with `Cache-Control: max-age=0`, as a browser's own `no-cache` would have the whole file sent). It
goes once nothing has come from it for a month, or first, before any install's cache, while the device's
storage for the studio is more than 80% full. A device opening the studio the first time after this
fetches nothing it had.

**A render loads the samples its song can sound** (`packages/engine/src/played.ts`): a bounce, in the
page or on the host, `holo render-audio`, a measurement, a creation's build. A big sampled
instrument is thousands of zones, gigabytes once decoded, and a song plays a few dozen keys of it.
What's rendered is the same to the byte as with every zone loaded, because of how the sampler
chooses: its zones are in sets (those a note strikes, each part of its release samples, the
pedal's two), and a note takes from a set the zones that score lowest for it, semitones outside a
zone's keys first, then velocity outside its range. Only zones at exactly the lowest score are
ever looked at. So for each key the song's notes send an instrument, every zone less than a
semitone further from it than the nearest is loaded (each velocity layer and round robin of the
keys that play it, both neighbours of a key between two); the same of each part of the release
samples, and for the pedal's own voice; the pedal's sounds whole; and a set with zones on the
instrument's microphones keeps one. Tests play thousands of made-up instruments and phrases, and
render made-up songs, both ways and compare them to the byte. Where a song's keys can't be told
from its notes, the whole instrument is loaded, as it always was: a track with a MIDI effect (an
arpeggiator, a harmonizer and the Session Drummer play keys of their own), a Drum Replacer's kit,
an instrument that plays through Prism or has a partial set among its zones. `samples: 'all'`
(`holo render-audio --all-samples`) loads every zone regardless. A file missing for a zone the
song can't sound no longer stops its render.

A pack instrument may play through Prism, the morphing synth, instead of the sampler: its `synth` names
one of Prism's sounds and `params` is its whole patch (the keys in `packages/session/src/prism.ts`). Its
zones are then the patch's data, each for the source it names (`source`, 1…4): a sample for a Sample or
Grains source, or, with `partials: true`, a partial set (a Partials source's sound over time, in the
file format `writePartials` in `packages/engine/src/prism-sources.ts` documents). So a pack of your own
can carry whole patches with their own recordings and analyses, and the track's params go over them.

**A kit's pads** (`pads` in an instrument, each a key and the piece it plays) may have settings of
their own (`packages/session/src/kit-pads.ts`): a level, tune and pan, a saturator, a velocity curve,
a pitch envelope, a filter, one-shot or gated. A song turns them as the instrument's params
(`pad:KEY:ID`). In the sampler, a hit on such a pad reads its sample at the pad's pitch (the pitch
envelope sweeping it), saturates it at the level the pack set it to, filters it, and only then gives
it its level: the velocity curve, the pad's level and pan, the kit's envelope and each microphone's
level. Level, tune, pan, the curve and gating are taken as a hit starts; only a saturator, a pitch
envelope or a filter is work at every frame, and only for the hits of the pads that have one. A pad
without settings plays through exactly the code it always did.

The packs HO[LO] plays live in their own repository, [HO[LO] Packs](https://github.com/shooter-git/holo-packs):
a folder a pack, with its map, every file's checksum and, for the packs made from recordings, the recipe
that wrote them.

**The lock.** `packs.lock.json` pins one commit of that repository and every pack's hash: the sha256 of
the pack's line in an experience's `packs.json`, its map and checksums together.
- The server fetches a pack's map from GitHub at that commit the first time it's needed
  (`packages/music/src/pack-lock.ts`, `PackMaps`).
- It keeps the map only if its hash is the lock's, in the data folder (`pack-maps/<hash>.json`), so a
  map is fetched once whoever needs it, the studio or `holo`.
- `pnpm packs lock` moves the lock to the packs repository's latest commit, and `--check` verifies
  every locked map, as CI does.

**Install and Remove.** Packs are installed from the Library (**More packs → Install**, which shows
each pack's size first) or `pnpm packs install`, from their pinned source:
- a git commit;
- notes cut from published downloads;
- an archive: 7z, ZIP (ZIP64 too) or tar, bare or compressed with gzip, bzip2 or xz. HO[LO] reads them
  itself (`packages/music/src/archives.ts`, with its own bzip2, xz, tar and ZIP readers): a big one is
  downloaded straight to disk and streamed through, never held in memory, and goes once what's wanted is
  out of it. A FLAC in one is decoded to a WAV; a WAV is taken as it is;
- files *made* from a library's recordings: the `mix` source, a drum hit's microphones mixed at fixed
  gains, a note trimmed and faded, recordings of one note layered into a section. Each input can start
  at its own frame (a fraction too) and play at its own rate, resampled to the file's by a windowed sinc
  whose sines are summed out by hand. Its downloads may be files in an archive. It's all plain
  arithmetic, so the same downloads make the same bytes anywhere.

**A new lock.** When HO[LO] starts pinning another map of a pack installed here (`refreshMaps`, in
`apps/server/src/pack-install.ts`):
- its samples the same (the same pinned source, every file there): the new map is written, no download;
- its files only renamed (the source the same but for its files' names, each new name's sha256 an
  installed file's): each file is moved to its new name, no download (`apps/server/src/pack-renames.ts`),
  one pack at a time and one HO[LO] at a time on a pack (a lock in its folder). Every new name is
  matched by sha256 before anything is written; the moves are written down; each new file is a second
  name of its old one (a copy where it can't be: a Windows stream, room for it checked first), under a
  name of that run's own until its sha256 is checked; then the new map, read by the studio; then the
  old names go; what stopped runs left is swept. Stopped anywhere, the next start goes on. The moves
  are kept: an old name asked for later (a tab open across the update, or between two) is answered
  with its newest file, and a new name once its bytes are checked (else its old file while that's
  there; a file its owner edited is played as it is, as any pack's file is, and the log says so once).
  This is how the packs whose files had a ":" in their names (on Windows, streams no copy keeps) got
  names any computer keeps;
- anything else is left as it was, playing the map it was installed with, for a reinstall. Where a
  rename isn't safe, the log says why; a reason found reading every file cleanly is kept, and not looked
  into again until the map, the lock or one of the renamed files changes (`pnpm packs refresh` always
  looks again). No map is ever written whose files aren't all here.

**Remove** (`DELETE /api/packs/:id`, or `pnpm packs remove`) frees a pack's folder. The Library first
names the songs that play it (`GET /api/packs/:id/songs`), and clears the pack's files from this
device's cache; another device keeps them until a pack of that id is installed again (above).

**Palettes.** A pack may also carry ready-made sounds (`sounds`, typed in
`packages/session/src/palettes.ts`): each an instrument (a pack's, or a synth with its knobs set), the
effects it plays through (a MIDI effect such as the Arpeggiator goes before the instrument), a room
and a fader level. `requires` names the packs its sounds play. A palette has no files of its own:
source `none`, no instruments, a `files.sha256` of one comment line (GitHub's raw host can refuse an
empty file), so installing it is writing its map, and
`pnpm packs install` brings the packs it requires.
- The Library lists every pinned palette's sounds by family (from the maps, or as installed when
  offline). A click installs the packs that sound plays, one at a time while it shows how far each has
  got (`apps/web/src/audio/installs.ts`, the same queue More packs uses), then adds the track
  (`soundTrack`): its room is a bus of that name with one reverb on it, made once and shared by every
  sound that names it.
- `checkSound` asks this engine whether it has the sound's synth and effects; a sound that needs one it
  hasn't got, or a pack that isn't pinned yet, shows as coming rather than playing half-made. holo-packs'
  `tools/check.mjs` runs the same check, so a palette can name pieces still being made (`coming`).
- An experience pins the packs its songs play and the packs those require (`withRequired`, in
  `pin.ts`, `sync.ts` and the CLI's `shipped.ts`); a track made from a palette plays its packs directly,
  so the palette itself is never needed to build the music.

**The recipes**, in HO[LO] Packs, run this repository's own code. They measure every layer's loudness
and set it where one velocity curve meets it, so an instrument gets louder smoothly the harder it's
played.

What a pack can ask of the sampler besides its zones, each only where it does (so other packs play as
they always have): choke groups (the closed hi-hat silences the open one), how often one key may sound
at once, release samples in parts with a decay of their own (a piano's dampers and hammers, quieter the
longer a note was held), the sustain pedal's own sound, keys without dampers, a zone's own release time,
and tails faded as they load.

**Microphones.** A kit recorded on several microphones (a close one on each drum, overheads, rooms)
keeps each one's recording: its zones name their microphone (`mic`, and `pan` for a mono one) and the
instrument lists them (`mics`: id, name, starting level, pan). A hit sounds every microphone's zone for
its key, velocity and round robin together, the round robin chosen once and matched across them by
number, as one voice, so chokes, polyphony and a key's limit count hits. A sampler instrument's own
knobs (`params`: each microphone's level, the kit's tune and decay) update it where it is, like a
synth's: a level glides over a block, tune takes the next hit, decay shortens what's ringing. At their
starting levels the microphones sum to the kit as its recipe leveled it.

## Synths

Besides the samplers, the engine's own synths (`packages/engine/src/synth.ts`, `analog.ts`,
`ethereal.ts`): the presets a new track starts from, and two with knobs of their own (`SYNTH_MACROS`,
in an instrument window, or `holo synth`). **Fat Mono / Fat Poly**: three drifting oscillators into a
transistor-ladder low-pass solved with no delay in its feedback; the mono one plays the last key held
and glides when played legato. **Ethereal Pad / Keys**: a stereo supersaw with shimmering partials in a
hall of its own with an octave-up shimmer; it counts as sounding until its tail is quiet. A knob turned
while it plays updates the instrument where it is (it isn't made again), so no note is cut.

The other families, each a file with a `PRESETS` table, an `X_PRESETS` list that `makeInstrument`
(`core.ts`) dispatches on, six knobs in `SYNTH_MACROS` and a family in `SYNTH_FAMILIES`:

- `organ.ts`: a tonewheel organ (nine tempered wheels a key, sharing phase across keys; staggered
  contacts for the click; single-trigger percussion; the scanner vibrato and chorus; a preamp; a horn
  and drum rotor with their own inertia, slow and fast on the mod wheel).
- `keys.ts`: struck tine, struck reed and pinned string, each through its pickup's nonlinearity.
- `fm.ts`: four operators in eight wirings, the top one fed back.
- `morph.ts`: two spectra built by inverse FFT into a band-limited table per octave, crossfaded; also
  exports `buildTables`, `tableLevel` and `readTable` for the families below.
- `drone.ts`: ten noise-excited resonators on a note's partials, wandering and breaking into grains.
- `machine.ts`: synthesized drum-machine kits on the General MIDI drum keys (`DRUM_PRESETS` in the
  session package is every synth that's a kit, for the pads and the kit warnings).
- `wind.ts`, `plucked.ts`, `reeds.ts`, `choir.ts`, `struck.ts`: modeled flutes and pipes (tuned
  breath, delayed vibrato, drones), strings on a buzzing bridge (a resonant body, sympathetic strings,
  a self-playing drone), free reeds and rubbed glass, formant voices, and modal drums and metal with
  pitch glides and an ensemble of players.

Several carry their own hall (Ethereal's `Hall`, exported) and count as sounding until it's quiet.
`ahead.ts` guesses the heavier ones (`HEAVY_SYNTHS`) at about twice a plain synth's cost per voice.

## HO[LO] Engine and the studio

HO[LO] Engine carries its own copy of the engine. Its hello says which (the fingerprint of
`packages/engine/src` and `packages/session/src`); when it differs from the studio's own, the studio
says so and links the matching build: CI builds Windows, macOS and Linux Engines whenever the engine
changes on `main`, as a pre-release named `engine-<fingerprint>` (`GET /api/engine?engine=…` finds it,
or a build of the host's own checkout first).

## Deployment

CI publishes the studio and its server as one image on every change to `main` and each release:
`ghcr.io/shooter-git/holo-desk:main`, `:stable` and the version, `:sha-<commit>`, for amd64 and arm64,
each with a signed record of what built it. A host follows a channel (`pnpm run update`), and
`pnpm run autoupdate on` keeps it current: a timer pulls every 15 minutes, starts a new image only when
there is one, and waits while a studio is playing or recording, the host is making a bounce, or the
agent is working on a request (`busy` in `/api/health`; a reply that only waits for the user's OK holds
nothing up). Each look also moves a following
checkout (on no branch, with no changes or commits of its own) forward to the code of the image it runs,
and starts the runner again (`pnpm run runner-service on`) when it moved, so the runner always speaks
the server's version. A branch is someone's work and is never moved by an update. An open studio asks for a reload when
its host has been updated. `pnpm run up` builds from a checkout instead, and the timer waits.

A new version is started with care (`startNew` in tools/update.mjs):

- **The songs' database is copied first.** The updater asks the running server (`POST /api/backup`,
  with the runner key in the data folder, as `holo pair` proves it's this computer's owner asking). The
  server makes the copy from its open database with SQLite's online backup (`Store.backup`,
  apps/server/src/backup.ts), so it's whole whatever is being saved meanwhile: `backups/holo-<version>-<UTC
  time>.db` in the data folder, written under another name until it's whole, readable by its owner
  only. It answers 507, having written nothing, when the disk hasn't room for the database, its
  write-ahead log and 64 MB to spare; the update says so and goes on without a copy. Only files named
  that way are ever let go (the newest three are kept, and what a copy cut short left): anything else
  someone keeps in the folder stays. A server from before copies answers 404: the update says the next
  one is copied first.
- **A server that answers is never stopped for a copy.** If the runner key can't be read, or the copy
  doesn't come, the update says so and goes on without one. Only a server that isn't answering
  `/api/health` at all is stopped (the new version is about to take its place), and the copy made from
  the host with the same backup: `backups/holo-before-update-<UTC time>.db`, when the host's Node has
  it (22.16 or later). `pnpm run update` with HO[LO] stopped copies that way too, and `pnpm run up`
  asks for a copy before it builds.
- **The version before is kept at hand.** The image the container runs is tagged `holo-desk:previous`
  before the new one starts.
- **A version that can't be started, or doesn't answer, is undone.** The updater waits three minutes
  (`HOLO_UPDATE_WAIT_S`, in seconds, in the environment or `.env`) for `/api/health` from a container
  running the new image. Without it, or when Docker couldn't start the container at all, `.env` is set
  to `HOLO_IMAGE=holo-desk:previous`, with `HOLO_ROLLED_BACK_FROM` (that image's id) and
  `HOLO_ROLLED_BACK_IMAGE` (the image it was following), and the version before is started again; the
  look ends as failed, the checkout and the runner stay where they were. From then on each look
  fetches the image it was following and goes forward only to another one than that id; `pnpm run
  update`, by hand, tries the channel's image again whatever it is, once it could be fetched.
- **Never on a guess.** Silence counts as "didn't start" only when the version before could be heard
  on `/api/health` just before the update. Where it couldn't (HO[LO]'s port isn't reachable from where
  the updater runs, HO[LO] was stopped), the new version is started as it always was, and the update
  says it wasn't checked.
- A look asks whether HO[LO] is busy before it fetches, and again after the copy, just before it starts
  the new version.
- Going back relies on a database a newer version has opened still being one the version before reads:
  changes to its tables are additions (a new table, a new column that may be empty), never a change to
  what's there.
- A copy is never put back by itself: that's done by hand (the README says how).

## An installed copy

The one-line installers (`deploy/installer/install.ps1` for Windows, `install.sh` for Linux) put HO[LO]
on a computer for one person, with no administrator, from a release's files. That person's own folder:
`%LOCALAPPDATA%\HOLO`, or `${XDG_DATA_HOME:-~/.local/share}/holo`. `@holo/host` (packages/host) does the
rest; a checkout and the Docker image never use it.

```
bin/holo, bin/holo-host    the holo command and what starts HO[LO] at sign-in (.cmd on Windows): each reads
                           `current` when it runs, so an update never rewrites them
node/<version>/            Node from nodejs.org, side by side
versions/<version>/        a release's bundle (tools/bundle.mjs): the TypeScript sources as they are, no links
current, trial             "<version> <node version>": what runs, and the version a new one replaced while
                           it's on trial
holo.env                   HOLO_INSTALL=installer, its data folder, its port, its agent folder
                           (HOLO_AGENT_DIR, written only into a new holo.env; what's there already stays)
state.json, host.json      the updater's state; the running supervisor's pid and control channel
agent/                     the agent's workspaces, one per conversation (removed on uninstalling)
engine/, logs/, data/, creations/
```

- **No links.** A standard Windows user can't make them, so the workspace packages are found by
  `packages/host/src/loader.cjs` (a module resolve hook, `--require`d by the wrappers). Every child Node
  HO[LO] starts gets the same flag (`loaderFlags()`).
- **What Node compiles is kept.** Stripping the types and compiling is most of a start, so the loader has
  Node keep it in the version's folder (`.compiled/<version>`, this user's alone; packages/host/src/compiled.cjs),
  which goes when the version does. An edited file is compiled again. Where it can't be kept, everything
  starts as it would without. Set Node's own `NODE_DISABLE_COMPILE_CACHE=1` to do without it.
- **The supervisor** (`holo host run`, packages/host/src/supervisor.ts):
  - runs the server and the runner, starting either again if it ends;
  - keeps their logs (`holo host logs`);
  - answers `holo host status|stop|restart|update` over a control channel: a named pipe on Windows, a
    socket elsewhere, with a token.
- **The wrapper** `bin/holo-host`:
  - starts the supervisor again when it exits 75 (an update switched `current`);
  - puts the version on trial back if the new one crashes;
  - otherwise starts it again after a crash, up to five times in a row.
- **Updates** (packages/host/src/update.ts) follow the Docker updater's rules.
  - Every 15 minutes it reads `holo-release.json` at `releases/latest/download/` and downloads the bundle
    (and a new Node), each checked against its sha256. It unpacks them beside the running version and
    imports the new entry points with the new Node first.
  - It waits while HO[LO] is busy, copies the songs' database, then starts the new server and runner.
    It waits for their `/api/health` to name the new version and this copy (`HOLO_HOST_ID`), and only
    then switches (`trial`, `current`, exit 75).
  - The new supervisor confirms the version, or the wrapper puts the old one back. A version that didn't
    start is skipped from then on.
- **Registered with the system** (packages/host/src/install):
  - **Windows:** a sign-in task with an interactive token, Start menu entries, an entry in Installed apps,
    and `bin` on the user's PATH.
  - **Linux:** a systemd user unit (`holo-desk.service`), `.desktop` entries, `~/.local/bin/holo`, and (when `~/.local/bin` isn't on the PATH yet) two marked lines in `~/.bashrc` and `~/.zshrc` that put it there.
  - **Uninstall:** takes these down and removes only HO[LO]'s own names from the folder, the songs too
    only when asked.
- **Releases:** `release.yml` attaches the bundle, `holo-release.json`, the installers and `SHA256SUMS`.
  It installs them with the one-liners on Windows and Linux (`tools/host-smoke.mjs`), sets up an
  experience and builds its song, updates, rolls back and uninstalls, and only then makes the release
  the latest that installed copies see.
- **The engine for experiences:** an installed copy has no git and no rolldown, so `holo init` and
  `holo update-engine` can't pin the engine there as a checkout does (`packages/music/src/pin.ts`). The
  bundle carries it pinned at its commit by that same code (`packages/music/shipped`, made by
  `packages/cli/src/shipped.ts`): the renderer, its LICENSE, NOTICE.md and README.md, and `engine.json`
  (the engine, the packs' catalog, the renderer's sha256, the commit and the Node.js that pinned it).
  They copy it and pin the packs a project's songs play from the catalog. Before a release's files are
  attached, `tools/shipped-check.mjs` sets a project up from the bundle and from a checkout of the same
  commit and checks they're the same, byte for byte. The studio's image gets the same from
  `tools/engine-ship.mjs` (CI, and `pnpm run up`), since it has no git either.
- **Other devices:** the runner reads and drives Tailscale for **Settings › Other devices**
  (`@holo/host/tailnet-runner`, through `@holo/host/tailscale`); the server only relays it
  (apps/server/src/host-devices.ts). Its **Sign in** (Windows, macOS) asks the runner to start
  `tailscale login --timeout=10m` as its user, whose link Tailscale's status then has (any https link: a
  tailnet may have a login server of its own); a runner that can't (one started before an update) isn't
  asked, and the page says the way by hand (the Tailscale icon's Log in). Only for a computer never
  signed in, or signed out: one whose key expired, or that was removed from the tailnet (NeedsLogin with
  `HaveNodeKey`), is signed in again in Tailscale's app, since `tailscale login` adds an empty profile
  whose settings replace the computer's once it's followed. The runner ends a sign-in under way as it
  stops. Turning it on or off, or signing in, is taken only from a browser on that computer:
  - a loopback address, `Host` and `Origin`, with the `Origin` the `Host`;
  - no proxy's or Tailscale Serve's headers.
