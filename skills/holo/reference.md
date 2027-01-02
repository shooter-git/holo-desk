# HO[LO] reference

## Ranges (sounding pitch, scientific names: middle C = C4 = MIDI 60)

| Instrument | Comfortable | Full | Notes |
|---|---|---|---|
| Violins | G3–E6 | G3–A7 | pizzicato rings briefly; tremolo and spiccato for energy |
| Violas | C3–A5 | C3–E6 | |
| Cellos | C2–A4 | C2–C6 | |
| Contrabass | E1–D3 | E1–G3 | sounds an octave below written |
| Flute | D4–D6 | C4–C7 | weak low, brilliant high |
| Oboe | D4–D6 | Bb3–A6 | the lyrical lead |
| Clarinet | E3–C6 | D3–Bb6 | dark chalumeau below G4 |
| Bassoon | Bb1–D4 | Bb1–E5 | |
| French horn | C3–F5 | B1–F5 | warm in the middle |
| Trombone | E2–F4 | E2–Bb4 | |
| Tuba | D1–F3 | D1–F4 | |
| Harp | C2–C7 | C1–G7 | |
| Glockenspiel | G5–C8 | | sounds two octaves above written |
| Timpani | D2–A3 | | one note per drum; rolls for sustain |
| Piano | A0–C8 | | |

## Notation

`NOTE:DUR`, `r:DUR`, `(A B C):DUR`; durations in `--unit`s, may be `1/2` or `1.5`; `!` accent (+20
velocity), `?` ghost (−35), `~` tie into the next same pitch, `@96` exact velocity. Names: `C#4`, `Db4`,
`Bb-1`, or MIDI numbers `61`.

## Score text (holo score show / write)

`bar N`, then headers: `time 3/4`, `time 7/8 (2+2+3)`, `key D minor`, `tempo 96 "Andante"`, `tempo "rit."@3`,
`|:`, `:|`, `:|x3`, `ending 1`, `ending 2`, `segno`, `coda`, `to coda`, `fine`, `D.S. al Coda`, `D.C. al Fine`.
Lines: `P1: …`, `P1 s2: …`, `P1 s1 v2: …`, `clef P1 s2 F`, `lyrics P1 1: syl- la- ble *`, `chords: Dm@1 A7@3`.
Notes `c4`, `f#5`, `bb3`, `c##4`; values `w h q e s t x` (+ dots); `[c4 e4]:q`; `r:q`; `R`; `~`; `3:2{…}`.
Articulations and ornaments: `stacc staccis ten acc marc ferm tr mord pmord turn arp trem1…trem4 up down
open stop harm snap`; `+grace`, `+appog`. Dynamics `pppp…ffff sf sfz sffz fz rfz fp sfp`; `< > !` hairpins;
`( )` slurs; `"above"`, `_"below"`; `8va 8vb 15ma 15mb … loco`.
Clefs: `G F C1–C5 G8vb G8va G15ma F8vb F8va perc tab`.

## Positions

`bar`, `bar.beat`, `bar.beat.sixteenth`, `bar.beat.sixteenth.tick`; `t:3840` is a raw tick. 960 ticks
per quarter note.

## MIDI effects (on tracks)

- `harmonizer`: `key` 0–11 (C…B), `scale` (0 Major, 1 Natural minor, 2 Harmonic minor, 3 Melodic
  minor, 4 Dorian, 5 Phrygian, 6 Lydian, 7 Mixolydian, 8 Locrian, 9 Major pentatonic, 10 Minor
  pentatonic, 11 Chromatic), `voice1..3` scale steps from the played note (2 = a third above, 4 = a
  fifth, −3 = a fourth below, 0 = off), `velocity` %, `original` 0/1.
- `arpeggiator`: `mode` (0 up, 1 down, 2 up/down, 3 as played, 4 random, 5 chord), `rate` (0 1/4, 1
  1/8, 2 1/8T, 3 1/16, 4 1/16T, 5 1/32), `octaves` 1–4, `gate` %, `latch` 0/1 (a latched pattern
  plays on after the keys are let go, until the song stops), `swing` %.
