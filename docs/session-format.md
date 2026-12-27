# The HO[LO] session format (version 1)

A song is a JSON object. Creations read and write it in any language. The TypeScript definitions in
`packages/session/src/types.ts` are the reference; `validate.ts` reads untrusted sessions and fills
in what's missing.

```jsonc
{
  "format": "holo-session",
  "version": 1,
  "id": "prj_…", "title": "Night Window", "revision": 12,
  "created": "…", "modified": "…",
  "tempo": [{ "tick": 0, "bpm": 84 }],                     // quarter notes per minute
  "meter": [{ "tick": 0, "num": 4, "den": 4, "groups": [3, 3, 2] }],   // groups in eighths
  "key": "D minor",
  "markers": [{ "id": "…", "tick": 15360, "name": "Theme" }],
  "chords": [{ "tick": 0, "symbol": "Dm" }],
  "tracks": [ /* … */ ],
  "buses": [{ "id": "bus_…", "name": "Hall", "color": "#7c8a99", "channel": { /* … */ } }],
  "busOrder": ["bus_…", "bus_…"],                // where the mixer shows the buses, once one is moved; absent: as listed
  "master": { /* a channel */ },
  "cycle": { "on": false, "start": 0, "end": 15360 },
  "origin": { "creation": "your-experience", "piece": "theme", "exportedAt": "…", "extra": {} },
  "notes": "free text",
  "stacks": [{ "id": "stk_…", "name": "Strings", "color": "#e25d6c", "bus": "bus_…" }]   // track stacks; absent when none
}
```

**Time** is in ticks, 960 to a quarter note. Bars count from 1 on screen.

## Tracks

```jsonc
{
  "id": "trk_…", "name": "Double bass (jazz)", "color": "#b07bd9", "kind": "instrument",
  "icon": "bass",                                // the icon chosen for it in the track list (one of TRACK_ICONS
                                                 // in packages/session/src/looks.ts); absent: the one its
                                                 // instrument suggests. One a reader doesn't know shows as absent
  "instrument": { "type": "sampler", "pack": "meatbass", "name": "upright" },
                // a kit keeps its knobs where they're turned: { …, "params": { "mic:room": -6,
                // "tune": -1, "decay": 70 } } (each microphone's level in dB, -60 is off; tune in
                // semitones; decay in percent of each hit's ring; see samplerKnobs in packages/session),
                // and each pad's own as "pad:KEY:ID" ("pad:38:drive": 40, "pad:36:curve": 1: level,
                // tune, pan, saturator, velocity curve, pitch envelope, filter, one-shot or gated,
                // over what its pack set; see packages/session/src/kit-pads.ts)
                // or { "type": "synth", "preset": "Warm Pad", "params": {…} } (the synths with knobs,
                // "Fat Mono", "Tonewheel Jazz", "FM Keys" and most others, take them there:
                // { "cutoff": 450, … }, see SYNTH_MACROS in packages/session; the six-operator FM
                // sounds, "Bright Tines" and the others in FM6_SOUNDS, may also carry a whole patch
                // there: { "patch:blank": 1, "op1:ratio": 2, "mod:2>1": 1.5, … }, see fm6.ts in
                // packages/session; Prism's sounds, "Pulse Bells" and the others in PRISM_SOUNDS, take
                // their six knobs as "m1"…"m6" and may carry a whole patch too: { "s1:kind": 1,
                // "mod1:src": 8, … }, see prism.ts in packages/session; a pack instrument may play
                // through Prism, its params then that patch), a Performance or Glass instrument
                // (below), or { "type": "none" }
  "articulations": [{ "id": "pizz", "name": "Pizzicato", "instrument": { … } }],
  "input": { "port": "*", "channel": 0 },        // live MIDI: a port name or "*", channel 1-16 or 0 for all
  "armed": false,
  "inactive": true,                              // switched off (Make Inactive); absent when on
  "frozen": { "file": "aud_…", "key": "…", "rate": 48000 }, // frozen to a render (below); absent when live
  "stack": "stk_…",                              // the track stack it's in (Track stacks, below); absent when in none
  "midiFx": [ /* plugins */ ],
  "regions": [{
    "id": "rgn_…", "name": "", "start": 3840, "length": 7680, "muted": false,
    "notes": [{ "t": 0, "d": 480, "p": 45, "v": 92, "art": "pizz", "x": { "bend": [[0, -1], [0.1, 0]] } }],
    "cc": { "64": [[0, 127], [1920, 0]], "pb": [[0, 0]], "1": [[0, 40]] }
  }],
  "channel": { /* a channel */ },
  "origin": { "voice": "bass", "edited": false, "locked": false, "extra": {} }
}
```

- A note's `t` is ticks from its region's start, `d` its length, `p` its MIDI pitch (fractional
  allowed), `v` its velocity 1–127, `art` an articulation id, and `x` anything a creation attached.
  `x` is kept as it is.
