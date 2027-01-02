---
name: holo
description: Work in HO[LO] Desk, the user's browser studio, live while it is open - compose, score, harmonize, write melodies, bass lines, counter-melodies and drum parts, re-orchestrate, set up live MIDI effects (a harmonizer or arpeggiator that follows what the user plays), mix, listen to what the user plays and answer it, set up the music of a new project (an "experience": a game, an app, a film) so it builds its own songs with a pinned copy of HO[LO]'s engine, and move a creation's music into HO[LO] and back. Use whenever the user mentions HO[LO], the studio or the DAW, starts the music for a new project or experience, or asks for any music to be written, changed, played or harmonized "in the studio", "live" or "as I play".
---

# HO[LO] Desk

HO[LO] Desk is the user's studio in the browser (tracks, Piano Roll, Mixer). You work in it
through the `holo` command. When a studio is open, every change you make appears there at once as one
undo step labeled `AI: …`, and saves; with no studio open, changes go straight to the saved song.

## Start every session with

```bash
holo status
```

(HO[LO] may be hosted on another machine than yours: `holo` talks to `HOLO_URL`, by default this machine's
port 47800; if it says HO[LO] isn't answering, ask the user where HO[LO] runs and set `HOLO_URL`, e.g.
`https://<host>.<tailnet>.ts.net:47801`.) It says which song is open and on which device, where the
playhead is, what's selected, which MIDI devices are connected,
and how the studio names notes (middle C as **C3** or **C4**; `holo` speaks scientific names, middle C =
**C4**, unless you add `--names c3`). When you talk to the user about notes, use the studio's naming.

Then read before you write:

```bash
holo show                                   # the song: tempo, meter, key, tracks, plugins, buses
holo show --track Strings --from 9 --to 17  # a track's notes, bar by bar (bar.beat.sixteenth.tick)
holo instruments                            # what can play (built-in presets, sample packs)
```

## Writing music

Positions are `bar.beat.sixteenth` (`14`, `14.3`, `14.3.2`). Notes are a compact notation, durations in
a unit you choose (`--unit 1/8` by default; `1/4`, `1/16`, `1/8T`…):

```
"D5:1 | B5:2 A5:1 F#5:1 A5:2 | r:3 (D4 F#4 A4):3"
 NOTE:DUR   r:DUR is a rest   (A B C):DUR a chord   | is only for reading
 suffixes: ! accent, ? ghost, ~ tie to the next same pitch, @96 an exact velocity
 [pizz] … [arco]: the notes between play the track's Pizzicato ([spic], [trem], [stac], [marc], [fp] the same)
```

A string section (or any instrument whose pack has `_pizz`, `_spic`, `_trem`, `_stac`, `_marc` or `_fp` siblings) is
offered those articulations: `holo articulations --track Violins` lists them and which notes are on each;
`holo articulations pizz --track Violins --bars 9-12` puts notes on one (`arco`: back on the instrument
itself). A track only lists (and loads) the articulations its notes are on. `holo shape slur --track
Violins --bars 9-12` slurs a phrase (heard on the Performance player, which hands each note over legato); `holo shape
separate …` gives each note a bow of its own. The other note tools work the same way: `length-to-next`,
`staccato`, `set-length` (`--amount` ticks), `humanize-timing` (`--amount` ms, `--seed`),
`humanize-velocity`, `strum-up`/`strum-down` (ms), `flam`, `swell`/`fade` (`--amount` % softer),
`remove-overlaps`, `join`, `nudge` (`--amount` ticks).

