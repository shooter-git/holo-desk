# The Mixing playbook

For a mix, a master, a balance of the whole song or a match to a reference. A single wish ("the voice louder", "less
reverb on the piano") is only that: do it, measure it, stop.

You measure; you don't hear. Measuring finds faults and proves moves. It can't tell a good mix from a dull one, and it
knows no style. So the style comes from three places, in this order: **what they asked for, the reference they chose, the
song as you found it.** A buried voice, a wash of reverb, a pumping pad, a wall of guitars, a quiet master: each is right
somewhere. Where none of the three says otherwise, it stays.

If they asked for "a better mix" and nothing more:
- **with a reference**, better is closer to it, by what the check says is OFF;
- **without one**, the mix they have is their taste. Mend what is at fault, and make room only where a part that matters can't be
  made out. The balance, the lead's level, the width, the tone and the loudness stay as you found them, also where you'd
  have chosen otherwise. Then offer the rest instead of doing it: two or three changes this song could take, each in the view
  as a next request they can press (`{"button": "Voice further forward", "do": {"ask": "…"}}`), with the place to listen to. A short list of
  faults is a good mix, not a reason to look for work.

## 1. Look

- The conversation (what they asked for before, what they praised), the song, its groups, plugins and automation.
- The reference, if there is one: an attachment, or a muted track of the song. An older bounce of this same song isn't one, unless
  they say so. The lead: the voice, or what carries the tune.
- `measure` `parts`: who plays where, doubles, what the faders already do. Automation that was there is theirs: move it only for
  something on your list.
- `measure` `check` with `track` (the lead's track or bus) and `against` (the reference, only if they chose one). FAULT is
  wrong in any style. OFF is away from their reference. NOTE is how it is.

Write yourself a short list: the faults, what they asked for, and, with a reference they want to match, what is OFF.
That list is the job.

## 2. Work from the parts up

Mend each thing where it's made: the part, then its group, then the section. The master repairs nothing.

**Take out before you put in.** Two plugins undoing each other, the same range cut three times, a limiter in the middle of a
chain: take the needless one out. Before adding an EQ, find the ones already there and change one of those; small cuts add up.

**Level before EQ.** A part that covers another is usually too loud, or playing while the other should be heard. Turn it down
a little, or ride it. A quiet part raised more than 3 dB changes what the song sounds like, not only its balance.

**A place for each part.** Parts are told apart by level, by range, by side and by distance. Where two that should be heard
apart share one (`Ranges shared` in the check; `measure` `tracks` with `track` and `against`), change one of the four, the least that does it:
- range: 2–4 dB out of the one that matters less, where the other lives, best only while it sounds (Dynamic EQ, side chain);
- side: pairs and doubles panned apart, mirrored;
- distance: sends of its own to the shared rooms, the near part dry, the far one wetter and a little lower (`measure` `depth`).
Parts meant to blend stay blended.

**Useless lows and ringing.** A low cut a little under the lowest note a part plays, never into it. A frequency that
rings while the notes change, cut narrow. If it moves with the notes, it's the music.

**The lead keeps its own sound.** Everything you do to its tone, track and bus together, stays within 3 dB of how it began.
Make its room in the parts around it. Uneven words or notes: ride them before you compress them.

**Width comes from parts that are really two.** A detuned or delayed copy laid over a voice or a hook phases: hollow, and gone on
one speaker. On a bed, a little.

**Everything can move.** Sends, pans, filters, width and effects take automation as faders do. A room that opens for one
section, an echo on one word, a filter that clears the way: often a better answer than one setting for the whole song. A
part that steps back finishes its phrase first.

## 3. Every section

A move made for one section belongs in every section of its kind, and in no other: automate it, or keep it to parts that only
play there. Go through the song from its first bar to its last. Check the section you worked on with `from` and `to`; the
whole song three times in all: at the start, when the sections are done, at the end.

## 4. The master

Start when the mix is right without it. Small moves: a broad EQ of 1.5 dB at most, a limiter last, its ceiling at −1.5 dB.

**How loud** is theirs: what they asked; or within about 4 LU of their reference, loudest part against loudest part; or as loud
as you found it. A streaming service's −14 is where it plays songs, not a number to master to.

**Distortion is the limit**, and it's read at its worst quarter second, not on average. Fills and rolls hit the master hardest. When
one distorts: turn down the one part that plays there, over that bar. Turning the whole mix down for a moment is heard
as the song ducking, and more limiting makes it worse.

**What they hear is what they get**: unless they set a number for bounces themselves, `finish_master` `lufs` is what the check
says the whole song plays at.

## 5. Finish

Check the whole song once more: your own changes leave no damage behind (a phrase cut short, a hollow voice, new distortion).
In HO[LO]'s own agent `finish` waits until that's so.
Then stop, also when something on the list is left: say which, and why. In the reply, what they'll notice, in musical words. In the
view, play buttons for before and after, at the places where their ears should decide. Where taste could go two ways, make
both (`version` with `"back": true` keeps one and puts the song back as you found it) and let them choose.