- **Articulations.** A note with `art` plays on that articulation's instrument instead of the
  track's own (a Performance track's too: its notes on each articulation are planned as a part of
  their own, and legato is never handed over across a change of articulation). A track is *offered*
  its instrument's siblings in its pack, named `<name>_pizz`, `_spic`, `_trem`, `_stac`, `_marc` and
  `_fp` (Pizzicato, Spiccato, Tremolo, Staccato, Marcato, Fortepiano; the instrument itself is Arco),
  by the table in `packages/session/src/articulations.ts`. The list `articulations` holds only those
  its notes are on, because every instrument in it is loaded by the studio and fetched by an
  experience's build: the
  studio, the agent and `holo` add one the first time a note is put on it (its id the kind, "pizz",
  where that's free) and drop it when no note is on it any more. Songs made before keep their lists
  as they are. A tremolo written on a note on a tremolo articulation plays as that one held note.
- `x.legato` (a Performance instrument's hand-over): `true` slurs the note in from the one before it
  in the same voice, `false` starts it with a fresh bow even when the two touch (off the Performance
  player it's kept, and not heard). Unset, a note slurs
  in when it starts within the instrument's legato gap (0.06 s) of the one before ending, as it always
  has. The Piano Roll's Legato tools and the score's slurs set it; nothing else does.
- Controller lanes are keyed by CC number, `pb` (pitch bend, −8192…8191) or `at` (channel pressure),
  as `[tick from the region's start, value]`.
- `origin.edited` becomes true the moment anyone changes the track's music in HO[LO].
- `inactive` (only `true` is kept) switches a track off: it stays in the song and can still be
  edited, but nothing plays, loads or records for it. Its instrument, MIDI effects, plugins and sends
  aren't built and its samples and recordings aren't loaded, which frees what a mute doesn't (a muted
  track still runs them). A solo on an inactive track is left out too, and a bounce leaves the track
  out. An older HO[LO], or a creation built with an older engine, drops the flag and plays the track.
- `frozen` freezes a track (`freeze.ts`): its instrument, MIDI effects and insert plugins, with their
  `fx:` automation, rendered once to one of the song's files (`file`, listed in `files`, at the song's
  rate `rate`), which it plays instead while `key` is still the track's (`freezeKey`). Its fader, pan,
  mute, solo, sends, stage seat and their automation stay live. The key names what the render plays:
  the track's instrument, articulations, MIDI effects, regions, plugins and their automation (as the
  song would be read from its file, in a fixed order; names, colours, ids and the score's spelling left
  out), the song's tempo, meter, keys, form, performance settings and rate (and its end, for a track
  with Session Drummer), a version, and the same of every track a plugin of it listens to. A track
  edited since (its key no longer the one rendered), or whose file isn't listed, plays live; the
  engine's version and the packs' aren't in the key, so a frozen track keeps the sound it was frozen
  with. Only `setFrozen` sets it (a `updateTrack` patch can't). An older HO[LO] drops the field and
  plays the track live; so does a loop (a loop's tails ring around into its start). Where a song ends
  (a bounce's length) is its music's, not a render's tail.

### Track stacks

A stack is tracks kept together under one header: the song's `stacks` lists them (`id`, `name`, an
optional `color`, `bus` and `volume`), and a track's `stack` says which it's in. The studio, the agent and
`holo` give a new stack the colour most of its tracks share and its tracks shades of it
(`colorStackOps` in looks.ts): plain `updateStack` and `updateTrack` colours, nothing a reader must know. As it is, a stack is a
folder: its header folds its tracks away and mutes, solos or switches them off together. With
`bus`, it's a summing stack: its header controls that bus, which the tracks are mixed through.

- **A stack's level** (`volume`, dB, −144…12; absent is 0) is a VCA fader for its tracks: it's
  added to each one's fader, and to what its volume automation plays, without moving either. It
  comes after the fader, so a track's post-fader sends follow it (a group's reverb comes down with
  the group) and its pre-fader sends don't. It works the same on a folder and on a summing stack
  (where the bus's fader is a second, separate one). `updateStack` sets it (`"volume": 0` takes it
  away). A frozen track's render leaves it out, as its fader: it plays live over the render.

- **A stack routes nothing.** Where a track's sound goes is its own `channel.output`. Naming a bus
  on a stack, putting a track in one or taking it out never changes an output: whoever makes a
  summing stack routes its tracks to the bus in the same step, as an `updateChannel` of each. So a
  song plays the same samples with its stacks as without them (a test renders both), but for a
  stack's level.
- **A stack's tracks are one block** of the track list. `moveTrack` keeps a track in the stack it's
  in (or out of every stack) unless it says otherwise, and a track moved across a stack goes on past
  it; `moveStack` moves the block whole. There are no stacks inside stacks.
- **Reading a song mends what doesn't hold** (`healStacks`): a stack's stragglers are gathered to
  its first track, in their order; a stack with no tracks, a track's `stack` that names none, and a
  stack's `bus` the song doesn't have are dropped. A track is never taken out of a stack the song
  has.
- Both fields are optional in version 1. An older HO[LO] opens the song as it would any other and
  plays it the same, since stacks change nothing that's heard, but for a stack's level, which it
  doesn't know (the stack's tracks play as their faders alone say); saving it there drops the stacks
  (its tracks are then loose, in the same order, routed as they were).

### The Sampler instrument

One of the song's own audio files (`files`) played from the keys:

```jsonc
{ "type": "sample", "file": "aud_…",
  "params": { "mode": 2, "tune": -2, "start": 10, "end": 80 },   // the ones left out keep their defaults
  "slices": [0.298, 0.598, 0.898] }                               // seconds into the file, in order
```

`mode` 0 (Classic) plays the stretch from `start` to `end` (% of the file) across the keyboard, at
its own pitch on `root` (a MIDI key, 60 unless set), while a key is held, round its `loop` if it has
one; 1 (One-shot) plays it to its end whatever the key does; 2 (Slices) cuts it at `slices` and puts
each piece on a key of its own from `firstKey` (36) up, each at its own pitch. Every setting and its
range is in `packages/session/src/sample.ts` (`SAMPLE_PARAMS`). A render builds its sound from the
file as the studio does (`buildSampleSampler` in `@holo/engine`). A HO[LO] from before it reads the
track as having no instrument.

### Performance and Glass instruments

Two instruments play a whole part at once, planned where the song is compiled (a note's legato
depends on the next one), the way Hallowed Lanterns' own code plays it:

```jsonc
{ "type": "performance", "pack": "vsco2", "name": "horns",
  "play": { "seed": 13, "gainDb": -1, "lag": 0.03, "shape": { "attack": 0.5, "swell": 0.2, "taper": 1.5 },
            "dyn": [[92160, 0.4], [96000, 0.68]] } }        // dynamics through the song: [tick, 0–1], eased
{ "type": "glass", "options": { "seed": 1, "attack": 1.6, "release": 3.5, "bright": 0.85 } }
{ "type": "glass", "line": true, "options": { "seed": 22, "glide": 0.25 } }   // a singing line that slides
```

