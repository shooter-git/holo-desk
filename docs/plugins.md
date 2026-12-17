# Installed plugins

HO[LO] Engine plays the plugins installed on its computer: VST3, CLAP, Audio Units (macOS) and LV2
(Linux), instruments and effects, each with every parameter and its own window. A track can play one
as its instrument; a track, a bus or Stereo Out can have them as inserts, and a track as MIDI
effects. In the studio, the agent and the `holo` command they're called **installed plugins**, to tell
them from HO[LO]'s own (in the code: _hosted_).

- [Getting them into the studio](#getting-them-into-the-studio)
- [Their windows](#their-windows)
- [Their sound, kept with the song](#their-sound-kept-with-the-song)
- [Where they play](#where-they-play)
- [Plugin hosts on other computers](#plugin-hosts-on-other-computers)
- [Freezing, bouncing and creations](#freezing-bouncing-and-creations)
- [The agent and `holo`](#the-agent-and-holo)
- [How it works](#how-it-works)
- [For format module authors: the helper protocol](#for-format-module-authors-the-helper-protocol)
- [Troubleshooting](#troubleshooting)

## Getting them into the studio

Run [HO[LO] Engine](../README.md#play-it-in-a-few-milliseconds-holo-engine) on the computer the
plugins are installed on, and open the studio there. The Engine looks for plugins as it starts, in each
format's usual folders:

| Format | Windows | macOS | Linux |
|---|---|---|---|
| VST3 | `%COMMONPROGRAMFILES%\VST3`, `%LOCALAPPDATA%\Programs\Common\VST3` | `/Library/Audio/Plug-Ins/VST3`, `~/Library/Audio/Plug-Ins/VST3` | `~/.vst3`, `/usr/lib/vst3`, `/usr/local/lib/vst3`, `/usr/lib64/vst3` |
| CLAP | `%COMMONPROGRAMFILES%\CLAP`, `%LOCALAPPDATA%\Programs\Common\CLAP` | `/Library/Audio/Plug-Ins/CLAP`, `~/Library/Audio/Plug-Ins/CLAP` | `~/.clap`, `/usr/lib/clap` |
| Audio Unit | | the system's list of components | |
| LV2 | | | `~/.lv2`, `/usr/lib/lv2`, `/usr/local/lib/lv2` |

**VST 2 plugins** play through an add-on of their own,
[holo-vst2](https://github.com/shooter-git/holo-vst2): a format module (below) kept apart from HO[LO]
Desk, since Steinberg no longer licenses VST 2's interface. Put it in HO[LO] Engine's add-ons folder and
start the Engine again; its plugins are listed as VST2 (a plugin with a VST3 too is played as VST3).

`CLAP_PATH` adds folders and `LV2_PATH` takes the place of LV2's, as other hosts read them; **Settings ›
Plugins** adds more for each format. Each plugin file is looked at once, by a process of its own: one that crashes or takes
more than a minute is set aside, with why, and **Try again** is beside it. What was found is kept
(`plugins.json` in the Engine's settings folder) and looked at again only when a file changes;
**Look for new ones** and **Look at every plugin again** are in Settings › Plugins.

The Library (and its search), the instrument picker (a track's instrument slot) and the plugin menu of a
Mixer strip list them first, under **Installed plugins on _this computer_**, with each one's maker and
format, then each plugin host's (below) under its own name. A plugin in several formats is listed in each.

A track or a slot says which computer its plugin plays on, and how it's doing: loading, playing, its
latency, crashed (with **Restart**), or not on this computer.

## Their windows

Double-click an installed plugin's slot (or choose **Open its own window**) and the Engine opens its
window on this computer's screen, in front. The window follows the plugin when it resizes itself (a
plugin that loads something bigger), takes your resizing where the plugin allows it, and has the
screen's scale. Its place and whether it's kept on top are remembered for that plugin. Closing it keeps
its sound with the song.

The knobs button beside a slot opens HO[LO]'s own window for it instead: every parameter by name, with
the plugin's own value text, searchable, each a slider. It works wherever the plugin plays, and is what
lanes, MIDI learn and the agent use.

## Their sound, kept with the song

When a plugin's state changes (a knob in its window, a sound picked in its browser), the Engine reads
it two seconds after the last change and the studio keeps it as a file of the song's (`pst_…`, beside
its recordings), the song pointing at it: one step you can undo, called "_Plugin_'s sound". Undo sends
the earlier state back to the plugin. A state file is never changed once written, travels with the
song (a `.holo` file, a copy), and is let go of thirty days after nothing names it.

When a song opens, each plugin takes its state, then plays one silent block, and any parameter that
isn't what the song saved is set again (some plugins leave a page of their sound out of their state).

**Sounds of your own.** HO[LO]'s window for a plugin has **Keep this sound…**: the sound it has now,
kept under a name on the host (`data/plugin-sounds`), for any song; **Use a kept sound…** puts one on
it, one step you can undo. The agent's `fx sound` does the same (`list`, `save`, `use`).

**Recording its moves.** As the song plays, a parameter moved in a plugin's own window records into its
lane on a track in Touch, Latch or Write, as a hand on a fader does: a Touch pass is written once the
parameter rests a moment. Its lane is named for the parameter.

**Profiles.** What's known of one plugin can be written down, by you or the agent (`plugins` with
`installed` and `profile`), and is kept on the host (`data/plugin-profiles`), never shipped: names for
its macros (shown first in HO[LO]'s window, and in the agent's `fx params`), names for its outputs
(used for the buses its outputs go into), whether it renders in real time only (freezes then play it in
real time), and notes.

## Where they play

Every HO[LO] Engine is a **plugin host**: a computer with a stable id and its name (`--name` changes
it). A song's installed plugin names the host it plays on. Where that host isn't the computer you're
at, or isn't running:

- a track whose instrument is an installed plugin plays its frozen render, the newest it has (current
  or not), and is silent without one; its header says so;
- an installed insert is left out, and its strip plays on without it.

When the Engine here has the same plugin installed, the slot offers **Play it on this computer**,
one step you can undo. It never moves by itself: plugins whose licenses allow one computer at a time
stay where you put them.

One studio at a time has an Engine's sound, and its plugins: another takes them over, as it takes the
sound device. A page reloaded within two minutes finds its plugins still loaded.

When a plugin's computer is away (a plugin host gone from HO[LO], or another computer's Engine), its
slot names that computer and says what plays instead: the track's render, or nothing until there is one.

## Plugin hosts on other computers

A computer with plugins installed (a studio PC, a virtual machine) can offer them to every studio of a
HO[LO] running elsewhere, the studios on computers that don't have them included:

```bash
holo-engine --serve https://studio.example:47800
```

**Set up to start when you sign in.** `--start-at-sign-in` added to those arguments has the downloaded
Engine start that way whenever you sign in, and starts it so now: a Startup command on Windows
(minimized), a LaunchAgent on macOS, an autostart entry on Linux (the desktop session, which plugin windows
need), with what it says going to `holo-engine.log` in its settings folder. `--no-start-at-sign-in` takes
it away. On a computer that only serves plugins, one line installs HO[LO] Engine on its own (no HO[LO]
Desk, no Node), checked against the release's sha256, and sets that up, naming the studio:

```powershell
# Windows (PowerShell)
$env:HOLO_SERVE = 'https://studio.example:47800'
irm https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.ps1 | iex
```

```bash
# Linux or macOS
curl -fsSL https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.sh |
  HOLO_SERVE=https://studio.example:47800 sh
```

(`HOLO_ENGINE_NAME` names the computer there; without `HOLO_SERVE` it only installs the Engine.) It keeps
itself up to date from then on, as does a format module that names its releases (holo-vst2 has a one-line
installer of its own). On Windows, allow HO[LO] Engine on private networks when Windows asks, so studios'
Engines on the network can play its plugins live.

The first time, it asks to be linked, as `holo link` does: a 4-character code shows there and in the
studio's **Settings › Other devices › Linked music**, where a device allowed in Settings › Agent
approves it. A request lasts ten minutes: one that lapses unapproved is followed by a new one with a new
code, and while the server can't be reached it asks again every 30 seconds, so a plugin host started at
sign-in waits for you (only a denial ends it). Its token is kept in HO[LO] Engine's settings folder
(`plugin-hosts.json`, readable by its owner only); the server keeps only its hash, and **Unlink** there
disconnects it at once. Once linked it asks no more, and comes back by itself after the server or the
network has been away. It connects out to the server, so nothing has to reach into the plugin host.

Then, from any studio of that HO[LO]:

- its plugins are in the studio's Library and menus, under **Installed plugins on _computer_** (a phone
  with no HO[LO] Engine has them too), and in the agent's and `holo`'s lists (`plugin:NAME@COMPUTER`):
  one picked there plays there;
- the song's plugins that play there are loaded there, so their parameters, their state and their own
  windows can be reached: HO[LO]'s window for a plugin lists its parameters, **Open its window on
  _computer_** opens it on that computer's screen, and **See its window here** shows it in the studio,
  where a click, a drag, the wheel or a key (while the picture has focus) goes to it there; the agent's
  `fx window` works the same;
- what you change in them is kept with the song, as for a plugin on this computer;
- a window the plugin opens of its own (a dialog, a menu) is what HO[LO]'s window shows and takes
  clicks and keys while it's open, on Windows: HO[LO]'s window says so, and the agent is told to choose
  in it or close it;
- a multi-out plugin's other outputs can go into buses of their own, as for one on this computer: as
  many as a studio's Engine hears from it live (eight stereo pairs, the first in its track);
- **Freeze** renders the track there, offline, by fresh instances of its plugins: the host fetches what
  the render needs from the server (packs, the song's recordings and plugin states), renders it and
  uploads the WAV with a ticket of its own; the track is frozen to it, one step you can undo.

**Playing them live.** A studio with HO[LO] Engine running on its own computer plays a plugin host's
plugins live, when the two computers share a local network or a tailnet: the studio asks its HO[LO] for
a ticket (good once, for a minute; the plugin host is told of it), and its Engine connects straight to
the plugin host (port 47831, `--serve-port` changes it). Each block goes there and comes back; its sound
comes back a lead late, at first twice the measured round trip and two blocks, so the song's notes go
to it that far ahead and the song stays in time, while what you play on it live is heard that late (the
track's header says how much: a few milliseconds on a wired network, more over Wi-Fi or a long way). A
block that doesn't come back in time is silence there, never a wait; the lead then deepens, and eases
back after a calm minute. Its plugins' windows, parameters and state are reached as above. Where it
can't be reached live (no Engine here, another network, its HO[LO] Engine gone), the track plays its
frozen render: freeze it after changing its sound to hear the change there.

**On Windows**, the first time a plugin host starts, Windows Firewall asks whether *HO[LO] Engine* may
take connections. Allow it on private networks for studios on your network or tailnet to play its
plugins live; everything else (its plugins' windows, parameters, freezes) goes through HO[LO]'s server
and needs nothing. While that question, or any of Windows' own dialogs, is on its screen, a plugin's
window can't come to the front there: some plugins then take a click as only bringing their window
forward, and the agent says so.

Played live, a plugin host plays a track's plugin instrument; an installed insert on another computer
is left out (its strip plays on without it), and a track's MIDI effects play here, before it.

A plugin host plays what the studio that asked last, and still asks, wants: a studio opening a song
with nothing on it doesn't take another studio's plugins away. Two minutes after no studio asks for
them any more (the song closed, the page gone), it lets go of them: they don't stay loaded, and it's
quiet enough to update itself.

## Freezing, bouncing and creations

Only a plugin host loads a plugin. Every other render plays frozen renders.

- **Freezing** a track that plays through installed plugins on this computer renders it in HO[LO]
  Engine, offline (faster than real time where the plugin can be), with fresh instances of its
  plugins loaded from the song's states, on a thread of its own: what you're playing goes on. The
  render comes back to the studio, goes to the song's files, and the track is frozen to it, as
  freezes on the host are. A track whose plugins play on a plugin host linked to this HO[LO] is frozen
  there (above); one whose plugins play on another computer that isn't is frozen from the studio
  there, and the host's own freezes and the agent's say which computer.
- **A bounce** of a song with installed plugins on this computer is made by the Engine the same way.
- **Before any bounce or stems**, each heard track that plays through installed plugins the bounce's
  renderer doesn't load (the host's loads none; this computer's Engine loads only its own), whose
  render is missing or out of date, is rendered first by its plugins' computer, as a freeze is: a
  plugin host linked to this HO[LO], or, for the stems the host makes, this computer's Engine. The
  bounce plays those renders; the tracks aren't frozen to them (the renders go thirty days after
  nothing names them). A track that can't be rendered so (its computer isn't connected, its plugins
  are on two computers, it shares a plugin) plays the render it has, out of date, or nothing, and the
  bounce says so: in the studio, in `holo bounce` and `holo stems`, and to the agent. So do installed
  plugins on buses and Stereo Out it leaves out.
- **A render's end**: some plugins never fall quite silent once their notes are let go of (a noise
  floor of their own). What's under a 24-bit step (about -144 dB) counts as silence, and is trimmed.
- **Creations** (`holo build`, at any engine version) load no plugins: a song written into a creation
  has each plugin track as the audio track that plays its render. Sending is refused, naming the
  tracks, while a render is missing or out of date: freeze them first. Plugins on buses and Stereo Out
  are left out. A song that repeats or jumps can't carry renders yet (they're the song as played).

A track whose plugin plays its other outputs into buses of their own is rendered with every output in
the same pass: the track's file, and a file for each output, which plays into its bus at unity as the
plugin's own output does (a freeze, the renders before a bounce, a plugin host's renders alike). A plugin
host whose HO[LO] Engine is from before this renders the first output alone, so it says to update it
(it updates itself when it's quiet).

Tracks that share one plugin (another track playing it on its own MIDI channel) can't be frozen yet.

## The agent and `holo`

The studio tells the host which computer its Engine is and what's installed there, so the agent and
`holo` reach those plugins through it:

| To | Tool | `holo` |
|---|---|---|
| See what's installed, by computer | `instruments`, `plugins` | `holo instruments`, `holo plugins` |
| Play one on a track | `track_add` / `track_set` `instrument: "plugin:NAME"` | `holo track add NAME --instrument "plugin:NAME"` |
| Put one on a track, a bus or Stereo Out | `fx` `add` `plugin: "plugin:NAME"` | `holo fx add T "plugin:NAME"` |
| Read its parameters by name | `fx` `params` | `holo fx params T instrument` |
| Set them by name (0 to 1) | `fx` `set` `params` | `holo fx set T instrument "Cutoff=0.4"` |
| See its window, click, scroll and type in it | `fx` `window` | `holo fx window T instrument look --out w.jpg`, `click --x 120 --y 40` |
| Open or close its window on its computer | `fx` `window: open/close` | `holo fx window T instrument open` |
| Keep its sound under a name, use one | `fx` `sound: save/use/list` | `holo fx sound T instrument save NAME` |
| Write what's known of it (macros, outputs) | `plugins` `installed`, `profile` | `holo tool plugins --installed NAME` |
| Freeze it | `track_set` `freeze` | `holo freeze T` |

"plugin:NAME@COMPUTER" picks a computer, and "plugin:FORMAT:UID" an exact plugin; with several
formats, VST3 comes first, then CLAP, Audio Unit and LV2. `"instrument"` is a track's plugin
instrument, else a plugin is named by its name or its id (`fx show` lists them).

**Choosing a sound in a plugin's own browser** works the same for every plugin: `window: "look"` gives
the agent a picture of the window, and `click`, `scroll`, `type` and `key` go to that window only, at
x, y in the picture's pixels, then it looks again. What it picks is kept with the song as a sound picked
by hand is. The agent never reaches anything else on the computer. On Windows, many plugins only take
real input (they ask Windows where the pointer is): a click, the wheel or typing brings the plugin's
window to the front and moves the pointer there for the moment it takes, then back. On macOS, seeing a window needs
HO[LO] Engine to have **Screen Recording** in System Settings › Privacy & Security (once); Windows and
Linux need nothing.

## How it works

- **A helper process, not the Engine.** Plugins load in `holo-plugins`, a native program that travels
  inside HO[LO] Engine. By default each plugin runs in a helper of its own (`--isolation each`): a
  crash takes one plugin with it. `--isolation vendor` puts a maker's together; `--isolation together`
  all of them in one (the least memory). None adds a buffer of latency.
- **A block at a time, in step.** For each 128-frame block the Engine's render thread writes the
  block's notes, parameter changes, the transport and any input into the helper's shared memory and
  wakes it (a futex on Linux, `__ulock` on macOS, an event on Windows); the helper's audio thread runs
  the plugin and wakes it back; the render thread reads the sound in the same block. Every plugin
  instrument is started first and rendered while HO[LO]'s own strips are, so they run side by side on
  their own cores. One round trip, measured in CI: a few microseconds at the median, under 120 µs at the
  99th percentile.
- **Audio priority.** The helpers' audio threads run as the Engine's do: MMCSS "Pro Audio" on Windows,
  a time-constraint thread on macOS, `SCHED_FIFO` on Linux where allowed.
- **One instance.** A strip with an installed plugin is rendered on the Engine's render thread, never
  ahead on another, so what you play and the song reach the same instance.
- **Latency.** A plugin's own latency is compensated like HO[LO]'s look-ahead effects; a change is
  taken at the next block.
- **Crashes and hangs.** A helper that ends, or that doesn't answer for two seconds, leaves its plugins
  silent; they come back once by themselves, with their newest state. A second time within a minute,
  **Restart** brings them back.
- **On Apple silicon,** a plugin built only for Intel runs in the helper under Rosetta.

## For format module authors: the helper protocol

A format the helper doesn't host itself can be added by a **format module**: any program that speaks
the helper protocol, version 1. Nothing in the song, the studio, the agent or `holo` depends on which
formats there are: `format` is an open string everywhere, shown by the module's own name.

**Modes.** `PROGRAM [ARGS] scan --format FORMAT --path FILE` writes `{"plugin":{…}}` for each plugin in
the file (`format`, `uid`, `name`, `vendor`, `version`, `kind`, `category`, `path`, `archs` and `caps`,
as `apps/companion/src/plugins/catalog.ts`' `CatalogPlugin` has them), then `{"done":true,"count":N}`
(or `{"error":"…"}`), one JSON object a line, and exits; one that crashes or takes over a minute is set
aside. `PROGRAM [ARGS] host --shm NAME --slots N` creates the shared memory and events named `NAME`
(below), says `{"ev":"ready","shm":"NAME","bytes":N,"slots":N}`, and takes one request a line on stdin,
`{"id":N,"op":…}`, answered `{"id":N,"ok":true,…}` or `{"id":N,"error":"…"}`; unasked, it says events as
`{"ev":…,"slot":N,…}`. `ARGS` are the module's own (`args` in its `module.json`).

| op | what | answer |
|---|---|---|
| `hello` | | `formats`, `windows` (it can open them), `protocol` ([major, minor]) |
| `load` | `slot, format, path, uid, rate, block, offline?` | `plugin, latency, editor` |
| `unload` | `slot` | |
| `activate` | `slot, rate?, offline?` | |
| `state-get` / `state-set` | `slot` / `slot, state` (base64) | `state` |
| `params` | `slot` | `params: [{index, id, name, value, text, automatable}]` |
| `param-get` / `param-set` / `param-text` | `slot, index[, value]` | `value` / / `text` |
| `latency` | `slot` | `latency` |
| `editor-open` / `-close` / `-front` / `-pin` / `-frame` | `slot, title?, pin?, x?, y?` | `x, y, width, height` |
| `look` | `slot, quality?` | `width, height, jpeg` (base64) |
| `input` | `slot, kind (move, down, up, wheel, text, key-down, key-up), x, y, button, dx, dy, key` | |
| `quit` | | |

Events: `dirty` (its state changed), `latency`, `params-changed`, `param` (a parameter moved in its
window: `index, value`), `editor-closed`, `editor-resized`, `restarted`.

**Shared memory** (`apps/companion/native/plugin_ipc.h`, all little-endian, 64-byte cache lines):
a header (`magic` `0x504C4F48`, `major`, `minor`, `slots`, `block` = 128, then `go`, `done` and `beat`
counters on lines of their own, and a list of slots to run), then one slot per plugin: its control
(state, frames, flags, the block's transport), status and latency, up to 512 events of 32 bytes
(note on/off with a note id, controllers, pitch bend, pressure, program, expression, raw MIDI, all
notes off), up to 512 parameter changes, events and parameter changes the plugin made, then 8 input
channels and 64 output channels of 128 floats. `holo-plugins layout` prints every offset. To run a
block the Engine increments `go` and wakes the helper; the helper runs every listed slot, writes
their status, increments `done` and wakes the Engine. Names: shared memory `/NAME` (POSIX) or
`Local\NAME` (Windows), and on Windows the auto-reset events `Local\NAME-go` and `Local\NAME-done`.

**Versioning.** A change that an older Engine or module can't read raises `major`; the Engine
refuses a module whose major it doesn't know, and says so. New fields are optional and raise `minor`.

**A module** is a folder with a `module.json`, in one of HO[LO] Engine's add-ons folders: `addons` in its
settings folder, `holo-addons` beside it, or a folder in `HOLO_ENGINE_ADDONS`:

```json
{ "format": "vst2", "name": "VST2", "protocol": 1, "os": "win32", "arch": "x64",
  "exe": "holo-vst2.exe", "args": [], "ext": [".dll"], "folders": ["%PROGRAMFILES%\\VSTPlugins"] }
```

`format` is its own id (lower case letters, digits and `-`), `exe` its program (beside `module.json`),
`ext` which files are its plugins and `folders` where they are (`%VAR%`, `$VAR` and `~` are filled in;
Settings › Plugins adds more). The Engine says in its log which modules it uses, and why it refuses one:
another protocol major, another system or processor, a format hosted already, or no program. The
helper can itself be a module: `holo-plugins --as NAME=FORMAT` hosts FORMAT's plugins under the format
NAME, which is how CI tests the extension point.

### Keeping an add-on up to date

A module can keep itself up to date with HO[LO] Engine's own updates. Its `module.json` says its version
and where its releases describe themselves:

```json
{ "format": "vst2", …, "version": "0.1.2",
  "updates": "https://github.com/OWNER/REPO/releases/latest/download/holo-addon.json" }
```

Each release attaches that `holo-addon.json`: the module's format, its version, the helper protocol it
speaks, and a zip for each computer (by `platform-arch` as Node names them, or the platform alone for one
zip that serves both kinds of Mac), each with its sha256. A url is the release's own (or relative to the
description):

```json
{ "format": "holo-addon", "id": "vst2", "version": "0.1.2", "protocol": 1,
  "files": { "win32-x64": { "url": "https://github.com/OWNER/REPO/releases/download/v0.1.2/holo-vst2-win32-x64.zip", "sha256": "…" },
             "linux-x64": { … }, "darwin": { … } } }
```

The Engine checks it when it checks its own release. A newer version, for its protocol major, is
downloaded, checked against its sha256 and unpacked beside the module's folder (as `.NAME.update`;
folders starting with a dot are never modules). It must hold a `module.json` (at the top, or in the zip's
one folder) for the same format and protocol, with its program. When nothing plays through the Engine it
swaps the folders, forgets what the module's plugins were found to be, and starts again, so they're
looked at again. Only https (or this computer), only the description's checksums. holo-vst2's
`describe.mjs` writes one from a release's zips.

## Troubleshooting

- **A plugin isn't listed.** Settings › Plugins: is it set aside (with why)? Is its folder one the
  Engine looks in? Add the folder, then **Look for new ones**.
- **It says "not on this computer".** The song's plugin plays on another computer (its name is on
  the slot): **Play it on this computer** where it's installed here too.
- **It crashed.** **Restart** on its slot. If it crashes again, try `--isolation each` (the default),
  and tell the plugin's maker; the song keeps its last state.
- **Its window doesn't open.** A computer without a desktop (a server, a locked remote session) can't
  draw plugin windows: HO[LO]'s own window for it still works.
- **Its window can't be seen by the agent on a Mac.** Give HO[LO] Engine Screen Recording in System
  Settings › Privacy & Security, then start it again.
- **Copy protection.** Some plugins check their license against the computer they run on, and some
  refuse virtual machines; HO[LO] can't change either.