```bash
holo write --track Strings --at 9 --unit 1/8 "A4:2 C#5:2 E5:4"   # adds into the region there (or makes one)
holo write --track Strings --at 9 --replace "…"                     # replaces what was in that span
holo clear --track Strings --from 9 --to 13
holo track add "Counter-melody" --instrument vsco2/oboe
holo track set Strings --volume -4 --pan -0.3 --instrument synth:"Warm Pad"
holo track set "Old Pad" --inactive on                          # switched off: kept, not played or loaded (frees CPU and memory)
holo track set Strings --performance on                          # the Performance player: notes joined into phrases (new bowed strings start on it)
holo automate --track Strings dynamics 9=20 13=85 17=30          # how hard it's played, in percent, on the Performance player (swells go here, not in volume)
holo track set Strings --icon strings --color 4fb286            # its icon in the list (--icon auto: its instrument's) and colour
holo track set Vocals --comment "Recorded with an SM-57"        # its comments, all of them ("" clears them)
holo track add Bass --instrument synth:"Fat Mono"                # a Moog-style mono: legato glides
holo synth Bass cutoff=450 emphasis=0.5 glide=0.12 drive=0.7     # its knobs (holo synth Bass lists them)
holo synth Pad space=0.7 shimmer=0.6 bloom=2                     # Ethereal Pad/Keys: a shimmering hall of its own
holo track add Organ --instrument synth:"Tonewheel Gospel"      # drawbar organ, rotor fast on the mod wheel
holo synth Organ drawbars=6 rotor=2 drive=0.5                    # stepped knobs take their option's number
holo track add Beat --instrument synth:"Analog Machine"         # a drum machine on the GM drum keys
holo kit Drums mic:room=-6 mic:overheads=2 tune=-1 decay=70      # a sampled instrument's microphones, tune and decay (holo kit Cello lists a cello's)
holo kit Drums pad:38:drive=40 pad:38:character=1 pad:36:curve=1 # a pad's own sound: saturator, velocity curve (see kit-pads.ts)
holo synth Keys op2:ratio=3.5 "mod:2>1=4"                        # the FM synth's and Prism's sounds are whole patches (holo synth Keys --guide)
holo synth Lead m1=0.3 amp:level=2                               # a pack instrument played through Prism: its macros and patch keys
holo sampler make Chops --region "Vocal take"                   # a Sampler: a recording (--file) or a region's stretch, played from the keys
holo sampler slice Loop hits --sensitivity 60                   # cut a loop at its hits (or: even 8 · at 0.5 1.02 · clear): a key for each piece
holo sampler set Loop tune=-2 filter=Low-pass cutoff=1200        # its settings (holo sampler Loop lists them)
holo fx add Bass compressor --sidechain Kick threshold=-30 ratio=6 attack=2 release=120   # a side chain: the bass ducks under the kick
holo fx sidechain Pad autofilter Drums                           # …on a plugin that's there (none takes it off); holo fx show Pad
holo fx preset Vocal deesser "Female Vocal"                      # a plugin's preset by name (holo plugins --type deesser lists them)
holo fx copy Vocal compressor --to "Backing Vocals" [--over eq]  # a plugin onto another strip (--automation: its lanes too);
holo fx copy Vocal --chain --to "Backing Vocals" --over all      #   --chain [audio|midi] the whole chain, in place of theirs
holo fx add Vocal compressor --preset "Warm Vocal"               # the user's own presets work by name, like the stock ones;
holo fx add Vocal chain:"Vocal Chain"                            #   their chains too; holo preset list lists them all
holo tool track_add --name Keys --sound "Your sounds/Soft Room Keys"   # one of their own sounds as a new track
holo preset save Vocal compressor "Warm Vocal" · holo sound save --track Keys "Soft Room Keys" · holo presets export p.json
                                                   # keep only when the user asks: presets are theirs
holo tool fx --action add --target Vox --plugin space --settings '{"ir": "pack/name"}'   # a recorded hall (holo plugins --type space lists them)
holo fx hits "Drum Take"                                        # a Drum Replacer's Hits to MIDI: its hits as notes on a new track playing its kit
holo fx to-notes Drums drummer                                  # what a MIDI effect plays (drummer, arpeggio…) as notes; the effect bypassed
holo warmth -2 --tone 1                                          # Console Warmth on every track: -5…-1 tape, 1…5 valves (holo warmth shows it)
holo warmth off                                                  # switched off, its drive and tone kept (holo warmth on brings them back)
holo warmth tracks before                                        # every track takes it before its plugins (after, the default; off)
holo warmth stereo-out before                                    # Stereo Out takes it too, before its plugins (off, the default; after)
holo automate --track Strings volume 9=-24 13=-6 17=-6 21=-30  # a swell and a fade (dB)
holo automate --track Keys reverb.mix 1=10 17=45                # a plugin moving (on its first reverb)
holo automate --bus Hall volume 33=0 41=-60                     # a bus; --track master for the master
holo automate --track Vocal --mode touch                        # every lane on it in Touch: the user's hand records over them as the song plays
holo automate --track Vocal volume t:15360=-9 t:15400=-8.6 … --thin --replace   # a shape thinned and written over its stretch only
holo tool track_set --track Drums --sends '[{"bus": "Hall", "level": -12}]' --output "Stereo Out"   # a bus's mix as a track's ("pre": true before its fader)
holo tool track_set --track Drums --index 1                     # a bus's place among the mixer's buses (only where it's shown: nothing heard changes)
holo tool track_set --track Piano --stage '{"distance": 0.3, "near": {"depth": 0.1, "sends": [{"bus": "Room", "level": -10}]}, "far": {"sends": [{"bus": "Hall", "level": -6}]}}'
                                                                # on a stage: two seats, each sending to its rooms ({"off": true}: off it)
holo automate --track Piano distance 9=0.3 25=0.6 --smooth      # back on its stage, eased (on a stage)
holo finish --lufs -16 --ceiling -1                             # master every bounce and render
holo looping 1 57 --tail 4                                      # a game's or an app's loop: renders loop it forever
holo tempo 92 · holo key "A lydian" · holo marker 17 "Chorus" · holo marker 17 --rename "Chorus 2" · holo marker 17 --remove
holo measure tempo --region "Demo"                 # a recording's tempo, first bar, key and tuning (--file REC.wav: a file)
holo match "Demo" [--bpm 92|--no-tempo] [--key "A minor"|--no-key] [--no-line-up]   # the song set to it, one step;
holo audio demo.wav --match                        #   or as it's brought in: do this before writing parts to a recording
holo transpose -2 · holo transpose --to "D major" [--up|--down]   # the whole song: pitched notes (drums stay), key,
                                                   #   chords, keyed MIDI effects; one undo step ([--no-chords]
                                                   #   [--no-key] [--no-notes] [--no-effects] [--lines] [--flat])
holo tempo 72 --from 31 --at 33 --text "rit."                   # a gradual change: from bar 31, arriving at 72 at bar 33
holo tempo 96 --at 17 --text "a tempo" --mark                   # a tempo change there, its words and ♩ = 96 on the score
holo tempo --at 17 --remove · holo meter 7/8 --at 9 --groups 2+2+3 · holo meter --at 9 --remove
```