- `scale`: `transpose` semitones, `key`, `scale`, `quantize` 0/1.
- `velocity`: `scale` %, `offset`, `random`, `min`, `max`.
- `drummer` (Session Drummer; put it on a kit: Drum Synth, a drum machine or a pack kit): plays along
  only while the song plays. `genre` (0 rock, 1 pop, 2 funk, 3 soul, 4 hip-hop, 5 house, 6 jazz
  brushes, 7 half-time, 8 ballad, 9 shuffle), `complexity` %, `loudness` %, `fills` % (how often the
  fourth bar of a phrase ends in a fill, and how long it is), `swing` %, `kick` (Kick & Snare variation
  1–4), `cymbal` (0 the style's own, 1 hi-hat, 2 open hi-hat, 3 ride, 4 ride bell), `perc` (0 none, 1
  tambourine, 2 shaker, 3 cowbell, 4 clap).

## Audio effects (tracks, buses, master)

`eq` (Channel EQ), `peq` (Parametric EQ: eight bands, each `t1`–`t8` type 0 off, 1 low cut, 2 low
shelf, 3 bell, 4 notch, 5 band pass, 6 high shelf, 7 high cut, with `f`, `g`, `q`), `studioeq` (Studio
EQ: `lc`/`hc` cuts with `…On`, `…Freq`, `…Slope` 0–5 for 6–48 dB an octave and `…Q`; `ls`/`hs`
shelves (`…Q` 0.1–6) and bells `p1`–`p4` with `…On`, `…Freq`, `…Gain`, `…Q`; `propQ` 0 off, 1–3 light
to strong, 4–6 the same narrowing cuts three times as much; `output`; for an exact sound a cut's
sections one by one, in the slope's order (a first-order one first when it's odd), `lcS1F`–`lcS4F` and
`hcS1F`–`hcS4F` a section's frequency as a share of the cut's (0, the default: the slope's own section)
with `lcS1Q`–`lcS4Q`/`hcS1Q`–`hcS4Q` its Q (0: first order), kept off its face), `compressor` (`detector` 0 log, 1
linear), `charcomp` (Character Compressor: `circuit` 0 clean, 1 FET, 2 VCA, 3 opto, 4 table, 5 feedback;
`threshold`, `ratio`, `attack`, `release`, `knee` %, `detector` 0 peak, 1 RMS, `makeup`, `autoGain`,
`saturation` 0 off, 1 soft, 2 hard, 3 clip, `limiter` with `limit` dB, `mix`; table and feedback:
`release2` ms (table: once the reduction is light, feedback: while still over; 0 is Release's own),
table: `detTime` ms (the detector's fall or average, 0 the level as it comes), a song's own curve in
`settings.curve` (gains in dB at each decibel of level, comma separated, the last at `curveTop` dB over
the threshold), feedback: `cell` 0 exponential, 1 power with `cellPower`, `cellFloor` dB (−60 none);
Ratio sets its slope just over the threshold), `gate`, `softener` (Transient
Softener), `clipper` (Clipper: `drive`, `ceiling` dB, `softness` %, `oversample` 0 off, 1 2×, 2 4×,
`output`; before a limiter), `limiter` (`gain`, `ceiling`, `release`, `lookahead`, `knee` dB: 0 hard;
`mode` 0 Window, 1 Follower: a level that rises at once and falls over `fall` ms, a gain that eases toward
what it asks for over `attack` and back over `release`, each the time to go nine tenths of the way, the
sound the whole look-ahead late), `space` (Convolution Reverb), `shimmer`, `reverb`, `roomreverb`
(Room Reverb: `size` m, `walls` 3–8, `decay` s with `lowDecay`/`highDecay` % of it and `crossover`,
`highcut`, `lowLevel`, `density`, `diffusion`, `spread`, `balance` 0 early … 100 late, `dry`/`wet`
dB), `smoothhall` (Smooth Hall: `predelay`, `size`, `decay`, `density`, `highcut`, `lowcut`, `modRate`,
`modDepth`, `spread`, `dry`/`wet`), `envreverb` (Envelope Reverb: `predelay`, `attack`, `decay` ms,
`sustain` %, `hold`, `release` ms, `density`, `spread` 0–200 %, `highcut`, `crossover`, `lowLevel` dB, `dryDelay`
ms, `dry`/`wet`; a song may give its own comb lengths in `settings.combs`, frames at 48 kHz, and allpass lengths
in `settings.allpass`, four left then four right in ms), `delay`, `dualdelay` (Dual Delay: `sync`, `noteL`/`noteR` 0–5 for
1/1 … 1/32 with `grooveL`/`grooveR` % (50 straight, 75 dotted, 33.3 triplet), `timeL`/`timeR` ms when
free, `fbL`/`fbR`, `crossLR`/`crossRL`, `invL`/`invR`/`invX`, `lowcut`, `highcut`, `mix`; `lcUnity` 1: the low
cut passes what's above it whole, where by default each pass through it also costs a little level, kept
off its face), `chorus`, `wow` (Wow & Flutter), `width` (Stereo Width:
`width` %, `position` −100 left … 100 right, `mono` and `monoFreq` for the lows), `imager` (Imager: width
by frequency, `xLow`/`xMid`/`xHigh` crossovers and `w1`–`w4` 0–200 % for low, low mid, high mid, high),
`bandspread` (Band Spread: `low`/`high` Hz, `bands` 2–12, `lowAmount`/`highAmount` −100…100 %, negative
leaning the other way),
`peq` bands' `w1`–`w8` 0 Stereo, 1 Mid, 2 Side, `tape` (Tape Warmth), `tapecolor` (Tape Color: tape's
character, more of it the harder the sound hits; `character` 0 Clear, 1 Full, 2 Firm, 3 Dark, 4 Bloom;
`tone` 0 Warm, 1 Flat, 2 Bright; `drive` dB, the level taken back after; `amount` %, 0 passes the sound
unchanged; `output`; 0 VU = −18 dBFS; presets "Mix Bus Glue", "Vocal Body", "Drum Bus", "Room Squash",
"Bass Weight", "Tame the Top", "Piano Sheen", "Hot Tape"), `vinylcolor` (Vinyl Color: a record's color;
`color` 0 Light, 1 Pressed, 2 Warm, 3 Thick, 4 Heavy; `harmonics` %, `motion` % (the stylus); both 0 pass
the sound unchanged), `shaper` (Curve Shaper: `drive`, `detail`, `peaks`, `hardness` (soft gives at
−3 dBFS, hard at −10), `top`, `bottom`, `output`), `tamer` (Resonance Tamer: cuts only the peaks that
stick out, while they sound; `mode` 0 relative, 1 absolute (only loud ones); `amount` %, `focus` %
(higher: narrower peaks only), `maxCut` dB (−1 … −36), `attack`/`release` ms at 1 kHz, `from`/`to` Hz where it
listens, `e1Freq`/`e1Gain`/`e1Width` and `e2…` (bands) listen more or less there, `stereo` 0 L/R, 1 M/S, `link`,
`balance`, `delta` (only what it takes), `mix`, `output`; side chain; about 45 ms late),
`passiveeq` (Passive EQ: for side `l` and `r` (or mid and side with `stereo` 1) bands 1–4: `l1mode` 0
cut, 1 out, 2 boost; `l1shape` 0 shelf, 1 bell; `l1gain` 0–11 dB; `l1width` 0 wide … 10 narrow;
`l1freq` 0–10 of the band's steps; `lhp`, `llp`, `ltrim` ±2.5; `link` (right follows left)),
`colorbox` (Color Box, three stages each off at 0: `saturation` 0–10, `headroom` 0–24 dB, `satMix` %;
`compression` 0–10, `style` 0 Bite, 1 Round, 2 Glue, 3 Pump, 4 Smash, `compHp` Hz, `link` 0 linked, 1 dual
mono, `compMix` %; `density` 0–10, `focus` 0 full, 1 mids, 2 top; `autoGain` 0/1, `output` dB, `mix` %),
`punchcomp` (Punch Compressor: `input` 0–36 dB drives it, `output`; `attack` 0.05–40 ms, `release`
50–3000 ms; `ratio` 0–9 = 1, 1.5, 2, 3, 4, 6, 8, 10, 20:1, brick; `opto` 0 off, 1–2 cells; `snap` 0–10
(a hit's front through); `saturation` 0–10; detector `detHp` Hz, `detGain` dB, `detFreq`, `detWidth`
oct, `listen`; `link` 0 linked, 1 summed, 2 dual mono; `blend` %),
`wrecker` (Level Wrecker: `mode` 0 simple, 1 deluxe; `crush` 0–10, `distortion` 0–10, `output` dB; deluxe
only: `darkness` 0–10, `release` 15–1500 ms, `mix` %, `character` 0 tube, 1 wreck, 2 broken), `expander` (Expander Gate: `style` 0 classic, 1 clean, 2 vocal, 3 guitar, 4 upward, 5 ducking;
`threshold` dB, `ratio` 1–100 (100 a gate), `range` dB, `attack`/`release`/`hold`/`lookahead` ms
(lookahead holds the sound 10 ms back), `knee`, `scLow`/`scHigh` Hz, `audition`, `channels` 0 stereo,
1 L/R, 2 M/S, `wet`/`dry` dB, `delta`; side chain), `buscomp` (Bus Compressor: `threshold` −15…15 dB around −16 dBFS, `makeup`, `attack` 0–5 = 0.1, 0.3, 1,
3, 10, 30 ms, `release` 0–4 = 0.1, 0.3, 0.6, 1.2 s, Auto, `ratio` 0–2 = 2, 4, 10:1, `scFilter` Hz (20
off), `mix` %, `fade` Auto Fade on/off over `rate` s; side chain), `precisioneq` (Precision EQ: up to 24 bands; band n's `tn` shape 0 off, 1 bell, 2 low shelf, 3 low cut,
4 high shelf, 5 high cut, 6 notch, 7 band pass, 8 tilt shelf, 9 flat tilt; `fn` Hz, `gn` dB, `qn`, `sn`
slope 0 = 6 … 8 = 96 dB/oct, 9 brickwall (cuts); `wn` 0 stereo, 1 left, 2 right, 3 mid, 4 side; `dn`
dynamic range dB (bell, shelf, tilt), `hn` threshold dB (−80 Auto), `en` 1 listens to the side chain,
`xn` bypass; `mode` 0 zero latency, 1 natural phase, 2 linear phase with `resolution` 0–4; `attack`,
`release`, `gainScale` %, `autoGain`, `output`, `pan`, `invert`),
`saturator`, `rotary` (Rotary Speaker: `speed` 0 brake, 1 slow, 2 fast; horn and drum speeds and
ramps, `drive`, `distance` of the microphones), `phaser` (`stages` 0–5 for 2–12), `tremolo` (`mode` 0
tremolo, 1 auto-pan; `sync` with `division` like the delay's, else `rate` Hz; `shape` 0 sine, 1
triangle, 2 square), `lofi` (Lo-fi: `bits`, `rate` Hz, `wow`, `noise` dB, `tone`), `resonance` (String
Resonance: a grand's strings ringing in sympathy; `amount`, `damping`, `brightness` %, `bass` 0–9 extra
strings below A0), `replacer` (Drum Replacer: hears each hit and plays `piece` of its kit in its place;
`threshold`, `sensitivity`, `hold` (retrigger ms), `lookahead`, `lowcut`/`highcut` for what it
listens to, `dynamics`, `curve`, `mix` 0 the recording … 50 both … 100 the kit, `level`; the kit is
`"settings": { "kit": "pack/Kit" }`, `"synth:Punch Machine"`, or none for the Drum Synth), `dyneq`
(Dynamic EQ: four bands, each a gain that's always there and a `rg` Dynamic gain that comes in over
its `th` threshold), `multiband` (four bands, each a compressor), `deesser`, `transient` (Transient
Shaper: `attack` and `sustain` −100…100 %), `flanger`, `autofilter` (a resonant filter moved by an
LFO and an envelope), `orbit` (Orbit Filter: a rhythmic analog filter; `mode` 0 single, 1 series, 2
parallel; `circuit` 0 ladder, 1 state-variable, 2 Sallen-Key; `type` 0 low pass, 1 high pass, 2 band
pass, 3 band reject; `slope` 0–3 = 6–24 dB/oct; `cutoff`, `resonance` (sings on its own near the top),
`drive` dB; filter 2: `type2`, `slope2`, `cutoff2`, `resonance2`, `link` 1 with `offset` st, `mod2`
−100…100 % (negative moves it the other way: crossing vowels); `motion` 0 off, 1 LFO (`shape` 0 sine,
1 triangle, 2 saw up, 3 saw down, 4 square, 5 random, 6 smooth random; `sync` with `division`, else
`rate` Hz; `stereo` °), 2 rhythm (`steps` 2–16 at `stepRate`, levels `s1`…`s16` 0–100 %, `smooth`);
`amount` −100…100 %, `groove` swing; `envAmount` −100…100 % the envelope follower's push, with
`sensitivity` dB, `attack`, `release`; `output`, `mix`), `vocoder`, `amp` (`model` 0 clean, 1 crunch,
2 lead, 3 bass; `cabinet` 0 off … 4), `pitchshift` (`semitones`, `cents`, `spread`), `geode` (Geode: a
granular pitch echo, each repeat shifted again; `pitch` ±24 st, `detune` ct, `lock` (pitch kept to
0 free, 1 octaves, 2 fifths, 3 major, 4 minor, 5 pentatonic), `splice` ms, `delay` ms, `recycle` % (its feedback, safe at 100), `reverse`, `mix`; `sync` with
`spliceNote`/`delayNote`; `smooth` (how splices fade into each other), `dual` with `pitch2` (the right
side's), `tone` Hz (a low pass in the loop), `pitchMod` st / `spliceMod` % scatter), `echoloom` (Echo
Loom: a character echo; `style` 0 Studio Tape, 1 Space Heads, 2 Tube Loop, 3 Oil Can, 4 Bucket Brigade,
5 Early Digital, 6 Clean Digital, 7 Worn Cassette, 8 Dub Space, 9 Diffuse Digital; `mode` 0 single, 1
dual (`noteR`/`timeR` the right side's), 2 ping-pong, 3 rhythm (four taps, `swing` 50–75 %, `accent`);
`sync` 1 with `note`, else `time` ms (changing it bends the pitch like tape); `feedback` 0–120 % (past
100 it sings, held by its saturation), `mix`, `saturation`, `wobble`, `lowcut`/`highcut` in the
repeats; `character`, `wobbleRate` (lowest: the style's own), `wobbleShape` 0 style, 1 sine, 2 triangle,
3 drift, 4 warble; `diffusion`, `duck` % (the echoes dip under the dry sound), `input`, `output` dB;
presets leave `mix` alone), `kiln` (Kiln: an analog saturator; `style` 0 Tape, 1 Console, 2 Preamp, 3
Triode, 4 Pentode; `drive` 0–30 dB, `tone` −100…100 (dark … bright), `mix`, `autoGain` (on: drive
changes the color, not the level), `output`, `punish` (+20 dB of drive); `lowCut` Hz (lowest is off)
with `thump` % (a bump at it), `highCut` Hz with `slope` 0 6, 1 12, 2 24 dB/oct), `hearth` (Hearth: a
valve mixer-preamp; `drive` 0–10 (5 a gentle glow, 8+ crunch), `output`, `mix`, `bass`/`treble` ±10 dB
broad shelves before the second valve, `hot` (+12 dB there: plain distortion), `autoGain`, `noise` 0
off, 1 hiss, 2 hiss and 60 Hz hum, 3 hiss and 50 Hz hum), `gain`, and two that only show readings in their
windows, `tuner` and `analyzer`; MIDI effects `chord` (Chord Trigger) and `repeat` (Note Repeat);
`holo plugins` lists every parameter with its range, and each plugin's presets (`holo fx preset`).

A side chain is `"settings": { "sidechain": "trk_…" }` on a `compressor`, `charcomp`, `punchcomp`,
`buscomp`, `multiband`, `gate`, `expander`, `precisioneq`, `dyneq`, `tamer`, `autofilter` or `vocoder`
(`holo plugins` marks them): the track or bus it listens to in place of its own sound (heard
before its fader, so it works muted). `holo fx sidechain T TYPE SOURCE|none` sets it.

A Sampler is an instrument, `{ "type": "sample", "file": "aud_…", "params": {…}, "slices": [seconds…] }`:
one of the song's recordings played from the keys (`mode` 0 across the keys, 1 once through, 2 a
slice on each key from `firstKey`). `holo sampler` makes, sets and slices one.

Console Warmth is the whole mixer's analog color, not a plugin: the song's `warmth`
(`{ "drive": -5…5, "tone": -3…3, "off": true }`: below 0 tape, odd harmonics, the highs rounder and the
lows fuller; above 0 valves, even harmonics too; 0 none; Tone colors the harmonics, never a quiet sound's
level). Every track takes it after its plugins unless its channel's `warmth` says `"before"` or `"off"`;
a bus or Stereo Out (the song's `master`) only with `"before"` or `"after"`. `holo warmth -2 [--tone 1]`,
`holo warmth off|on`, `holo warmth` alone to show it; `holo track set T --warmth before|after|off`;
`holo warmth tracks before|after|off` for every track, `holo warmth stereo-out before|after|off` for
Stereo Out (before its plugins is the usual place, ahead of its limiter). A frozen track's render leaves it out: it takes it live as it plays.

## Audio regions

On an audio track a region's `audio` is `{ file, offset (s into the recording), gain (dB), fadeIn,
fadeOut (s), stretch (1 = as recorded, 2 = twice as long at the same pitch, 0.25–4) }`. To change one,
send the whole object back with the field changed:

```json
[{ "op": "updateRegion", "track": "trk_…", "region": "rgn_…",
   "patch": { "audio": { "file": "aud_…", "offset": 0, "gain": -3, "fadeIn": 0.01, "fadeOut": 0.5, "stretch": 1 } } }]
```

Stretching changes how long the region plays, so set its `length` too (ticks).

## Regions (holo regions ACTION [REGION] …)

A region is its id (`rgn_…`), its name, or `selected` (what's selected in the studio); with only
`--track`, the region there (`--at`, for split) or the track's only one. Actions and their flags:
`show`; `split --at "17 21 25"`; `delete --confirm`; `copy`/`move --at 33 [--to-track T]`;
`repeat --times 3`; `trim [--start 9.3] [--end 13]`; `gain --db -3` (audio: the region's gain; MIDI:
scales velocities); `fade [--fade-in 0.01] [--fade-out 1.5]` (seconds; MIDI: a velocity ramp);
`stretch --ratio 2` or `--end 17` (audio keeps its pitch); `mute`, `unmute`; `rename --name N`;
`quantize [--unit 1/16] [--strength 100]` and `transpose --semitones 12` (MIDI); `cc --lane 1|7|11|64|pb|at
[--points "9=0 9.3=64"] [--clear]` (MIDI: points replace the lane from the first to the last; CC 0–127,
pb −8192–8191; no points: the lane as it is).

On notes rather than regions (MIDI; the region's, `selected`, the studio's selected notes else its
selected regions, or the track's, from `--start` to `--end`): `articulations [--refresh]` lists what the
track's pack offers it and which notes are on each (`--refresh` drops one no note is on);
`articulation --articulation pizz|spic|trem|stac|marc|fp|arco` puts the notes on one; `shape --shape ID
[--amount N] [--seed N]` runs a Piano Roll note tool: `slur` (heard on the Performance player), `separate` (Legato); `length-to-next`, `staccato`,
`set-length` (amount: ticks, 0 the grid), `humanize-timing` (ms) and `humanize-velocity` (steps), both seeded,
`strum-up`/`strum-down` (ms), `flam` (ms), `swell`/`fade` (% softer at the quiet end), `remove-overlaps`,
`join` (Shape); `nudge` (ticks, less than 0 earlier). The same from
`holo articulations [KIND] --track T [--bars 9-12]` and `holo shape ID --track T [--bars 9-12]`.

## A recording's notes (holo notes ACTION …)

`holo notes [ACTION] [--track T] [--region R] [--notes SELECT] [--ARG value…]` edits an audio region's
notes as the Audio Editor's Notes does (the in-app agent's `audio_notes`). The region: `--region` (id,
name or `selected`) and/or `--track`; neither: the only audio track's only recording. `--notes` (or the
words after ACTION): `all`, `selected`, numbers from 1 (`1-12,15`), `"bars 9-13"`, `"pitch E4"`.
`show [--page N]` (also `holo notes` alone) lists them: number, where, the pitch found with its cents →
where it's moved, length, vibrato and drift as sung, edits; `detect` finds them. The edits come from
the session's list of note edits (`holo notes help` lists them all, `holo notes ACTION --help` gives
an edit's flags and ranges): `shift [--semitones N] [--cents N] [--snap free|semitone|scale]`,
`set-pitch --pitch E4`, `drift --keep 0–100`, `vibrato --keep 0–200`, `transition --length %`,
`formant --semitones N`, `gain --db N`, `mute`, `unmute`, `move --seconds N`,
`resize [--edge start|end] --seconds N`, `attack --length %`, `split [--at S]`, `join`,
`boundary --seconds N`, `octave --direction up|down`, `add --start S --length S [--pitch P]`, `remove`,
`reset [--what all|pitch|drift|vibrato|transition|formant|gain|mute|time]` (100% is as sung),
`paste --from N [--from-region R]` (the notes play note N's sound in their place, with its pitch as
found: their other edits stay, a pitch move carried from the nearest semitone; a note longer than the
sound plays all of it stretched over the note, quiet at its end for a quarter of the difference (the
most the time warp squeezes); within one recording only, `--from-region` naming another region
of it), `copy-settings --from N [--from-region R]` (the notes take note N's drift, vibrato, glide,
formant, level, mute and attack, and its pitch move as a distance from each note's own nearest
semitone; never its timing or sound). The macros, on many notes at once: `correct-pitch [--centre %] [--drift %] [--snap semitone|scale]
[--tolerance CENTS]` (each centre that share of the way to its nearest semitone or note of the key,
that share of its drift taken out, notes within the tolerance left alone; 100% twice is the same as
once), `quantize-time [--amount %] [--grid 1/16]` (each note's beat, after its consonant, toward the
grid: 1/1 to 1/32, 1/8T, 1/16. …), `level [--amount %] [--target DB] [--breaths on]` (the notes' levels as they
play toward their mean, or the target, dB of full scale; it reads each note's level from the recording;
breaths and other notes with no pitch are left alone unless `--breaths on`, or they're all that's chosen).
`midi` adds a MIDI track named after the audio track ("Vocal notes"), just below it, playing the notes
as they play: each where its beat plays, at the nearest semitone, velocities from their levels
(breaths and muted notes left out). Time edits (move, resize, attack, join, boundary, transition,
quantize-time) are for a line's notes, and so is paste. Each edit is one undo step; the first keeps the
notes found in the song. `--linked` on any edit makes it in every other region playing the same
recording too, on the same notes (found at the same place, where each region plays them; a region with
none kept yet gets those found, with the edit), all in the one undo step; the answer's last line says
which regions changed. `--wait SECONDS` waits here while notes are being found.

## Measuring (holo measure WHAT …)

`take` (an audio track's recording, `--track`, `--region`, `--against key|none|TRACK`, `--grid 1/16`,
`--through effects`; or `--file REC.wav`), `mix` (`--source bounce` for the newest bounce, `finished` for the whole song finished as its bounces are;
`--file REF.wav` or `--against TRACK` compares it with a reference; on a Parametric EQ, `plugin` with a reference gives
the settings that match the sound it gets to the reference, all of it and half, for `holo fx set`), `tracks`
(`--track T`, `--against T2` for masking), `plugin` (`--track T|BUS|master --plugin TYPE|TYPE#2|fx_…`),
`meters` (`--seconds 1–30`, while the studio plays), `file` (a recording's path, or the newest
bounce), `depth` (where each track sits front to back: what its sends add against its dry sound, its top end
and attacks, and each reverb's decay and pre-delay and each delay's echoes as note values; `--track` for one),
`check` (the whole mix, or `--from`/`--to` of it up to a minute: FAULT is wrong in any style, OFF is away from a
reference given with `--file` or `--against`, NOTE is how it is, the user's choice; `--track` names the lead),
`parts` (who plays in each section, which parts double each other, what the faders already do),
`guide` (the mixing and mastering guide; a topic as a word: `playbook`, `levels`, `eq`, `dynamics`, `color`,
`space`, `width`, `low-end`, `vocals`, `master`, `delivery`, `reference`, `translation`). `--from`/`--to` limit it to some bars. A take whose notes are edited is measured as it plays. Pitch is in cents, loudness in LUFS (EBU R128), peaks
in dBTP and dBFS, bands in dB. A render estimated past ten minutes is refused with what to do instead.

## Raw operations

`holo ops file.json` applies a list of operations (the same ones the studio uses), e.g.

```json
[{ "op": "updateChannel", "target": "trk_…", "patch": { "volume": -6 } },
 { "op": "addNotes", "track": "trk_…", "region": "rgn_…", "notes": [{ "t": 0, "d": 480, "p": 69, "v": 90 }] }]
```

Note times are ticks from the region's start. Where the mixer shows a bus is `moveBus` (`"index"` from 0,
or `"before"`/`"after"` another bus's id) or `orderBuses` (`"buses"`: ids in the order to show them, the
rest after): only where it's shown, never what's heard. `holo show` lists the buses in the mixer's order,
each a group (a stack's header controls it, or something plays into it) or a return (only sends reach it).
See docs/session-format.md in the holo-desk repository.