- **Performance**: a pack instrument played as Hallowed Lanterns' sampler plays it: dynamic layers,
  round robins, a start a little before the beat so a slow attack lands on it, legato hand-overs and
  re-bowing, looped sustains, its random choices (numpy's generator, named as Hallowed Lanterns names
  it) from `seed`. Its `play` takes that sampler's `play()` arguments. The pack must carry its `performance` data
  (a creation that measures its samples can write it into the pack's manifest); live playing goes to
  the pack's plain sampler, and controller lanes don't move its planned notes.
- A track goes on the Performance player and off it by its instrument's `type`: `performance` and
  `sampler` name the same pack instrument, and each keeps the other's settings while it isn't playing
  (`play` on a `sampler`, its knobs' `params` on a `performance`), so switching loses nothing. Its
  articulations' instruments go with it. `packages/session/src/performance-player.ts` has the rules:
  what can be on it, and that a new track of bowed strings starts there (a song's own tracks are never
  switched by being opened).
- `play.dyn` is the track's **Dynamics lane**: the studio, the agent (`automate`'s `dynamics`) and
  `holo automate` draw it as they do any lane, through the `setAutomation` operation with the param
  `dynamics` (0–1), which writes it there and nowhere else. It's always eased between its points. Each
  note plays the recording that fits its mean, at the curve's level as it goes; its velocity moves it
  up to 0.3 of the way either side. `play.dynMode` is the lane's mode where it isn't Read (`off`: the
  points are kept, and each note is as hard as its velocity). Repeats play it as they play the notes.
- **Glass**: Hallowed Lanterns' bowed-glass voices; `options` take `glass()`'s and `glass_line()`'s arguments.
- A note can keep how its creation performed it, `x.perf`: `{ t, d }` in seconds, `v` 0–1, `p` the
  creation's pitch, `i` its place in the creation's list, and `tick`, `len`, `vel`: where the note
  was. While the note stays there, it plays as performed; move it, lengthen it or change its
  velocity and it plays from the score.
- The song's `performance.kernelCuts` names the interpolator filters the creation made first, by
  cut-off, so its pitch-shifted samples are its own to the last bit.

### Audio tracks

An audio track (`"kind": "audio"`) plays recordings instead of notes. Its regions carry `audio`, and
the recordings themselves are listed in the song's `files` and kept beside the song on the host
(`data/audio/<song id>/`, as WAV: a FLAC or AIFF sent there is made a WAV under the same id), never
inside the session file:

```jsonc
// in the song
"files": [{ "id": "aud_…", "name": "Vocal #01.wav", "seconds": 12.5, "rate": 48000, "channels": 1 }],
// on the track
"audioInput": { "input": 0, "channels": 1, "monitor": false },   // records input 1 (0-based), mono
"regions": [{
  "id": "rgn_…", "name": "Vocal #01", "start": 3840, "length": 7680, "muted": false, "notes": [], "cc": {},
  "audio": { "file": "aud_…", "offset": 0.012, "gain": -1.5, "fadeIn": 0, "fadeOut": 0.25, "stretch": 1 }
}]
```

- `offset` is seconds into the recording where the region starts; `gain` is dB; fades are seconds.
- `stretch` plays the recording longer (2 = twice as long) or shorter (0.5) at the same pitch (0.25–4).
- Where regions overlap on one track, the later one in the list (drawn on top) is heard.
- Which input *device* a track records from is each computer's own setting (Audio & MIDI), not the song's.

#### An audio region's notes

An audio region can carry the notes found in its recording, and how each is edited (`audio.notes`,
`packages/session/src/audio-notes.ts`). They're kept in the song, so the region plays the same wherever
it's rendered, from the song and the recording alone:

```jsonc
"audio": { "file": "aud_…", "offset": 0, "gain": 0, "fadeIn": 0, "fadeOut": 0, "stretch": 1, "notes": {
  "mode": "mono", "v": 1,
  "n": [
    { "t": 1.2345, "d": 0.412, "p": 64.183, "u": 0.06, "to": 64, "dr": 0.5 },   // E4 18¢ sharp, tuned to E4
    { "t": 1.6465, "d": 0.18, "p": null, "g": -12 },                            // a breath, 12 dB quieter
    { "t": 1.8265, "d": 0.5, "p": 67.02, "ts": 1.85, "te": 2.4 }                // moved later and stretched
  ]
} }
```

- `mode`: `mono` (one line at a time: a voice, a solo), `poly` (the notes of chords) or `perc` (hits).
  `v` is the version of the detection that found them; they're never found again unasked.
- Each note's `t` and `d` are its start and length in **seconds of the recording** (before the region's
  stretch), so trimming a region never touches its notes. `p` is its pitch as found (MIDI with cents),
  or `null` for none (a breath, a lone consonant, a hit). `u` is how long its unvoiced start (s, t, k)
  lasts: it keeps its length when the note is stretched, and the note's beat comes after it.
- Edits, each absent while the note is untouched: `to` its pitch moved to; `dr` how much of its drift is
  kept (0–1) and `mo` of its vibrato (0–2); `tr` the glide into it against as sung (0–3); `fo` its
  formant moved (semitones, −12 to 12); `g` its level (dB, −60 to 24) and `m` muted; `ts` and `te` where
  it now starts and ends, and `at` its attack's length against as sung (0.25–4); `s` (pasted) the place
  in the recording it plays instead (from `s` for the note's length, where the note now plays, moved too
  if it's moved; its other edits apply to the sound pasted, whose pitch as found is `p` and unvoiced
  start `u`: a paste brings them with it); `off` (chords) a note left out by hand.
- The notes object may also carry `off` (edits kept but not played), `a4` (the pitch A4 is tuned to, when
  not 440) and `sens` (how readily chords' notes were found, 0–1).
- Only a line's notes move in time. A move warps the sound between the rests on either side of it (the
  identity everywhere else, so no other sample moves; a note's other edits move with it, and a voice
  played longer or shorter keeps its pitch); a move that would run time backwards, squeeze or
  stretch any part past four times, or go more than 4 s is let go. A line's notes don't overlap. Where
  one note ends and the next starts (legato), both play that place at the same time: a note moved there
  moves its neighbour's edge with it (the neighbour stretches or squeezes), as a rest between would.
