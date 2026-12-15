# An experience's music, made with a coding agent and HO[LO]

You're making an [experience](creations.md) (a game, an app, a film, a podcast, an installation, a website)
in its own repository with a coding agent: Claude Code, Codex, Cursor or Antigravity. Its music is made in
HO[LO]. Through `holo mcp`, the coding agent can do all of this without leaving the experience's
repository:

- write and change its cues in HO[LO];
- set their loops and loudness;
- check them with HO[LO]'s measuring tools;
- send them into its music folder;
- build them;
- write the code that plays them.

You listen and adjust in the studio, on your computer or your phone, as with any song. The experience's
folder is the real copy of its music. The HO[LO] it was written in is a workspace: a song left in its list
can always be brought in again from the experience.

This page walks through one example from start to finish: *Lantern Run*, a made-up game whose code is
public and whose music isn't. Any experience goes the same way; only the music asked for and the code that
plays it (step 5) are a game's here.

## 1. Set up, once

**The music's folder.** In Lantern Run's repository:

```bash
cd ~/code/lantern-run
holo init . --title "Lantern Run" --remote <a private repository's URL>
```

That gives Lantern Run its music folder ([how it's laid out](creations.md#setting-one-up)):

```
lantern-run/
  .holo/              the music's sources: ignored by Lantern Run's git, a private repository of its own
  assets/music/       what Lantern Run commits: each piece's WAV, its cues, and a README with the credits
  .gitignore          /.holo/
  ...                 Lantern Run's own code
```

Commit `.gitignore` and `assets/music/` with Lantern Run. `.holo/` is never committed with it: HO[LO] commits
to it as the music changes, and `holo experience push` sends its history to the private remote.

**Which HO[LO].** Either works:

- **A HO[LO] on the computer you code on.** Nothing more to set up.
- **Your main HO[LO], on another computer** (the one with the audio interface and the speakers, which
  your phone reaches too). Point `holo mcp` at it with `HOLO_URL`, in your own configuration (below).
  Lantern Run's folder stays on this computer: `holo mcp` writes it here itself. An experience pinned
  newer than that studio's engine can't be sent music from it: pin it to that studio's engine first
  (`holo update-engine . --for-studio <its address> --older`). To use the studio's own *Send* and
  *Hear it as Lantern Run* there too, also `holo link` the folder to it
  ([Making an experience's music on another computer](creations.md#making-an-experiences-music-on-another-computer)).

**The coding agent.** `holo mcp --print-config` prints what to add, in the agent's own private settings.
HO[LO] never writes them itself. For Claude Code, in Lantern Run's folder:

```bash
holo mcp --print-config claude --creation .
```

```
  claude mcp add --scope local holo -- holo mcp --creation /path/to/lantern-run
```

Claude Code's local scope is this folder, for you only: nothing goes into Lantern Run's repository. For
Codex, `holo mcp --print-config codex --creation .` prints the lines for your own `~/.codex/config.toml`
(or a `codex mcp add` command):

```toml
[mcp_servers.holo]
command = "holo"
args = ["mcp", "--creation", "/path/to/lantern-run"]
tool_timeout_sec = 240
# Codex calls holo's tools without asking before each one (they reach only this project's songs, and files only in its folder).
# Without this line it asks each time, and codex exec, which can't ask, refuses them.
default_tools_approval_mode = "approve"
```

`tool_timeout_sec` gives a long call (a build, a measurement) time to finish. `default_tools_approval_mode`
lets Codex call HO[LO]'s tools without asking you before each one, as HO[LO]'s own Codex harness does:
with `--creation`, they reach only Lantern Run's songs and files in its folder. Leave the line out to be
asked each time; `codex exec`, which has no one to ask, then refuses every call.

For Antigravity, `holo mcp --print-config antigravity --creation .` prints the server for your own
`~/.gemini/config/mcp_config.json` (or an `agy mcp add` command), with `"timeoutSeconds": 240` for the
long calls:

```json
{
  "mcpServers": {
    "holo": {
      "command": "holo",
      "args": ["mcp", "--creation", "/path/to/lantern-run"],
      "timeoutSeconds": 240
    }
  }
}
```

and the permission that lets it call HO[LO]'s tools without asking you before each one, for your own
`~/.gemini/antigravity-cli/settings.json`: `{"permissions": {"allow": ["mcp(holo/*)"]}}`. With
`--creation`, they reach only Lantern Run's songs and files in its folder. Without it, Antigravity asks
each time, and `agy -p`, which can't ask, refuses every call. Antigravity reads each tool's description when
it first needs the tool, so HO[LO]'s whole list costs it little up front. In `agy -p`, a built-in tool
it would have to ask about (a shell command, a file written) ends the run without an answer: deny those
in the same settings (`"deny": ["command(*)", "write_file(*)"]`) and it carries on with HO[LO]'s.

For HO[LO] on another computer, set `HOLO_URL` before printing: it goes in that private configuration,
never in Lantern Run. A team that wants a shared project file uses `--shared`: the file refers to each
person's own `HOLO_URL` and names no address.

From then on, the agent's HO[LO] tools reach only Lantern Run's songs, and files only in its folder. Your
other songs, and other experiences', stay out of reach of an agent that also reads the web. That limit is on
HO[LO]'s tools only: the app's own tools (reading files, running commands) reach whatever that app allows
them, so set those in the app itself. Antigravity, for one, reads HO[LO]'s tool descriptions with its own
file reading, which then has to stay on.

## 2. Ask for music

> Make a calm exploration loop for the forest level: 90 BPM, 32 bars, D Dorian, harp and low strings.
> Then a combat layer in the same key and length that can come in over it.

The agent makes two pieces, writes them, loops them and checks them. A typical run, in its tool calls:

```
piece_new      {"title": "Forest, exploring", "piece": "forest_explore"}
song_set       {"tempo": 90, "key": "D dorian"}
track_add      {"name": "Harp", "instrument": "synth:Harp Pluck"}
track_add      {"name": "Low Strings", "instrument": "synth:Strings Ensemble"}
chords         {"set": "1=Dm7 5=G 9=Dm7 13=Am7"}
notes_write    {"track": "Harp", "at": "1", "notes": "D4:1 F4:1 A4:1 C5:1 …"}
timeline       {"action": "sections", …}
looping        {"start": "1", "end": "33", "tail": 4}
finish_master  {"lufs": -18, "ceiling": -1}
measure        {"what": "mix"}

piece_new      {"title": "Forest, combat", "piece": "forest_combat"}
…              the same tempo, key and length; drums and brass, in stacks
stack          {"action": "make", "name": "Drums", "tracks": ["Taiko", "Frame Drum"]}
finish_master  {"lufs": -18, "ceiling": -1}
measure        {"what": "mix"}

song_open      {"song": "forest_explore"}
```

The agent can't hear. It measures (levels, loudness, the balance, where tracks mask each other), then
opens the piece in the studio and asks you to listen.

## 3. Listen, and change things

Listen in the studio, on your screen or your phone. Change things there yourself, or say what to change:
the agent edits the same song, and each change is one step you can undo in the studio, labelled with the
agent's name ("Claude Code: …"). The song's history says who changed what.

## 4. Into Lantern Run

When you're happy with a piece, the agent sends it and builds it:

```
piece_send       {"song": "forest_explore"}
creation_build   {}
```

- **`piece_send`** writes `.holo/sessions/forest_explore.holo.json` (and `forest_explore.audio/` when the
  piece has recordings), pins the sample packs it plays, and commits it in `.holo/`: "send
  forest_explore, from Claude Code". If Lantern Run's copy changed since the song last had it (another
  studio sent a version, or a teammate's was pulled), it refuses and says so: `piece_pull` brings
  Lantern Run's version into the studio (in a studio that has the song open, as one step its Undo takes
  back), or `"force": true` keeps the studio's.
- **`creation_build`** runs Lantern Run's own pinned engine, with the exact Node.js it pins, and writes
  `assets/music/forest_explore.wav` and `forest_explore.cues.json`: the same samples on any computer that
  has `.holo/`. Its answer lists the files it wrote. If that Node.js isn't installed, it says how to install it; it builds with another only
  when asked to (`"any_node": true`).
- **`creation_check`** says what would let the private sources out (and what the pinned engine plays
  differently from the studio). Run it before pushing Lantern Run.

Lantern Run commits `assets/music/`. `holo experience push` sends the music's history to its private
remote.

## 5. The code that plays it

That's the coding agent's own job, in the experience's own language and tools. The cues file says where
the music is in the WAV: its tempo, bars and sections in seconds and sample frames, and, for a loop, its
turn (the file starts at the loop's start, so the turn is its first `loop.seconds`; what follows is the
loop's start again, for a fade-out to cross into). An app, a website or an installation plays it the same
way: on a cue of its own where a game has an enemy.

Lantern Run is a game in the browser, with the Web Audio API: both pieces start together, the exploration
loops, and the combat layer fades in on the next bar line when an enemy is near.

```ts
const audio = new AudioContext();

async function load(name: string) {
  const [wav, cues] = await Promise.all([
    fetch(`assets/music/${name}.wav`).then((r) => r.arrayBuffer()).then((b) => audio.decodeAudioData(b)),
    fetch(`assets/music/${name}.cues.json`).then((r) => r.json()),
  ]);
  return { wav, cues };
}

const explore = await load('forest_explore');
const combat = await load('forest_combat');

/** A piece looping from its turn, through a gain of its own. */
function play(piece: { wav: AudioBuffer; cues: any }, at: number, level: number) {
  const source = audio.createBufferSource();
  source.buffer = piece.wav;
  source.loop = true;
  source.loopStart = 0;
  source.loopEnd = piece.cues.loop.seconds;
  const gain = audio.createGain();
  gain.gain.value = level;
  source.connect(gain).connect(audio.destination);
  source.start(at);
  return gain;
}

const start = audio.currentTime + 0.1;
play(explore, start, 1);
const combatLevel = play(combat, start, 0);

/** The next bar line after now, from the cues (one tempo and meter, as these pieces have). */
function nextBar(): number {
  const { bpm } = explore.cues.tempo[0];
  const { num, den } = explore.cues.meter[0];
  const bar = num * (60 / bpm) * (4 / den);
  const into = (audio.currentTime - start) % explore.cues.loop.seconds;
  return audio.currentTime + (bar - (into % bar));
}

function enemyNear(near: boolean) {
  const at = nextBar();
  combatLevel.gain.setTargetAtTime(near ? 1 : 0, at, 0.5);
}
```

### One piece in layers

Instead of two pieces, one piece can come apart: its stacks (drums, harmony, melody) built as files of
their own, which Lantern Run brings in and out. Ask for it:

> Put the forest loop's parts in three stacks, Drums, Harmony and Melody, and build its layers.

The agent stacks the tracks (`stack`), sets `"stems": "stacks"` under `"build"` in Lantern Run's
`.holo/holo.creation.json`, sends the piece and builds it. Beside `forest_explore.wav`, the build writes
`forest_explore.drums.wav`, `forest_explore.harmony.wav` and `forest_explore.melody.wav`, each the piece's
length with its loop, and lists them in the cues:

```json
"layers": [
  { "name": "Drums", "file": "forest_explore.drums.wav" },
  { "name": "Harmony", "file": "forest_explore.harmony.wav" },
  { "name": "Melody", "file": "forest_explore.melody.wav" }
]
```

The layers are the piece before its finish: together they're its mix before mastering, a little
quieter than `forest_explore.wav`. Put a limiter on Lantern Run's music bus (a `DynamicsCompressorNode`
in the Web Audio API), and play the layers, not the finished file, when it layers them:

```ts
const cues = await fetch('assets/music/forest_explore.cues.json').then((r) => r.json());
const layers = new Map<string, GainNode>();
const bus = audio.createDynamicsCompressor();
bus.connect(audio.destination);
const at = audio.currentTime + 0.1;
for (const layer of cues.layers) {
  const wav = await fetch(`assets/music/${layer.file}`)
    .then((r) => r.arrayBuffer())
    .then((b) => audio.decodeAudioData(b));
  const source = audio.createBufferSource();
  source.buffer = wav;
  source.loop = true;
  source.loopEnd = cues.loop.seconds;
  const gain = audio.createGain();
  gain.gain.value = layer.name === 'Drums' ? 0 : 1;
  source.connect(gain).connect(bus);
  source.start(at);
  layers.set(layer.name, gain);
}

// the drums come in with a fight, on a bar line
function fight(on: boolean) {
  layers.get('Drums')?.gain.setTargetAtTime(on ? 1 : 0, nextBar(), 0.3);
}
```

An experience pinned to an engine from before layers builds none: `creation_build` says so, and `holo
update-engine` (the user's choice) pins one that makes them.

## 6. Later

- The music's sources are diffs in `.holo/`'s history, reviewable like code. Lantern Run's repository
  sees only the new audio.
- The same pinned engine builds them again, sample for sample.
- Moving to a newer engine (`holo update-engine`) is a step you choose: it changes what Lantern Run
  builds, and the agent asks before running it.
- A teammate's music: `creation_pull` brings in the private remote's new music, moving forward only,
  and says which pieces changed; `piece_pull` brings each into the studio.

## The tools an experience gets

`holo mcp --creation DIR` serves the agent's tools for songs, and the experience's own:

| Tool | What it does |
| --- | --- |
| `creation_status` | The experience's engine and Node.js, each piece and whether its song in HO[LO] is in step, what isn't built yet |
| `creation_check` | What would let private sources out, and what the pinned engine plays differently |
| `creation_build` | The experience's own pinned build, with its pinned Node.js |
| `creation_pull` | The private remote's new music, moving forward only |
| `piece_new` | A new song for the experience: in the studio, and its file in its folder at once |
| `piece_send` | The song written into the experience's folder, its recordings and packs with it, committed |
| `piece_pull` | A piece brought from the folder into the studio, its recordings keeping their ids |
| `piece_rename`, `piece_remove` | In the experience's folder, committed (removing needs `"confirm": true`) |

`holo://creation/manifest` is the experience's manifest, and `holo://song/<id>/summary` and
`holo://song/<id>/score` a song's state, for an agent to read without a tool call.

An app that takes only so many tools (Cursor) gets `--tools compose`: writing, the loop, measuring, and
`piece_new`, `piece_send`, `piece_pull`, `creation_build` and `creation_status`. See
[the agent's page](agent.md#from-other-apps-holo-mcp) for the rest of `holo mcp`.
