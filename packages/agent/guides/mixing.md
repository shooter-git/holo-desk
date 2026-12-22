# Mixing and mastering

Every number here is where engineers usually start, not a rule: the song's style and the person's
taste come first, and a choice they made on purpose stays. Measure before and after each move
(`measure`), say what changed in musical terms, and never claim a move helped without measuring it.
Small moves add up: two or three 2 dB changes usually do more good than one 8 dB change.

Topics (`measure` with `what` "guide" and a `topic`): levels, eq, dynamics, color, effects, space, width,
low-end, vocals, master, delivery, reference, translation.

A mixing pass, in order:
1. Measure the mix and each track alone (`measure` `mix`, then `tracks`): loudness, peaks, balance.
2. Levels and balance around the most important part, then panning (levels).
3. Clean-up: low cuts where a part has nothing useful, and where parts fight (eq, low-end).
4. Dynamics: steady what jumps out, shape what sounds limp (dynamics, vocals).
5. Depth and width: place each part front to back and left to right (space, width).
6. Check again: the mix's numbers, each section, a reference if the person has one (reference,
   translation).

A mastering pass, in order:
1. Start from a finished mix: peaks below about -3 dBFS, nothing clipping, no problem left that a
   change to one track would fix better. Fix the mix first.
2. Compare with a reference if the person has one (reference).
3. Tone and glue on the master, gently (master).
4. Loudness and true-peak ceiling for where the song is going (delivery): `finish_master` sets how
   bounces are finished.
5. Measure the result as it will ship: `measure` `mix` with `source` "finished" (the whole song,
   finished as its bounces are) or "bounce", and read its streaming lines; against the reference
   again if there is one.

## levels

Gain staging. Plugins that react to level (compressors, saturation, the amp) sound different with
more or less going in. Aim each track's loudest moments at about -18 to -10 dBFS before its plugins,
and keep faders mostly between -12 and +3 dB: a fader parked below -20 dB means the sound is too hot
at its source (lower its instrument's or region's level, or a `gain.gain` at the start of its chain).
The whole mix before mastering: integrated loudness about -20 to -14 LUFS, true peak at or below
-3 dBTP, so the finish has room to work.

Balance. Start from the most important part (usually the lead voice or melody), set it, then bring
the others up around it. `measure` `tracks` gives each track alone, as it reaches the master.
Common starting relationships, not rules:
- The lead alone measures within about 3 to 6 LU of the whole mix.
- The drums and the bass, each, a little under the lead.
- Pads, textures and effect returns 10 LU or more under the mix.
- A supporting part that measures louder alone than the lead is probably too loud.