- The edits HO[LO] makes (the studio's tools, the agent, `holo notes`: `NOTE_EDITS` in
  `packages/session/src/note-edits.ts`) never leave an edit that changes nothing (`to` equal to `p`,
  `dr`, `mo`, `tr` or `at` of 1, `fo` or `g` of 0, `ts` at `t`, `te` at the note's end), and a move that
  doesn't fit is made as far as it fits rather than let go.
- **Splits and heals.** A region split in two (or cut by inserted, deleted or moved bars, or by repeats
  written out) keeps in each piece the notes it plays and the two nearest past either edge; a note across
  the cut goes to both pieces as it is, so each sounds as the region did. Past a note moved in time it
  keeps on to the first that isn't, so the warp is the same where the piece plays; notes further out are
  let go. Two pieces of one recording heal back into one region (bars deleted again) only when the notes
  both keep are the same, with the same edits; the healed region has the notes of both. A piece only
  played through a repeat (not written out) keeps the region's notes whole.
- Every number is rounded as it's made (times to 0.1 ms, pitches to 0.1 cent, the rest to hundredths)
  and kept within its range, so a song read and saved again is the same to the bit. At most 20,000
  notes a region. A HO[LO] from before notes reads the region without them.

## The score

A song can be written out as a score. The notes stay what plays (and what the piano roll shows);
the score adds what notation needs on top, all of it optional, so a song without it is unchanged
and an older HO[LO] still plays it.

```jsonc
// on a note: how it's written
"n": { "sp": [6, -1, 70],            // spelled B♭: letter (0 C … 6 B), accidental, the pitch it spells
       "w": [960, 480],              // written a quarter, sounding an eighth (a staccato)
       "vo": 1, "st": 1,             // voice 1–4, staff 1… of the part
       "a": ["stacc", "acc"],        // articulations and ornaments
       "g": "a",                     // a grace note: "a" acciaccatura, "p" appoggiatura
       "dv": 72,                     // the velocity the dynamics last gave it
       "ly": ["Hal-", "Sing"],       // lyric syllables by verse ("-" joins, "_" holds)
       "tb": [3, 62],                // tablature string (1 the highest), for this pitch
       "tu": [5, 4],                 // a tuplet the timing alone doesn't say
       "hd": "x", "stem": "down", "fi": "3" }
// on a region: markings over its notes, ticks from the region's start
"marks": [{ "t": 0, "k": "dyn", "v": "mf" }, { "t": 0, "k": "slur", "e": 1920, "st": 1, "vo": 1 },
          { "t": 960, "k": "cresc", "e": 3840 }, { "t": 3840, "k": "oct", "e": 5760, "v": 8 }]
// on a track: the part
"score": { "abbr": "Pno.", "staves": 2, "split": 60, "clefs": [[0, 1, "G"], [0, 2, "F"]],
           "tr": [2, 1],                                  // written a major second above (B♭ clarinet)
           "drums": { "36": [-3, "normal"], "42": [5, "x"] },
           "tab": { "tuning": [64, 59, 55, 50, 45, 40], "capo": 2 }, "grid": 240, "hidden": false,
           "short": "spic" }                              // short marks play its Spiccato (or "stac")
// on the song
"keys": [{ "tick": 0, "fifths": -1, "mode": "minor" }, { "tick": 30720, "fifths": 2, "mode": "major" }],
"form": [{ "tick": 3840, "k": "start" }, { "tick": 11520, "k": "end", "times": 3 },
         { "tick": 11520, "k": "ending", "e": 15360, "passes": [1, 2] }, { "tick": 23040, "k": "ds", "al": "coda" }],
"score": { "composer": "…", "groups": [["trk_a", "trk_b", "brace"]], "breaks": [[15360, "system"]],
           "page": { "size": "a4", "staff": 7 }, "concert": true }
```

- **Hints follow the note.** A hint that depends on the note's sound carries the value it was made
  for: the spelling its pitch, the written length its sounding length, `dv` its velocity. When the
  note changes (dragged in the piano roll), the hint no longer matches and the score works it out
  afresh; the rest (articulations, lyrics, voice) stays with the note.
- **Ties and tuplets** come from the timing: one long note across a bar line is drawn as tied notes.
- **Marks**: `dyn`, `cresc`, `dim`, `slur`, `text` (above: "pizz."), `expr` (below: "dolce"), `oct`
  (8, 15, −8), `breath`, `caesura`, `gliss`. Pedal is the sustain lane (CC 64).
- **Technique words sound** where the track's pack offers them: a `text` mark "pizz." puts the notes
  after it on its staff onto the track's Pizzicato until "arco" ("trem.", "spicc.", "stacc.", "marc."
  and the word "fp" the same), a tremolo (`trem1`–`trem4`) on a track offered Tremolo puts that note on it (one held note),
  and short marks play the part's `short` articulation. Slurs set a Performance part's `x.legato`:
  `true` under one after its first note, `false` on the note after its end. They're written into the
  notes' `art` and `x` when the marks are edited (as dynamics into velocities), so every engine plays
  them; the score shows the word where a run of notes on an articulation starts.
- **Clefs**: `G`, `F`, `C1`–`C5`, `G8vb`, `G8va`, `G15ma`, `F8vb`, `F8va`, `perc`, `tab`.
- **Keys**: `fifths` −7…7, `mode` major, minor, dorian, phrygian, lydian, mixolydian or locrian. The
  first point is the song's `key`: setting one sets the other.
- **Form**: `start`/`end` repeat a passage (`times`, 2 when unset); `ending` is a first or second
  ending to `e`, taken on `passes`; `segno`, `coda`, `toCoda`, `fine`; `dc`/`ds` jump to the start or
  the segno, `al` `fine` or `coda`, and `repeats: true` plays the repeats again after the jump.
  The timeline holds the music once, as written. Playing it follows the form: a repeat goes back to
  the last `start` (or the last `end`, or the top, where a pickup plays again), an ending is skipped
  on the passes it doesn't list, the first `dc`/`ds` jumps once, and only after it do `toCoda` and
  `fine` count. `performed(project)` (in `@holo/session`) is the song as heard, which the engines play;
  `playMap`, `writtenAt` and `playedAt` go between the two timelines, and `unrollOps` writes the form
  out. Engines from before the form (a creation's pinned copy) play the music straight through.
- **Ornaments**: `tr`, `mord`, `pmord`, `turn`, `trem1`–`trem4` and `arp` in a note's `n.a` play as
  the notes they stand for (a trill on the note above in the key, about 13 a second, ending on the
  note; a chord rolled from the bottom), made at playback by `realize`: the song keeps the one note.
- **A pickup**: the first meter point's `pickup` is how many ticks of the first bar are written (an
  upbeat). The bar stays a full bar on the timeline; it is bar 0, and the next is bar 1.
- **Tempo marks**: a tempo point may carry `text` ("Allegro", "rit."), `mm` (show ♩ = 120), and a
  gradual change `ramp` (until this tick) `to` (bpm). Words alone change nothing heard: "rit." with no
  `ramp` is what the score shows.
- **Gradual changes and fermatas play as steps**: points with `gen` are the steps a ramp plays as (one
  every half beat, easing from its tempo to `to`, then held at `to` until the next written point) and
  the holds of fermatas (the tempo halved for the held note). They're made by `bakeTempo`
  (`packages/score`) whenever the song's tempo or its fermatas change: the studio, the agent, the `holo`
  command and the host's changes all make them in the same change (`packages/agent/src/edits/tempo.ts`),
  and the studio makes them as it opens a song saved without them (saved with its next change). The
  engines read only steps, so every engine plays them, a creation's pinned copy too; they are never
  drawn, edited or listed. A song with no ramps and no fermatas has none, and plays as it always did.
- **Order**: tempo and meter points are kept in order of their ticks, one per tick, tick 0 first; a
  meter point sits on a bar line.

## Channels and plugins

```jsonc
{
  "volume": -6, "pan": -0.25, "mute": false, "solo": false,
  "inserts": [{ "id": "fx_…", "type": "compressor", "bypass": false, "params": { "threshold": -20, "ratio": 3 } }],
  "sends": [{ "bus": "bus_…", "level": -12, "pre": false }],
  "output": "master"
}
```

A track's and a bus's channel are alike: a bus has a fader, pan, mute, plugins, sends and an output too,
so a group bus can send to a reverb. A send takes the channel's sound after its plugins: `"pre": false`
(as a new one is) after its fader, pan and mute too, so it follows them; `"pre": true` before them.
Nothing plays into a track, but a bus can't play (by its output, a send or a stage's seat) into a bus
that plays back into it: `updateChannel` and `addBus` refuse a loop (`routing.ts`), and the studio
doesn't offer one. A song read from a file with one keeps it, but a loop has no order to be mixed in:
what comes round to a bus already mixed that block isn't heard.