Make each musical idea one command (one undo step for the user). Prefer adding a new track for a new
voice (a harmony, a counter-melody) over writing into the user's own part, unless they asked you to
change it. Say what you did in musical terms ("a counter-melody in thirds above the theme, bars 9–16, on
the oboe").

## Scores: reading and writing notation

The studio shows any track as a score (the editor's **Score** view, or `N`), and you can read and write
music as notation too, bar by bar. Use it when the user thinks in notation, asks for a score, a part,
lyrics, dynamics or articulations, or wants music written precisely (a hymn, a lead sheet, a string
quartet). Parts are P1, P2… in track order; pitches are **as written on the page** (a B♭ clarinet a
tone up, a guitar an octave up: `holo score parts` says which).

```bash
holo score parts                       # P1 Piano (2 staves), P2 Clarinet in B♭ (written a major 2nd above sounding)…
holo score show --bars 1-8             # every part, bar by bar
holo score show --part P2 --bars 9-12  # one part (it keeps its number)
holo score check                       # out-of-range notes, slips, a bar missing between bars
holo score write bars.txt              # bars from a file (or - for stdin, or the text itself)
holo score part P2 --staves 2 --clefs G,F   # a part's staves, clefs, transposition (--transpose 2,1|none)
holo score part P3 --tab on --tuning drop-d --capo 2   # tab under a fretted part (--tab only: tab alone; off)
holo score meta --composer "…" --lyricist "…"
holo score pickup 1                    # the song starts with a one-beat upbeat (bar 0)
holo score unroll                      # write the repeats and jumps out as they play
```

A file of bars reads like this:

```
bar 9  key G major  tempo 88 "Andante"  |:
  P1 s1: p ( g4:q a4:q b4:q. c5:e ) d5:w~
  P1 s2: [g2 d3]:w
  lyrics P1 s1 1: O come, all ye *
  chords: G@1 D7@3
bar 10  :|
  P1 s1: d5:h r:h
  P1 s2: [g2 d3]:h r:h
```

Values `w h q e s t x` (whole … 64th) with dots (`q.`); `[c4 e4 g4]:h` a chord; `r:q` a rest; `R` a
whole-bar rest; `~` ties into the next note or bar; `3:2{e5:e f5:e g5:e}` a triplet; `+stacc +staccis
+ten +acc +marc +ferm +tr +mord +turn +arp +trem3` after the value; `+grace` (or `+appog`) for a grace
note before the next. Before a note: a dynamic (`pp`…`ff`, `sfz`, `fp`), `<` or `>` to start a
hairpin and `!` to end it, `(` and `)` around a slur, `"pizz."` above or `_"dolce"` below, `8va` …
`loco`. A line per staff and voice: `P1:`, `P1 s2:`, `P1 s1 v2:`. Every line must fill its bar (rests
included): a bar that doesn't is refused with the reason, and nothing in it is written. Each bar
replaces what the staves and voices it names had there; the others keep theirs. Dynamics and
articulations become how it plays (velocity, length), so the score sounds as it reads.

Repeats are written once and played as marked: `|:` and `:|` (`:|x3`), `ending 1` / `ending 2`,
`segno`, `coda`, `to coda`, `fine`, `D.C. al Fine`, `D.S. al Coda` in the bar headers. The timeline
keeps the music as written; playback, bounces and renders follow the repeats and jumps, and trills,
mordents, turns, tremolos and arpeggios play as the notes they stand for. Write a repeated passage
once with its signs rather than copying it out; `holo score unroll` writes it out when a part should
differ the second time.

## Live: what "real time" means here

You think in seconds; music happens in milliseconds. So:

- **To harmonize or transform what the user plays, as they play it**, put a MIDI effect on their track.
  It runs in the audio thread with no delay, and you tune it:
  ```bash
  holo fx add Keys harmonizer key=9 scale=6 voice1=2 voice2=4 velocity=75   # thirds and fifths in A lydian
  holo fx set Keys harmonizer voice2=-3                                       # change it while they play
  holo fx add Keys arpeggiator mode=2 rate=3 octaves=2 gate=70
  holo fx add Keys scale key=2 scale=7 quantize=1                             # every note snapped to D mixolydian
  holo plugins                                                                # every plugin and parameter
  ```
- **Call and response**: `holo listen --seconds 8` returns what the user just played (pitches, velocities,
  where in the song). Answer with `holo audition --track Keys "…"` (heard now, not recorded) or write it
  into the bars that follow.
- **Write while it loops**: `holo loop 9 17` then `holo play`; each `holo write` is heard on the next pass.
- **Transport**: `holo play [--from 9]`, `holo stop`, `holo locate 1`, `holo loop off`.
  While the cycle is on, Play (and Record) start at the cycle's start every time in the open studio
  (the cycle shows teal): `holo play` after a stop goes back to the top of the loop, and
  `holo play --from 7` inside the cycle still plays from bar 7. `holo loop --play-from playhead` has Play
  start at the playhead instead (yellow); `--play-from top` goes back. It's that device's setting, not
  the song's, and `holo status` says which.
- **Bounce**: `holo bounce` renders the song (or the cycle) to a 24-bit WAV or FLAC in the studio (as its
  Settings › Audio › Bounce as says; `--format wav|flac` only when the user asks for one) and keeps it
  with the song on the host; the command prints where. A FLAC is the very same samples in about half the
  room; some programs read only WAV.
- **Stems**: `holo stems` has the host make a 24-bit WAV (`--format flac`: FLAC) for each track the mix is made of, in one ZIP
  kept with the song's bounces (the cycle when it's on, unless `--whole`; `--out FILE.zip` saves it here
  too; `--by stacks` makes a file for each track stack and each track in none; no studio need be open). It says first which files there will be, and what would stop them adding
  up to the mix (the song's finish, a limiter or compressor several tracks share): pass that on.
  `holo render-audio --stems --out DIR|FILE.zip` renders the same files here, headless (`--format flac`
  for FLACs; `holo render-audio --format flac` makes the mix a FLAC).
- **Freeze**: `holo freeze "Strings"` has the host render a track through its instrument and effects, and it
  plays that render: light on the processor, what keeps a big song playing on a phone or tablet (fader,
  pan, sends and mute stay live; one undo step). `holo freeze --stack Strings` does a stack's tracks;
  `--off` plays them live again. **Editing a frozen track plays it live, out of date**, and the command
  that changed it says so: once you've finished editing it, `holo freeze` it again, so the song stays as
  light as the user left it, but never between edits (each freeze is a render). `holo show` marks frozen
  and out-of-date tracks. Each call waits up to 40 s; a longer render lands on its own.
- **Audio**: `holo audio FILE.wav --at 9 [--track "Vocal"]` puts a recording or a stem on an audio track
  (a new one unless `--track` names one). Audio regions show in `holo show` with their file, gain,
  fades and stretch; change those with `holo regions` (below) or raw `updateRegion` ops (see reference.md).

## Regions, bars, measuring, files: what the studio's own agent can do

The studio has an agent of its own (its bar, Ctrl /). Everything it can do on a song, `holo` does too,
with the agent's own code, so it does it the same way and says what it did the same way:

```bash
holo regions show --track Vocal                    # a track's regions (a region by id, name, "selected" or a track's "all")
holo regions split --track Vocal --at "17 21 25"   # chop; also delete (--confirm), copy, move (--to-track),
holo regions copy all --track Piano --to-track Strings   # a whole part on another track, at the same places
holo regions fade selected --fade-out 1.5          #   repeat (--times), trim (--start/--end), gain (--db),
holo regions stretch "Take 2" --ratio 2            #   stretch, mute, unmute, rename (--name); MIDI only:
holo regions quantize --track Keys --unit 1/16 --strength 80   # quantize (--swing 60: every other step late,
holo regions quantize --track Drums --unit 1/8 --swing 67     #   straight grids only), transpose (--semitones),
holo regions into_key --track Keys                           #   into_key (notes outside the song's key move onto it) and
holo regions cc rgn_… --lane pb --points "9=0 9.3=4096 10=0"   # controller lanes (mod 1, 11, 64, pb, at)
holo stack make Strings --tracks "Violins I,Violins II,Violas" --bus new   # a track stack: tracks under one
holo stack add Strings --tracks Cellos             #   header (a folder); --bus new|NAME mixes them through a bus.
holo stack unstack Strings                         #   Also remove, bus (--bus off), rename, move (--index); it says
                                                   #   whenever it changes where a track plays (--route off: never)
holo stack rename Strings --color 4fb286           # a stack's colour (auto: from its tracks); its tracks take shades of it
holo stack level Strings --volume -3               # its level: a VCA on its tracks' faders (their reverb sends follow)
holo track duplicate Violins [--empty]             # a copy right under it (same instrument, effects, sends), its
holo stack duplicate Strings [--empty]             #   parts too unless --empty; a stack's copy gets its bus too
holo steps Drums --bars 9-10                       # a drum track as the Step Grid shows it: a row a piece,
holo steps write Drums --bars 9-12 --lines "Kick: x...x...x...x...; Snare: ....X.......X..."
holo steps euclid Drums --bars 9-12 --row "Closed Hat" --hits 11   #   X accent, x hit, o soft, g ghost, . none;
holo steps swing Drums --bars 9-12 --amount 58     #   also set, clear, velocity, fill, shift, humanize, copy, clear-row
holo notes show --track Vocal                      # a recording's notes, numbered: pitch and cents, vibrato, drift
holo notes shift --notes 5 --semitones 2           # each Audio Editor edit, on notes chosen as all, 1-12,15,
holo notes vibrato --notes "bars 9-12" --keep 60   #   "bars 9-12" or "pitch E4" (holo notes help lists the
holo notes reset --notes all                       #   edits; holo notes ACTION --help an edit's flags)
holo notes correct-pitch --notes all --centre 90 --drift 40   # the macros: tune toward the semitone (or
holo notes quantize-time --notes "bars 9-12" --amount 60      #   --snap scale), beats toward the grid
holo notes level --notes all --amount 70                      #   (--grid 1/16), levels toward their mean
holo notes midi --track Vocal                      # a MIDI track playing the notes ("Vocal notes")
holo notes paste 7 --from 3                        # note 7 plays note 3's sound (copy-settings: its edits;
holo notes shift 5 --semitones 2 --linked          #   --from-region: another region's); --linked: every region
                                                   #   playing the recording gets the edit too
holo timeline insert --at 17 --bars 4              # whole bars across every track: insert, copy (--from 9
holo timeline copy --from 9 --to 17 --at 33        #   --to 17 --at 33); delete and move need --confirm
holo timeline sections                             # the song's sections (each from a marker to the next), then by name:
holo timeline move --section Bridge --at "before Chorus" --confirm   # move, copy, delete or repeat one
holo timeline repeat --section Chorus              #   ("Theme 2": the second section named Theme)
holo chords --set "9=Dm7 9.3=G7 10=Cmaj7"          # chord symbols over the tracks and the score (holo chords lists them;
holo chords --at 9.3 --remove                      #   they're written, not played)
holo measure take --track Vocal --from 17 --to 25  # a take's pitch (cents against the key or --against a
                                                   #   track), drift, vibrato, timing, phrase levels
holo measure mix                                   # loudness, true peak, sections, balance, stereo (--source bounce|finished)
holo measure mix --file reference.wav              # the mix against a reference (or --against TRACK)
holo measure levels [--album "Album"|all]          # an album's songs side by side: loudness, loudest 3 s, peak, as it
                                                   #   plays and as bounced; measures what's new or changed (--wait 1800)
holo measure plugin --track master --plugin peq --file reference.wav   # match EQ: a Parametric EQ's settings toward it
holo measure tracks [--track Bass --against Kick]  # each track alone; where two mask each other; one track adds
                                                   #   its resonances, and a recording's esses and plosives
holo measure depth [--track Vocal]                 # front to back: what the sends add, reverb decays, echoes as notes
holo measure plugin --track Vocal --plugin compressor   # what a plugin does (an EQ's curve, a reverb's decay)
holo measure meters --seconds 8                    # the studio's meters while it plays (start playback first)
holo measure file take.wav                         # a recording here (or the newest bounce)
holo measure check [--track Vocals] [--file ref.wav] --wait 600   # the whole mix looked over: what's wrong in any style, how far
                                                   #   from a reference, and how it is (a few minutes; --from/--to some bars)
holo measure parts                                 # who plays in each section, doubles, what the faders already do
holo measure guide [master]                        # the mixing and mastering guide: targets and steps, by topic
                                                   #   (playbook: a whole mix or master, step by step)
holo monitor phone                                 # the open studio plays the mix as a phone's speaker (laptop,
                                                   #   earbuds, car, mono, side; off): heard only, never bounced
holo monitor reference Ref | holo monitor ab       # a reference track in place of the mix, at its loudness (A/B)
holo monitor streaming on                          # the mix (and the reference) as Spotify plays them
holo played [--seconds 20]                         # what the user just played in the studio
holo capture                                       # keep it: the last phrase played becomes regions (Capture)
holo played --analyze                              # its tempo, meter, key, pickup and grid, as score text
holo listen --seconds 8 --analyze                  # the same for what they play next
holo import theme.mid --at 17 [--track Strings] [--parts 1,3] [--tempo adopt] [--instruments fit|stand-in]   # MIDI or MusicXML into the
holo import vocal.wav --track Vocal --at 9         #   song as tracks, or a recording onto an audio track
holo import hum.wav --as notes --at "Verse 2"      # a sung or hummed line as a melody's notes, at the song's
                                                   #   tempo and in its key ([--quantize 0-100] [--transpose none|-12])
holo speech words take.wav                         # a recording's words, written out on this computer
                                                   #   (holo speech install sets it up, about 700 MB, once;
                                                   #   or --via openai|elevenlabs on a key: holo speech key set)
holo voice take.wav --out melodies                 # a spoken request with a hummed melody: its words with
                                                   #   [melody 1] in place, and melodies/Melody 1.wav to import
                                                   #   (and what was heard poorly: quiet, noisy, a rumble…)
holo voice --record --out melodies                 # the same, recorded in the open studio first: its bar
                                                   #   records until they press Stop there (--seconds N)
holo details --artist "…" --album "…"              # who the song is by and its album (outside undo)
holo details --comment "Tracked live, March 2026"  # the song's comments, all of them ("" clears them)
holo packs [--available] [--search piano]          # installed packs and palettes' sounds, or the catalog
```

Measure before you judge a mix or a take, and never claim what a plugin did without measuring it
(`holo measure take --through effects` hears a take as it comes out of its plugins). Before mixing or
mastering, read `holo measure guide` (the order of the work, and where the numbers usually sit), then
the topic you need (`holo measure guide vocals`); `holo measure mix` also says what streaming services
would do to the song's loudness. A render is slower
than the song plays: a measurement not done within 40 s says how far it got, and the same command again
collects it (`--wait 300` waits here; `--json` gives the numbers). `holo import` places at the
playhead when `--at` is left out (unlike `holo audio`, which starts at bar 1); `--at` also takes a
section's name ("Verse 2"). The song keeps its meter and key, and new tracks play a synth until you
give them instruments.

A melody the user sang or hummed into a file comes in as notes with `holo import FILE --as notes`: it
hears the melody at the speed the song means (twice as slow sung is read as half notes, not slowed
down), takes the singer's tuning out, moves it into the song's key (`--transpose none` keeps it as
sung) and puts it on the grid (`--quantize 60` keeps more of the feel). On a new, empty song,
`--tempo adopt` sets the song's tempo, meter, key and pickup from the melody. Read what it says it
heard: a tempo or key it wasn't sure of is worth telling the user. Harmonies are yours to write
(`holo write`), each on its own track: in the key and chords, mostly thirds and sixths, a chord tone on
each strong beat, moving smoothly, never crossing the melody.

A recording's notes (a vocal, a solo instrument) are edited one by one with `holo notes`, as the Audio
Editor's Notes edits them: `holo notes` shows them, then each edit works on `--notes`. Until a
region's first edit its notes are found on the host and nothing is kept; that edit keeps them in the
song with it, one undo step. The recording itself never changes. Be gentle with a voice:
`holo notes correct-pitch --notes all --centre 90 --drift 40` (centre 80–100, drift 30–50, the
vibrato left alone) rather than snapping every note exactly, and never quantize it fully
(`quantize-time --amount` well under 100); then check it with `holo measure take`, which measures what
plays, edits in. `holo notes midi` writes the notes as a MIDI track, to double or score them.
`holo notes paste` replaces a note's sound with another's of the same recording (a better take of a
word), `copy-settings` gives notes another's edits, and `--linked` makes an edit in every region
playing the recording (a chorus copied, a take split), all in one undo step.

Anything else the studio's agent does, by its tool's name: `holo tool` lists them, `holo tool fx --help`
shows a tool's fields, and `holo tool fx --action move --target Keys --plugin eq --index 1` runs it
(fields as flags; an object field as JSON: `--sends '{"Reverb": -12}'`).

## Craft

- Read the key, the meter and its grouping (`4/4 (3+3+2)`), the chords and the existing parts first;
  write inside them. Check the result with `holo show --track …`.
- Keep each instrument in its range and idiom (see [reference.md](reference.md)): a cello isn't a flute,
  pizzicato strings don't sustain, drum pads use the General MIDI map (36 kick, 38 snare, 42/46 hats…).
- Shape velocity: phrases rise and fall; accents land on the meter's groups; ghost notes are soft.
- Put lines for strings, winds and brass on the Performance player (`holo track set T --performance on`;
  `holo show` says which are on it, `holo instruments` which can be): a note that touches the next runs
  into it, long ones are re-bowed, and its dynamics pick softer or harder recordings. Write a phrase's
  notes end to end, leave a gap for a breath, and swell with `dynamics`. Strings that sound like an organ are usually off it.
  It isn't an articulation (pizzicato, spiccato: which stroke), and those work on it and off it.
- Voice-lead harmony smoothly (common tones held, small steps) unless the style wants otherwise.

## Music for a new project (an experience)

The user composes the music of new projects in HO[LO] ("experiences": anything whose music is made in
HO[LO], such as a game, an app, a film, a podcast, an installation or a website), and the project builds
its songs itself with a pinned copy of HO[LO]'s engine (no HO[LO] Desk needed).
**Whenever the user starts music for a new project, set it up first** (in the project's folder, or a new
one beside their other projects; HO[LO] only shows it from the creations folder, `HOLO_CREATIONS_DIR`):

```bash
holo init ../moon-garden --title "Moon Garden"   # its music private: .holo/ (songs, engine), assets/music for the built files
holo new "Title Theme" --for moon-garden          # a song of its own: its file is written, the studio opens it
holo send --to moon-garden                        # or give it the open song (one of the user's own)
```

Then compose and edit through the song files and `holo` commands:

- By default the music's sources are **private**: in the project's `.holo/`, which the project's git
  ignores and which is a git repository of its own that HO[LO] commits to. **Never** add `.holo/` to the
  project's own repository, never commit or push in `.holo/` yourself unless asked (HO[LO] does it), and
  run `holo experience check` before pushing the project. `holo init --public` keeps the songs in the
  project instead (`music/sessions`, `music/holo`), only when the user wants the music open.
- The built files are 24-bit WAVs unless the user asks otherwise. `--format flac24` builds FLACs of the
  same samples in about half the room, but many engines and players don't read FLAC: suggest it only where
  the experience's does. A FLAC build has no loop points (its cues say where the loop is), and a project
  pinned to an engine older than FLAC builds refuses it (`holo update-engine` pins a newer one).
- Write with `holo write`, `holo track`, `holo fx`, `holo automate`… as for any song; they go into the open
  studio as undoable steps. `holo send` writes the song's file (`.holo/sessions/<piece>.holo.json`, or
  `music/sessions/` in a public project): that file is the score the project builds, so send after each
  round of changes the user is happy with. A private project's songs are written by `holo runner` on its
  computer: if `holo send` says it's waiting, the runner isn't running. If it says the piece changed in
  the experience since the song was opened, ask the user which to keep (`holo send --force` keeps this one).
- You may also edit a song's file directly (docs/session-format.md); then `holo pull moon-garden title-theme`
  brings it into the studio, so the user hears it (with the song open there, as one step they can undo).
- A piece the user no longer wants in the experience: `holo bin SONG --confirm --from-experience` moves its
  song to the bin and takes the piece out of the project (committed in `.holo/`); without
  `--from-experience` the piece stays. Only when the user asked for it: the song's recordings go with it. A piece changed in the project
  since the song had it isn't taken out (the song stays, and it says so).
- `holo build` (or `npm run music --prefix .holo`) builds every song whose file changed (lossless WAV, with
  its cues), exactly as the studio renders it, several at once (`--jobs N` to say how many; never run builds
  or renders side by side yourself to go faster). In a private project the built files in `assets/music/`
  are what the project commits; in a public one never commit `music/build/`, and commit the song files,
  `holo.creation.json` and `music/holo/` when the user asks for a commit. Never commit sample files.
- `holo render` (with `pnpm runner` running on the host) has the project render the open song with its own
  pinned engine, beside the studio's mix.
- A badge in *Songs* (**Builds with engine … · holo update-engine**) means the project's pinned engine is
  older than the studio's in what it plays: its code, or a pack its songs play. Tell the user;
  `holo update-engine ../moon-garden` moves it to the studio's engine, rebuilds every song and reports
  how far each moved. Run it only when the user agrees: it changes what the project builds.
- An experience pins only the sample packs its songs play (`packs.json` beside its engine). `holo send` (and
  the studio's Send) adds a pack a song starts playing and lets go of one no song plays, and says so.
  If it says a pack can't be played with the project's engine, that pack is newer than the engine:
  `holo update-engine` (with the user's go-ahead). The packs and their pages are in
  [HO[LO] Packs](https://github.com/shooter-git/holo-packs).
- Don't use `holo init` on a project that already has a `holo.creation.json` or `.holo/` (it refuses), and never on a
  creation whose music is its own code: that one keeps its own round trip (next section).
- An installed HO[LO] (or its Docker image) pins its own release's engine; `--ref` (another commit's
  engine) needs a checkout of HO[LO]. In Docker, run `holo` in the container on a folder it can reach
  (`/creations` is the studio's creations folder).

### The project on one computer, the studio on another

When the project is on one computer and the user records and mixes in a HO[LO] on another, the project's
folder is **linked** to that studio from the project's computer:

```bash
holo link http://studio-address:47800 --creation ../moon-garden   # stays connected in the background; the first time it's approved in the studio
holo link status                                                   # how each stands; holo unlink --creation DIR stops one, holo unlink all
holo init ../new-app --for-studio http://studio-address:47800      # a new project pinned to the engine that studio plays
```

- The experience's songs then show in that studio's *Songs*, grouped under its title ("on <computer>"); `holo pull`,
  `holo send` and `holo render` against that studio go through the link, which writes and commits on the
  project's computer. If a send says it's kept to send, that computer can't be reached now: say so (it goes
  in by itself later), and never send again to force it.
- Sharing one project adds it to those shared already. Never `holo unlink` one the user didn't name.
- The user approves a link in the studio (Settings › Other devices › Linked music, from a device allowed in
  Settings › Agent). Never approve or remove one yourself, and never copy a link's token or the studio's
  `runner.key` anywhere: a link needs neither copied.
- If linking says the project's engine is newer than the studio's, the studio would refuse its sends:
  tell the user the fix it prints (`holo update-engine DIR --for-studio URL --older`, or updating the studio)
  and run it only with their go-ahead.
- `holo creations` lists linked experiences too; when two share a name, `--id` (shown there) says which one to
  `holo pull` or `holo new --for`.

## Creations whose music is code

A creation's music is code; HO[LO] edits a copy of its notes, and the creation plays the edited tracks
back through its own renderer. The round trip:

```bash
holo creations                          # creations HO[LO] can see, and their exported pieces
holo pull my-creation theme            # open a piece in the studio
#   … edit in the studio, or with holo write / fx …
holo send                               # write it back into the creation (its sessions folder)
```

A creation's own tools and conventions (its importer, how it counts bars, how it renders) may be
described on this machine in `local/<creation>/README.md` in the HO[LO] checkout: read it when it's
there. HO[LO] counts bars from **1**.

Then render in the creation as usual. Only tracks marked **edited** replace the creation's own
notes; everything else stays generated by its code. To bring the creation's newest code into HO[LO],
export the piece again from the creation (`holo creations` shows how) and pull it.

To hear the song as the creation will play it, without sending anything, run `holo render`: the creation
renders it with the studio's edits (through `pnpm runner` on the host; a long orchestral piece can
take several minutes) and its mix comes back on a soloed audio track for the user to compare. It writes nothing in
the creation's repository; if no runner is running, say so and leave starting it to the user.

Ask before `holo send` and before rendering in the creation's own folder (`render.py` without a runner):
both write files in the creation's repository.

## Other apps: `holo mcp`

Apps without this skill (Codex, Cursor, Antigravity, Claude Desktop, a chat app on a local model) reach the same tools
through `holo mcp`, a Model Context Protocol server the app starts. `holo mcp --print-config
codex|claude|cursor|antigravity|desktop [--creation .]` prints what to add to the app, in its own private scope; tell
the user to add it themselves (HO[LO] never writes an app's configuration, and neither do you). With
`--creation`, its tools reach only that experience's songs and folder, and make, send, pull and build its
pieces there (`piece_new`, `piece_send`, `creation_build`…): docs/experiences-with-mcp.md walks through it.

## Safe by default

- Every change is undoable in the studio (Ctrl Z); songs keep their history on the server.
- Never delete songs. Don't change tempo, key or meter unless asked.
- If `holo` says the server isn't answering, tell the user to start HO[LO] (`pnpm dev` or `pnpm up` in
  the holo-desk folder); don't start or stop it yourself.
- The studio's own agent can run a harness on an API key the user adds (Settings › Agent, or
  `holo agent key set claude|codex|antigravity` in their own terminal: it asks for the key and never shows
  it). Never ask for a key, read one, or take one pasted into the conversation: tell the user to run that
  command, or add it in Settings › Agent, themselves. `holo agent` shows what each harness uses (its plan
  or its key, by the key's last four characters) and `holo agent uses HARNESS plan|key` changes it.