Sections. Choruses usually measure 1 to 3 LU louder than verses (`measure` `mix` gives each
section's loudness); a last chorus at least as loud as the first. Make section moves with fader
automation (`automate`), not by stacking plugins.

Panning. Keep in the centre what carries the song: kick, snare, bass, the lead voice. Spread what
comes in pairs or layers (doubled guitars, keys, backing voices, overheads, percussion), mirroring
left against right so the whole stays balanced. A pan of 0.3 to 0.7 is a clear place; hard left or
right suits doubled parts. `track_set` sets `volume` (dB) and `pan` (-1 to 1).

## eq

Cut before boosting. Narrow cuts (Q 4 to 10) take out a ringing or boxy frequency; broad boosts
(Q 0.5 to 1.5) shape tone. In a mix, 1 to 3 dB is usually enough; more than about 6 dB says the
sound or the arrangement is the problem, not the EQ.

Rough areas:
- 20–60 Hz sub: felt more than heard; little but kick and bass belongs here.
- 60–250 Hz bass: weight. Too much is boom.
- 250–500 Hz low mids: warmth; too much is mud, and 300–600 Hz can sound boxy.
- 500 Hz–2 kHz mids: body and character; too much around 1 kHz sounds honky.
- 2–5 kHz upper mids: presence and attack. The ear is most sensitive here, so too much is harsh.
- 5–10 kHz highs: definition; esses sit at about 5–9 kHz.
- 10–20 kHz air: openness; too much is brittle.

Low cuts. Cut what a part has no use for below its lowest note: voices about 80–120 Hz, guitars and
keys 80–150 Hz, pads 100–250 Hz by register, reverb returns 150–300 Hz. Never into the kick's or the
bass's fundamental. A note's fundamental: A1 55 Hz, A2 110 Hz, A3 220 Hz (an octave doubles it).

Where parts fight. `measure` `tracks` with `track` and `against` lists the bands where two parts
compete. Cut the less important part there by 2 to 4 dB (Q 1 to 2) rather than boosting the important
one, or let the cut happen only while the other part plays: a Dynamic EQ band with the other part as
its `sidechain`.

Ringing and boxiness. `measure` `tracks` with one `track` lists its resonances: narrow peaks that stay
put while it plays, with their height over the neighbouring frequencies, a Q and how often they sound.
For one standing 5 dB or more, cut it 3 to 6 dB at that frequency with about that Q (the Parametric
EQ's Bell, or a Dynamic EQ band so it only cuts when it rings). One said to be a harmonic of a note the
part plays a lot may be the music itself: leave it, or cut gently.

Which EQ: the Channel EQ (`eq`) for quick tone, the Parametric EQ (`peq`, eight bands) for exact
bands, the Studio EQ (`studioeq`) for musical shelves and steep cuts, the Dynamic EQ (`dyneq`) for a
problem that comes and goes. The Precision EQ (`precisioneq`) does all of that in one: up to 24 bands
(`t1`… shape: 1 Bell, 2 Low Shelf, 3 Low Cut, 4 High Shelf, 5 High Cut, 6 Notch, 7 Band Pass, 8 Tilt
Shelf, 9 Flat Tilt; `f`, `g`, `q`, `s` slope 0 = 6 … 8 = 96 dB/oct, 9 Brickwall on cuts), each on
both sides, the left, the right, the middle or the side (0–4 in `w`), any bell or shelf dynamic (its
range in `d`, threshold in `h`, −80 = Auto, `e` 1 to hear the side chain). Its `mode` 0 Zero Latency (default),
1 Natural Phase (a mix bus or master: analog phase to the top, 0.6 ms late), 2 Linear Phase
(mastering, or parallel copies of one part: no phase change at all, late by half its `resolution`'s
filter). After any EQ, `measure` `plugin` gives its real curve.

The mix's tilt (`measure` `mix`): well above the usual range sounds bright and thin; well below,
dull or heavy. Fix it with the parts that cause it before reaching for a master EQ.

## dynamics

A compressor that works all the time, hard, flattens a part. Read its gain reduction with `measure`
`plugin` (typical, median and at most). Common amounts on the loud moments:
- Voices 3–6 dB, more for dense pop, better in two gentle stages than one hard one.
- Bass 3–6 dB. Acoustic instruments and piano 1–3 dB.
- A drum bus 2–4 dB. A mix bus or a stack's bus (glue) 1–2 dB: the Bus Compressor (`buscomp`) is made
  for it (attack 30 ms, release Auto, 2:1 or 4:1, its "Mix Bus Glue" preset; `buscomp.scFilter`
  60–120 Hz so the kick doesn't pump it; `buscomp.mix` 30–60 % to smash a drum bus in parallel).
- A Clipper on drums or a drum bus takes the very tips of the hits (1–3 dB) with no pumping; a
  compressor then shapes what's left.

Settings:
- Ratio 2:1 to 4:1 for most parts; 4:1 to 8:1 for voices and bass in dense mixes; above that is
  limiting.
- Attack: slow (20–50 ms) lets the hit through, which keeps punch; fast (0.1–5 ms) catches peaks
  and dulls the attack.
- Release: about the time to the next beat or note, so it recovers before the next hit. One beat lasts
  60000 / BPM ms (500 ms at 120 BPM, an eighth 250 ms).
- Parallel compression keeps the hit and lifts the detail: `compressor.mix` or `charcomp.mix` 30–60 %.

The Character Compressor's circuits: Opto is smooth (voices, bass), FET fast and bold (drums, voices
with attitude), VCA clean and punchy (buses), Clean the most transparent. Table and Feedback are set
by the numbers, to match a compressor whose curve and times are known: Table reads its gain from a
table (Ratio and Knee, or a song's own curve in `settings.curve`) and eases it in linear terms
(`charcomp.detTime` 0 follows the waveform, which thickens low notes); Feedback hears its own output
through a gain cell (`charcomp.cell`, `charcomp.cellPower`, `charcomp.cellFloor`).

Other dynamics:
- The Transient Shaper changes attack and sustain whatever the level: `transient.attack` +20 to +40 %
  for a snare's or kick's crack, `transient.sustain` -20 to -40 % to tighten a room.
- The Noise Gate takes out spill or noise between hits. The Expander Gate (`expander`) does more: a
  ratio under 100 is a gentler expander (2–4 for a voice's breaths), `expander.range` keeps some bleed
  (20–40 dB), `expander.hold` keeps a hit open through its ring, `expander.lookahead` 1–3 ms opens
  before a hit's front, `expander.scLow`/`scHigh` tune what it hears (a snare's gate deaf to the kick:
  `scLow` 150 Hz), the side chain opens a room mic from the snare's own track; style 4 (Upward) adds
  punch, 5 (Ducking) turns a part down under another; `expander.delta` plays what it takes away.
- A side chain ducks one part under another: a compressor on the pad or bass with the kick as its
  `sidechain`, 2–4 dB, fast attack, release to the next beat.
- The Multiband Compressor controls one range only (boomy lows, harsh upper mids).
- The Resonance Tamer (`tamer`) turns down only the narrow peaks that stick out, only while they
  sound: harshness and ringing a fixed EQ cut would dull everywhere. Set `tamer.from`/`tamer.to` to
  the range `measure` `tracks` names (its resonances), `tamer.amount` 25–50 % (more takes more than
  the peaks), `tamer.maxCut` -6 to -12 dB. `measure` `plugin` on it reports how much quieter it makes the
  part; more than about 2 dB on a voice dulls it. `tamer.delta` plays only what it takes out (to
  check it's the harshness and not the voice); about 45 ms late, which the mixer makes up.

Signs of too much: the mix's loudness range under about 3 LU across a song meant to breathe; a peak
to loudness ratio (true peak minus integrated loudness) under about 8 dB before mastering; a voice
whose phrases all measure within 1 dB of each other with no life left.

## color

Saturation adds harmonics: a part sounds fuller and louder at the same peak, and cuts through on small
speakers. A little on several parts usually beats a lot on one. Listen at matched loudness (the color
plugins keep their level) and measure the peaks after: harmonics raise them.

Console Warmth (song_set `warmth`) colors every track at once, after its plugins: -1 to -3 (tape) glues
a mix and fills it out, 1 to 3 (valves) brings it forward; `warmth_tone` 1 brighter when it dulls the top.
Set it at the start of a mix: it changes how everything after it sits. A part that should stay clean takes
none (track_set `warmth` "off"); a bus takes it only when asked, and Stereo Out too (song_set
`warmth_stereo_out`, best "before" its plugins): the whole mix through it once more, on top of what the
tracks take, or alone with `warmth_tracks` "off".

Which: Saturation or Tape Warmth for quick warmth; Tape Color (`tapecolor`) for tape's rounding, more
the harder it's hit (`tapecolor.drive`, `tapecolor.amount`); Vinyl Color (`vinylcolor`) for a fuller low
middle and softer highs; the Amp for grit. Stronger character (Hearth, Kiln, Level Wrecker), movement
and lo-fi: the effects topic.

The Curve Shaper (`shaper`) bends a static curve: `shaper.detail` lifts quiet detail (like parallel
compression without its pumping), `shaper.peaks` with `shaper.hardness` rounds the loudest peaks
(bass, a drum bus), `shaper.top` or `shaper.bottom` alone thicken with even harmonics.

The Punch Compressor (`punchcomp`) is for character: no threshold, `punchcomp.input` drives it,
`punchcomp.output` brings the level back; `ratio` 0–9 (1:1 colour only … 9 Brick), `snap` 4–7 keeps a
snare's or kick's crack under heavy squash, `saturation` 2–4 thickens, `detGain` with `detFreq` makes
it react more to a range (+12 dB at 6 kHz: a de-essing squash), `blend` 30–60 % for parallel drums.

The Level Wrecker (`wrecker`) is an extreme automatic level control: every hit slammed down at once,
the room and tails ridden up (by as much as 40 dB) in the gaps, then broken-up tubes. `crush` 5–10 for
room mics and trashy drums, 3–6 for a gritty vocal or bass; `distortion` 0–10. Its `darkness`, `release`
(fast pumps, slow breathes), `mix` and `character` work only with `mode` 1 (deluxe): `mix` 25–45 % on a
drum bus keeps the hits and adds the smash under them.

The Color Box (`colorbox`) is three stages in a row, each off at 0: `saturation` 0–10 with `headroom`
(little: color early; a lot: only the peaks) and `satMix`; `compression` 0–10 lowers the threshold, `style`
picks its character (0 Bite fast on peaks, 1 Round, 2 Glue, 3 Pump, 4 Smash), `compHp` keeps the low end
from driving it, `compMix` for parallel; `density` 0–10 lifts the quiet parts (up to 12 dB) of the whole
sound, the mids or the top (0–2 in `focus`). `autoGain` (on) keeps the level; Mix Bus Weight and Drum Bus
Smack are its starting points for a bus.

Signs of too much: a part that's louder only because it's denser (match its level, then compare), a
fizz on the top of cymbals or voices, a low end that blurs (saturate a bass's mids, not its sub).

## effects

Character, movement and lo-fi, beyond the color topic. Hearth (`hearth`) thickens a voice, bass or
drum bus like a valve mixer-preamp (`hearth.drive` 4–6 warm, 8+ crunch; Auto Gain keeps the level); Kiln (`kiln`) goes from warmth to fuzz in five styles (`kiln.style` Tape and Preamp round,
Console firmer, Triode blooms, Pentode bites; `kiln.drive` with `kiln.mix` 30–60 % for parallel grit,
`kiln.thump` for a kick's low end); Level Wrecker (`wrecker`) slams every hit and pulls rooms and tails way
up: on drum rooms, or parallel on a drum bus (`wrecker.mode` 1, `wrecker.mix` 20–40 %).

Orbit Filter (`orbit`) moves a resonant filter in time: an LFO or a step rhythm (`orbit.motion`) for
gates, chops and dub sweeps on synths, pads and drum loops; the envelope (`orbit.envAmount`) for an
auto-wah on guitar, clavinet or bass. Two filters (`orbit.mode` 1 or 2, `orbit.mod2` negative) talk
like vowels.

Lo-fi (`lofi`) is an old sampler, a cassette or a radio (Sampler 12-bit, Dusty Loop, Radio): best on a
part, not the mix. Wow & Flutter (`wow`) is tape's drift alone: Studio Deck is barely there, Worn Tape
and Seasick are effects.

Movement: Tremolo (`tremolo`; `mode` 1 auto-pan, `sync` to the song) on keys, guitars and pads; the
Phaser (`phaser`) and Flanger (`flanger`) on guitars, keys, pads and drum loops, slow and subtle under
a mix (Subtle Motion, Slow Sweep), Jet as an effect; the Rotary Speaker (`rotary`) on organ above all,
and on guitar and keys (`rotary.speed` 1 slow, 2 fast, changed between sections); the Auto Filter
(`autofilter`) for a simple sweep, an auto-wah, or a filter that opens or closes with another track
through its side chain (Opens to the Side Chain). The Vocoder (`vocoder`) puts a voice's words on a
synth or pad (its side chain set to the vocal): a robot or a choir, an effect rather than a mix tool.

The Transient Softener (`softener`) pulls down only the first milliseconds of each attack: a close
mic's click, a hammer, a mallet, a pick (`softener.amount`; Tame Clicks, Smooth Snare). The Drum
Replacer (`replacer`) is for a drum that won't sit however it's treated: it hears each hit and plays a
kit piece as hard, under the recording (`replacer.mix` 30–50; Kick Reinforce, Snare Blend) or in its
place (Kick Replace, Snare Replace).

## space

Depth (front to back) comes from a few cues the ear reads together:
- Close: louder, drier, brighter, sharper attack, and a longer gap before its reverb.
- Far: quieter, more reverb against the dry sound, darker, softer attack, the reverb starting almost
  with the sound.

To bring a part forward: less reverb, a pre-delay of 20–40 ms, keep its highs and its attack. To push
it back: more reverb, a pre-delay of 0–10 ms, cut its highs (2–4 dB from about 6 kHz) and soften its
attack.

Reverb:
- Share a few reverb buses rather than a reverb on every track: a short room (0.4–1 s) to glue drums
  and players into one space, a plate or hall (1.5–3 s) for voices and leads. Sends of -12 to -20 dB
  are a usual start (`track_set` `sends`).
- Time it to the song. Pre-delay of a 1/64 to 1/32 note (at 120 BPM a 1/32 is 62.5 ms). In busy,
  fast songs, a decay that has mostly died before the next bar; slow, sparse songs can take long tails.
- Keep it out of the way: low cut the return at 150–300 Hz and high cut at 6–10 kHz
  (`reverb.lowcut`, `reverb.damping`, `smoothhall.lowcut`, `smoothhall.highcut`, `roomreverb.highcut`).
- Little or no reverb on kick and bass.

Delay:
- Synced echoes (`delay.sync` with `delay.division`, or the Dual Delay's presets): a quarter, a
  dotted eighth or an eighth. A slapback of 80–140 ms thickens a voice or guitar.
- Filter the repeats (`delay.lowcut`, `delay.highcut`) so they sit behind the dry sound, and duck a
  vocal delay under the voice with a compressor on the delay bus side-chained to the voice.
- An echo on the last word of a phrase (send automation) adds space without clutter.
- For an echo with character, Echo Loom (`echoloom`): tape (`echoloom.style` 0, 7), the multi-head
  gallop of Space Heads (1), dark Bucket Brigade (4) or Dub Space (8) with `echoloom.feedback` 60–90 %
  for dub throws; the repeats darken and wobble like the machine's. Geode (`geode`) makes echoes that
  climb or fall in pitch (`geode.pitch` 12 or −12, `geode.reverse` for a backward bloom): on a send,
  under pads and leads, for shimmer and cascades.

Other spaces:
- The Convolution Reverb (`space`): a real-sounding room, chamber, hall, cathedral or plate
  (`space.space`; Tight Room, Vocal Chamber, Scoring Stage), or an impulse response file
  (`"settings": {"ir": "pack/name"}`).
- The Envelope Reverb (`envreverb`): gated drums and reverse swells (Gated Snare, Reverse Swell).
- Shimmer (`shimmer`): an octave-up halo under pads, keys and ambient leads, on a send (Subtle Sparkle,
  Octave Halo).
- String Resonance (`resonance`): on a piano's own track (or a harp's, a guitar's), the open body of
  the instrument ringing in sympathy (Lid Open, Guitar Body), before any reverb.

Check it: `measure` `depth` lists the tracks from front to back by what their sends add against their
dry sound, with their top end and attacks, and each reverb's decay and pre-delay and each delay's echoes
as note values at the song's tempo. What the sends add, against the dry sound:
- 12 LU or more under: close, a touch of space (a lead voice, a lead instrument);
- 6 to 12 LU under: in the room (most parts);
- within 6 LU, or over: far back (pads, distant textures, effects).
A part meant to lead that reads further back than its accompaniment needs less send, more pre-delay
or more top end, and the other way round. `measure` `plugin` on one reverb or delay gives its full
response.

## width

Width comes from distinct parts in distinct places, not from widening everything. Keep in the centre
what carries the song and what's low; spread doubled or layered parts and the room around them.

The Stereo Width plugin (`width`): `width.width` under 100 % narrows, over 100 % lifts the sides.
Beyond about 150 % the sound turns hollow and can vanish in mono. `width.mono` with `width.monoFreq`
100–150 Hz keeps the lows in the middle, where they hit hardest and survive any speaker.

The Imager (`imager`) sets the width of four bands apart: `imager.w1` 0 % makes the lows mono below
`imager.xLow`, `imager.w4` 110–140 % opens the top, the middle bands left at 100 %. Its "Master Width"
preset is a gentle start on a master. Only the side moves, so nothing changes in mono.

Mid/side EQ: a band of the Parametric EQ set to Side changes only what differs between left and right
(a high shelf there opens the top, a low cut there keeps the lows centred); one set to Mid changes only
what they share. `measure` `plugin` on it gives the middle's and the side's curves.

Avoid widening an important part by copying it and delaying the copy 10–30 ms: it sounds wide but
partly cancels in mono, where many phones and speakers play. A reverb or chorus on a part is wider
than the part itself, which is usually right: a voice's reverb wider than the voice.

Mono is the test: whatever disappears when left and right are summed was only there by accident.

What `measure` reads (`mix`, and each track in `tracks`):
- Correlation, 1 to -1: 1 is the same on both sides (mono), 0 unrelated sides, below 0 out of phase.
  A finished mix usually reads about 0.3 to 0.8 overall; below 0 anywhere means something is
  cancelling.
- The side against the middle, in dB: about -15 to -6 dB is usual for a whole mix; under -20 dB is
  nearly mono; near 0 dB or over is very wide.
- Summed to mono: a mix usually loses under 1.5 LU. More than 3 LU means something wide or out of
  phase drops on a phone or a single speaker.
- By octave band: the lows near 1 and well under the middle (side -20 dB or less below about 120 Hz),
  the highs freer.
- Left against right within about 1 dB overall; a part's own lean is its pan.

Band Spread (`bandspread`) widens a mono part without a short delay's phase trouble: bands leaning
left and right in turn (Mono to Wide, Airy Top). The Pitch Shifter's `spread` (Thicken, Wide Detune)
widens a voice or a lead by a few cents each side. Check either summed to mono.

## low-end

The lowest octave holds the most energy, so most mix trouble starts here.
- Decide whether the kick or the bass owns the very bottom. Either the kick's body sits at about
  50–60 Hz with the bass above it, or a sub bass owns 40–60 Hz and the kick speaks with its click
  higher up. The notes tell you where the bass is: E1 41 Hz, A1 55 Hz, E2 82 Hz.
- Where they still collide, duck the bass under the kick: a compressor on the bass with the kick as
  its `sidechain` (2–4 dB), or a Dynamic EQ band on the bass at the kick's fundamental, side-chained
  to the kick (its "Duck for the Kick" preset).
- `measure` `tracks` with `track` (the bass) and `against` (the kick) shows where they mask.
- Everything else gets a low cut (see eq). Rumble under about 30 Hz only wastes headroom: the
  finish's low cut (`finish_master` `lowcut`, 28 Hz unless set) clears the master.
- Keep the lows in mono: `width.mono` below 100–150 Hz on a part or on the master. `measure` `mix`
  should read the 63 and 125 Hz bands' correlation near 1 and their side 20 dB or more under the
  middle; it names the 3 seconds below 250 Hz whose sides are least alike.
- Small speakers can't play the lowest octave, so a bass line needs harmonics to be heard on a phone:
  a little Saturation, Tape Warmth or Tape Color (Full, its "Bass Weight" preset) on the bass, then
  measure that it didn't get louder overall.

## vocals

A usual chain, in order: a low cut (80–120 Hz) and any cut of mud (200–400 Hz) or boxiness, then
compression, then the De-esser, then tone (presence about 3–5 kHz, air about 10–12 kHz, a dB or two),
then the sends. Put the De-esser before the compressor when esses make the compressor jump.

- Pitch and timing: `audio_notes`, gently (see your rules on correcting a voice).
- Level: `measure` `take` gives each phrase's level. Phrases more than about 3 dB under the rest get
  raised with fader automation (`automate`) before compression, so the compressor doesn't have to.
- Compression: 3–6 dB on the loud phrases; the Character Compressor's Opto circuit or its "Vocal"
  preset is a good start.
- Harshness that isn't esses (a ringing 2–5 kHz, a whistle): the Resonance Tamer's "Vocal Harshness"
  preset, before or after compression; its "De-ess" preset is a gentler, smoother de-esser too.
- Esses: `deesser.freq` about 5–8 kHz (lower voices 4–6 kHz, higher 6–9 kHz), taking 3–6 dB off the
  esses only. Too much makes the singer lisp. `measure` `tracks` with the voice as `track` lists its
  esses as heard through its plugins: how many, their usual level, the loudest and where. Esses that
  stand over the voice's body want the De-esser; measure again after setting it.
- Pops: the same lists plosives (bursts under 150 Hz). A low cut at 80–120 Hz takes most of them; a
  loud one left over is better fixed on that word (a fade, or its region's gain) than with more cut.
- Space: a plate or hall send with a 20–80 ms pre-delay keeps the voice in front; an echo throw on a
  phrase's last word.
- Tuning: Pitch Correction (`pitch`) on the voice's own track. Gentle Touch or Natural keep its slides
  and vibrato; Hard Tune is the effect. It takes the song's key and scale unless given them.
- Doubling: the Pitch Shifter (`pitchshift`) Thicken for a doubled feel, Octave Down or Deep Voice as
  an effect.
- Backing voices: lower, wider, darker and wetter than the lead, so the lead stays in front.

## master

What the finish does (`finish_master`), to bounces only (the live mix plays without it): a low cut,
a high shelf at 9 kHz (`tilt`), glue compression (about 2 dB at 1.8:1), loudness to the target, and a
true-peak limiter at the ceiling. It looks at the whole song at once, so it's steadier than any live
plugin chain.

Plugins on the master play live and in bounces. Keep them gentle, in this order:
1. Corrective EQ, broad and small (at most about 2 dB): the Studio EQ's "Master Polish" preset is a
   start. The Parametric EQ can work on the middle or the side alone (each band's `peq.w1`… Mid or
   Side): a low cut on the side at 100–150 Hz tightens the lows without touching the middle, and a
   lift of the middle's presence (2–4 kHz) brings the voice forward without the wide parts.
2. Glue: 1–2 dB of gain reduction (the Multiband Compressor's "Master Glue", the Character
   Compressor's "Bus Glue").
3. Colour: a touch of Tape Color, Vinyl Color, Tape Warmth or Saturation, if the song wants it. Or
   Console Warmth on Stereo Out (song_set `warmth_stereo_out` "before", first in the chain, at the
   song's drive and tone): on top of what the tracks take, or the mix's only warmth with
   `warmth_tracks` "off"; its place shows in `fx` `show` on the master. Vinyl
   Color's "Record Mix" (`vinylcolor.harmonics` 30–40 %) thickens the low middle and softens the
   loudest highs like a record. For broad, musical tone on the master, the Passive EQ (`passiveeq`):
   a wide low shelf boost with a narrow-ish bandwidth (`l1width` 6–8) lifts the bottom while it clears
   the low middle; a high shelf at 16k or 27k (`l4freq` 9 or 10) adds air; 1–3 dB is plenty. On the master, Tape
   Color's "Mix Bus Glue" (Bloom at 10–20 % `tapecolor.amount`) adds density and rounds the loudest
   peaks without a change you'd hear as tone. What it does depends on how hot the mix hits it (0 VU is
   −18 dBFS RMS after `tapecolor.drive`): a mix far over that is pushed hard, so lower `drive` rather
   than `amount` to keep it gentle. Its characters: Clear adds the least, Full a fuller low end, Firm
   more compression and grit, Dark holds the highs back first (sibilance, cymbals), Bloom is gentle at
   a little `amount` and as driven as Dark at all of it. `measure` `plugin` on it reports how far it holds the peaks down
   (keep it to a dB or so on the master).
4. Width, carefully: lows kept mono (the Imager's lowest band at 0 %), the top a little wider at most.
5. For a loud master, a Clipper (`clipper`) before the limiter: it takes the sharpest peaks off at
   once (1–3 dB of `clipper.drive`, `clipper.ceiling` about -1 dB, its "Before Limiter" preset), so the
   limiter does less and the loudness costs less punch. Always keep a limiter (or the finish) after
   it: oversampled, a clip can pass its ceiling a little, and an older HO[LO] leaves a Clipper out.
6. A limiter last, if the finish isn't set. With a finish set, let the finish set the loudness: a
   master Limiter pushing too and the finish's limiter on top take the punch away.

Never fix a mix on the master. If one range needs more than about 2 dB, or one part is wrong, change
that part.

Loudness against dynamics: the peak to loudness ratio (true peak minus integrated loudness, both in
`measure` `mix`) says how hard a master is pushed:
- under about 7 dB: squashed, tiring;
- 8–10 dB: dense pop, rock, electronic;
- 10–14 dB: open pop, singer-songwriter, acoustic;
- 14 dB and more: jazz, classical, soundtracks.

## delivery

Streaming services play every song at about the same loudness, so a louder master gains nothing
there: it's turned down and only loses punch. `measure` `mix` says what each service would do.
- Spotify plays at -14 LUFS (its published value; its Quiet setting -19, Loud -11). It raises a
  quieter song only until its true peak reaches -1 dBTP.
- Apple Music with Sound Check: about -16 LUFS (reported, not published).
- YouTube and Tidal: about -14 LUFS (reported); they turn loud songs down and leave quiet ones.

Common choices for streaming: about -14 to -10 LUFS for pop, rock and electronic; -16 to -12 LUFS for
more dynamic music. True-peak ceiling -1 dBTP; -2 dBTP for a master louder than -14 LUFS, because
lossy encoding adds peaks (Spotify's advice).

Elsewhere:
- Broadcast in Europe (EBU R128): -23 LUFS, true peak at most -1 dBTP. US television (ATSC A/85):
  -24 LKFS, -2 dBTP.
- Downloads and CDs aren't normalised: loudness is the artist's choice, but keep the -1 dBTP ceiling.
- Clubs: often louder (-9 to -6 LUFS), with the low end kept clean and mono.
- A game, an app or a website: its own target, often quieter than music releases.

An album: keep the songs' loudness as they should feel next to each other (a ballad quieter than the
loudest song), not all at one number. `measure` with `what` "levels" lists every song's, as it plays and
as its bounces are. Compare the loudest 3 seconds too: choruses that match make an album feel even. When
the finishes aim for different loudness, make sure that's meant.

Set it with `finish_master` (`lufs`, `ceiling`), ask for a bounce (`ask_permission` with "bounce"),
then measure the bounce (`measure` `mix` with `source` "bounce").

## reference

A reference is a released song in the same style that the person likes, as a lossless file (WAV,
FLAC or AIFF; MP3 and AAC can't be measured). It answers "how should this sit?" better than any
number here.

- Compare at the same loudness. A louder song always seems better, so compare balance and dynamics,
  not loudness, unless loudness is the question.
- `measure` `mix` with the reference as an `attachment`, or as `against` (an audio track of the song
  playing it: it's left out of the mix it's compared with), puts the two side by side: loudness, peak
  to loudness ratio, loudness range, the balance by range and by third-octave band at the same
  loudness, the width, and what streaming does to each. With `source` "bounce" it compares the
  newest bounce; with "finished", the mix as its bounces will be.
- Reading the balance: within 1–2 dB in a range is close; 3 dB or more is worth a look. Fix a
  difference where it comes from (one part too loud, a part missing its low end) before reaching for
  a master EQ, and move at most about half of it on the master.
- Match EQ: put a Parametric EQ (`peq`) where the match should happen (on the master, or on a part
  against a reference for that part), then `measure` `plugin` on it with the reference. It answers
  with a few broad bands and their exact settings, all of it and half of it; set them with `fx` and
  measure again. Half is usually enough on a master: matching a reference fully also copies what
  suits its song and not this one. The person can do the same in the studio: Match… in the
  Parametric EQ's window.
- Compare a stretch of the song that's like the reference (a chorus with a chorus: `from` and `to`).
- The person can hear the two too: with the reference on an audio track (muted, so it stays out of the
  mix), the studio's A/B plays it in place of the mix at the mix's loudness, past the master's plugins
  (the command `listen-reference`, a button in a reply: `{"command": "listen-reference"}`), and
  `listen-streaming` plays both as Spotify would. Only heard in their studio, never bounced.
- Don't copy its loudness blindly. Its master was made for its music, and streaming turns it down to
  the same level as everything else anyway.

## translation

A mix is heard on phones, earbuds, laptops, cars and single speakers far more than on studio monitors.

- Mono: phones held upright, many Bluetooth speakers and some venues play one channel. Parts that are
  out of phase, widened too far or copied and delayed can drop or vanish. `measure` `mix` says what
  summing to mono loses (under 1.5 LU is usual), and `tracks` which parts lose the most.
- Small speakers (phones, laptops) play little below about 200–500 Hz. A bass line and a kick need
  something higher (the click of a kick at 2–5 kHz, the bass's harmonics) to be heard there.
  Saturation on the bass adds harmonics.
- Earbuds sit close and make harshness at 2–5 kHz and loud esses more tiring.
- Cars add bass and road noise: a mix whose low end is already heavy turns boomy, and quiet details
  under about 200 Hz are lost.
- A balanced tilt, a controlled low end and a lead that stands clear survive all of them better than
  any one device's tuning.

`measure` `mix` says what's left of the mix through rough stand-ins for these (loudness against the
full mix, and its lows): losing 8–14 LU on a phone is usual for a full mix; much more means it lives
under 250 Hz. `tracks` names the parts that all but vanish on a phone. The person can hear the same
stand-ins in the studio: its Listen, on the master strip, or the studio's commands `listen-phone`,
`listen-laptop`, `listen-earbuds`, `listen-car`, `listen-mono`, `listen-side` and `listen-off`, which a
reply's buttons can run (`{"command": "listen-phone"}`). Listen is only heard there, never bounced.