**Where the mixer shows the buses** is the song's `busOrder` (their ids), once one has been moved
(`bus-order.ts`). `buses` itself stays in the order they were made, which is where the engine starts from
as it works out the order to mix them in (each after whatever feeds it); so a bus moved in the mixer is
moved there only, and the song renders to the same samples. Reading a song keeps `busOrder` to the buses it
has, each once (any it leaves out follow, as listed), and drops it where it's the order they're listed in.
Optional in version 1: an older HO[LO] shows the buses as listed and plays the song the same. The studio's
"Group buses first, then returns" calls a bus a group when a stack's header controls it or something plays
into it (a track's or a bus's output), and a return otherwise (only sends reach it).

Plugin types and every parameter's range are in `packages/session/src/plugins.ts`; `holo plugins`
lists them. A plugin may also carry text `settings`:

- Convolution Reverb's impulse response file is `"settings": { "ir": "my-halls/concert" }`
  (a pack and a response in it) with its Space parameter set to "From a file".
- Shimmer's is the same, and each later generation may have its own: `ir1`, `ir2`… (else it plays `ir`).
- Wow & Flutter can follow a drift curve instead of making its own: `"settings": { "curve": "aud_…" }`
  names one of the song's files, mono, whose every sample is the delay in seconds at that frame of the
  song. A creation hands over its own wobble this way, to be played exactly.
- Tape Warmth can take away a fixed center from its saturated sound: `"settings": { "center": "0.0012,-0.0004" }`
  (left, right). A creation whose saturation centers itself on the whole loop's average hands that
  average over this way. (Songs saved before it was spelled `center` say `centre`, which is still read.)
- A side chain: `"settings": { "sidechain": "trk_…" }` (a track's or a bus's id) on a plugin that
  can take one (`sidechain: true` in the plugin table: the Compressor, the Character Compressor, the
  Bus Compressor, the Punch Compressor, the Multiband Compressor (each band hears that band of the
  other strip), the Noise Gate, the Expander Gate, the Dynamic EQ, the Precision EQ, the Resonance
  Tamer, the Auto Filter, the Vocoder). The plugin listens to that strip in place of its own sound: what it plays before its fader and its mute, a block (128 frames) behind. Empty,
  or a strip that isn't in the song or is inactive: its own sound, or silence for one that is named
  and doesn't play.
- A Drum Replacer's kit is `"settings": { "kit": "drums/Studio Kit" }` (a pack's instrument, loaded
  with the song's instruments), `"synth:Analog Machine"` (a drum machine), or absent for the Drum Synth.

### Installed plugins

A track's instrument, an insert and a MIDI effect can be a plugin installed on a computer, played by
HO[LO] Engine there ([Installed plugins](plugins.md)):

```jsonc
"instrument": {
  "type": "plugin",
  "plugin": { "format": "vst3", "uid": "ABCDEF0123456789ABCDEF0123456789", "name": "A Synth",
              "vendor": "Its maker", "version": "1.2", "kind": "instrument" },
  "state": { "file": "pst_…", "sha256": "…", "bytes": 5116 },  // its saved state (absent: its own default)
  "host": "hst_0123456789abcdef",     // the computer it plays on (its HO[LO] Engine's id)…
  "hostName": "Studio computer",      // …and its name, said where it isn't
  "channel": 1                        // the MIDI channel it plays on, 1 to 16 (absent: 1)
}
// another track playing the same instance on a channel of its own (a multi-timbral plugin):
"instrument": { "type": "plugin-of", "track": "trk_…", "channel": 2 }
// an insert or a MIDI effect:
{ "id": "fx_…", "type": "hosted", "bypass": false, "params": {},
  "hosted": { "plugin": { … }, "state": { … }, "host": "hst_…", "hostName": "…" } }
```

- `format` is the plugin's format: `vst3`, `clap`, `au` or `lv2`, or one a format module adds (lower
  case letters, digits and `-`); a reader takes any. `uid` is the plugin's id in its format: a VST3's
  class id (32 hex digits), a CLAP's id, an Audio Unit's `type:subtype:manufacturer`, an LV2's URI.
- A state is a file of the song's, `pst_<id>.hpst` beside its recordings: `HPST`, a version, a JSON
  header (the plugin, when it was saved, and `params`: the parameter values then, as [index, value]…)
  and the plugin's own bytes. Each save is a new file; a song names the one it plays.
- Where the host isn't the computer playing the song, a plugin track plays its frozen render (the newest,
  current or not) or nothing, and an insert is left out (`performed()` in `form.ts`).
- Lanes: `inst:<index>` moves the track's plugin instrument's parameter (0 to 1); `fx:<id>:<index>`
  an installed insert's.
- A freeze's key holds each installed plugin's format, id and state's sha256 (not its version, or the
  computer it plays on): a new sound makes the render out of date, a move to another computer doesn't.

### Stage

A channel can sit on a stage (`"stage"`): a near and a far seat, and how far back between them it is.

```jsonc
"stage": {
  "distance": 0.3,                                   // 0 all near … 1 all far; automation "distance"
  "near": { "depth": 0.3, "sends": [{ "bus": "bus_room", "level": -12 }] },
  "far":  { "depth": 0.7, "sends": [{ "bus": "bus_hall", "level": -3.7 }] }
}
```

After the fader, the sound is shared between the seats at equal power (cos and sin of distance·π/2).
Each seat's direct sound is set back by its depth: a low pass at 18 kHz − 8 kHz·depth (Q 0.6) and
−7 dB·depth. Its sends take the sound as it reaches the seat (before the depth), so further back is
wetter. Post-fader sends of a staged channel hear that sound too. `updateChannel` with
`"stage": null` takes it off the stage.

### Automation lanes

Lanes (`"automation"`) are `{ "param", "points": [[tick, value]…], "mode", "curve" }`.
`curve: "smooth"` eases between points (a cosine: `v0 + (v1 − v0)·(½ − ½·cos(π·u))`) instead of a
straight line. Volume, pan, sends and distance move every sample; plugin parameters once a block.

