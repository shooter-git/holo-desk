<p align="center"><img src="docs/images/banner.jpg" alt="HO[LO] Desk: a studio for writing, recording and mixing music. Headphones On [Lights Out]." width="100%"></p>

<p align="center"><b>A music studio that runs in your browser.</b><br>Write a song, play it on your keyboard, record your voice or your guitar, mix it with HO[LO]'s plugins or your own, and print the score:<br>on your computer, your tablet and your phone, with nothing to sign up for.</p>

![HO[LO] Desk playing a song: the tracks under the song's sections and chords, one track's channel strip on the left, and its notes in the Piano Roll below](docs/images/studio.jpg)

## What it is

HO[LO] Desk is a digital audio workstation, the kind of program music is made in, built to run in a
web browser. You start it on one computer of your own, and then open it like a web page: on that
computer, or on any other device you own.

- **Free and open source.** MIT licensed. No account, no subscription, no ads, and nothing is sent anywhere.
- **Yours.** It runs on your computer, and your songs stay in a folder there.
- **A whole studio.** Tracks, a Piano Roll, a score, a step sequencer, audio recording and a mixer, with
  60 plugins of its own (each with a window you'll want to touch), 90 built-in synths and 66 free sample
  packs, from concert grands to a full orchestra and about twenty drum kits.
- **Your plugins too.** VST3, CLAP, Audio Units and LV2 instruments and effects play in HO[LO]: the ones
  on the computer you play on, or the ones on another computer of yours, served over your network.
- **Familiar.** It's laid out the way desktop studios are, with a key for each window, so if you've
  used a studio before you already know where things are.
- **On every screen.** The same studio on a desktop, a tablet and a phone, and your phone can be its
  remote control.
- **With a helper, if you want one.** You can ask for things in plain words, typed or spoken ("write a
  counter-melody for the clarinet", or hum it) and an AI agent does them in your song. It's off until you
  turn it on, and the studio is complete without it.

**Jump to:** [A look around](#a-look-around) · [Is it for you?](#is-it-for-you) · [Install it](#install-it) ·
[Reference](#reference)

## A look around

Every picture here is the real studio playing "Night Window", the demo song that comes with HO[LO]
(for the plugin windows, with a few more plugins put on its Stereo Out).

### Write

A song is a stack of **tracks**, one for each instrument, running left to right in time. Select a track
and its notes open in the **Piano Roll** underneath: each colored strip is a note: higher up is higher in pitch,
and a longer strip is a longer note. Drag notes where you want them, stretch them, draw new ones, set how hard each is
played, and undo anything. That's the picture at the top of this page: above the tracks are the song's
sections (Intro, Theme) and its chords, each track wears an icon and a colour for what it plays, and the
cellos and the bass are kept together under one header, a **track stack**. Press <kbd>F</kbd> (or the
button at the end of the editor's bar) and the Piano Roll has the window to itself, the tracks out of
sight; the Score and the Mixer do the same, and <kbd>F</kbd> again brings the tracks back under it. The
control bar's **Tracks** button, beside Piano Roll and Mixer, gives the tracks the window to themselves.

Write for real players. A string section plays **pizzicato, spiccato, tremolo, staccato, marcato or
fortepiano** on the notes you choose, and **Legato** slurs a phrase into one bow. **Shape** turns a part
you played legato or staccato, humanizes it, strums a chord up or down, or swells and fades it, in one
step. The **Tempo lane** draws the song's tempo over the bars: a rit. that slows into the last chorus, an
accel. into the bridge, a new time signature, all played as written, with the metronome and the grid
following along.

You don't have to click notes in. Plug in a MIDI keyboard or drum pads and play, type on your computer's
keyboard, or tap the keys and pads on a touch screen, and record what you played with a metronome and a
count-in. Forgot to press Record? **Capture** (<kbd>Shift R</kbd>) keeps what you just played anyway.
Any knob, fader or button on your controller can move the studio's: right-click a control, choose
**Learn MIDI control**, and touch the hardware.

### Program the drums

Select a drum track and choose **Steps** beside Piano Roll: the same notes as a drum machine shows them.
A row for each piece of the kit, a step for each sixteenth, a page of bars at a time. Tap a step to
light it and hear it, drag along a row to paint a run of them, drag a lit step up or down for how hard
it's hit. While the song plays a light runs along the steps and what's struck jumps. Or put the
**Session Drummer** on the track to play along in one of ten styles, with fills, then **Turn into notes**
to make its part yours to edit here.

![The Step Grid: the drum part as rows of steps for the kick, the side stick and the hats, while the song plays](docs/images/steps.jpg)

### Read it as a score

Press <kbd>N</kbd> and the same notes are sheet music. The score and the Piano Roll are two views of one
song: change a note in either and it changes in both. You can write the way you would in a notation
program (type letters and note values, play them in, or click on the staff), add dynamics, slurs,
lyrics, chord symbols, tempo marks and repeats, and print the full score or each player's part. The
markings play as they read: a rit. slows down, a fermata holds, **pizz.** plucks and **arco** bows again.

![The whole song as a score: piano, pad, cellos, upright bass and vibes on their staves, with chord symbols above](docs/images/score.jpg)

Already have the music on paper? **Scan** it: photograph a page with your phone, or open a PDF, and
HO[LO] reads it into the song, then shows each line of the page above the bars it became so you can
check it. Scores also come and go as MusicXML, to and from MuseScore and other notation programs.

### Record

Audio tracks record a microphone, a guitar or anything else through your audio interface, or take the
audio files you drop on them. An armed track shows its input's level, and with monitoring on you hear
yourself through its effects while you record, then the take when you play it back. Trim a take, fade
it, change its length without changing its pitch, and even edit a recording note by note: nudge a sung
note that's flat, straighten its drift, move it in time. Turn any recording into an instrument with the
**Sampler**: play it across the keys, or slice a drum loop at its hits and play the slices from the pads.

### Mix

Every track has a channel strip: its instrument, its effects, how much it sends to shared reverbs, where
it sits left to right, and a fader. There are 60 plugins built in (equalizers, compressors, reverbs,
delays, tape, vinyl and valve colours, a pitch corrector, a vocoder, an amp, a drummer that plays along),
and anything you can turn can be **automated**: drawn as a line that moves it through the song. Or ride it
and it's written: set a track's **A** button to Touch, Latch or Write, move its fader, pan, sends or a
plugin's knob as the song plays (with the mouse, a finger, or a knob on your MIDI controller), and the
move becomes its automation.

![The Mixer filling the window while the song plays, the vibes' Tape Delay open with its reels, and the orchestral palette in the Library on the right](docs/images/mixer.jpg)

Mix the way a console does. A compressor can duck the bass under the kick (twelve plugins listen to
another track through a **side chain**). Group tracks in a stack and give it a **level**, a VCA fader
that turns the whole section down and keeps it as wet as it was, or send it through a bus for one chain
of effects. **Console Warmth** gives every channel an analog console's colour at once, from tape to
valves, with no jump in level. On Stereo Out, **Listen** plays the mix as a phone speaker, earbuds or a
car would, and **A/B** swaps in a released song you like at the same loudness. A track too heavy for a
phone or an old laptop can be **frozen**: rendered once and played back light, its fader still live.

On the right is the **Library**, where sounds come from. **Palettes** are ready-made sets for a style
(a symphony orchestra, a felt piano with strings, a gamelan, cinematic synth-pop): click a sound and it
arrives on a new track with its effects and its room already set. The sampled instruments are free
libraries HO[LO] downloads when you ask for them, and you can import your own. When the song is done,
<kbd>Ctrl B</kbd> bounces it to an audio file (a 24-bit WAV, or FLAC: the same sound in about half the
room), and **Export stems** gives a file for each track or each stack, ready for a mixing engineer.

### Windows you want to touch

Every plugin opens a window of its own, laid out as the gear it's modelled on: a console, a rack, a
plate or an amp, with its knobs, switches, lamps and drawbars rendered in 3D. Tape reels turn while the
song plays, a record spins, a valve glows as Console Warmth drives it. Most draw what they hear (the
gain coming off, the curve a filter is sweeping, the spectrum before and after an EQ), and every one has
presets in a strip under its name. Every sampled instrument opens one too, with a picture of the instrument laid out
from measured photos of a real one, and its tuning, its ring and its microphones.

![Plugin and instrument windows: the Precision EQ, Tape Color and Bus Compressor on Stereo Out, the cellos', clarinet's and vibraphone's windows, and the vibes' Tape Delay](docs/images/windows.jpg)

### Your own plugins, on any of your computers

Run [HO[LO] Engine](#play-it-in-a-few-milliseconds-holo-engine) (the installer brings it) on the
computer you play on, and the plugins installed there are in the studio: **VST3, CLAP, Audio Units**
(macOS) and **LV2** (Linux), instruments and effects, first in the instrument picker and in a Mixer
strip's plugin menu. Each one runs in a process of its own and adds no buffer of latency, so a plugin
that crashes takes only itself down (**Restart** brings it back). Its own window opens from its slot;
HO[LO]'s window for it lists every parameter by name, for automation, MIDI learn and the agent. Its sound
is kept with the song, and undo brings back the sound before. VST 2 plugins play through an add-on,
[holo-vst2](https://github.com/shooter-git/holo-vst2).

**Plugins on another computer.** The studio PC with all your plugins doesn't have to be the computer
you're sitting at. Start HO[LO] Engine there with `--serve` and your HO[LO]'s address, approve it once in
the studio, and its plugins are in every studio of that HO[LO], grouped under that computer's name.
They play live over your network or your tailnet, a little ahead so the song stays in time; their
windows show inside the studio, where your clicks, drags and keys go to them; and their tracks freeze
there. One line installs HO[LO] Engine on its own on such a computer, and starts it serving whenever you
sign in.

**Take the song anywhere.** Freeze a plugin track and its render plays wherever that plugin isn't: the
laptop on the road, the phone on the couch. Bounces and stems render plugin tracks on the computer that
has them, and a plugin with several outputs keeps every one. [Installed plugins](docs/plugins.md) has
the details.

### On your phone

The studio isn't a cut-down "mobile version" on a phone: it's all there, rearranged for a small screen
and a finger. Tracks, the Piano Roll, the Step Grid, the score, the mixer, the Library, and a keyboard
and drum pads to play.

<p align="center"><img src="docs/images/phone.jpg" width="820" alt="HO[LO] Desk on a phone: the tracks, the Piano Roll and the touch keyboard"></p>

Held sideways, the Mixer is a row for each track, its fader lying across the screen, and its plugins,
sends and output a tap away under it:

<p align="center"><img src="docs/images/phone-mixer.jpg" width="820" alt="The Mixer on a phone held sideways: a row for each track with its mute, solo, automation and record buttons, pan, a long fader with its meter, and its plugins"></p>

A phone has less memory than a computer, and HO[LO] minds it: recordings play from the phone's own
storage a little at a time, a song too big for it is asked about before it loads (freeze the heaviest
tracks, or leave them out on that device), and a bounce is made on the computer that runs HO[LO] and
handed to the phone when it's ready.

A phone can also be **HO[LO] Remote**: prop it by your instrument and it drives the studio on your
computer's screen. Play, stop, record, Capture, pick a track, ride its fader (in Touch, the ride is
written as automation), jump to a marker.

<p align="center"><img src="docs/images/remote.jpg" width="820" alt="HO[LO] Remote on a phone: the tracks, their faders, and the song's markers"></p>

### One studio, all your computers

HO[LO] runs on one computer, and every other device of yours opens it like a web page: over your own
[Tailscale](https://tailscale.com) network (**Settings › Other devices** walks you through it) or your
local network. Your songs and samples live in one place, and each device plays them itself:

- **The laptop you play on** plays the studio with its own sound and MIDI, through HO[LO] Engine for the
  shortest time from key to ear, and keeps working if the network drops, saving when it's back.
- **The studio PC** serves its installed plugins to the others (above).
- **Your phone** is the studio, the remote, or both.
- **An iPhone or iPad's keyboard** reaches the studio through network MIDI.
- **A project on another computer** (a game you're coding, say) links its music folder to the studio
  with `holo link`, and Send writes your edits back into it.

Songs travel too: **Songs › Export › Song file** puts a song, its recordings and the samples of your own
it plays into one `.holo` file, to open on another HO[LO].

### Ask for it in plain words (optional)

HO[LO] has a command bar (<kbd>Ctrl /</kbd>) where every command, track and marker is found by name.
If you turn the **agent** on, it also takes requests in plain words, in a panel that slides out beside
the studio, and an AI agent carries them out in the open song: write a bass line, harmonize a melody,
fix what's muddy in the mix (it measures before and after, as an engineer would), read a scanned page.

You can **say it** instead of typing it, and sing the tune in the middle: "add a vocal track to the
second verse with this melody, *mm mm mm*, then two harmonies under it". The words are written out on
your own computer (or by a service on your own key), and what you hummed goes into the song as notes, in
its key and on its beat.

![A request and the agent's reply in the dock at the right of the studio: three clarinet counter-melodies in a table, each with a play button, and a button to hear the song without the clarinet](docs/images/agent.jpg)

This is a real request and its real reply. The agent wrote three clarinet lines, kept one in the song
(its notes are in the Piano Roll underneath) and laid out its own controls for what comes next: a table
of the three versions, each with a play button, and one to hear the song without the clarinet. The line above the conversation says what is doing the work and how
much of that account's allowance is left. What matters about it:

- **It's off by default**, and while it's off nothing in the studio mentions it.
- **It uses an AI subscription you already have, or an API key**: your own Claude Code, Codex, Grok Build (Cursor) or
  Antigravity, installed on the computer that runs HO[LO] and signed in as you, on its plan; or, for
  Claude Code, Codex and Antigravity, an Anthropic, OpenAI or Gemini API key you add in Settings › Agent,
  kept on that computer only. You choose which each uses, and when one runs out the conversation offers
  the other. HO[LO] has no AI service of its own.
- **It can only touch the open song.** No files, no shell, no web. Everything it does for one request
  is a single step you can undo.
- **You press play.** It doesn't start playback or move your view unless that's what you asked for.

On a phone the conversation gets a page of its own, and the controls from the last reply stay within
reach above the transport while you listen:

<p align="center"><img src="docs/images/phone-agent.jpg" width="560" alt="The agent on a phone: the song's conversation as a page, and the reply's play buttons kept above the transport"></p>

If you work in a terminal, the `holo` command and a Claude Code skill do all of this from there too.
[More about the agent](#the-agent-and-the-holo-command).

### Music for experiences

HO[LO] calls anything whose music is made in it an *experience*: a game, an app, a film, a podcast, an
installation, a website. If you're building one whose music is code, HO[LO] can be its studio. A piece goes
from the experience into HO[LO] and your edits go back, and `holo init` gives a new one its songs folder
and a pinned copy of HO[LO]'s engine, so it builds its own music, sample for sample as the studio plays it,
with or without HO[LO] Desk installed. `holo init` works from an installed HO[LO], in Docker and from a
checkout alike ([how](docs/creations.md)). The experience can be on another computer than the studio:
`holo link` there offers its songs to the studio, and Send writes them back into it
([how](docs/creations.md#making-an-experiences-music-on-another-computer)).

Use HO[LO] from Codex, Claude Code, Cursor or any MCP app: `holo mcp` ([how](docs/agent.md#from-other-apps-holo-mcp)).
A coding agent in an experience's repository can then make, send and build its music: [an experience's music, start to finish](docs/experiences-with-mcp.md).

## Is it for you?

**A good fit if you**

- want a free studio to write, arrange, record and mix songs, and don't want an account or a subscription;
- write for real instruments (piano, strings, orchestra, band) and want notation and a studio in one place;
- have plugins you love and want them in a studio you can open from any device;
- want the same song on your desktop, your laptop, your tablet and your phone;
- can paste one line into a terminal to install it (Windows, Linux), or run a few commands (macOS, Docker);
- make music for a game, an app, a film or a website and want it built from source, reproducibly.

**Probably not if you**

- want your installed plugins on an iPhone or iPad alone: they play on a computer running HO[LO] Engine
  (a phone plays a frozen track's render);
- want a website to sign in to: there isn't one, you run HO[LO] yourself;
- need a double-click installer: installing is one line pasted into a terminal (Windows, Linux), or Node.js
  or Docker and a few commands (macOS);
- want to work on one song with other people at the same time: HO[LO] is one person's studio on all
  their devices.

**What you need:** a computer to run it on (Windows or Linux: the installer brings everything it needs;
macOS: Node.js 24 or Docker), a few GB of disk for the sampled instruments, and a current browser. Chrome, Edge and Firefox can use a USB
MIDI keyboard; an iPhone or iPad reaches one over network MIDI. Headphones recommended, lights optional.

## Install it

**On Windows or Linux, paste one line** into a terminal. It installs HO[LO] for you alone, with no
administrator, and keeps it up to date:

```powershell
# Windows, in PowerShell
irm https://github.com/shooter-git/holo-desk/releases/latest/download/install.ps1 | iex
```

```sh
# Linux (with curl, or wget where there's no curl: a fresh Ubuntu has only wget)
sh -c 'if command -v curl >/dev/null; then curl -fsSL "$0"; else wget -qO- "$0"; fi | sh' https://github.com/shooter-git/holo-desk/releases/latest/download/install.sh
```

It downloads Node, HO[LO] Desk and HO[LO] Engine into a folder of its own (`%LOCALAPPDATA%\HOLO` on
Windows, `~/.local/share/holo` on Linux), and keeps each one only if its checksum is the release's. Then it:

- starts HO[LO] when you sign in to that computer, and HO[LO] runs while you're signed in;
- adds **HO[LO] Desk** and **HO[LO] Engine** to the Start menu (Windows) or your apps (Linux);
- opens the studio on "Night Window", the demo song. Its sample packs aren't downloaded with HO[LO]:
  the song says which it plays, and **Install** fetches them (about 1.9 GB).

Run the same line again to repair it. In a terminal (the one you installed from too, on Windows):

- `holo host status` says whether it runs;
- `holo host update` updates it now, and `holo host rollback` goes back;
- `holo host logs` shows what it did.

On Linux, a new terminal finds `holo` at once: when `~/.local/bin` isn't on your PATH yet, the installer
adds two marked lines that put it there to `~/.bashrc` (and `~/.zshrc`). In the terminal you installed
from, type it with its folder: `~/.local/bin/holo host status`.

**Updates.** It looks for a new release every 15 minutes, as the Docker setup below does. It never
switches while a studio is playing or recording, the host is making a bounce, or the agent is working.
It copies your songs' database first, and goes back by itself when a new version doesn't start.

**Uninstalling.** Use **Settings › Apps** (Windows) or `holo host uninstall` (Linux, which also takes
those two lines out of `~/.bashrc` and `~/.zshrc`). It takes the agent's workspaces and HO[LO] Engine's cache
with it. Your songs stay unless you say otherwise (`--delete-data`).

To reach it from your other devices, see [Your other devices](#your-other-devices).

**On a Mac, or from the repository** (to change HO[LO] itself), you need Node.js 24 or newer and pnpm 10
(`corepack enable`). Docker is optional (below), and the Docker setup also needs git, Node.js and pnpm:
they drive it.

```bash
git clone https://github.com/shooter-git/holo-desk.git && cd holo-desk
pnpm install
cp .env.example .env
pnpm packs install          # the sample libraries (a few GB), or install them from the studio's Library
pnpm build && pnpm start    # or `pnpm dev` while working on HO[LO] itself
```

Open <http://localhost:47800> and press **Start the studio**. There are ninety built-in synths,
so something plays before any pack is installed. Scanned sheet music is read by recognition
engines that run in Docker: with Docker on this computer, the server fetches them (a few GB) and starts
them the first time a scan needs them (`pnpm omr off` if you'd rather not).

**In Docker** (the server, the built studio and your data in `./data`), from the image CI publishes, with
the checkout above:

```bash
cp .env.example .env
pnpm run update             # pull ghcr.io/shooter-git/holo-desk:stable and start it (or: pnpm run update main),
                            # with the recognition engines that read scans beside it (pnpm omr off: without)
pnpm run autoupdate on      # then it keeps itself up to date (Linux: a systemd timer, as you)
pnpm run runner-service on  # and the runner, for creations' renders and the agent (Linux: a service, as you)
# on a server nobody stays logged into, once: the timer and the runner keep running after you log out,
# and start at boot (without it, systemd stops them at logout and waits for your next login)
sudo loginctl enable-linger "$USER"
```

Install sample packs from the studio's Library (**More packs → Install**; browse them at
[HO[LO] Packs](https://github.com/shooter-git/holo-packs)). Every image is published by
CI with a signed record of what built it: `stable` and the version on each release, `main` on every
change merged, `sha-<commit>` always. The timer looks every 15 minutes and never restarts HO[LO] while a
studio is playing or recording, the host is making a bounce, or the agent is working on a request; an
open studio offers to reload when its host has been updated. Songs
and packs live in `./data`, outside the image, so an update never touches them. Before a new version
starts, the songs' database is copied to `data/backups` (the last three kept, and nothing else you keep
there is touched; with no room on the disk the update says so and goes on), and a version that doesn't
start, or doesn't answer within three minutes, is undone:
HO[LO] goes back to the one before, and waits for a newer one (`journalctl --user -u holo-update` says
what happened; `pnpm run update` tries again by hand). A copy is only ever put back by hand: stop
HO[LO] (`pnpm down`), put it in `data` as `holo.db`, with no `holo.db-wal` or `holo.db-shm` beside it,
and start it again. An update also moves this
checkout to the code of the image it started (a release's tag, or main's head), so its compose file, its
tools and the runner match the server, and starts the runner again. `pnpm run update` takes a checkout on
main along (it's then on no branch, and follows); a checkout on any other branch, or with changes or
commits of your own, is your work and stays as it is. (A checkout older than v0.7.2 doesn't move itself
yet: bring it up to date once.)

To run your own changes instead, `pnpm run up` builds from this checkout (`holo-desk:local`); automatic
updates wait until you `pnpm run update` again.

## Reference

Everything below is the detail: what's in the box, how to reach HO[LO] from your other devices, how to
set up the agent, the sample packs, the key commands, and how the repository is laid out.

- [Everything it does](#everything-it-does)
- [Your other devices](#your-other-devices), and [a studio, a screen and a remote](#a-studio-a-screen-and-a-remote)
- [Play it in a few milliseconds: HO[LO] Engine](#play-it-in-a-few-milliseconds-holo-engine), and [your installed plugins](docs/plugins.md)
- [The agent and the `holo` command](#the-agent-and-the-holo-command)
- [Sample packs](#sample-packs)
- [Key commands](#key-commands)
- [Development](#development)
- [Privacy and security](#privacy-and-security)
- [Made with HO[LO] Desk](#made-with-holo-desk)

## Everything it does

- **Write and edit.** Tracks and regions on a timeline. A Piano Roll with the keyboard down the left: drag notes to new pitches and times, stretch them, set velocities, and draw any controller (mod wheel, expression, sustain, pitch bend, aftertouch, any CC). The Piano Roll shows the song's key: its notes' rows are lit, a note outside it is hatched, and with **Snap to key** on, notes move by its steps (**Move into key** brings the strays in). **Other tracks' notes** draws the parts around this one faintly behind it, in their tracks' colors, so a bass line can be written against the chords: the tracks selected along with this one, or all of them (the chip in the roll's bar, or ⋯ on a phone; **View** turns them off). They're only to look at, and a double click on one opens its track. **Articulations**: a string section (or any instrument its pack records played other ways) plays pizzicato, spiccato, tremolo, staccato, marcato and fortepiano on the notes you choose (each where its pack records it), a Performance string section too. Choose from a note's menu, the keys 1 to 7, the **Articulation lane** (drag along a row, with a finger too) or the chip in the bar, which sets what new and recorded notes play; a note shows its articulation's letter, and only the articulations a track's notes use are loaded. **Legato** in a note's menu slurs the selected notes into one bow or gives each a bow of its own, and the Piano Roll draws a tie between the notes a Performance part will slur. **Shape** in the same menu (on a phone held upright, in ⋯) shapes a played part in one step each: legato (each note to the next), staccato, set length, humanize timing or velocity (seeded: the same each time), strum up or down, flam, swell and fade, remove overlaps, join. <kbd>←</kbd> <kbd>→</kbd> nudge the selected notes by the grid (<kbd>Alt</kbd>: a quarter of it; <kbd>Shift</kbd>: a bar), and <kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>X</kbd> / <kbd>V</kbd> copy, cut and paste notes at the playhead on the selected track. The same keys copy regions, recordings and MIDI alike: with none selected, <kbd>Ctrl</kbd>+<kbd>C</kbd> takes all of the selected track's, and <kbd>Ctrl</kbd>+<kbd>V</kbd> on another track puts them there at the same places, so a whole part plays on another instrument, its articulations as that instrument has them. Selected regions go to the playhead (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>: the places they came from), and into another song too. A track's menu, a region's and an empty lane's have the same (a right click, or a finger held there). A region dragged to another track moves there, or with <kbd>Alt</kbd> a copy of it does; let go of there by a finger, it asks: **Move here** or **Copy here**. Quantize (all the way to the grid or part of it, straight or with a swing), transpose, split, repeat, undo everything: the undo history is a menu you can step back through, and it's kept across a reload. **Transpose song…** (the command bar, or **Change key…** in the control bar's key menu) moves the notes, the key and the chords together: every pitched track's notes (drums stay where they are), the key and its changes, the chord symbols spelled for the new key, and the key a Harmonizer, Scale Quantizer, Chord Trigger or Pitch Correction is set to, by semitones or into a chosen key, in one undo step. It shows what it will move, what it leaves alone and any notes it would put out of an instrument's usual range before you apply it, and it can shift a sung or played line in a recording too, as the Notes view does. The **Arrangement lane** (View, off to begin with) shows the song's sections as blocks, each from a marker to the next: click or tap one to go to it, drag one to move its bars, everything in them with it, or repeat, split, rename, cycle and delete from its menu (a right click, or a finger held on it). The menu also lists the song's sections, to go to any of them, the ones off the screen too. The **cycle** is drawn on the tracks' ruler: drag along its top half, or on a phone hold a finger on the ruler, then drag. While it's on, Play starts at the top of the cycle every time, Record too, and Stop pressed twice goes back there (the cycle shows teal). Right-click the Cycle button (or hold a finger on it) to have Play start where the playhead is instead (the cycle shows yellow). The choice is kept on each device. The **Chords lane** (View, off to begin with too) shows the song's chord symbols over the tracks: click an empty beat to write one, click one to change it, drag it to another beat. The **Tempo lane** (View, off to begin with as well) draws the song's tempo as a line over the bars, with its time signatures at their bars: double-click a beat (or tap it) to write a tempo change there, drag a change up or down for its tempo and sideways to move it, and drag the handle at its right end to make it gradual, a rit. or an accel. that plays as written. Its menu (a right click, or a finger held on it) has the rest: its words ("Allegro", "a tempo"), its metronome mark, a time signature from its bar. Recordings keep their time as the tempo changes around them. The control bar shows the tempo and time signature where the playhead is, and every editor's grid follows each bar's own time signature. Each track shows an icon for what it plays and takes its instrument's colour (drums red, bass brown, keys yellow…); **Icon and color…** in its menu chooses others. **Comments…** in a track's menu keeps notes with it, such as the microphone it was recorded with or the room it was recorded in; a track that has some shows a small mark after its name, and the song's own comments are in its ⋯ menu in Songs. **Duplicate** a track from its menu or with <kbd>Ctrl</kbd>+<kbd>D</kbd> (several selected: all of them), with its parts or without them for a double take on the same sound; a copy has the same instrument, effects, sends and settings, and a stack's menu duplicates the stack with its bus. Drag tracks into a new order, and **Make inactive** the ones you aren't using: they stay in the song, but nothing is loaded or played for them. **Freeze** a heavy track from its menu, or a stack's tracks from the stack's menu: the host renders its instrument and effects once, and it plays that render instead, light on a phone or tablet's processor, with its fader, pan, sends and mute still live. Edit a frozen track and it plays live again at once, marked out of date, until you freeze it again.
- **Track headers and View.** A track's header has its name, mute, solo and record, a volume slider and a pan knob, and its icon switches the track on or off; its menu (a right click, or a finger held on it) starts with Mute and Solo. **View** (the eye in the control bar, and Settings › View) chooses what the studio shows on this device: parts of the track headers, of the mixer's strips and of the control bar, region names and contents, grid lines, markers, inactive tracks, and five things that are off to begin with: track numbers (in the Mixer too), the Arrangement lane, the Chords lane, the Tempo lane, and Stereo Out pinned at the left.
- **Track stacks.** Tracks that belong together go under one header: right-click a track for **New stack with this track** (<kbd>Ctrl Shift D</kbd>), **Add to** a stack or **Move to** another, or drag a track under a stack's header, among its tracks, or back out (held over a closed stack's header, it goes in). Select several tracks with <kbd>Ctrl</kbd>-click (<kbd>⌘</kbd> on a Mac) or <kbd>Shift</kbd>-click, or on a phone with **Select more tracks** in a track's menu and a tap on each: the menu of any of them stacks them all at once, puts them all in a stack or takes them all out. A new stack takes the colour most of its tracks share, and its tracks shades of it; **Color…** in its menu chooses another. The header's arrow folds the stack away (on this device: a phone can keep a big song folded while the desktop has it open), its M and S mute and solo its tracks together, its on/off switches them all off, and its lane shows their parts as thin strips. **Mix through a bus** makes it a summing stack: a bus named after it, the tracks routed there, and the bus's fader on the header, for one level and one chain of effects for the group. Every stack also has a **level**, a VCA fader for its tracks: it turns them all up or down on top of their own faders and automation, without moving them, and their reverb and delay sends come with it, so a group pulled down stays as wet as it was. It's a folder's fader on its header, and every stack's on its tab in the Mixer. A stack never changes what you hear by being one; whenever a track's output changes (into a stack's bus, back to Stereo Out) the studio does it in that same step and says so, and **Unstack** leaves the tracks where they are, playing as they did. Drag the header to move the whole stack. In the **Mixer** a stack has a narrow tab before its strips, with the same arrow, its level's fader, M and S, and a closed stack's strips are folded away there too; **HO[LO] Remote** shows the stacks in its Tracks and Mixer tabs and folds them on its own.
- **Step Grid.** A kit's part as steps (**Steps**, beside Piano Roll, on any drum track; on a phone it's the editor's tab). Rows are the kit's pieces by name, the ones the part plays and the kick, snare and hats always (**All pads** for the rest); a pad's name plays it. Tap to light a step, drag along a row to paint or erase, drag a lit step up or down for its velocity (on a touch screen, rest a finger on it first), right-click or hold for Ghost, Soft, Normal and Accent. A step is as full and as bright as it's hit hard. Each row's ⋯ fills every step, every other, on or off the beats; spreads 3, 5 or 7 hits evenly over the bar (a Euclidean rhythm); shifts the row a step; varies how hard it's hit; or lets you type it as a line (`x...x...x.o.x...`). **Swing** pushes every other step late, from a touch to a hard shuffle, and the page's ⋯ copies its bars on to the next ones. The grid is 1/8 to 1/32, or triplets, and a page holds one, two or four bars, as many as the window has room for; the strip above shows the whole part bar by bar. A lit step is a note of the track, nothing more: one played a little early or late shows where it really is and isn't moved by being looked at, and the Piano Roll and the Score show the same part. From the keyboard, arrows move over the steps, Enter lights one or puts it out, 1 to 4 set how hard.
- **Play it live.** USB MIDI keyboards and drum pads through Web MIDI, delivered to the audio engine through shared memory: a key you press sounds in the next 128-frame block. You can also play the computer keyboard (Keyboard Piano) or the touch keyboard (one row of keys or two) and drum pads on a phone. Record with count-in, cycle and metronome, or don't: **Capture** (<kbd>Shift R</kbd>, the dashed circle beside Record, or a finger held on Record) keeps what you just played anyway, pedal and bends included, on the track that sounded it. A phone's Play tab offers **Keep** once something was played. The metronome's sound and volume are a right click on it away (or Settings › Metronome), and a tempo can be tapped in. For the shortest time from key to ear, run [HO[LO] Engine](#play-it-in-a-few-milliseconds-holo-engine) on the computer you play on. **MIDI learn** turns a controller into a mixing desk: right-click a fader, a pan, a send, a plugin's knob or switch, a stack's level, Play, Stop or Record (or hold a finger on it) and choose **Learn MIDI control**, then move a knob, a fader or a button. The song keeps its own (this synth's cutoff on the Lead track); the studio's work in every song on that device (the selected track's volume, pan and sends, the open plugin's first eight settings, Stereo Out, Play, Stop, Record, Cycle, the next and previous track). **Settings › MIDI › Controls** lists them all, each with its range, Invert, Pickup (a knob takes the control only once it has passed where it is, so nothing jumps), endless encoders and buttons (toggle or momentary); a mapped message moves the control and isn't played, unless you tick **Also play it**. A learned control moved as the song plays records automation like the Mixer's do.
- **Scores.** Any track as notation (press <kbd>N</kbd>): the score and the Piano Roll are the same notes, so an edit in either shows in both. Write by typing letters and note values, playing a MIDI keyboard, or clicking on a staff; edit as in a notation program (drag a note up or down, give it a sharp, flat or new value, copy and paste, from the keys, a right click, a long press or a touch screen's tools); add dynamics, articulations, slurs, lyrics, chord symbols, tempo marks (a metronome mark, Allegro and the like, rit., accel., a tempo), repeats and endings, D.C. and D.S. jumps, guitar tab and drum parts. Markings sound as they read (a rit. slows down, a fermata holds), and playback follows the repeats: on a string section, **pizz.** and **arco** (and trem., spicc., marc.) play its pizzicato and bowed samples, a tremolo written on a note plays its tremolo samples, its staccatos can play its spiccato (the part's choice, in the Palette's ⋯), and slurs make a Performance part's notes one bow. Notes put on an articulation in the Piano Roll show its word in the score. MusicXML goes in and out (MuseScore and other notation programs), and the full score or each part prints, or saves as a PDF.
- **Scan sheet music.** Photograph a page with your phone or open an image or a PDF: HO[LO] straightens it, finds the systems and shows each line of the page above the bars it became, for a quick review. Open-source recognition engines (Audiveris and homr, on by default) read it into the song as one undo step, and read it again to flag the bars where they differ from what's written. The agent, if you turn it on, can read it too.
- **Record and edit audio.** Audio tracks record a microphone or an instrument through an audio interface (lined up with what you heard, using this device's measured round trip), or take WAV, FLAC, MP3, Ogg and AIFF files dropped on the tracks. Trim from either edge, drag fades, set gain, normalize, and time-stretch without changing pitch (Alt-drag a region's end) in the tracks area or the Audio Editor. The Audio Editor's **Notes** view shows a recording as the notes in it, each one editable: its pitch, drift and vibrato, the glide into it, its formant, level and timing, split, joined, or pasted over with another note's sound. **Match the song to this recording…** (a recording's menu, or the notice when you bring one in) reads its tempo, where its bars begin and its key, and sets the song to them in one step: the recording lines up with the bars and keeps its sound, your other recordings keep their time, and notes keep their bars. It gives half and double the tempo to choose from, says when something was played freely, and tells you if the recording is tuned away from A = 440.
- **Mix and automate.** Channel strips with instruments, MIDI effects, audio effects, sends, buses, pan, faders and meters. **Copy** an effect or a whole chain from a plugin's menu and **Paste** it on another strip, in this song or another (the clipboard lasts the session on each device), over a plugin or in place of a chain, its automation too if you ask; on a computer, drag a plugin to another strip to move it, or <kbd>Alt</kbd>-drag to copy it. Put a channel on a **Stage**: a near seat and a far seat, each with its own rooms and depth, and a Distance that moves it between them. Automation lanes (press <kbd>A</kbd>) draw how volume, pan, mute, sends, distance and any plugin parameter move through the song, in straight lines or smooth curves, sample-accurately; a track on the Performance player has its dynamics there too. Or record them by hand: a track's **A** button (on its strip in the Mixer, beside its lane, on its header while it records, and in its menu) goes from Read to **Touch** (a control moved as the song plays records until you let go, then the lane takes over again), **Latch** (it holds where you left it until Stop) and **Write** (every control from Play to Stop, moved or not). The mod wheel is the hand on a Performance track's dynamics, on the track your MIDI plays. While it's held you hear your hand over the lane, a red ring says it's recording, and each pass is thinned to the few points that keep its shape and is one undo step. As the song plays, faders, pans, sends and knobs show their lanes moving. HO[LO] Remote's faders record the same way: its strips show each track's mode as a letter (a tap switches Read and Touch) and, as the song plays, the faders follow their lanes. Plugin windows have presets, and their values can be typed. A compressor, a gate, the Auto Filter, the Dynamic EQ and the Vocoder can listen to another track or bus in place of their own sound (the **Side chain** menu in their window): a bass that ducks under the kick, a pad that opens to the drums, a synth that speaks with a voice. **Console Warmth** gives the whole mixer an analog console's color at once: every track after its plugins (or before them, or not at all, on its own **Warmth** row), Stereo Out and any bus only when its row says so, tape to the left of the middle (odd harmonics, rounder highs, fuller lows) and valves to the right (even harmonics too), a Tone that colors only the harmonics, and no jump in level when it's switched on or off.
- **Bounce.** <kbd>Ctrl B</kbd> renders the song (or the cycle) to a 24-bit WAV with the same engine, faster than real time, and keeps a copy with the song. Or to FLAC (**Settings › Audio › Bounce as**, kept on each device): exactly the same 24-bit samples, so the same sound to the last bit, in about half the room, and a stem that's silent for much of the song in far less. A phone or a tablet has the host make it (the same file: a big song's sounds are more than a phone's browser holds) and saves it with a tap when it's done, and any device can choose where its bounces are made in **Settings › Audio**. A song's bounces are kept with it, listed in the open song's **Export** in **Songs**, each to save again or delete. **Export stems** (**Songs › Export › Stems**, or from the bar) gives a 24-bit WAV (or FLAC: the dialog's **Format**) for each track the mix is made of, each with its own effects and its share of the buses it's sent to, in one ZIP: the host makes it, whatever the device, and keeps it with the song's bounces. Before it starts, the dialog lists the files, how big the ZIP will be, and anything that would stop them adding up to the mix (the song's finish, a limiter or a compressor that several tracks share). In a song with track stacks the stems can be **Stacks and loose tracks** instead: a file for each stack, its tracks together, and one for each track in no stack. A song can carry its **finish** (mastering to a loudness under a true-peak ceiling, with glue) and be marked a **loop**, so an experience's music (a game's, an app's) renders as it plays forever, its end ringing into its start.
- **Light on a phone.** A phone or a tablet plays recordings from its own storage, a little at a time, instead of holding them in memory (**Settings › Audio › Play recordings from** chooses on each device), with the same sound. What a device keeps looks after itself: only the songs in use (the open one, one open in another tab, the one before), one copy of each file, and what the song and its undo history can still play. **Settings › Audio** says how much is kept and has **Clear**. When a device has no room left, the studio asks: open without those tracks there, or hold them in memory.
- **Take a song to another computer.** **Songs › Export › Song file** saves it as one file (`.holo`), its recordings and Sampler files with it, and the instruments it plays from packs you imported yourself; **Songs › New › Import a file** on the other computer opens it as a new song there, puts those instruments in its Library, and offers to install HO[LO]'s packs it plays that aren't there. MIDI and MusicXML go to and from other programs: parts come in on instruments that fit them (the strings on strings, the bass on a bass, from your installed sounds, else a built-in synth, and drums on a kit), a file dropped on the tracks merges in at that bar, and an exported MIDI file says what each track plays, so other programs open it on fitting sounds too. In a terminal: `holo export-song` and `holo import-song`.
- **Real instruments.** Free sample libraries ([66 packs](#sample-packs): concert grands, a full orchestra, about twenty drum kits, guitars and basses, saxophones, gamelan, tabla, erhu and more) with every sample measured for its true pitch, level and loop. **Performance** plays a track's whole part as a real player would (dynamic layers, round robins, legato hand-overs, re-bowing, attacks that land on the beat): new bowed strings start on it, and strings, winds, brass and others whose pack measured them go on and off it with the button in the track's instrument slot, its menu or the Inspector. Its **Dynamics** lane (among the track's automation) is how hard it's played: a swell brings in the harder recordings as well as the level, drawn or ridden with the mod wheel. A piano or a drum has nothing to join, so it isn't offered, and **Glass** is a bowed-glass voice. Every sampled instrument opens a window with its picture, Tune and Decay, and a level for each microphone where it was recorded on several. **Import your own packs** as SFZ, EXS or folders of WAV files.
- **Your own samples.** The **Sampler** plays any recording in the song from the keys: across the keyboard at its own pitch, once through, or cut into slices with a key for each (**Slice at hits** finds a drum loop's hits; the Step Grid and the pads then play them). Right-click an audio region for **New Sampler track from region**, or pick **Sampler** in the instrument menu. Its window shows the recording with the stretch it plays, its loop and its slice points to drag; it has a filter, drive, reverse and its own envelope.
- **Built-in synths.** Ninety of them in eight families (keys, organs and reeds, synths, bells and glass, textures, voices, world, drums and percussion), so something always plays, with no download.
- **Installed plugins.** VST3, CLAP, Audio Units (macOS) and LV2 (Linux) instruments, effects and MIDI effects, played by [HO[LO] Engine](#play-it-in-a-few-milliseconds-holo-engine) on the computer they're installed on, each in a process of its own: their own windows, every parameter by name for automation and MIDI learn, their sound kept with the song, sounds of your own kept for any song, and moves made in their windows recorded as automation. A computer that has them can serve them to a HO[LO] elsewhere (a **plugin host**), and a song plays a frozen plugin track's render wherever the plugin isn't. VST 2 plays through an add-on. [Installed plugins](docs/plugins.md) has the details.
- **An AI collaborator, if you want one.** A [Claude Code](https://claude.com/claude-code) skill that reads the open session and writes into it as undoable steps. It harmonizes, writes counter-melodies and bass lines, sets up a live harmonizer that follows your playing, and listens to what you play and answers it. The studio's command bar can take the same kind of request too, typed or spoken, carried out by your own Claude Code, Codex, Cursor or Antigravity, once you turn that on. And `holo mcp` gives Codex, Claude Code, Cursor or any MCP app HO[LO]'s tools.
- **Round trips with your own projects.** An experience (a game, an app, a film…) whose music is code can send a piece into HO[LO] and get your edits back, and render the song itself so you can compare its own sound with the studio's, edits and all ([how](docs/creations.md)).
- **Music for your next project.** `holo init` gives a new experience (a game, an app, a film…) its songs and a pinned copy of HO[LO]'s engine, so the project builds its own music, sample for sample as the studio renders it, with or without HO[LO] Desk; `holo update-engine` moves it on when you choose. The music's sources stay private by default: versioned in a repository of their own inside the project, which the project's own repository ignores, so a public experience's repository gets only the finished music, its cues and their credits ([how](docs/creations.md#music-for-a-new-project-an-experience)).
- **Everywhere.** Desktop, tablet and phone (portrait and landscape), installable as an app, in Docker, reached by your own devices over HTTPS on your tailnet. Changes you haven't saved yet, and takes you've just recorded, are kept on the device until the host has them.

<details>
<summary><b>The 60 stock plugins</b></summary>

| | |
|---|---|
| **EQ** | Channel EQ, Parametric EQ (eight free bands, each on both sides, the middle or the side), Studio EQ (cuts to 48 dB an octave, shelves, four bells and Proportional Q; a song may give a cut's sections one by one, for an exact sound), Dynamic EQ (four bands whose gain moves with the sound, or with another track's), Passive EQ (a mastering EQ that bends like a passive one: four bands a side, boosts that share instead of adding up, a narrow shelf's dip inside its corner, stepped for recall, left/right or mid/side), Precision EQ (up to 24 bands of nine shapes and slopes to 96 dB an octave, each on both sides, one side, the middle or the side, any of them dynamic; zero latency matched to the analog curves to the top of the band, natural phase, or linear phase; an analyzer before and after) |
| **Dynamics** | Compressor, Character Compressor (Clean, FET, VCA, Opto, Table and Feedback circuits, with an output stage and a limiter; Table can follow a song's own gain curve), Multiband Compressor (four bands, each with its own compressor), De-esser, Transient Shaper (more or less of a hit's attack and of its ring), Noise Gate, Expander Gate (a gate, an expander, upward or ducking, in six styles, with hold, lookahead, a filtered side chain, wet and dry, and what it takes away to hear), Transient Softener, Clipper (peaks cut at a ceiling at once, soft or hard, oversampled), Punch Compressor (driven by its input, ratios from colour only to a wall, optical cells, Snap to keep a hit's crack, saturation, a detector with its own EQ, blend), Level Wrecker (an old PA preamp's automatic level control pushed to extremes: hits crushed, the room ridden up in the gaps, broken-up tubes; Simple and Deluxe modes), Bus Compressor (a console's mix-bus glue: stepped attack, release and ratio, Auto release that breathes, a side-chain filter, Mix and Auto Fade), Resonance Tamer (only the narrow peaks that stick out of a sound turned down, only while they sound; where it listens, mid/side, a side chain, and what it takes out to hear on its own), Limiter (with a soft knee, and a Follower mode whose gain follows the level over an attack and a release) |
| **Reverb** | Convolution Reverb (generated rooms, halls and cathedrals, or any impulse response), Shimmer, Space Reverb, Room Reverb (early reflections from a room's walls, then a tail with its own decay for the lows and highs), Smooth Hall, Envelope Reverb (its loudness drawn as an envelope: swell, sustain, hold and release, then silence, for gated and reverse sounds), String Resonance (a grand's strings ringing in sympathy, with an extended grand's bass strings) |
| **Delay** | Tape Delay, Dual Delay (each side its own note, groove, feedback and crossfeed) |
| **Modulation** | Chorus, Flanger (classic, or through zero as tape does it), Wow & Flutter, Rotary Speaker, Phaser, Tremolo (or auto-pan) |
| **Filter** | Auto Filter (a resonant filter moved by an LFO and by an envelope: the sound's own, or another track's), Orbit Filter (a rhythmic analog filter: a transistor ladder, state-variable or Sallen-Key circuit, one or two in series or parallel, moved by a synced LFO, a swung step rhythm and the envelope), Vocoder (eight to thirty-two bands: one sound speaking through another) |
| **Color** | Amp (clean, crunch, lead and bass amplifiers with four cabinets and a movable microphone), Tape Color (tape's character without its hiss: five characters, more of it the harder the sound hits, oversampled, and at Amount 0 the sound exactly as it came in), Vinyl Color (a record's: the low middle fuller, loud highs held back first, the stylus's soft edge), Curve Shaper (a curve you bend: the quiet parts lifted, the peaks rounded, each half of the wave apart), Color Box (saturation, compression in five characters and density that lifts the quiet parts, in a row, with Auto Gain), Tape Warmth, Saturation, Lo-fi |
| **Pitch** | Pitch Correction (a voice pulled to the nearest note of a key and scale, hard and robotic or natural), Pitch Shifter (by semitones and cents, with a stereo detune and an echo that climbs or falls) |
| **Tools** | Stereo Width, Imager (width by frequency: lows to mono, the top opened up), Band Spread (width made from the middle: alternate bands leaning left and right, mono-safe), Gain (level, polarity, mono, the sides swapped), Tuner, Analyzer (spectrum, loudness in LUFS, true peak, the stereo picture), Drum Replacer (each hit on a drum track played again on any kit, and turned into notes) |
| **MIDI effects** | Arpeggiator, Harmonizer, Chord Trigger (one key plays a chord, fixed or from the key, rolled if you like), Note Repeat (rolls, and echoes made of notes), Scale Quantizer, Velocity Processor, Session Drummer (a drummer that plays along in ten styles, with fills). **Turn into notes** (in the effect's menu or its window) writes what it plays as notes you can edit, over the cycle or the track's regions, and bypasses it: the drummer's hits show in the Step Grid |

Plugins that look ahead (the limiter, Shimmer, the Drum Replacer, Pitch Correction) are
delay-compensated: everything else waits for them, so it all arrives together. **Listen**, on Stereo
Out's strip, plays the mix as one speaker, as its side alone, or through rough stand-ins for a phone's
speaker, a laptop, earbuds or a car: only what you hear, never a bounce (`holo monitor phone` from a
terminal). Put a released song on an audio track, muted, and **A/B** there plays it in place of the
mix at the mix's loudness, past the master's plugins, and **−14** plays both as Spotify would. In a
Parametric EQ's window, **Match…** sets its bands so what it gets moves toward that reference (all of
the match, or half), measured on the host. **Low Latency Mode**
(Settings › Audio) lets them stop holding the sound back while you play; bounces always use them in full.

A **side chain** hears the other track before its fader (so it still works with that track muted or
turned down), a block of 128 samples behind (under 3 ms). The Tuner and the Analyzer change nothing:
they show what they hear.

</details>

<details>
<summary><b>The built-in synths</b></summary>

Ninety sounds in eight families, from these engines: **Fat Mono** and **Fat Poly** (three drifting
oscillators driven into a transistor-ladder filter), **Ethereal Pad** and **Ethereal Keys** (a wide
supersaw in a shimmering hall of its own), a **tonewheel organ** with its rotating speaker, modeled
**tine, reed and clav** electric keys, a four-operator **FM** synth, a **six-operator FM** synth with a
free matrix and a window of its own, a morphing **wavetable** synth, **Prism** (a synth that morphs
between four sources: oscillators, partials, a sample and grains, with a window of its own), evolving
**drones**, an analog-style **drum machine** (four machines and a drum synth, on the General MIDI drum
keys), and modeled **flutes, pipes, zithers, lutes, free reeds, a glass harmonica, a choir, taiko and
war drums, gongs, an anvil, a kalimba and a shimmering bell**. Most have six knobs in their window (the
button on the instrument slot).

</details>

## Your other devices

Browsers only allow MIDI and shared-memory audio on a secure page. HO[LO] listens on this machine only
(`127.0.0.1`), and [Tailscale](https://tailscale.com) gives your own devices a trusted HTTPS address
with nothing to install on them but the Tailscale app, signed in to the same account.

**Installed with the one-line installer:** open **Settings › Other devices** on the computer HO[LO] runs
on. It walks through what's needed there, one step at a time:

1. Tailscale installed (once, as an administrator; on Linux, a line to paste in a terminal, with curl or wget);
2. signed in (**Sign in** on Windows and macOS gives Tailscale's link; on Linux, a line for a terminal);
3. your tailnet's HTTPS certificates turned on (a link Tailscale gives);
4. **Turn it on**.

Then it shows the address, and a code to scan with a phone. `holo tailnet on`, `holo tailnet off` and
`holo tailnet status` do the same in a terminal. From a checkout:

```bash
pnpm tailnet on             # https://<this machine>.<your tailnet>.ts.net:47801
pnpm holo tailnet status    # whether it's on; if Tailscale isn't ready, what's in the way and what to do
```

HO[LO] is hosted on one machine and played on others. Plug your keyboard or drum pads into the laptop
(or other computer, or Android phone) you'll play on, open that address in Chrome, Edge or Firefox
there, and wear your headphones on that device. The notes never cross the network: only the song and
the samples come from the host (once; the device keeps the samples). Give each device a name in
**Settings › General** so the others and the AI know which is which. If the host goes away, the
studio keeps working and saves your changes when it's back.

### A studio, a screen and a remote

A common setup: HO[LO] hosted on one machine, the studio full screen on another (<kbd>Ctrl Shift F</kbd>,
or the button beside the settings), and your phone by the instruments as **HO[LO] Remote**: press the
phone button in the studio's control bar and scan the code, or open `/remote` on the phone. The remote
shows the studio's position and levels as they change and drives it: play, stop, record, cycle,
metronome and count-in, Capture, undo, the tracks and stacks (select, mute, solo, arm) and their faders, markers and *go to
bar*, and a keyboard and drum pads that play into the selected (or armed) track. Add it to the Home
Screen to open it like an app; it keeps the screen awake. Press **Start the studio** on the computer
once, and the remote does the rest.

Devices that aren't on a tailnet can use HTTPS on your local network instead:

```bash
pnpm lan on                 # https://<this machine's address>:47843, with its own certificate authority
```

Install the certificate it hands out (`http://<this machine>:47844/holo-ca.crt`) on each device once.
Anyone on that network can then use HO[LO], so turn it off (`pnpm lan off`) when you don't need it.

**A keyboard plugged into an iPhone or iPad** reaches the studio through Apple's network MIDI:
`pnpm netmidi on`, then connect a network session to the address it prints, from a MIDI app on the phone.
[Latency and devices](docs/latency-and-devices.md) explains this and the other options. To use the `holo` command from a machine other than the host, point it there:
`HOLO_URL=https://<host>.<your tailnet>.ts.net:47801 holo status`.

## Play it in a few milliseconds: HO[LO] Engine

A browser has to play through the operating system's shared mixer: on Windows that's 20 ms at the very
best, and often 40 or more from key to ear. **HO[LO] Engine** is a small app for the computer you play
on. It plays the studio's sound itself, with native audio (WASAPI exclusive mode on Windows, Core Audio
on macOS), and reads every USB MIDI instrument natively: keyboards, drum pads, controllers, an
interface carrying several instruments. The browser stays the screen.

Installed with the one-line installer, it's there already: **HO[LO] Engine** in the Start menu or your
apps. On a computer that only plays a studio elsewhere, or [serves its plugins](docs/plugins.md#plugin-hosts-on-other-computers)
to one, one line installs HO[LO] Engine on its own (Windows: `irm https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.ps1 | iex`;
Linux and macOS: `curl -fsSL https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.sh | sh`).
Otherwise:

1. Download it for that computer from the studio itself: **Settings › Audio** → **Download it for…**
   links the build that carries the studio's own engine. CI builds one for Windows, macOS and Linux
   whenever the engine changes on `main`, and publishes it as a pre-release named for the engine
   (`engine-<fingerprint>`); a build of your own checkout (`pnpm engine:build --release`) is offered
   first. The [releases](https://github.com/shooter-git/holo-desk/releases/latest) have them too:
   `holo-engine-windows-x64.exe`, `holo-engine-macos-arm64.zip` (Apple silicon), `holo-engine-macos-x64.zip`
   or `holo-engine-linux-x64.zip`. It's one file, with nothing to install.
2. Start it. On Windows, the first time, SmartScreen says it doesn't know the app: **More info → Run
   anyway**. On a Mac, unzip it and open it. The first time, macOS says it can't check it: open **System
   Settings › Privacy & Security** and choose **Open Anyway** (before macOS 15, right-click it and choose
   **Open**). A small window says it's waiting for the studio.
3. Open HO[LO] Desk in the browser on that computer. The studio finds it by itself, plays through it
   and keeps the browser's own audio quiet (it doesn't even need **Start the studio**). **Settings ›
   Audio** says so and shows its numbers. Close the window and the browser plays again.

**It keeps itself up to date.** A downloaded HO[LO] Engine looks for a newer release a minute after it
starts and every few hours (the latest on this repository's releases: `HOLO_RELEASE_BASE` names others),
downloads its computer's file, checks it against the release's sha256 and runs it once, and only then,
when nothing plays through it (no studio open on it, no plugin loaded, nothing rendering), starts again
with it, with the same arguments. **Settings › Audio** says when one is waiting and has **Restart HO[LO]
Engine** to move at once. Its add-ons do the same ([docs/plugins.md](docs/plugins.md#keeping-an-add-on-up-to-date)).
`--no-update` (or `HOLO_ENGINE_UPDATE=0`) keeps it as it is; one in a folder it can't write to says so
and stays as it is.

It plays the same engine as the studio (the same code, the same sound) and opens every MIDI device it
finds, as they're plugged in. It tells the studio which engine it carries: when HO[LO] has moved on (new
instruments, say) and the Engine hasn't, the studio says so and offers the matching one. Notes go where the browser would send them: armed tracks by their input and
channel, else the selected track. What you play comes back to the studio, timed as you heard it, for
recording. On Windows it has the sound device to itself while the studio is open (exclusive mode: other
apps are silent); tick **Share the sound device with other apps** in Settings › Audio to let them
play too, for a few milliseconds more. How deep it buffers is its own business: it keeps a period in hand, deepens when the device runs short or the computer comes close, opens the device at a longer period when that persists, and remembers what each device needed. [Latency and devices](docs/latency-and-devices.md#holo-engine)
has the details.

**Your installed plugins.** HO[LO] Engine also plays the plugins installed on its computer: VST3, CLAP,
Audio Units on macOS and LV2 on Linux, instruments and effects, with their own windows and every
parameter. They're first in a track's instrument picker and a Mixer strip's plugin menu, under
**Installed plugins on _this computer_**; their sound is kept with the song, one step you can undo. Each
runs in a process of its own and adds no buffer. A song plays a plugin's frozen render on a computer
that doesn't have it, and the agent and `holo` can add them, set their parameters by name and choose
sounds in their own windows. A computer with plugins can offer them to every studio of a HO[LO]
elsewhere (`holo-engine --serve URL`, approved there once): tracks played through them are frozen on
it. [Installed plugins](docs/plugins.md) has the details.

From the repository: `pnpm engine:build` once (it needs [Zig 0.16](https://ziglang.org/download/), or C
and C++ compilers for this computer; `--test-plugins` builds HO[LO]'s own test plugins too), then
`pnpm engine`. `pnpm engine:build --release win32-x64 linux-x64` makes
the downloads in `apps/companion/dist` (the macOS ones build on a Mac).

## The agent and the `holo` command

There are two ways to have an AI work in your song, and they can do the same things: from a terminal,
with the `holo` command and its Claude Code skill, or from the studio's own bar, with the agent.

### From a terminal

```bash
pnpm skill:install          # the `holo` command, and the Claude Code skill in every project
holo status                 # what's open, the playhead, the selection, your MIDI devices
holo show --track Strings --from 9 --to 17
holo write --track Strings --at 9 "A4:2 C#5:2 E5:4"
holo fx add Keys harmonizer key=9 scale=6 voice1=2 voice2=4
holo listen --seconds 8
holo measure mix            # how loud the mix is, its peaks and its balance, measured
holo measure levels         # an album's songs side by side: which are louder or quieter than the rest
holo measure guide master   # where engineers start: the mixing and mastering guide, by topic
holo measure check --wait 600   # the whole mix looked over: what's wrong in any style, and how it is
```

Everything the agent in the studio's bar can do on a song, the `holo` command can do too, with the
agent's own tools: edit regions and whole bars (`holo regions`, `holo timeline`), measure takes, the mix,
tracks and plugins (`holo measure`), hear what was just played (`holo played --analyze`), bring a MIDI
file, a score or a recording into the song (`holo import`), and any of its tools by name (`holo tool`).
Newer ones follow the studio: `holo stack` (track stacks), `holo steps` (a kit's part as steps), `holo
chords`, `holo capture` (keep what was just played) and `holo stems` (a WAV for each track, or for each
stack, in one ZIP). There are many more (songs, tracks, instruments, synths, automation, tempo and key,
markers, the transport, bouncing, MIDI and score export, creations): `holo help` lists them.

Then ask Claude things like *"harmonize the melody in bars 9 to 16 with a counter-line on the oboe"*
or *"put a live harmonizer on my keys in A lydian, thirds and fifths"*. Each change appears in the
open studio as one step you can undo. See [skills/holo/SKILL.md](skills/holo/SKILL.md).

Claude reads and writes notation too (`holo score show`, `holo score write`).

Use HO[LO] from Codex, Claude Code, Cursor, Antigravity or any MCP app: `holo mcp` serves the agent's tools
over the Model Context Protocol, and `holo mcp --print-config codex` (or `claude`, `cursor`, `antigravity`,
`desktop`) prints what to add to that app; HO[LO] never writes its config
([more](docs/agent.md#from-other-apps-holo-mcp)).

The `holo` command and the skill work as they always have, with the agent on or off.

### The agent in the studio

The studio can take requests in plain words too, in its bar (<kbd>Ctrl /</kbd>). This is off until you
turn it on in **Settings › Agent**, and while it's off nothing in the studio mentions it.

**Setting it up**

1. **A harness on the host.** The agent runs your own Claude Code, Codex, Grok Build (Cursor) or Antigravity on the
   computer that hosts HO[LO], signed in as you. Settings › Agent lists all four: one the host doesn't
   have has an **Install** button, which runs its vendor's official installer there once you confirm
   (it says what runs, and where). One you install yourself in a terminal shows up with **Look
   again**, or, if it went somewhere the runner doesn't look, once you run `pnpm run runner-service on`
   again. Each harness is a line with a button to pick it: the one in use is lit and says **In use**,
   and one that's signed out can't be picked until you sign it in, or add an API key for it (below).
2. **The runner going there**: `pnpm runner`, the one that also renders [creations](docs/creations.md);
   on Linux, `pnpm run runner-service on` keeps it running as a service.
3. **Pair your first device.** In an installed copy, the window **HO[LO] Desk** opens from the Start menu or
   your apps is allowed at once: turning the agent **On** there asks for no code. Anywhere else, use a
   6-digit code from the host: run `pnpm holo pair` there (`holo pair` in an installed copy). It prints
   the code, a link that opens Settings › Agent with the code filled in for each way your setup opens
   HO[LO] to other devices (`pnpm tailnet on`, `pnpm lan on`), and a QR code a phone can scan. The code
   works once, for 10 minutes. (A running runner prints one too when a studio turns the agent on.)

A later device asks to join, and a device already allowed approves it in its own Settings › Agent,
where any device can also be removed, at once. A device that has lost its way back in (its site data
cleared, or the only allowed device lost) pairs with a new code, the same way. If the runner can't serve
the agent (none is connected, or it's from an older HO[LO] than the studio, or reads another data
folder), Settings › Agent says which and what to do.

<details>
<summary><b>Choosing the harness, its model and its effort</b></summary>

The harness, its model and effort, its install, its sign-in and its updates are in Settings › Agent.
An install or an update runs only when you click it and confirm, and it's the same harness your
terminal uses. The models and efforts are the harness's own, as it lists them on the host, and they're
looked at again when you open Settings › Agent an hour or more after the last look. Requests use, under
them, says which model and effort a request uses. Codex and Cursor run with their own defaults when you
choose none, and it names them; Antigravity does too, without naming them; Claude Code has none it can
say, so choose its model and effort there before its first request. Antigravity runs on your Google AI
plan, as [Google's terms](https://antigravity.google/terms) allow, as long as your sign-in isn't shared
with other people. The choice is kept on the host, so every device you use runs the agent the same way
(a song's conversation can have a choice of its own: Continue with…, below).

Each harness's line in Settings › Agent also says what its account has left, as its vendor reports it.
Folded, the line shows the one limit that counts, as a small bar (or its plan, or that it's signed out or
not installed); its arrow opens it to its version, its sign-in and updates, every limit with when it
starts again (the week and the five hours, a model family's own week where the vendor keeps one, and for
Antigravity one set for its own models and one for the others it serves), and what your requests
through HO[LO] used in the last 30 days, by model and effort.

**The Mixing playbook**, off unless you turn it on in Settings › Agent, is for when you ask for a mix or a
master. The agent then looks the whole song over before and after (distortion at its worst moment, sounds
gone hollow, phrases cut short, bounces that don't match what you hear), works from the parts up, and doesn't
finish while its own changes have left damage. The style stays yours: your words, a reference if you give one,
or the song as it is. It takes longer and uses more of your plan.

**An API key beside the plan.** Claude Code, Codex and Antigravity can also run on an API key: an
Anthropic, OpenAI or Gemini key you paste on the harness's line in Settings › Agent (**Add an … API key**).
It's kept on the computer that runs HO[LO], in a file only your account there can read, and goes nowhere but
to its provider: HO[LO] shows only its last four characters, and never stores it anywhere else. It can be
added only from a page that came over https or from that computer itself (a key sent over plain http across
your network could be read on the way). **Uses: Its plan | API key** says which each harness's requests are
billed to; what you choose is what runs, and a plan whose sign-in lapses is never swapped for spending the
key. On a key, the line says what it spent through HO[LO] since the 1st of the month (in dollars for Claude
Code, which reports them; in tokens for the others, with a link to the provider's own usage page). Set a
monthly spending limit with the provider: HO[LO] has no cap of its own. When a key runs out of credit, or a
plan out of usage, the conversation offers to carry on with the same harness's other half, or another
harness, a model and an effort (**Continue with…**, below). Cursor runs on its own plan only: its key is
just another sign-in to the same Cursor account. In a terminal on that computer, `holo agent key set
claude` keeps a key the same way (asked for and never shown), and `holo agent uses claude key` chooses it.
A key set in HO[LO]'s environment (a `.env`) isn't used: a harness runs on its sign-in, or a key added
here. Claude Code's limits and models are read
as it starts, so they show before a first request. That's how you tell when to switch harness or
model. Switching keeps the song's conversation: the harness you move to is told what was asked and
answered so far, and one you go back to carries on where it left off, told what it missed. Cursor
doesn't report what's left, so its line gives its plan and a link to its own usage page. Outside
Settings, what's left shows in one place only: the line at the top of the agent's page (below).

</details>

**Asking**

Type a request and press Enter, or Send. A picture, a recording, a MIDI or MusicXML file or a text file dropped
or pasted on the bar goes with it (a picture is redrawn on your device first, without its location
data), or picked with the paperclip in the field (on a phone or a tablet, from your photos, your
camera or your files). The reply is a sentence or two under the field, with a button when the agent needs your click:
to install a pack, send the song to its creation or have the creation render it, bounce the song or export its stems, share
the screen, take a photo or record from the microphone. Under the reply the agent shows what you'll want
to do next with its work, composed in the studio's own buttons, switches, knobs, menus and lists, and
faders with their meters: play the original against its change, try the versions it made and keep one,
set how much, balance the tracks as they play, or go to the bars it means. A panel it made stays in its
message; type its name in the field and that message opens at it. Nothing plays or moves until you click, unless you asked to see or hear something.

**Speak it.** The mic in the field records a request, up to two minutes; hum or sing a melody in
the middle of it if you like ("add a vocal track to the second verse with this melody, *mm mm mm*, then
two harmonies under it"). Stop, and the words come back in the field where the caret was, with
`[melody 1]` where you sang, and the recording and each melody as files going with it; press a melody's
▶ to hear it, × to take it out (its `[melody 1]` goes with it). Look it over, fix any word, and send.
The words are written out on the host by HO[LO]'s own speech engine, or by OpenAI or ElevenLabs on your
own key: choose in **Settings › Agent › Voice**. Without either, the melodies still come back, and you
type the words. The microphone needs HO[LO] opened over https (Tailscale gives it that) or on the host
itself; anything playing stops while it records.

A song can start this way too: in **Songs › New**, the mic beside the name makes the song and opens it
recording ("piano, bass and drums, follow the tempo of this, *mm mm mm*"); and from any song, "start a new
song called Rain with…" opens the new song in your studio, where the rest of the request carries on.

You can send the next request while one is still working: it waits its turn under the conversation
(up to five a song), and starts by itself when the one before it is done. After a request that failed
or that you stopped, what waits is held until you press Send on the first. The ⋯ beside a
waiting request moves it up or down, edits it (one of yours), copies it or deletes it. A scan's Read, Check and Fix never
wait in line.

A request runs as long as the agent keeps working, up to 2 hours (3 for reading a scan); it ends if it
goes quiet for 15 minutes, and Stop on the bar ends it at any time. When one fails, the reply is what
its harness said, with **Try again** under it: the request carries on in the same conversation from
where it was, and stays one step to undo. There's no Try again where it wouldn't help, and the reply
says why instead: the harness's account is out of usage (and when its limit starts again), or the
harness is signed out or no longer installed. (Once a limit's time has passed, Try again is back.) Try
again runs with the harness chosen now, which takes the conversation over if it's another. A request cut short because HO[LO] restarted, or its
runner went away, carries on by itself once they're back (and the studio that asked, when it holds
changes of that request it hasn't saved): once, within ten minutes of their coming back, and never one
you stopped, one begun more than four hours ago, or one whose conversation has moved on since.

A reply out of usage that says when the limit starts again offers **Carry on at** that time: HO[LO]
then carries the request on by itself, whether or not you're still there (if the host can't at that
time, as soon as it can, for a day). **Don't carry on** calls it off, and so does asking anything else
in that conversation.

Where another harness is ready, or the one that ran out has another model that still runs, a failed
reply also offers **Continue with…**: pick the harness, its
model and its effort, and the request carries on there, told everything asked and answered in the
conversation so far. From then on that song's conversation runs with what you picked; your other
songs keep following Settings › Agent.

**The model and effort** the open song's conversation runs with are on a button in the field ("Opus ·
Medium"). Press it to pick another model, effort or harness, to pay with a harness's plan or your API key,
or to go back to "As in Settings". Beside them, where there's room, is how much of that account's usage is
left: green from 80%, blue from half, yellow under half, red at a fifth or less (the last two on the button's
border too). On an API key it's what you've spent this month. (On a phone on its side it's a line at the top of the page.)

**On a desktop**

With the agent on, Ctrl / (or the slash button) slides a dock out down the right side of the studio,
with the song's whole conversation and the field at its foot; the studio makes room for it, and stays in
use beside it. Type there to ask or to find a command. From the studio, Ctrl / goes to the dock's field;
from the field, Ctrl / or Escape slides the dock back in, and so does the button in its header. A
button in a reply that shows you something leaves the dock where it is. In a window narrower than
1360 px the dock is over the studio's right edge instead. With the agent off, Ctrl / is the small card
under the control bar that finds commands.

**On a phone or a tablet**

The bar opens as a page with the song's whole conversation: on a phone held upright it fills the room
between the control bar and the transport, which stay in reach; on its side and on a tablet it's a sheet
down the right edge, beside the studio. Earlier requests fold to a line you tap to open, the one at work
says how long it has worked, and holding the page's header lets you see the studio through it. The
Commands button or a swipe puts it away. When a reply leaves you something to decide while you listen (three takes to try,
one to keep), the agent may give it a short row of those controls: on a phone, once you've read the
reply, that row waits above the transport (at the foot of the screen on its side) until you swipe it
away, press ×, or ask the next thing; ^ opens the page again.

**While you're away**

Close the bar (or the page) and the work goes on: the bar's button shows a turning ring while the
agent works, then a dot until you open the bar again (a phone has the bar's button too, at the top).
You can even leave: switch your phone to another app or close the tab, and its changes still land in the
song; come back to find them as one undo step, the ring if it's still at work, or the dot and its reply
if it's done. What needs you there (playing to you, listening) waits for its reply's buttons.

Opening another song doesn't stop a request either. Ask on one song, open another and ask there, and
go back and forth: each song's changes are saved on the host and are there as that request's one undo
step when you return. Two requests run at a time, and a third waits for one to finish. The bar's dot
stays until you've seen the reply on the song it belongs to, the bar offers a row to go there, and the
Songs list shows a ring on a song the agent is working on and a dot on one with a reply waiting.

To hear of a reply while you're away, turn on **Tell me outside HO[LO]** in Settings › Agent on that
device: **Long runs** (replies that took more than a minute) or **Every reply**, and either way when the
agent needs your OK. A reply is announced on every device that has notices on, whichever device asked,
but only while you're at none of them: HO[LO] counts you at a device while it's in front there and was
used in the last two minutes, and then the ring and the dot are all there is. The same goes for reading
a reply: one that lands on a page you walked away from waits, a dot on every device, until you're back.
A bounce you asked the host to make is announced to the device that asked, when it's ready or if it
failed, while HO[LO] isn't in front there. A tap opens the song at that reply; HO[LO]'s Home Screen
icon counts the replies not seen yet. It needs HO[LO] opened over HTTPS (`pnpm tailnet on` or `pnpm lan on`) and the host to reach the
internet. Android phones and computers can have it in a browser tab; an iPhone or iPad only from HO[LO]
added to its Home Screen, which is a device of its own, so allow it as one first.

**What it can and can't do**

The agent works on the open song and nothing else:

- its notes, score, regions, tracks and track stacks, instruments, effects, mix, automation, tempo, key,
  meter, markers, sections and cycle, its chord symbols, a kit's steps, its finish and whether it loops;
- recordings: bringing one in, and editing the notes in it;
- measuring: a take, a track, a plugin, the mix;
- playing to you, listening as you play, reading what you just played (its tempo, meter, key and
  pickup) and keeping it;
- finding sounds, and installing a HO[LO] Pack once you've clicked; bouncing the song or exporting its
  stems, by track or by stack, once you've clicked;
- keeping versions of its work, and playing the bars it changed as they were, then as they are;
- with the Scan window open, **Read this scan**, **Check it** and **Fix flagged** (from the Commands
  button in its header, on a phone or a tablet too).

Everything it changes for one request is one undo step, "Agent: …", and before your next request it's
told what you undid or changed since. It can't change HO[LO]'s code, its packs, a creation's code or
any file: asked to, it writes a brief for you to copy into your own coding agent in that repository
(only for a change to that code, never to read or send your files, keys or passwords).
Its harness runs with HO[LO]'s tools and nothing else: no shell, files or web, and none of your own
settings, skills or MCP servers. [docs/agent.md](docs/agent.md) has how it works.

## Sample packs

```bash
pnpm packs list
pnpm packs install vsco2 vcsl          # by name, or all
pnpm packs install --from ~/samples    # from files you already have (hard-linked)
pnpm packs import ~/Downloads/MyPiano.zip --name "My Piano"
pnpm packs import ~/Samples/MyKit --name "My Kit"   # a kit: a folder for each piece, any microphones
pnpm packs import ~/Library/Piano/Grand.exs        # EXS sampler instruments, just those named
pnpm packs import "P1 Player/Grand.exs" "P3 Room/Grand.exs" --mics   # one instrument, a level for each
pnpm packs import-bfd ~/BFD --name "BFD"           # your own BFD: its inventory, then a kit if it can
pnpm packs remove rock-kit             # to make room: its samples go
pnpm packs check                       # play every installed instrument as an agent would, and hear it
```

Or install them from the studio: the Library's **More packs** lists every pack HO[LO] pins that isn't
installed yet, with its size. **Install** has the computer that runs HO[LO] fetch it while the Library
shows how far it has got. Every file is checked against its pinned checksum. **Remove**, on an
installed pack, frees the disk it takes: it names the songs that play it first, and More packs can
install it again. A song that plays packs this computer doesn't have (one from a backup, or from
someone else) says so in a line above the tracks, with what installing them takes: nothing downloads
until you press **Install**.

**Palettes** are sets of ready-made sounds for a style. There are eighteen: a cinematic hybrid score, a
classic symphony orchestra, a heroic adventure orchestra, a felt piano with chamber strings, bamboo
flutes and Celtic pipes over choir and strings, cold glassy pulses, dreamy glass and tines, minimalist
patterns, cinematic synth-pop, a darker Viennese voicing of the grand, the morphing synth and the
six-operator FM synth ready to play, and instruments of Asian traditions (gamelan, Chinese, Japanese,
Indian, Southeast Asian and Korean). Each sound is an instrument with its effects, its room and a level
matched to the rest of its palette. In the Library, **Palettes** lists them by family: a click installs
the packs that sound plays (if they aren't installed yet) and adds a new track ready to play. A palette
has no audio of its own, and a sound that waits for something HO[LO] doesn't have yet is shown as coming.

**Your own presets and sounds.** Save a plugin's settings from its window's preset menu (**Save as
preset…**), a chain from a plugin's menu (**Save chain…**), and a track from its menu (**Save as a
sound…**: its instrument, effects, room, level and pan; or its instrument alone). They're kept on your
HO[LO], so they're in every song and on every device: your presets come first in a plugin's preset menu,
your chains in an empty slot's menu, and your sounds in the Library's **Your sounds**, by family, where a
click adds one as a new track. `holo presets export` and `holo presets import` move them to another
HO[LO]. The agent uses them by name; saving, renaming and deleting them is yours.

**The packs live in their own repository, [HO[LO] Packs](https://github.com/shooter-git/holo-packs).**
Each pack there has its own page: where its sounds come from, every instrument, its license, its size
and a kit's pads. Its catalog lists every instrument by family (pianos, drum kits, strings, woodwinds,
brass…). There's no audio there, or here: each pack is a map of its samples, their sources and their
checksums. HO[LO] pins one commit of it in `packs.lock.json`, with every pack's hash. New packs reach
the studio when that lock moves on:

```bash
pnpm packs lock                        # pin HO[LO] Packs' latest commit (then commit packs.lock.json)
pnpm packs lock --check                # every pinned map fetched and checked against the lock
```

Today the lock pins 84 packs: the 18 palettes and 66 sample packs with about 290 instruments between
them. Among them:
- pianos: a Steinway Model D (bitKlavier Grand, CC BY 4.0), a Yamaha C5, a Yamaha C3 and an upright;
- electric pianos, vintage keys, a transistor organ and an accordion;
- about twenty drum kits, from brushes and bop to rock, soul, lo-fi and metal;
- orchestras: VSCO 2's, the Versilian Community Sample Library, orchestral sections, and the
  University of Iowa's winds, brass, strings, mallets and percussion;
- a solo cello, a harp, saxophones and a tuba;
- classical and electric guitars, electric basses and a jazz double bass;
- Balinese and Javanese gamelan, erhu, tabla, singing bowls, a steel drum and more.

[Browse them all](https://github.com/shooter-git/holo-packs#instruments).

The kits are on the General MIDI drum keys your pads send (36 kick, 38 snare, 42/44/46 hi-hat, 41 to
50 toms, 49 crash, 51 ride…), with the hi-hat choking itself, and Roland's edge keys for the half-open
hats (22, 26). The studio's drum pads show the kit's own pieces, each pad named for what it
plays. Velocity follows each drum's real loudness: every layer is measured and set where one
velocity curve meets it, so a drum gets louder smoothly the harder it's hit and changes its timbre at
each layer, the same way for every drum and every key of the piano.

A kit recorded on several microphones can keep each one: every microphone of a hit sounds together,
and the kit's window (the button on its instrument slot) has a level for each (the close microphones,
overheads, rooms), turned while it plays. Every sampled instrument, a kit or not, opens a window
from that button too, with its picture over **Tune** (in semitones) and **Decay** (how much of each
note's or hit's ring it keeps). They're kept in the song, and `holo kit Drums mic:room=-6 decay=70`
sets them from the command line.

The same window's **Pads** page gives each pad a sound of its own: its level, tune and pan, a
saturator (soft or hard), how velocity sets its level (straight in decibels, cubic, or linear, each
drawn as you turn it), and deeper down a pitch envelope, a filter and whether it plays to its end or
stops when let go. A pack can set them too; a pad left alone plays exactly as the kit always did.
`holo kit Drums pad:38:drive=40 pad:36:curve=1` sets them from the command line.

<details>
<summary><b>Importing your own packs: SFZ, EXS, folders of samples, kits, microphones, trimming, BFD</b></summary>

You can also import your own from the studio: **Library → Import a sample pack (.zip)**. SFZ
instruments come in with their mapping, their release samples (`trigger=release`: a piano's dampers
falling, quieter the longer a note was held where `rt_decay` says so) and the sustain pedal's own
sounds (regions `on_locc64` sets off). EXS sampler instruments (`.exs`) come in the same way: their
zones, the groups they play as the controls start (a piano's notes for the pedal up, not down), their
release-triggered groups as release samples, and their samples found where they are now, from the
folders the instrument names. `pnpm packs import` on one or more `.exs` files imports exactly those
(a library's folders often hold dozens); a folder or ZIP brings in every one in it. Their samples need
to be WAV, FLAC, OGG or MP3 (AIFF and CAF aren't read yet), and their envelopes and filters aren't
read. Where an instrument's release samples stop short of its top keys, as a grand's dampers do, the
keys above them ring on when let go.

A library that records the same notes from several places, each its own instrument (a piano's
player, close and room perspectives), can come in as one instrument with `--mics`: each program a
microphone, all of them sounding together, each with a level in the instrument's window (the first
at full, the others off until you turn them up). They're named by what tells their folders or files
apart, or by `--mic-names "Player,Close,Room"`. Every microphone's samples load, whatever its level:
a studio holds every sample it plays in memory, so mind the size of a big library.

`--trim` keeps a big library's notes shorter than their files, so it fits: each is kept until, as it
plays, it has fallen to −58 dB (and half a second more, 20 s at most), fading over its last 1.5 s, as
the pinned pianos are. Only the pack's map changes (where each note ends, faded as it loads): the
files are never rewritten, so importing again without `--trim` brings every note back whole.
`--trim-floor`, `--trim-cap` and `--trim-fade` change the rule, and the command says how much memory
each instrument takes before and after. Folders of samples named by note (C4, F#3, `_v2`, `_rr1`…)
become instruments, and a folder of one-shot hits becomes a drum kit on the General MIDI keys.

A kit's folder with a folder for each piece (Kick, Snare, Hi-Hat Closed, Hi-Hat Open, Tom 1, Crash,
Ride…) becomes one kit: each piece on its General MIDI key, the hi-hat choking itself, its velocity
layers placed by how loud they measure (as the pinned kits' are) and its takes as round robins. Where
its samples were recorded on several microphones, in folders of their own (`Snare/Close`,
`Snare/OH`, `Snare/Room`) or named in the files (`Snare_Top_v1.wav`, `Kick_In_v2_rr1.wav`), every
microphone of a hit sounds together and the kit's window has a level for each. SFZ kits that give
each microphone a controller (`label_cc`, `amplitude_oncc`) come in the same way.

Your own packs' ids start with `mine-`, so installing HO[LO]'s packs never overwrites one, and their
samples are hard-linked rather than copied where they're on the same disk. They stay in your data
folder, but bouncing or recording one into a song makes ordinary audio files, and sending that song
back to an experience puts its audio in the experience's repository.

`pnpm packs import-bfd` reads BFD from your own copy: it writes an inventory of the folder (names,
sizes and headers, no audio) to `bfd-inventory.txt` in the data folder, and imports plain WAV or FLAC
files in a folder for each piece as a kit of your own. BFD's own sample format isn't mapped yet: the
inventory is what the mapping will be written from.

</details>

## Key commands

Ctrl is ⌘ on a Mac. Press <kbd>?</kbd> in the studio for the list.

| | |
|---|---|
| **Transport** | Space play/stop (Stop twice: back to the beginning, or to the cycle's start where Play starts there), R record, Shift R capture what was just played, C cycle, K metronome, Return to the beginning, `,` and `.` back or forward a bar |
| **Windows** | X mixer, P Piano Roll, N Score, F the open one fills the window (F again: the tracks back), A automation, I Inspector, Y Library, Ctrl K Keyboard Piano, Ctrl Shift F full screen, Ctrl / the bar |
| **Edit** | Ctrl Z undo, Ctrl Shift Z redo, Delete, Ctrl A select all, Ctrl C, X and V copy, cut and paste notes or regions (no region selected: all of the track's), Ctrl Shift V paste regions at the places they came from, Q quantize, Ctrl T split, Ctrl R repeat, ↑ ↓ transpose (Shift: an octave) or select a track |
| **Tracks and song** | M mute, S solo, Alt Ctrl N new track, Ctrl D duplicate the selected tracks, Ctrl Shift D a new stack with the selected track, Ctrl S save now, Ctrl B bounce |
| **Score** | Shift N writes in it: letters for notes, 1–7 for values (as in MuseScore; with notes selected, their values), `.` dotted, `;` triplet, 0 a rest, T tie, S slur, J respell, Alt 1 and Alt 2 voices, Alt ↑ ↓ a step in the key, Ctrl C, X and V copy, cut and paste notes, Shift L lyrics, Shift Q chord symbols |
| **Keyboard Piano** | A S D F… the white keys, W E T… the black, Z X an octave down or up, C V softer or harder |

Ctrl / opens the bar, where every command, track and marker is found by name (the slash button, /, in
the control bar, or a swipe down on a phone's top bar); Escape, a tap outside it or, on a touch screen, a
swipe up on it puts it away. With the agent on, a desktop's bar is a dock at the right: Ctrl / from the
studio goes to its field, and from its field slides it in.

## Development

```bash
pnpm dev        # the server (:47800) and the studio with hot reload (:47810)
pnpm engine     # HO[LO] Engine from the repository (after `pnpm engine:build`)
pnpm test       # unit tests
pnpm ui:check   # the layout in a browser, desktop to phone (after pnpm build; needs Playwright)
pnpm agent:check  # the agent end to end in a browser, with a stand-in for the harnesses (after pnpm build; needs Playwright)
pnpm typecheck
pnpm lint       # Biome
```

| Folder | |
|---|---|
| `apps/web` | the studio: React UI, the engine in an AudioWorklet, Web MIDI, the Score and Scan windows, HO[LO] Remote, the bar and the agent's views |
| `apps/server` | the server: projects (SQLite), packs, the live channel, creations, scans and their recognition engines, network MIDI, bounces and stems made on the host, the updater's database copies, the agent's side (devices, jobs, notices) |
| `apps/companion` | HO[LO] Engine: the engine on a render thread, the song rendered ahead on worker threads, with native audio and MIDI (one C file over miniaudio and the OS's MIDI) |
| `packages/engine` | the audio engine: instruments, effects, the mix; the same code live, in bounces and headless (`holo render-audio`) |
| `packages/session` | the session format, operations, the plugin and synth registries, palettes, automation, MIDI files |
| `packages/score` | scores: notes laid out as notation, MusicXML in and out, tab, and reading scans |
| `packages/music` | an experience's build: the pinned renderer a project carries, its sample fetching and checks, the ZIP that stems go in |
| `packages/cli` | the `holo` command, the runner and pairing |
| `packages/host` | HO[LO] installed on a computer of its own, from a release bundle: the loader that finds HO[LO]'s packages without links (`node --require <the bundle's absolute path>/packages/host/src/loader.cjs`), and the flags that pass it on to the Node processes HO[LO] starts |
| `packages/agent` | the agent in the studio: its tools (an MCP server), its instructions (`AGENT.md`) and how the runner starts each harness sealed; the edits the studio shares with it (chords, sections, steps, stems); `stand-in/` answers as Claude Code and Codex for HO[LO]'s own checks |
| `skills/holo` | the Claude Code skill |
| `tools` | the scripts behind the `pnpm` commands (update, tailnet, lan, netmidi, omr, ui-check, agent-check), and the ones that make this page's pictures (`demo-song.mjs`, `screens.mjs`, `banner.mjs`) |
| `local/` | not in the repository (git ignores it): your own tools for your own creations, such as an importer |
| `packs.lock.json` | the sample packs HO[LO] plays: a commit of [HO[LO] Packs](https://github.com/shooter-git/holo-packs) (their maps, sources and checksums; no audio) and every pack's hash |
| `deploy` | Docker: the image, its compose file, and the recognition engines' image |
| `docs` | [architecture](docs/architecture.md), [session format](docs/session-format.md), [creations](docs/creations.md), [latency](docs/latency-and-devices.md), [the bar and the agent](docs/agent.md), [the agent's harnesses](docs/agent-harnesses.md), [installed plugins](docs/plugins.md), [an experience's music with `holo mcp`](docs/experiences-with-mcp.md) |

The pre-commit hook (`git config core.hooksPath .githooks`) stops commits that would publish a
secret, an email address or a home-folder path. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

## Privacy and security

HO[LO] has no accounts and sends nothing anywhere, unless you turn on **Tell me outside HO[LO]** on a
device. (Installed with the one-line installer, it also asks GitHub for new releases and downloads them,
and nodejs.org for the Node it runs on, to install and update itself; nothing about you or your songs.)
With **Tell me outside HO[LO]** on, a short notice of each reply (and of a bounce the host made for it) goes to that device through its browser's push service
(Apple's, Google's, Mozilla's or Microsoft's), encrypted so only the device can read it. The agent is
off unless you turn it on, and off, no harness is run and nothing is looked up for it. On, it runs your own Claude Code, Codex, Grok Build (Cursor) or Antigravity, which sends what
it reads (the song, a scanned page, a file you attached) to Anthropic, OpenAI, Cursor or Google as any session
of yours does, as you (on your plan, or on the API key you added), and only the devices you've allowed can ask it anything. The recognition engines that read
scans run on this computer, in a container with no way out to the internet. HO[LO] binds to
`127.0.0.1`: other devices reach it only when you open it to them, on your own tailnet (`pnpm tailnet
on`), on your local network (`pnpm lan on`, for as long as it's on), or under a name you list in
`HOLO_ALLOWED_HOSTS` (a reverse proxy's, say; `.env.example` has how). An installed copy opens to your
tailnet from **Settings › Other devices**, and only a browser on that computer itself can turn that on.
HO[LO] Engine
listens on `127.0.0.1:47830` only, and lets in a studio served from this computer, the local network or
a tailnet (`--origin` names any other). Your songs and packs stay in `./data` (an installed copy's
`data` folder: `%LOCALAPPDATA%\HOLO\data`, `~/.local/share/holo/data`). Read
[SECURITY.md](SECURITY.md) before exposing it any other way.

## Made with HO[LO] Desk

Projects whose music was written in HO[LO] Desk:

| | Project | |
|---|---|---|
| <a href="https://github.com/shooter-git/hallowed-lanterns"><img src="https://raw.githubusercontent.com/shooter-git/hallowed-lanterns/main/docs/banner.jpg" width="240" alt="Hallowed Lanterns: a lane under hundreds of lit jack-o'-lanterns at sunset"></a> | **[Hallowed Lanterns](https://github.com/shooter-git/hallowed-lanterns)** | A lantern-lit night walk through a pumpkin patch, in the browser. Its soundtrack was composed with HO[LO] Desk, and its music still makes the round trip: Hallowed Lanterns sends a piece to the studio and gets the edits back. [Walk it](https://shooter-git.github.io/hallowed-lanterns/). |
| <a href="https://github.com/shooter-git/yonder-star"><img src="https://raw.githubusercontent.com/shooter-git/yonder-star/main/docs/banner.jpg" width="240" alt="Yonder Star: two rows of paper lanterns crossing a dark field to a tall tree made of light"></a> | **[Yonder Star](https://github.com/shooter-git/yonder-star)** | One December night, in the browser: follow a runaway star through a mile of lights, and bring it home. Its whole score was composed and mixed in HO[LO] Desk, with songs of their own for the title, every chapter, the way home and three little storybooks. [Walk it](https://shooter-git.github.io/yonder-star/). |
| <a href="https://github.com/shooter-git/hordes_atx"><img src="https://raw.githubusercontent.com/shooter-git/hordes_atx/main/docs/play/cover.jpg" width="240" alt="Hordes ATX: the infected on Congress Avenue at sunset, the Texas Capitol behind them"></a> | **[Hordes ATX](https://github.com/shooter-git/hordes_atx)** | A first-person survival game in the browser, set in downtown Austin: clear every district of the infected, then keep the city clear for 24 hours. Its soundtrack was composed and mixed in HO[LO] Desk, with songs that follow the story from the menu and the first morning to the blackout, the hordes and both endings. [Play it](https://shooter-git.github.io/hordes_atx/). |

Made something with HO[LO] Desk? Open a pull request that adds it to this table, with a link and a
line about it.

## License and credits

HO[LO] Desk is [MIT licensed](LICENSE). The sample libraries are their authors' work, credited in
[CREDITS.md](CREDITS.md), with the other work HO[LO] builds on and the projects that inspired it.