`mode` is `"off"` (kept, not played), `"read"` (played), or `"touch"`, `"latch"` or `"write"`. Those
three play as `"read"` does, in the studio and in every render (a bounce, a freeze, stems, an
experience's build); they say how the studio records over the lane while the song plays. Touch records from a
hand on the control until it's let go, then the lane comes back over 100 ms; Latch records on to Stop,
holding the last value; Write records every control of the track from Play to Stop, moved or not
(`packages/agent/src/edits/automation.ts` thins a pass and writes it over its stretch of the lane).
Optional in version 1: an older HO[LO] reads a mode it doesn't know as `"read"` and plays the song the
same. A mode this HO[LO] doesn't know is read as `"read"` too.

### MIDI controls

```jsonc
"midiMap": [
  { "port": "nanoKONTROL2", "channel": 1, "message": "cc", "number": 21,
    "target": "trk_…", "param": "volume", "pickup": true },
  { "port": "*", "channel": 0, "message": "cc", "number": 74, "fine": true,
    "target": "trk_…", "param": "fx:fx_…:cutoff", "min": 0.2, "max": 0.8 },
  { "port": "*", "channel": 10, "message": "note", "number": 36,
    "target": "trk_…", "param": "mute", "button": "toggle", "through": true },
  { "port": "*", "channel": 0, "message": "cc", "number": 16,
    "target": "stack:stk_…", "param": "level", "relative": "twos" }
]
```

This song's MIDI learn: a controller's knob, fader or button that moves one of its settings (the
studio's own mappings, which work in every song, are kept on each device, not in the song).

- `port` is a device's name or `"*"` for any, and `channel` is 1–16 or 0 for any. `message` is
  `"cc"` (its `number`; with `fine`, a 14-bit pair, this number and the one 32 above it, for 0–31),
  `"note"` (its key) or `"pb"` (the pitch bend, `number` 0).
- `target` and `param` name the setting as its automation lane does: a track's, a bus's or Stereo
  Out's (`"master"`) `"volume"`, `"pan"`, `"mute"`, `"send:<bus id>"` or
  `"fx:<plugin id>:<parameter id>"`. A track stack's level is `"stack:<id>"` and `"level"`.
- `min` and `max` (0–1) are the stretch of the setting's travel it covers (a fader's on the fader
  law, a plugin parameter's along its knob), and `invert` turns it round.
- `pickup` moves it only once the control has passed where the setting is.
- `relative` is an endless encoder's steps: `"twos"` (1 up, 127 down) or `"offset"` (65 up, 63 down).
- `button` is a button's way: `"toggle"` (each press) or `"momentary"` (on while held). A note is a
  toggle unless it says otherwise.
- A mapped message moves the setting and isn't played, unless `through` is set.

`setProject` takes the whole list (`null` or `[]` removes it). Reading a song leaves out an entry that
isn't a mapping. Optional in version 1: an older HO[LO] opens the song as before and drops the field
when it saves it.

## Console Warmth

```jsonc
"warmth": { "drive": -2, "tone": 1 }      // the song's; "off": true switches it off, settings kept
"warmth": "before"                        // a channel's: "after" its plugins, "before" them, or "off"
```

The whole mixer's analog color (`packages/engine/src/warmth.ts`), not a plugin anyone inserts: the
graph puts one on each strip that takes it, after its plugins or before them. A track takes it unless
its channel says `"off"`; a bus or Stereo Out (`master`) only with `"before"` or `"after"`. `drive` is in
steps, −5 to 5: below 0 tape (a tanh curve between a record curve that lifts the highs from 3 kHz,
6 dB less 2 dB a Tone step, and its exact inverse; up to +1 dB around 90 Hz), above 0 valves (the
curve leaning 0.2 off its middle, for even harmonics; the highs lifted 2 dB less 1.5 dB a Tone step).
The curve's slope is 1 at its middle, so the level stays; `tone` (−3 to 3) also tilts what the curve
adds, 1.5 dB a step from 2.5 kHz. At twice the rate: late by 31 frames, made up by the mixer (none in
Low Latency Mode). A frozen track's render leaves it out, and the track takes it as it plays.

## The song's finish and loop

```jsonc
"finish": { "lufs": -16, "ceiling": -2.2, "glue": true, "lowcut": 28, "tilt": 1.0 },
"loop": { "start": 0, "end": 215040, "tail": 4 }
```

`finish` masters every bounce and headless render (not the live mix): a low cut and a high-shelf tilt
at 9 kHz, glue compression (about 2 dB on the loud parts at 1.8:1), then the gain that lands the
integrated loudness on `lufs` (EBU R128) through a look-ahead limiter on the true peak (4×
interpolated) under `ceiling`. `loop` makes renders play the song from `start` to `end` (ticks) turn
after turn until everything that rings past the end has come around into the start (its longest
note, even one longer than the loop, and its halls after it), keep the last turn (finished as a
loop: its filters and dynamics see its end before its start), and add `tail` seconds of its start
after it. Notes still sounding at the end carry on into the start. In a loop render Shimmer's
octave low-passes each turn on its own, its ends padded as scipy's `sosfiltfilt` pads them, as
Hallowed Lanterns, where it came from, does.

## Operations

`addFile` lists a recording the host already has (`POST /api/projects/:id/files?name=Take.wav` with
the bytes stores one and answers its id). `setFrozen` freezes a track to a render
(`{ track, frozen: { file, key, rate }, file }`, the file listed if it isn't yet), refused when the
track has changed since the render was made; `frozen: null` unfreezes it. The render a track lets go
of (frozen again to another, unfrozen, or the track removed) leaves `files` in the same operation,
unless something else in the song still names it; the host deletes the file itself 30 days after the
song stops naming it (`apps/server/src/host-renders.ts`).

Edits travel as operations (`ops.ts`): `setProject`, `addTrack`, `removeTrack`, `moveTrack`,
`updateTrack`, `updateChannel`, `addPlugin`, `updatePlugin`, `removePlugin`, `movePlugin`, `addBus`,
`removeBus`, `updateBus`, `moveBus`, `orderBuses`, `addRegion`, `updateRegion`, `removeRegion`, `moveRegion`, `setNotes`,
`splitRegion`, `addNotes`, `setNotesIn` and `setMarksIn` (replace only what starts in `[from, to)` of a
region), `setCC`, `setAutomation` (with `curve`), `addFile`, `setFrozen`, `arrange`, and the track stacks' `addStack`,
`updateStack`, `removeStack` and `moveStack`. `setProject` takes `finish`, `loop`, `keys`, `form`, `score` and `warmth` (`null`
removes them). An operation's `patch` takes only that operation's fields (`updateBus` a bus's `name` and
`color`; its fader, pan, sends and output are its channel's, `updateChannel` with the bus's id as
`target`): one naming another is refused, not applied as nothing. `updateTrack`'s `stack` and `frozen`
are still taken and not heard. `POST /api/projects/:id/ops` with `{ "ops": [...], "author": "AI", "label": "…" }`
applies them through the open studio when there is one.

`{ "op": "addStack", "stack": { "id", "name", "color"?, "bus"? }, "tracks": [ids] }` gathers those tracks
(out of any stack they were in) at the first one's place as a new stack;
`{ "op": "updateStack", "stack", "patch": { "name"?, "color"?, "bus"? } }` renames it or gives it a bus
(`null` takes the color or the bus away); `{ "op": "removeStack", "stack" }` takes it apart, its tracks
left where they are; `{ "op": "moveStack", "stack", "index" }` moves the block, `index` being where its
first track goes among the other tracks. `{ "op": "moveTrack", "track", "index", "stack"? }` puts a
track in a stack (`"stack": id`, among its tracks) or takes it out (`null`); without `stack` it never
changes which stack a track is in. `updateTrack` doesn't either (a `stack` in its patch isn't heard),
and `addTrack` takes a track's own `stack` when the song has that stack. A stack goes with its last
track, and `removeBus` leaves a stack whose bus it was a folder. None of these changes a track's
output.

`{ "op": "moveBus", "bus", "index" }` moves a bus in the mixer, `index` being its place among the buses as
shown (0 first) once it's there; `{ "op": "moveBus", "bus", "before" }` or `"after"` (another bus's id)
puts it beside one, worked out on the song where it's applied. `{ "op": "orderBuses", "buses": [ids] }`
shows those first, in that order, and the rest after them as they were. Neither changes `buses` or anything
heard. A new bus is shown last; a removed one leaves the order.

`{ "op": "splitRegion", "track", "region", "at", "id" }` cuts a region in two at `at` (a tick of the song,
inside the region), as the studio's Split does: the left half keeps the region's id, the right half takes
`id` (the caller's, new to the song). Notes, controller points and marks go to the half they start in (a
note keeps its length; a line over the cut stops there); an audio region's right half plays on from where
the cut fell in its recording.

`{ "op": "arrange", "edit": "insert" | "delete" | "copy" | "move", "from", "to", "at"? }` changes bars across
the whole song (`arrange.ts`), every position a tick on a bar line:
- `insert`: empty bars `[from, to)`; what was at `from` moves to `to`. They are whole bars of the meter just
  before `from`.
- `delete`: takes out `[from, to)`; what came after moves back to `from`.
- `copy`: plays `[from, to)` again at `at`; what was at `at` moves later.
- `move`: takes `[from, to)` to `at` (not inside them).

Everything with a time moves with its bars: regions and their notes, controller lanes and marks, automation,
tempo (ramps too), meter, keys, markers, chords, the cycle and the loop, repeats and jumps (an `end`, `fine`,
`toCoda`, `dc` or `ds` belongs to the bar before its tick), the score's breaks, clefs, and a Performance
instrument's dynamics. A region inside one stretch moves whole and keeps its id; one an edit cuts goes in
pieces with new ids, except that a MIDI region stays one region where the song only opens up (an insert) or
closes up (a delete). Automation and dynamics hold their value through inserted bars and keep their shape
on both sides of a cut. Pieces of one recording that end up side by side, playing on where the other
stopped, are one region again, so deleting inserted bars gives the song back as it was. The operation is
worked out on the song where it's applied, so it never acts on an old copy; in the studio it's one undo
step. Positions off a bar line, and edits at the start of a song with a pickup, are refused.

## A song as a file (`.holo`)

**Songs › Export › Song file** (`GET /api/projects/:id/song`, `holo export-song`) writes a song, its own
audio files and what it plays of your own packs as one ZIP, to open on another computer with **New › Import a file**
(`POST /api/import/song` with the file as `application/zip`, `holo import-song`):

```text
song.json                 { "format": "holo-song", "version": 1, "app": "HO[LO] Desk 0.13.5",
                            "exported": "…", "details": { "artist": "…", "album": "…" },
                            "missing": ["aud_…"],          // files it names that weren't there to send
                            "packs": [{ "id": "mine-…", "name": "…", "instruments": ["…"],
                                        "impulses": ["…"], "missing": ["…"] }],
                            "song": { /* the song, as above */ } }
audio/aud_….wav           each file the song plays: those it lists in `files`, an audio region's, a
                          Sampler's (a track's or an articulation's), a Wow & Flutter's drift curve
                          (`settings.curve`, above); as the host keeps it (WAV, MP3, OGG, M4A, AAC),
                          stored (not compressed)
packs/<id>/holo-pack.json a pack of your own the song plays: its map, with only the instruments and
                          spaces the song plays of it
packs/<id>/files/…        exactly the files those name, at their paths in the pack as every computer
                          keeps them (every zone: release, round-robin and microphone ones too; a
                          Performance instrument's files; a space's response), stored
```

A pack of your own is one you imported (**Library › Import a sample pack**, `pnpm packs import`: SFZ,
EXS, folders of samples): one no other computer can install. What a song plays of it is every
instrument of it its tracks and their articulations play, the kits its Drum Replacers play, and the
responses its Convolution Reverbs and Shimmers play (`songInstruments` and `songImpulseFiles` in
`packages/music/src/packs.ts`). HO[LO]'s own packs (`packs.lock.json`) never go in: the studio offers to
install those. `missing` under a pack lists files its map names that weren't there to send; they play
without them there too. A pack's map always says which pack it is (`uid`): every pack of your own an
import has made since song files carried packs has one, and one imported before that is given one the
first time a song file carries it (`ensureOwnUid` in `apps/server/src/pack-import.ts`), written into its
map (`uid` the only thing added) and kept from then on, so a data folder moved, copied or restored keeps
it. It's worked out from what the pack holds (its id, its map, and the sha256 of each file it names,
hashed before the packs' turn), so a copy of the folder made before that first song file gets the same
one, and a pack that sounds otherwise another. Where the map can't be written (a folder HO[LO] may only
read), the song file carries the uid all the same, worked out again the next time. No two packs here
ever have one uid (a uid is which pack it is: the studio lets go of what it kept of another pack under
the same id by it, and keeps a pack's samples by their own sha256).

Each file goes in at its path as every computer keeps it (`portablePaths`). A path every computer keeps
as it is keeps it. In one that isn't, each part that isn't has what Windows refuses made `_`, its dots
and spaces at its end dropped and a device's name followed by `_`, is cut to 255 bytes of UTF-8, and is
followed by `~` and a hash of the path up to it (`FX/Riser?.wav`: `FX/Riser_~1c2d3e4f.wav`, `Kit/Aux/…`:
`Kit/Aux_~5a6b7c8d/…`); a path past 1024 characters is made short by its hash. Such a name comes from its
own path alone, so the same file has it in every song file, whatever else the pack holds or gains. The
one exception is two paths that are one file on Windows or macOS (`A.wav` and `a.wav`, or an accent
written two ways): the first by code point keeps its name and the other has its file's name followed by
a hash of its own path (`a~9e8d7c6b.wav`). A twin added later that comes first moves the one it's a twin
of, which a computer that already has the pack then takes as another (it goes in under `<id>-2`, and
plays the same). The map says those paths; the pack here is never changed for them (a pack imported since
is written with such paths already). Words longer than a map holds are cut, ending `…` (a title past 200
characters, a license past 2000). A song file carries at most 100 packs, their maps 32 MB together; a
song past that, or past 10,000 files or a 32 MB list of them, isn't written (413, with why), so a file
HO[LO] writes is one it reads.

Every kind of pack this HO[LO] imports (SFZ, EXS, folders, kits, several microphones, BFD) goes into a
song file and plays the same, to the sample, on the computer that takes it in. What still can't go is
refused at export (409, with why) rather than taken there wrongly: a zone louder than +72 dB (a sample
under about −90 dB made up to the kit's level), a kit of more than 128 pieces or with a piece past key 127
(one of about 92 pieces or more, its keys counted on from C1), and a kit microphone's id past 64
characters.

Nothing else goes in: no bounces, no history, no conversation with the agent. A song file is at most
4 GB: a song whose audio and samples come to more isn't written as one (413, and
`GET /api/projects/:id/song/check` says so first, with the size and how many packs it carries, which the
studio asks before it downloads), and the studio and `holo import-song` say a file is too big before
they send it.

An import is always a new song: a new id, its audio files new ids too (changed in those places, and
only there: a track named like one keeps its name; only ids shaped as HO[LO] makes them, `aud_…`,
are files of the song's), no `origin` and no
track's `origin` (those creations are the other computer's), the artist and album it carried, kept as
**Details** keeps them. Each pack of your own it carries becomes one of yours here: its `source` is
"imported" whatever its map said, and its id starts `mine-` as every pack of your own's does (one that
doesn't, or has other characters, is made one: `mine.x` becomes `mine-x`, `Foo` `mine-foo`). When a pack here under that id, or under `<id>-2`, `<id>-3`…, is the same pack, what it lacks is added
to it. The same pack: where the pack here has a `uid`, the same one; where it has none (imported before
there were uids), one that something carried is in already, the same (an instrument or space of the same
name mapped alike, or a file at the same path with the same bytes by sha256); and either way nothing
conflicting (an instrument or space of the same name mapped otherwise, a file at the same path with
other bytes, a file one of the pack's is on Windows or macOS, or a file the pack here names but lacks,
which would change what its songs play). The pack here is compared as a song file would carry it (its
paths and words as above), so a song file of its own, back on the computer it came from, finds it; what
it adds names its files where they are here. Otherwise it's installed under the first of those ids that's
free, with the carried `uid` (so the next song from that computer finds it), or, where another pack here
has that uid already (one read from a song file shared, say), one worked out from it (`uidAgain`): the
same each time, so the same file again, or a later song from there, finds the pack it went into, which
counts as the same pack as one with the carried uid (past 16 of those, one at random). A pack here HO[LO]
can't write (a folder it may only read) isn't added to: a copy goes in, and a write that fails midway is
put back as it was (409, said). No pack or folder here has the id it's installed
under
(case and trailing dots aside, as Windows and macOS see names), and it's never an id HO[LO] pins, one the
song names for something else, or one a song here names, one in the bin too (saving it again takes it
out). That last holds for the pack's own id too: a song here whose pack of that id is gone stays silent
where it was, rather than starting to play the carried pack, which goes in under `<id>-2`. (A song's
history isn't asked: an earlier version of it brought back from there may play the carried pack.) Every
place the song names the pack is changed to its id here: its tracks' and articulations' instruments, its
Drum Replacers' kits (read as the engine reads them, trimmed: `" mine-x/Kit"` names `mine-x`), its
spaces' responses (`settings.ir`, `ir1`…, read as written, as the engine reads them and an instrument's
`pack`). Nothing already there is changed or
removed (a pack added to only gains instruments, spaces and files). Its files are unpacked and hashed
first; then one import runs at a time per data folder, from deciding where its packs go (on what's there
then) to saving its song, as does a pack's import or removal in the Library (an import that carries no
packs waits for none). The folder of a pack to install is made as it's chosen, with a mark in it
(`.holo-claim`: the process's id, when it started, its machine's boot and the processes it sees) taken
off once its map is written, so another process (`pnpm packs import`, which takes its folders the same
way) never takes it meanwhile; one taken first is passed over for the next id. At start, a folder marked
and without a map is removed unless the process that marked it still runs, started when the mark says
(a process id is used again); one marked by a process the server can't see (a command run on the host
of a container) is left a day, but for one a server in a container made in a run before this one (its
host name the same), and none is kept longer. That's asked at start and at each import. Where the map
was written, only the mark goes. The answer
says how many packs of your own it installed or added to (`holo-own-packs`; none when all it carries was
here already), as the studio and `holo import-song` do ("1 pack of your own"). HO[LO]'s packs it plays
that aren't installed are said in the studio, which offers to install them.

A song file comes from anyone, so `apps/server/src/song-file.ts` reads one with care. Before anything is
unpacked: the file is at most 4 GB, has at most 10,000 entries and a list of them of at most 32 MB, no two
entries share bytes, the audio files it takes are stored (so they come to no more than the file does),
and the computer has room for them (else 507). A name that points outside the archive (a `..` part, a
`/` or a drive at the start, or any `\`) refuses the whole file. `song.json` is read at its own size (at
most 32 MB) and must match its CRC, as each audio file it takes must; only the audio files the song names
are taken (anything else in it is let go), each one of the kinds the host keeps by its name's ending.
Their bytes aren't judged beyond their CRC: an audio file comes in as an upload to the song does (which
takes any bytes under those endings), so every file HO[LO] took and wrote into a song file is taken back.
A carried pack's map (its CRC matched; no more than 100 packs, and 32 MB of maps, read at all) must be
one, as the engine and the studio read it (`apps/server/src/song-packs.ts`): its id the one the file
says; each instrument's name, title and category words; its microphones, pads and zones lists of what
they are; every setting of the type it is and within what a real pack has (keys and velocities whole
numbers 0 to 127, a zone's root −1000 to 1000 and its gain −1000 to 72 dB, its rate 1 to 768 kHz,
offsets from 0 to 4 GB, a pad's
settings within its knobs, a Performance row's sample one of its files, and so on); every file it
names a sample (WAV, FLAC, OGG, MP3) at a path that's the same file on every computer (no `..`, `.` or
empty part, no `/` or drive at the start, no `\` or control character, none of `:*?"<>|`, no part
ending in a dot or a space, no device name such as `NUL` or `COM1`, at most 1024 characters and each
part at most 255 bytes, and no two
paths that differ only by case); no two
instruments, spaces or microphones of one name. Anything else refuses the whole file with what's wrong;
a pack of yours that couldn't be read back is refused at export instead (409), with why. Only the packs
the song plays, and only what it plays of them, are taken; each file they name must be in the file,
stored and matching its CRC, unless the pack's `missing` lists it.
The song is checked as every song is (`validate.ts`), and a file from a newer HO[LO] (a later `version`)
is refused with a word to update. It's unpacked in a folder of its own and moved in place only as the song is saved, so a
refused file, or an import a stop cut short, leaves nothing behind.
