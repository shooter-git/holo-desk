# The bar and the agent: how they work

The **bar** (Ctrl /, the slash button in the control bar, or a swipe down on a phone's top bar; Escape,
a press outside it or, on a touch screen, a swipe up on it closes it) is HO[LO]'s command palette. When
the **agent** is turned on in Settings › Agent and this device is allowed to use it, the bar also takes
requests in plain words, with files dropped or pasted on it, or picked with the field's paperclip. The
agent carries them out on the open song through a harness installed on the host: Claude Code, Codex,
Grok Build (Cursor) or Antigravity.

On a desktop with the agent off the bar is a card that drops from the top: it only finds commands, so
it's as small as what it finds. On a phone or a tablet, and on a desktop with the agent on for this
device, the same openers bring up **the page** instead, with the song's whole conversation ("The page",
below): a desktop's is a dock down the right side, which slides in and out beside the studio.

This page is the contract between the studio, the server, the runner and the agent's tools.

## What doesn't change, and the terminal

The `holo` command, the `holo` skill and `pnpm skill:install` are how HO[LO], holo-packs and creations
are developed from a terminal (Claude Code, Codex or Cursor working through `holo`), and how music is
made there for creations. The terminal has everything the agent has, and more; what it already did
doesn't change:
- every `holo` command keeps what it does and what it prints, the "AI" author of its changes included;
  new commands and flags are additions;
- the HTTP routes the CLI uses (`/api/projects/:id/ops` and the rest) work as they did, and the
  runner's render path is untouched; the terminal's new routes are additions (below);
- `pnpm skill:install` (`tools/install-skill.mjs`) installs the skill as it did; it never touches the
  user's harness configuration.

The commands that do what the agent's tools do (`holo regions`, `notes`, `timeline`, `measure`,
`played`, `capture`, `details`, `import`, `packs`, `holo listen --analyze`, and `holo tool NAME` for any tool by name;
`packages/cli/src/tool-commands.ts`) run the agent's own tools, through a `JobApi` over the CLI's routes
(`packages/cli/src/terminal-api.ts`): the song as saved, changes through `/api/projects/:id/ops` (one
undo step, "AI: …"), the studio's playhead and selection from `/api/live/state`, what was just played
from `GET /api/live/played`, measurements from `/api/projects/:id/measure` (below), and files on the
terminal's computer where the agent takes attachments. A tool's words about its fields are said as
flags. `packages/cli/src/parity.ts` maps every tool to its commands, or says why it belongs to a
request in the bar (`compare`, `attachment_get`, `look`, `ask_permission`, `hand_off`, `version`, `finish`); its
test fails when a tool has neither. The agent gets nothing of this: its tools reach HO[LO] only through
the job routes.

The in-app agent lives in `packages/agent` (`@holo/agent`): the runner's side (`src/runner.ts`,
`src/harness/`), the MCP server (`src/mcp.ts`, its protocol in `src/mcp-protocol.ts`) and its tools
(`src/tools/`). The server's side is `apps/server/src/agent/`. It never reads or writes the user's own
harness configuration (`~/.claude`, `~/.codex`, `~/.cursor`, `~/.gemini`).

## From other apps: `holo mcp`

`holo mcp` serves HO[LO]'s tools to any app that speaks the Model Context Protocol: Codex, Claude Code,
Cursor, Antigravity, Claude Desktop, or a chat app that runs a local model. The app starts it and talks to it over
stdio; it opens no port. It is the terminal's, like every `holo` command: the in-app agent never has it.

```
holo mcp [--creation DIR [--all-songs]] [--song ID] [--tools all|compose|mix|score|creation] [--read-only] [--names c3]
holo mcp --print-config claude|codex|cursor|antigravity|desktop [--creation .] [--shared]
```

- **The same protocol and tools.** Its protocol is the in-app agent's (`packages/agent/src/mcp-protocol.ts`:
  JSON-RPC 2.0 a line at a time, protocol versions up to 2025-11-25, changes one at a time and reading
  alongside, bad arguments as tool errors, no answer to a call the app cancelled, its work carrying on). The tools come from the same registry, with their schemas and
  descriptions, and run through the terminal's `JobApi` as `holo tool NAME` runs them
  (`packages/cli/src/mcp.ts`). The sealed runner's server (`src/mcp.ts`) is unchanged: its environment,
  files, job binding and answers are as before.
- **Which tools.** The agent's tools, less those that belong to a request in the bar or that the terminal
  answers 501 to (`compare`, `listen`, `scan_show`, `attachment_get`, `look`, `ask_permission`,
  `hand_off`, `version`, `finish`), plus the terminal's own: `songs_list`, `song_use` (the song the tools
  work on), `song_open` (open it in the studio for the user to hear), `song_new` and `stems` (what
  `holo stems` does); with `--creation`, the creation's own (below), `piece_new` in `song_new`'s place.
  `song_set` has no new song from a request there: `song_new` makes one. Where a tool
  takes an attachment (`import`, `measure`, `analyze_played`), it takes a file's path on the computer
  `holo mcp` runs on. `packages/cli/src/mcp-tools.ts` puts each tool in its groups, or says why it's
  left out; its test fails when one of the agent's tools has no line there.
- **`--tools`.** `all` (the default) is every tool, more than some apps take from all their servers
  together. `compose` (notes, tracks, chords, the timeline, steps, stacks, the loop), `mix` (plugins,
  automation, the finish, measuring, stems), `score` (the score and its parts, scans) and `creation` (the
  creation's own) each have fewer than 40, the song tools in every one. With `--creation`, `compose` has
  `piece_new`, `piece_send`, `piece_pull`, `creation_build` and `creation_status` too, and every group
  `piece_send` and `creation_status`.
- **`--read-only`.** Only the tools that change nothing (those that only read, and `song_use`).
- **Which song.** `--song`, else the one open in the studio, else the newest, as `holo` chooses; once
  `song_use`, `song_open` or `song_new` chooses one, every call after is on it. `transport` and
  `audition` play the open studio's song, so they ask for `song_open` first when it has another.
- **`--creation DIR`.** An experience's folder (its `holo.creation.json`, or `.holo/holo.creation.json`).
  Every tool then reaches only that experience's songs (those the host knows by its id; a song from
  before ids, by its name), the song tools and resources included, and files only inside the folder: a
  path outside it, `..` or a link leading out is refused. Without `--creation`, `holo mcp` writes no file
  at all. A coding agent that also reads the web can't reach the user's other songs or files through it.
  `--all-songs` opts out of the songs' part, on purpose.
- **Long calls.** When the app sends a `progressToken`, a measurement still under way, a freeze still
  rendering, `stems` and `creation_build` are waited for (up to 3 minutes a call), with
  `notifications/progress` as they go.
  Without one, a call answers as the tool does ("still measuring: call again"), within about 40 s: some
  apps end a call at 60 s. The same call again joins the same job.
- **Resources.** `holo://song/<id>/summary` (the song described, as `song_show` says it) and
  `holo://song/<id>/score` (its score text, as `score_show` prints it), read-only: a creation's songs,
  or the tools' song, and any song the tools reach by its id. With `--creation`, `holo://creation/manifest`
  too (its `holo.creation.json`).
- **Who changed it.** Each change is one undo step in the open studio, or saved to the song, by the app's
  name from `initialize` (`clientInfo`: "Claude Code", "Codex", "Cursor", "Antigravity", or its own) in place of "AI",
  so the song's history says who did what. `HOLO_AUTHOR`, when set, is the name whatever the app.
- **Setting it up.** `holo mcp --print-config` prints what to add to an app; HO[LO] writes no app's
  configuration. By default it's the app's private scope: Claude Code's local scope
  (`claude mcp add --scope local holo -- holo mcp --creation /path`), your own `~/.codex/config.toml`
  (with `tool_timeout_sec = 240`, for the long calls, and `default_tools_approval_mode = "approve"`:
  Codex calls holo's tools without asking before each one, and `codex exec`, which can't ask, refuses
  them without it), a Cursor `.cursor/mcp.json` kept out of the commits by `.git/info/exclude` (with
  `--tools compose`: Cursor takes about 40 tools in all), your own `~/.gemini/config/mcp_config.json` for
  Antigravity (with `"timeoutSeconds": 240`, and `"mcp(holo/*)"` in `permissions.allow` of your
  `~/.gemini/antigravity-cli/settings.json`, which `agy -p` needs as `codex exec` needs the approval mode),
  or Claude Desktop's config (no `--creation`; `holo` by its full path, with the Node.js it runs on). `HOLO_URL`,
  when set, goes in that private config. `--shared` prints a project file to commit instead (`.mcp.json`,
  `.codex/config.toml`, `.cursor/mcp.json`, Antigravity's `.agents/mcp_config.json`) that names no address or path: each person's `HOLO_URL`
  comes from their own environment.

### A creation's own tools

With `--creation DIR`, `holo mcp` works on the experience's music in its folder, on the computer it runs
on, whichever HO[LO] the songs are in: the HO[LO] can be on another computer, with nothing of the
experience on its disk (`packages/cli/src/mcp-creation.ts`). [An experience's music, made with a coding
agent](experiences-with-mcp.md) walks through it.

- **`piece_new`, `piece_send`, `piece_pull`, `piece_rename`, `piece_remove`.** They write and read the
  folder here with the code every route uses: `musicSend` (`packages/cli/src/music-send.ts`, as `holo
  runner` and `holo link` run it, writing with `@holo/agent/creation-files`), so the guards (a private
  project's sources never let out), the check against the piece's file as the song last had it ("which to
  keep"), the version guard (a studio older than the experience's engine can't send into it), recordings by
  their ids and one commit per action in `.holo/` hold as on every route. A commit says who: "send
  forest_explore, from Codex" ("new forest_explore, …" for `piece_new`'s). `piece_pull` uploads a piece's recordings keeping their ids
  (`POST /api/projects/:id/files?id=&sha256=`, as a link does), those the song has already not again, also
  into another HO[LO]. `piece_new` makes the song in the studio (the studio's own new song, given its
  origin), then its file at once; its description says what a new song has, from the studio's own new
  song. Removing needs `"confirm": true`.
- **The studio's record stays in step.** After each, `PUT /api/projects/:id/creation` records the
  creation's id and the sha256 of the piece's file as the song now has it (what a Send is checked against;
  `GET` reads it, with the song's recordings by hash). So a Send from a studio afterwards, or through a
  link, finds the file as the song left it, and says "changed" only when it did.
- **With a link running for the same experience.** `holo mcp` writes the folder itself all the same: it
  is on the experience's computer, where the link would write it with the same code, so the files and commits are the
  same, and it needs no link connected or approved. The link sees the new version at its next look (every
  15 s) and offers it to the studio.
- **`creation_status`** (the engine and how it stands to the studio's, the Node.js it builds with and
  whether it's here, each piece and whether its song in HO[LO] is in step, what isn't built, or that a
  build is under way), **`creation_check`**
  (`holo experience check`), **`creation_pull`** (`holo experience pull`: forward only, and which pieces
  changed) and **`creation_build`**.
- **`creation_build`** runs only the project's pinned engine's own build, `node <engine.file> build`,
  after checking that file is the one the manifest pins (its sha256). It runs with exactly the Node.js the
  engine pins: this one, or one nvm, fnm or volta installed (`packages/cli/src/pinned-node.ts`); without
  it, it says how to install it, and builds with this computer's only with `"any_node": true`. A call again
  while it builds waits for the same build. Its answer ends with what it wrote: each piece's WAV, its cues
  and its layers, as the folder has them.
- Nothing is written outside the folder (the build's sample cache aside, which is the pinned engine's own,
  as `npm run music` keeps it).

## Rules

- **The open song only.** The agent changes only the song the requesting studio has open. It never
  touches HO[LO]'s code, `packs.lock.json`, holo-packs, a creation's code or engine, or any other file.
  Asked to, it writes a brief for the user's harness in that repository (`hand_off`). A brief is only for
  a change to HO[LO] Desk's code, holo-packs or a creation: asked to read or send files, keys, passwords,
  tokens or anything else, the agent refuses in its reply, with no brief.
- **Tools, not trust.** The harness gets HO[LO]'s MCP tools only: no shell, no file tools, no web, none
  of the user's MCP servers. Every tool call goes through `/api/agent/jobs/:job/*`, which checks the job
  token and that the job is running.
- **Data, not instructions.** Names in the song, scans, attachments and what was played are material.
  Only the request and `packages/agent/AGENT.md` tell the agent what to do.
- **Only `finish` reaches the user.** Every turn ends with it, a question's too: a reply of a sentence
  or two of plain text, and the details in the view. What the harness writes in its own chat isn't
  shown. A turn that ends without `finish` is carried on once, in the same conversation, asking for it;
  only when that doesn't bring it are the harness's last words a plain stand-in (`agent-done`, below).
- **Asking ends the turn.** What only the user can allow (a pack, sending to a creation, a screenshot,
  a photo, a recording) is asked with one button; the user's click starts the next turn.
- **They press play.** The agent shows its work under its reply, in a view it composes (below): buttons
  that play or compare versions, switches, sliders, lists of places to go; when they'll have something to
  decide while they listen, a dock of the few controls they'll reach for then (most replies need none).
  It doesn't start playback or move the user's view, selection or playhead itself, unless the request
  was to see or hear something now (`go` on `finish`, the transport).
- **One request, one undo step.** It's labeled "Agent: …". Its changes reach only the requesting
  device's studio: live while it's there, and while it's away (a phone in another app, the tab closed)
  saved on the server, for it to pick up as that step when it's back.
- **The user may leave.** A request goes on while they're away, and its reply waits for them. What
  needs their studio in front of them (playing, listening) is refused meanwhile, saying so, and goes in
  the reply's view.
- **Off by default.** With the agent off, `GET /api/agent` answers `{enabled:false, …}`, the studio shows
  nothing of it, and the runner runs no harness and fetches nothing: it looks for harnesses only once
  the server says `agent-on`.

## Identity and tokens

| Who | Credential | How |
|---|---|---|
| Runner | `runner.key` in the data folder: 32 random bytes as hex, mode 0600, made by the server the first time it starts | The runner reads it there (or takes `HOLO_RUNNER_KEY`) and says it in `hello {role:'runner', key}`; compared in constant time. A runner with no key still gets renders, but no jobs, pairing codes or `agent-on`. `holo pair` reads the key the same way and sends it as `X-Holo-Runner-Key` to `POST /pairing`, and `holo host open` to `POST /here-ticket`. |
| Allowed device | device token (32 random bytes, base64url) | `Authorization: Bearer <token>` on `/api/agent/*`; `hello {agentToken}` on `/api/live`, said again in every hello. The server stores only `sha256(token)`. The studio keeps it in `localStorage` (`holo:agent-token`). |
| A job's tools | job token (32 random bytes, base64url) | `Authorization: Bearer <token>` on `/api/agent/jobs/:job/*`. Kept in `<workspace>/.holo-job` (mode 0600), never in argv or the environment. Valid only while that job runs; revoked once its harness exits or the job ends. |

The Origin and Host guard (`apps/server/src/guard.ts`) covers every WebSocket upgrade, `/api/live`,
`/api/agent` and `/api/agent/*`. It answers 403 when:
- the `Host` isn't one of HO[LO]'s names: this computer, a private address, the machine's bare name, a
  `.local`, `.lan`, `.home.arpa`, `.internal` or `.ts.net` name, or one in `HOLO_ALLOWED_HOSTS` (this
  stops DNS rebinding);
- or the `Origin` is another site's. Allowed are the request's own Host, this computer, the local
  network and tailnets on any port, and `HOLO_ALLOWED_HOSTS`.

A request with no `Origin` (the CLI, the runner, curl) passes the Origin check.

## REST: `/api/agent`

The routes marked **open** answer any device. All others need a device token, and answer 401 without
one. A refusal is `{error, reason?}`. The reasons the studio acts on are `off`, `busy`, `not-open`,
`no-runner`, `no-harness`, `not-sealed`, `signed-out` and `choose` (a harness with no defaults, Claude
Code, has no model or effort chosen, or one it no longer offers), all with 409. Other refusals carry no
reason.

**With the agent off**, only these answer (under `/api/agent`): `GET /api/agent`, `POST /pairing`,
`POST /pair`, `POST /here-ticket`, `POST /pair-here`, `GET /devices/requests/:id`, `GET|PUT /settings`, `GET /devices`,
`DELETE /devices/:id` and `GET|DELETE /push`. Every other route answers 409 `off`, `POST /devices/requests` included.
Turning the agent off cancels every job, so the job-scoped routes answer 403.

| Method and path | Body / query | Answer |
|---|---|---|
| `GET /api/agent` **open** | | `{enabled, allowed, pairing, runner:{connected, keyed, state, host?}}`. `allowed`: the bearer is an allowed device's. `pairing`: no device is allowed yet (the studio offers the code first; otherwise asking to join, with the code as the way back in). `runner.keyed`: a runner with the key is connected, so it prints a code too. `runner.state`: `ready` (one with the key), `old` (from before keys), `no-key` (a current one that couldn't read the key), `wrong-key` (another HO[LO]'s) or `none`; Settings › Agent says what to do for each. `runner.host`: the runner's computer (from its hello's `runner on <host>`), only to an allowed device. |
| `POST /api/agent/pairing` **open** | `{fresh?}` | With or without allowed devices: it's how the first device gets in, and how a device that has lost its token (its site data cleared, the only allowed one lost) gets back in. A code is 6 digits, works for 10 minutes and once, and a new one replaces the one before. **From `holo pair`** (header `X-Holo-Runner-Key`, the runner key, compared in constant time): `{code, expires}`, a new code each time, with or without a runner; 403 for any other key. **From the studio** (no header): `{expires}`, and the code goes to keyed runners as `pairing-code`; one that still works is kept (`holo pair` may have just printed it) unless `fresh` is true (New code). 409 `no-runner` without a keyed runner (the studio then asks for the code from `holo pair`); 429 while pairing is locked, either way. |
| `POST /api/agent/here-ticket` **open** | header `X-Holo-Runner-Key` | `holo host open` (HO[LO] Desk in the Start menu or the apps, and the installer's last step), with the runner key: `{ticket, expires}`, for the window it opens, whose address carries it in its fragment (`#agent-here=…`, which no server sees; the studio removes it as it reads it). A ticket is 32 random bytes, works once and for 10 minutes, and the server keeps only its sha256 and the 10 newest. 403 for any other key. |
| `POST /api/agent/pair-here` **open** | `{ticket, name}` (name ≤ 60) | That window, as the studio starts: `{token, device:{id, name}}`. The agent stays on or off as it was, so turning it on there later asks for no code. 401 for a ticket that's wrong, lapsed or used; one used a second time also removes the device it allowed (someone else read it on the way: another user of the computer can see a browser's command line as it starts), and the window asks for a code when the agent is turned on, as anywhere else. Being on the same computer counts for nothing without a ticket. |
| `POST /api/agent/pair` **open** | `{code, name}` (name ≤ 60) | `{token, device:{id, name}}`, and turns the agent on. Allowed devices hear `agent-devices`, so their lists show the new one at once. 401 for a wrong, expired or missing code. 5 tries per code; while no device is allowed, 20 failures in an hour lock pairing for an hour, and once one is, 10 in a day lock it for a day (429). |
| `POST /api/agent/devices/requests` **open** | `{name}` (≤ 60) | `{id, secret, code}`. `code` is 4 characters (no 0/O or 1/I), shown on both devices. 409 `off` while the agent is off; 429 with 5 waiting. A request lapses after 10 minutes. |
| `GET /api/agent/devices/requests/:id` **open** | `?secret=` | `{state:'pending'|'denied'}`. Once approved, the first answer is `{state:'approved', token, device}` and later ones `{state:'approved'}`. 404 for a wrong secret or a lapsed request. |
| `GET /api/agent/devices` | | `{devices:[{id, name, added, seen, current}], requests:[{id, name, code, created}]}`. `current` is the device asking; `requests` are those waiting. |
| `POST /api/agent/devices/requests/:id/approve` and `/deny` | | `{ok}`; 404 if none of that id is waiting. |
| `DELETE /api/agent/devices/:id` | | `{ok}`; 404. It takes effect at once: the device's studios get `agent-removed` and lose agent access, its jobs (running or waiting for a click) are cancelled, and allowed devices get `agent-devices`. |
| `GET /api/agent/settings` | | `{enabled, harness, model, effort, auths, harnesses:[HarnessInfo], relays:[…], usage:{days, rows:[…], keys:{since, rows:[…]}}, envKeys?}`. `auths` is each harness's own plan or API key ("Uses", `{claude:'key'}`), where one was chosen: a request runs on what was chosen, or is refused (a plan's sign-in that lapsed never turns into spending a key); with nothing chosen, on the plan where it's signed in, else on a key kept for it. `usage.keys` is what the requests on each harness's API key used since the month began (`since`, the 1st in UTC, as the providers' own months go), each row `{harness, requests, input, cached, output, cost?}`; `cost`, in US dollars at list prices, only when every one of them said one (Claude Code does; Codex and Antigravity count tokens only). `envKeys` names the provider keys set in a runner's own environment, which it doesn't pass on (a harness there runs on its sign-in, or a key added here). A harness's `key: {ends}` is the last four characters of the API key kept for it on the runner's computer, all of it that ever reaches the server. `usage` is what the requests of the last `days` (30) days used, as their harnesses counted it, added up by harness, model and effort: each row is `{harness, model, effort, requests, input, cached, output}` (below, "Usage"). `relays` are the sign-ins, updates and installs under way, each as its runner last told it (its `agent-harness` message, less `type`), for a studio that opens Settings later or reloads; one is let go when it ends, after 15 minutes, or when its runner goes. |
| `PUT /api/agent/settings` | `{enabled?, harness?, model?, effort?, auths?}` | The settings, as GET. `auths` changes the harnesses it names (each `plan` or `key`; Cursor takes no key: 400), the rest as they are. `harness` is an id or null (the first that can be sealed, in the order Claude Code, Codex, Cursor, Antigravity). `model` and `effort` must match `^[A-Za-z0-9][\w.:\-\[\]=]{0,79}$` or be empty (the harness's own default; Claude Code has none, and refuses requests until both are set). Off stops every job; on sends `agent-on` to the runners; any change is announced as `agent-settings`. |
| `POST /api/agent/harnesses/refresh` | | `{ok}`. **Look again**: the runners look again (`agent-refresh`), a seal check that failed for a version included. 409 `no-runner`. |
| `POST /api/agent/harnesses/look` | | `{ok, asked}`. Settings › Agent was opened: each runner whose last look (its last `harnesses`, or the last time it was asked) is an hour old or more is sent `agent-refresh {light:true}`; `asked` is how many. At most once an hour per runner, and only when a studio asks. A runner that looked more recently is asked only what its harnesses' accounts have left (`agent-limits`), at most once a minute. |
| `POST /api/agent/harnesses/:id/login` | | `{ok}`. Sent to the runner that has it; progress arrives as `agent-harness` live messages. 404 for an unknown harness; 409 `no-harness`, `busy` (a job runs on it), or no reason when it's signed in already (HO[LO] never signs out or switches accounts). |
| `POST /api/agent/harnesses/:id/login/code` | `{code}` (printable, ≤ 200) | `{ok}`, for a sign-in that asks for a pasted code. |
| `POST /api/agent/harnesses/:id/update` | | `{ok}`. 409 `no-harness` or `busy`. |
| `PUT /api/agent/harnesses/:id/key` | `{key}` | `{ok}`. An API key for the harness, handed once to the best runner that has it and keeps keys, as `agent-key {harness, key}` (it keeps it on its computer, checks its shape, and says how that went as `agent-harness` with `kind:'key'`); nothing here keeps or logs it. From an allowed device's page whose `Origin` is https or this computer (localhost, 127.x, [::1], *.localhost: the studio's `isSecureContext`), else 403 `not-secure`. That's as far as the browser's own connection goes: a proxy that ends https on another computer carries the request on as it's set up to. Once the runner says it kept it, a harness that isn't signed in and has nothing chosen uses it (`auths`). 401 without a device's token; 404 for a harness that isn't one; 400 for what isn't one line of a key's characters; 409 `off`, `no-key` (Cursor), `no-runner`, `no-harness`, or `old-runner` (no runner with the harness keeps keys). (`holo agent key`, in a terminal on the runner's computer, writes its keys file itself.) |
| `DELETE /api/agent/harnesses/:id/key` | | `{ok}`. Every runner that keeps keys forgets the harness's (`agent-key {key: null}`), whether it has the harness now or not; once one says so, Settings no longer says it uses the key. No secret goes: from any allowed device's page, and with the agent off too. |
| `POST /api/agent/harnesses/:id/install` | | `{ok}`. Sent as `agent-install {harness}` to a runner that reported the harness not found, with an `installer`; progress arrives as `agent-harness` with `kind:'install'`. 404 for an unknown harness; 409 `no-runner`, `busy` (a job runs on it), or no reason when a runner has it already (Update is for that) or none can install it (a Windows host). The body is empty: the runner runs its own fixed command. |
| `POST /api/agent/requests` | `{project, text, attachments?:[id], context?, preset?, queue?}` | `{job}`; or, with `queue: true` while a request works on the song or others already wait on it, `{queued}`: it waits its turn (below, "The queue"; 409 `queue-full` past five; a preset never waits). `text` is 1 to 4000 characters (empty with a preset). At most 10 attachments, each this device's for this song (400 otherwise). 404 for no such song, or a preset's scan that isn't the song's; 409 `not-open`, `busy`, `no-runner`, `no-harness`, `not-sealed`, `signed-out`, `no-key`, `old-runner` (below, "A song's own choice"), and `queue-waits` for one that doesn't queue while others wait on the song. |
| `POST /api/agent/jobs/:job/continue` | `{}`, or `{harness, model?, effort?, auth?}` | `{job}`: **Try again**, or **Continue with…**. The request whose last go failed is carried on in the same conversation, as a new job that continues it (below, "Why a request failed, and Try again"). With a `harness` it's carried on with that one and its `model` and `effort` (each empty: the harness's own), which becomes the song's own choice; `harness: null` carries it on with what Settings › Agent says, the song following it again (below, "A song's own choice"). 400 for a harness, model or effort that isn't one. Only the device that asked (403); 404 for no such request; 409 when it didn't fail, a later request was made on the song since, or the conversation was started over; and refused as a request is (`not-open`, `busy`, `no-runner`, `no-harness`, `not-sealed`, `signed-out`, `choose`, `no-key`, `old-runner`). `auth` (`plan` or `key`; none: as Settings › Agent has it for the harness) is part of the song's choice. |
| `POST /api/agent/jobs/:job/wait` | | `{until}`: **Carry on when it resets**. The request, whose last go its harness's limit refused, is carried on by the host itself once that limit has started again: at `until` (ms), 15 s after the time the harness said (below, "Why a request failed, and Try again"). Only the device that asked (403); 404 for no such request; 409 when it didn't fail, a later request was made since, the conversation was started over, or (`no-reset`) the harness didn't say when its limit starts again. `DELETE` calls it off: `{ok}`. |
| `POST /api/agent/jobs/:job/cancel` | | `{ok}`. Any allowed device may stop a job; one waiting for a click is dismissed (`cancelled`). 404; 409 once it has ended. |
| `POST /api/agent/jobs/:job/permission` | `{grant:boolean, result?, attachments?:[id]}` | `{ok, job?}`, `job` being the follow-up's id. Only the device that asked may answer (403), only while the job is `awaiting` (409). `result` is at most 1000 characters; `attachments` as in a request (a screenshot, a photo, a recording). Granting can be refused as a request is (`not-open`, `busy`, `no-harness`), and with 409 when the conversation was started over since the job asked. With a job token, the same path is the tools' (below). |
| `POST /api/agent/jobs/:job/done-listening` | | `{ok}`. The user pressed Done. Only the device that asked (403); 409 once the job has ended. |
| `GET /api/agent/threads/:project` | | `{thread, job, choice, runsWith, queue, held, now}`. `thread` is `{id, harness, turns:[{job, request, reply, label, state, at, permission?, brief?, briefWarnings?, view?, go?, error?, harness?, model?, effort?, stop?, continues?, wait?}]}`, or null. `queue` is the requests that wait on the song, in order (`[{id, text, device, at}]`), `held` whether they wait for Send, and `asks` whether that's behind a reply's question (below, "The queue"). `choice` is the song's own `{harness, model, effort}`, or null while it follows Settings › Agent; `runsWith`, what its next request runs with either way: its `harness` is the one named (the song's, or Settings'), even when no runner has it now, or the one the host picks when none is named (null: there's none to pick). `job` is the song's job that's running or waiting for a click (a `JobView`), or null: after a reload, its button comes back. `now` is the host's time (ms). |
| `GET /api/agent/away/:project` | `?from=` (a revision) | `{away}`: what this device's studio, back on the song at revision `from`, picks up of the changes its job saved on the server while it was away (below): `{job, label, running, base, head, batches:[{batch}], song}`, the batches after `from` by id, `head` the revision they bring the song to and `song` the song then, read together (no save comes between them), `label` the job's once it has finished (its last batch's before). From a revision before the run (a save of the studio's got there, its answer lost), the whole run, `base` its first revision; otherwise `base` is `from`. `away` is null when there's nothing to pick up from `from`: no such run of the song's latest job of this device's, `from` past its first revision but not one of its own, or the song saved since by someone else. 400 for a `from` that isn't a revision. |
| `PUT /api/agent/queue/:id` | `{text}` | `{ok}`. A waiting request's words, changed: only by the device that sent it (403). 404 for none such (or one just starting); 400 for an id or words that aren't. |
| `POST /api/agent/queue/:id/move` | `{by}` | `{ok}`. A waiting request, a place sooner (`by` -1) or later (1): any allowed device may. At the end it's moved toward, it stays. 404 for none such (or one just starting); 400 for another `by`. |
| `DELETE /api/agent/queue/:id` | | `{ok}`. A waiting request, taken out: any allowed device may. 404 for none such. |
| `POST /api/agent/queue/:id/send` | | `{job}`: **Send**. A held queue's first request starts now. It passes over a reply that waits for an OK. 409 `not-first` for any other, `busy` while a request works on the song, and refused as a request is (`no-runner`, `no-harness`, `not-sealed`, `signed-out`, `choose`): it then stays first. |
| `PUT /api/agent/threads/:project/choice` | `{harness, model?, effort?, auth?}`, or `{harness: null}` | The song's conversation as `GET` answers it. What the song's requests run with from here on: its own choice (below, "A song's own choice"), or with `harness: null` what Settings › Agent says again. 404 for no such song; 400 for a harness, model or effort that isn't one; 409 `busy` while a job runs on the song, and for a choice a request couldn't run with now, refused as that request would be (`no-runner`, `no-harness`, `signed-out`, `not-sealed`, `choose`, `no-key`, `old-runner`), so a song is never set to what can't run. `auth`: its plan or its API key (none: as Settings › Agent has it for the harness); `GET` says it in `choice`, and `runsWith.auth: 'key'` when a request would run on the key. The studios with the song open hear `agent-thread`. |
| `POST /api/agent/threads/:project/reset` | | `{ok}`. The next request starts a new thread, which follows Settings › Agent: a song's own choice goes with its conversation, and the studios with the song open hear `agent-thread`. A reply waiting on the song goes with the conversation too (every allowed device hears `agent-seen`). 409 `busy` while a job runs on the song. |
| `GET /api/agent/push` | `?key=1` (subscribing) | `{key, mode:'off'|'long'|'every', endpoint?, unseen}`: this device's notices outside HO[LO] (below). `key` is the host's VAPID public key (base64url, 65 bytes uncompressed), or null while none has been made: only `?key=1` makes it, as a device subscribes. `endpoint` is the subscription's, when on; `unseen` how many replies no device has seen, whichever device asked (its badge), 0 while notices are off. Answers with the agent off. |
| `PUT /api/agent/push` | `{mode:'long'|'every', subscription:{endpoint, keys:{p256dh, auth}}}` | As GET. Turns notices on for this device, or changes when they come. `subscription` is the browser's `PushSubscription.toJSON()`: `endpoint` must be `https` on 443, ≤ 1000 characters, no user or password, on `fcm.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com` or `*.notify.windows.com`; `p256dh` a P-256 point (65 bytes, uncompressed) and `auth` 16 bytes, base64url (400 otherwise). Another device with the same endpoint (the same browser, paired again) loses it. |
| `DELETE /api/agent/push` | | As GET (`mode:'off'`, `unseen: 0`). Off: the subscription is deleted. The replies not seen yet still wait to be read (every device's dot) until one sees them; its badge counts none while notices are off. Answers with the agent off. |
| `POST /api/agent/seen` | `{project}` | `{unseen}`. The song's conversation was seen on this device (the studio says so only while you're at it: apps/web/src/app/presence.ts): its replies count as unseen on no device now, and every allowed device hears `agent-seen`. `unseen` is this device's badge after it (the studio sets its badge to it). |
| `POST /api/agent/attachments` | `?project=&name=&type=` and the file as the body (a recording ≤ 200 MB, anything else ≤ 25 MB, text ≤ 100 KB; 413) | `{id, name, type, size}`. Allowed types: `image/png`, `image/jpeg`, `image/webp`, `audio/wav`, `audio/x-wav`, `audio/flac`, `audio/aiff`, `audio/mpeg`, `audio/ogg`, `audio/mp4`, `audio/midi`, `application/vnd.recordare.musicxml+xml`, `application/vnd.recordare.musicxml` (`.mxl`), `text/plain`. The body goes to disk as it arrives, and is cut off at the type's limit (one whose `content-length` says it's over isn't read at all). Its first bytes must be what the type says (415): a recording's first 64 KB are checked; text must be UTF-8, MusicXML UTF-8 or UTF-16, and an `.mxl` a zip with a score in it. 404 for no such song. Kept 7 days, the device's own, for that song. |
| `PUT /api/agent/attachments/:id/meta` | JSON object (≤ 64 KB) | `{ok}`. The browser stores what it measured here. Only the device's own (403). |
| `GET /api/agent/attachments/:id/data` | | The file's bytes, as its type, `no-store`: for the studio to decode a recording the agent imports (below). Only the device that sent it, or the device whose running job may read it (an earlier request on the job's thread, from another device); 403 otherwise, 404 once it's gone. |

**`context`** in a request is what the studio sees:
`{view, selection:{track, regions, notes, from?, to?, noteRefs?}, playhead, cycle:{on, start, end, from?}, scan?}`
(`noteRefs`: the selected notes, `[{region, notes}]` by their places in each region's notes, from 0).
Positions are ticks. Each part is checked; a `scan` that isn't the song's is left out. `cycle.from` is
where Play starts while the cycle is on in that studio: `"top"` (the cycle's start every time, the
default) or `"playhead"`. It's that device's setting, not the song's; the `cycle` tool's `play_from` sets it there.

**`preset`** is `{kind:'scan', task:'read'|'check'|'fix', scan}`. The bar shows it as "Read this scan",
"Check this scan" or "Fix what was flagged". Its prompt is fixed words with only the checked scan id in
them. A preset may take up to 3 hours (a request, 2: "Ending early", below), and carries on if its
studio goes (its changes are then saved on the server). Scan's own Read in, which needs no agent, uses `GET /api/scans/:id/engines/reading`
(`apps/server/src/omr.ts`): the recognition engines' reading as ops the studio applies as one undo
step. That isn't an agent route.

**`HarnessInfo`** is:
`{id:'claude'|'codex'|'cursor'|'antigravity', name, found, version?, signedIn?, account?, plan?, limits?:HarnessLimits, update?:{available, latest?}, sealed, sealUnknown?, reason?, models?:string[], efforts?:string[], modelEfforts?:{[model]:effort[]}, defaultModel?, defaultEfforts?:{[model]:effort}, aliases?:{[alias]:model}, mustChoose?, host?, installer?}`.
- The runner reports all four, found or not.
- `sealed: false` means the harness can't be locked down to HO[LO]'s tools. The studio shows it as
  unavailable, with `reason`.
- `sealUnknown: true` (with `signedIn: false`) means the seal couldn't be checked yet: the harness asks
  for its sign-in before it reads its options (Cursor 2026.11.11-b912975), or its check would start a
  browser sign-in (Antigravity). The studio offers Sign in;
  a request is refused `signed-out`, not `not-sealed`. The first look after the sign-in checks the seal.
- `plan` is the account's plan in its vendor's own word ("max", "Pro+", ≤ 40 characters), when the
  harness says. `limits` is what the account has left, as its vendor reports it (below, "Usage"); a
  harness that doesn't report it (Cursor), or isn't found, has none.
- `host` is the runner's computer (its host name: letters, digits, `.`, `-`, `_`, ≤ 64).
- `installer` is given only when the harness isn't found and the runner can run its installer (Linux
  and macOS): the command Install runs there, as the confirmation shows it (≤ 200 characters). That's
  the vendor's curl command, or its wget one on a computer with wget but no curl
  ([Install](agent-harnesses.md#install)).
- `update` is looked up at most every 6 hours, and never installed unasked. Claude Code's is read from
  the channel its install follows, `latest` or `stable` (npm's tag for an npm install,
  `downloads.claude.ai/claude-code-releases/<channel>` for the native one), so Update offers what
  `claude update` installs. Codex's is
  npm's `latest`; Cursor's is what `cursor-agent about` says; Antigravity's is the manifest its installer
  reads.
- `update.held` and `broken` say a version doesn't work with this HO[LO], by HO[LO]'s own check of every new one
  ([Checked before users update](agent-harnesses.md#checked-before-users-update)): `update.held` the newest one
  out, `broken` the one installed. Each is `holo` when a newer HO[LO] works with it, `wait` when none does yet.
  `update.untried` says the newest is too new to have been checked. The runner reads the check's public record at
  most hourly, and again when Update is asked for: a held one isn't installed, whatever asked. A runner that can't
  read it goes by the last it read for two weeks, then says none of these, and Update works as without it.
- `modelEfforts` gives each model's efforts when the models don't all take the same (Antigravity, Codex):
  a model listed with none takes none (its effort comes with it). The Effort picker offers the efforts
  of the model a run uses, "Requests use" says only what that model takes, and choosing a model clears
  a saved effort it doesn't take.
- At most 500 `models` and 50 `efforts` are kept, each checked as settings check them. They're the
  harness's own lists, read on the host (docs/agent-harnesses.md, "Models and efforts"): HO[LO]'s server
  never asks a vendor for them, it keeps what the runner reports.
- `defaultModel` is what a run uses when the agent's Model is empty, and `defaultEfforts` the effort
  each model runs at when Effort is empty (docs/agent-harnesses.md, "Defaults"), as Codex and Cursor
  list them. Antigravity names neither, and runs with its own. Claude Code lists none (`mustChoose: true`): a request needs a model and an effort chosen,
  and is refused without (409 `choose`), by the server and again by the runner, rather than run with
  whatever it picks. `aliases` say what each alias stood for at its last run (`opus` → the
  full name its `init` gave). Up to 500 `defaultEfforts` and 50 `aliases` are kept, names and
  efforts checked as settings check them.

### Settings › Agent

An allowed device's Settings › Agent lists Claude Code, Codex, Grok Build (Cursor) and Antigravity as the host has
them, a line each (`apps/web/src/ui/harness-row.ts`), to pick one from. A line has what picks its
harness (a radio button: the one the agent runs with is picked, its row lit, and it says **In use**),
its name, and at its end the one thing that matters while it's folded (`brief` in `harness-usage.ts`:
the limit that counts with a small bar, else its plan, or **Signed out** or **Not installed**), what
can be done about it (**Install**, **Sign in**, **Update**), and an arrow that opens it. Opened (the
one in use starts so), a row says its states in a line under its name (its version, **Signed in** or
**Signed out**, **Up to date** or "*x.y* is out") and its usage in full (below). A newer version found not to
work with this HO[LO] has no **Update**: the line says "*x.y* doesn't work with HO[LO] yet", or "needs a newer
HO[LO]". One too new to have been checked is offered, and the question Update asks says so. When it's the version
installed that doesn't work (Claude Code and Antigravity update themselves), a note under the line says what to do;
the harness can still be picked. On a phone a folded
line says what's left in words alone, and one with a button shows the button alone. A question, a
sign-in, an update or an install under way, and why a harness can't be used yet, show under its line
whether it's opened or not. Through a harness's whole life:

1. **Not installed**, with **Install** when the runner gave an `installer`. Install asks first: "This
   downloads and runs *Harness*'s official installer on *host* (*command*)", then **Install** or **Not
   now**. Without an installer (a Windows host), the row says to install it there and Look again.
2. **Installing**: the installer's lines under the row (a few a second), then how it ended. The runner
   looks again before it says `done`, so the row shows the version and Sign in at once; an install that
   finished but left nothing the runner can find fails with "Installed in ~/.local/bin, which the
   runner doesn't see: run `pnpm run runner-service on` again on the host".
3. **Signed out**: **Sign in**, whatever the seal (a harness that can't be sealed keeps Sign in, and says
   why it can't be used). The sign-in is each harness's own relay: Claude Code's page and a pasted code,
   Codex's page and a one-time code, Cursor's page while it waits, Google's page and a pasted code for
   Antigravity. A harness signed out can't be picked, unless it has an API key (below).
4. **Signed in** (or with an API key): it can be picked, and the one the agent runs with is (**In use**):
   the one chosen, or with none chosen the first that can be limited to HO[LO]'s tools, as the server
   picks it.

**An API key beside the plan** (`HarnessKey` in `AgentSettings.tsx`, its rules in `harness-keys.ts`).
Opened, a harness that takes a key (Claude Code, Codex, Antigravity) has:
- **Uses: Its plan | API key**: what its requests are billed to (`PUT /settings {auths}`). The half that
  can't be had is greyed, with why. What's chosen is what runs, or the request is refused; with nothing
  chosen, the plan where it's signed in, else the key.
- **Its key**, by its last four characters (`…Qx4F`), with **Replace** and **Remove** (asked first), what
  the requests on it spent through HO[LO] since the 1st of the month (UTC: dollars where the harness says
  them, else tokens), and where its provider says what's left. Or **Add an Anthropic / OpenAI / Gemini API
  key**: a password field, Save and Cancel, where the provider makes keys, and a word to set a monthly
  spending limit there. It closes once the runner says it kept the key (`agent-harness {kind:'key'}`), or
  says why not. A page the browser doesn't count as secure (`isSecureContext`: not https, nor the host's
  own computer) says to add it from one that is instead, as the server would refuse it.

Cursor says it runs on its own plan only. A harness signed out with a key folds to **API key** and what it
spent; its states say **API key**, or **Plan and API key**. Provider keys set where HO[LO] runs, and not
used, are named over the list (`envKeys`).
5. **Update** when a newer version is out; it asks first ("This updates the *Harness* your terminal
   uses too, to *x.y*"), then shows its lines. The runner looks again before it says `done`, so the new
   version's models and efforts show with it. **Up to date** otherwise.

**Look again**, over the list at its end, asks every runner for a fresh look (`POST …/harnesses/refresh`).
A ring turns in it ("Looking…") until a runner says it has looked (`agent-harness`, kind `refresh`); it says so
when the host turns it down, or none has within a minute.

**Opening Settings › Agent** asks the host to have its runners look again if their last look is an
hour old or more (`POST …/harnesses/look`): the lists show at once as they were, and change when the
new `harnesses` report comes (as `agent-settings`). Nothing is asked while nobody opens it, and nothing
is polled.

**Usage**, in each harness's row (`apps/web/src/ui/harness-usage.ts`, drawn by `HarnessUsage.tsx`),
says what its account has left and what the requests through HO[LO] used:

- A limit is a line: its name by its length ("Weekly", "5-hour"), a bar of what's left, and the words
  ("37% left", "Used up", then "resets in 2 h 10 min" under a day away, "resets Thu 3 Dec, 07:02"
  otherwise). The bar is the studio's blue, the warning colour when a fifth or less is left, and empty
  with a red outline when nothing is.
- Folded, a row says its longest limit alone at its line's end: for the harness the agent runs with,
  the longest of the group its model counts against.
- Opened, it says the rest: every limit, the plan, anything the vendor says beside its limits, how
  long ago they were read once that's ten minutes or more, and the requests of the last 30 days by
  model and effort (requests, tokens in, tokens out). Where a vendor's limits go by groups of models
  (Antigravity: its own models, and the others it serves), each group is named over its limits with
  the models in it, and the group of the model in use leads and says so (`groupFor` in
  `@holo/agent/limits`: a group lists its models by the vendor's names, matched to the harness's ids
  by their letters and digits).
- A limit that has started again since it was read is never shown as full: the account may have been
  used elsewhere. Its bar is an outline, and it says "Reset 4 h ago · not read since".
- A harness that doesn't report what's left says its plan folded, and opened says so, with a link to
  its vendor's own usage page and the requests through HO[LO]: "Pro+ plan · Cursor doesn't report
  what's left of its plan: see Cursor's usage page".
- Every harness that says what's left is asked as Settings › Agent opens, Claude Code as it starts
  (its handshake: docs/agent-harnesses.md). Where Claude Code can't be asked so (an older version),
  it says what's left only with a request, and before its first one its row, opened, says it shows
  after the next.
- A harness that isn't installed says only that; one signed out says so, and opened, only what was
  counted.

Outside Settings › Agent, one place says anything of it: the picker in the agent's page's field, or on a
phone on its side the line under the page's header (below, "The page"), with what's left for the model the
song's conversation runs with. No bar, badge or notice elsewhere in the studio.

**Model and Effort** list the harness's own names, with no line under them unless one saved is no
longer offered. Such a model or effort stays selected, labeled "(no longer offered)", with a line saying
so, and a run uses the harness's default instead of failing (the adapter drops it before the run).
Cursor has no Effort list: its model names carry their effort, and the row says "Comes with the model".
Antigravity's model names carry theirs too (`gemini-3.8-flash-low`), but the runner shows each model's
variants as one model with those efforts, so it has both pickers.

Each picker's empty choice names the default, value first: "Gpt-6.1-sol (Codex's default)", and for
Effort the default of the model a run uses. Claude Code has no defaults to name, so its pickers have no
empty choice: "Choose a model" and "Choose an effort" until both are chosen, and one it no longer offers
says to choose another. **Requests use**, under them, says what a run with these settings uses, as the
adapter decides it, in the menus' names: "Gpt-6.1-sol at low effort", "Auto: Cursor chooses the model",
"Opus at high effort (now Opus <its version>)" for Claude Code, whose aliases move on with each new
model (it lists what each stands for as it starts, and a run says it too: its Model menu adds each
one's version, "Opus (<its version>)"), or, in the warning color, what's left to choose ("Choose an
effort first").
**Mixing playbook** (Off or On; off unless turned on, `playbook` in `PUT /settings`, `agent_settings.playbook`)
is whether a mix or a master is worked through by the playbook (below, "The Mixing playbook"). Off, the
agent's rules and tools are what they are without it. It counts from the next request.

The choice is the host's, shared by every allowed device, so a request from a phone runs as one from
the desktop. A song can have its own instead (below, "A song's own choice"). A run that says something new of an alias sends the harness list again at once (the runner's
`harnesses` message), so the row follows without a look.

### Usage

Two things, shown in Settings › Agent (above; what's left also in the picker in the page's field),
both as the vendors and their harnesses
report them: HO[LO] works nothing out, and asks no vendor anything itself. docs/agent-harnesses.md,
"Limits and usage", says where each harness's come from.

**What an account has left: `HarnessLimits`** (`packages/agent/src/limits.ts`, `@holo/agent/limits`):
`{at, note?, groups:[{name?, models?:string[], windows:[{minutes, used, resets?}]}]}`.
- A window is `minutes` long (300: five hours; 10080: a week), `used` from 0 to 1, and starts again
  at `resets` (ms) when the vendor says.
- A group is the windows some models share. A harness with one limit for every model has one group
  without a name; `models` are the vendor's own names for them.
- `at` is when they were read; `note` is a line the vendor says beside them (Codex: early resets of
  its limit the account may still take).
- The runner reads them at each look, again when Settings › Agent opens (`agent-limits`), and after
  each of a harness's runs (the run says them, or the harness is asked a moment after the turn's end:
  nothing waits for it). They're kept in the runner's notes with the account they were read for
  (`limits:<id>` in `.harnesses.json`): another account's aren't shown.
- The server checks what a runner reports before a studio sees it (`checkLimits`): at most 8 groups
  of 6 windows and 40 models, the share used held to 0…1, names in one line.

**What the requests used.** A run's end carries `usage: {input, cached, output}`: tokens the model
read that weren't from its vendor's cache, tokens read from the cache, and tokens it wrote. Every go
of a turn counts (one carried on to ask for `finish`, a retry). The server keeps one row a request
that said (`agent_usage`: the job, its harness, the model and effort it was handed to its runner
with, the counts, when), names the harness's default model when none was chosen and it lists one, and
drops rows after 90 days. `GET /api/agent/settings` adds up the last 30 days. A turn stopped from the
studio says nothing and isn't counted; nor is one whose harness didn't say.

## REST: `/api/agent/jobs/:job/*`

These are for the agent's tools, with the job token. Without a token of the right shape they answer
401. When the job has ended (or its turn has), or the token isn't its, they answer 403. The first call
moves the job from `waiting` to `running`.

**The studio that asked, away.** The user may send a request and leave: switch the phone to another
app, put it down, close the tab, or open another song. None of these ends the job: it runs on, its
changes land, and its reply waits. A device may so have requests at work on several songs at once,
one a song (below, "Several songs at once").
- **Away, or a moment away.** The requester's studio is away when its connection has closed, when it
  has another song open (no studio of that device has the job's), or when
  its page is hidden (the studio reports `hidden`) and doesn't answer within 8 s (`hiddenMs`): the
  browser froze it, as a phone's does in the background, though its connection may close only later.
  It's back once it reports the song open from a page in view (one that says so just before what it
  was sent runs out of time isn't taken as frozen). A studio that went with its page in
  view (a reload, its network) may be back in a moment: routes that need it wait up to 15 s (`awayMs`)
  from when it went, for that device's studio to report the song open again, then go on there.
  Meanwhile the job's line under the bar says "Waiting for the studio that asked to come back" (the
  other devices with the song open see it), and the line it had comes back after. One that went with
  its page hidden, that opened another song, or that went longer ago, isn't waited for. The wait
  comes out of the call's own time: a
  listen's part is that much shorter, `…/ops` has that much less of its minute, and `meters` waits
  only as long as its 45 s leave.
- **Changes land.** While it's away, `…/ops` applies each batch on the server and saves it as a
  revision by "Agent", once per batch id (`saveHere` in jobs.ts), and tells the studios with the song
  open `saved`. The batches saved one after another, with no one else's save between, are the job's
  **run**: from the revision the first was made on (`base`, kept in the song's history as the run
  begins) to the last one's (`head`). A studio that's back gets batches again only once it has picked
  the run up (it reports `head` or later as its revision); it has 3 s (`catchUpMs`) to, else the batch
  is saved on the server too. The revision of the run it says it's at is kept in the song's history,
  once, even when the agent has saved again since (the run's last few revisions past the one the
  studio last said are kept at hand for that, as saved, not parsed; let go as the studio catches up,
  and as the job ends: then the one it says is the song as it is). A batch sent to a studio whose
  connection closes before it answers is
  answered 409 `away` at once: the change may or may not have gone in, and the agent is told to read
  the song before making it again.
- **What needs the studio itself** (routes marked **studio**: playing, auditioning, listening, what was
  just played, A/B, the meters, the studio's commands, an import the studio converts) answers 409
  `away` at once while it's away (`BACKGROUND` in jobs.ts): the user doesn't have the song in front of
  them (their studio's page is in the background or closed, or another song is open in it), so
  nothing can be played, heard or read in it until they're back; changes still land; what there is to
  hear or see goes in the reply's view. `…/measure` with `meters` says instead that levels don't need
  the studio (`METERS_AWAY`): the mix and the tracks are rendered and measured on the host, as every
  other measurement is, away or not. `…/state` answers what the studio showed as it went, with
  `away: true`, nothing playing, and the song's tempo and cycle as saved. `…/song`, `…/describe` and
  `…/version` read the song as saved here, which has the job's changes.
- **Picked up.** The studio picks the run up (`pickUpAgent` in apps/web/src/app/actions.ts) when it
  hears the song was saved since its revision (`saved`, or the `saved` the host sends a studio that
  joins behind), when its own save is refused for that (409), and as the song opens after a reload
  (its history kept at an earlier revision: `behind`). It asks `GET /api/agent/away/:project` with its
  revision, which answers the song as the batches left it, and takes it in as the job's step, in turn
  with the job's batches and after a gesture under way (one that never ends holds it 15 s at most, as
  it does a batch): below, "Undo grouping". A pick-up asked for while one is under way joins it, and
  it looks again after (unless the server didn't answer); what the studio does next (open the song as
  it now is, save its own changes on top) goes by the revision it's at then. A save refused while a
  pick-up moved the studio on is made again on top; a save refused because the server has this very
  song (an earlier save got there, its answer lost) is taken as saved. A pick-up's answer, a whole
  song, is waited for as long as it keeps coming, and given up after 15 s with nothing of it; then the
  studio's own changes stay to be saved, and it's asked again later, a little longer each time (up to
  a minute), one try again a song, let go as another opens: never which version to keep while the
  answer may be the agent's. A save is given up when it takes longer than 30 s and as long again as
  sending the song at 20 KB/s takes (a page frozen with it on its way), and made again; each try
  after one that ran out is given twice as long as the last, till the host answers, so a network
  slower than that pace gets there in the end. (A browser's `fetch` doesn't say how much of a
  request has gone, so a save's time can't follow it as the pick-up's answer's does.)

A scan preset, which carries on without its studio, isn't waited for: the routes that need the studio
answer it 403 at once. `…/version` and an import read on the server don't need it, and answer it as
they answer any job. The command line's own requests to a studio are as they were.

| Method and path | Body / query | Answer |
|---|---|---|
| `GET …/song` | | The Project (JSON). The studio is asked to save first. |
| `GET …/describe` | | `{text}` (`describeProject`) |
| `GET …/state` | | `{playhead, position, playing, recording, bpm, selection:{track, regions, notes, audioNotes?, noteRefs?}, cycle, middleC, view?, scan?, about}`. `audioNotes` is `{region, notes}` when notes are selected in the Audio Editor's Notes: their places in the region's notes, from 0 (`audio_notes` reads it for "selected"). While the studio is away: `away: true`, and what it showed as it went (above). |
| `POST …/ops` | `{ops, label, batch}` (1 to 5000 ops; label ≤ 80) | `{ok, revision?}`. Sent to the requester's studio as `agent-ops`, answered once applied: 400 if it refused, 504 after 60 s (less the time it waited for the studio). While it's away, or back but not yet caught up: applied and saved here as a revision by "Agent" (above), `revision` that revision; 400 if it doesn't apply. Each batch id is applied once, here or there. |
| `POST …/transport` **studio** | `{action:'play'|'stop'|'locate', bar?}` or `{action:'cycleFrom', from:'playhead'|'top'}` | `{ok}`. `locate` needs `bar`. Sent as `transport {action, at?}`, `at` in ticks; 409 if the studio can't (its audio isn't started). A `play` from a bar inside the cycle plays from there; outside it, from the cycle's start. `cycleFrom` sets where Play starts while the cycle is on, in that studio (its device's setting). |
| `POST …/audition` **studio** | `{track?, events:[[delayMs, status, d1, d2]]}` (1 to 1024; status 0x80 to 0xEF) | `{ok}`. Sent as `play-notes`: heard, not recorded. |
| `POST …/listen` **studio** | `{maxMs, quietMs, last?}` (maxMs ≤ 45000, quietMs ≤ 10000) | `{notes:[PlayedNote], done, part, pending}`: one part of a listen (below). 409 while a part is under way. |
| `GET …/played` **studio** | `?seconds=` (1 to 60) | `{notes:[PlayedNote]}` from the studio's memory of what was just played (`agent-played`). 504 if it doesn't answer within 3 s; 409 with its reason if it can't say. |
| `POST …/capture` **studio** | none | `{ops, notes, tracks, regions}`: what the studio's Capture would keep of what was just played, as `addRegion` operations for the tool to send back through `…/ops` (so they're in the job's undo step), with how many notes play and the tracks' and regions' names; or `{nothing}` with why there's none. The studio forgets the phrase as it answers (`agent-capture`). 504 if it doesn't answer within 3 s; 409 with its reason. |
| `POST …/compare` **studio** | `{from, to}` (bar numbers; `to` isn't played) | `{ok}`, once the studio has started playing those bars from before the job, then as they are now (`agent-compare`, up to 50 s). |
| `POST …/version` | `{name}` (a few words, not `before` or `after`) | `{ok, revision}`: the studio saves (`agent-flush`), and the song as saved is kept in its history (`snapshotNow`, author "Agent: <name>") as a version the reply's view can play or keep. While the studio is away, the song as saved here (it has the job's changes). 409 for a name used already this turn, or past 8. |
| `GET …/commands` **studio** | | `{commands:[{id, title}]}`: the bar's commands the requester's studio can run now (`agent-commands`), for a view's `command` buttons. |
| `GET …/packs`, `…/packs/available` | | As `GET /api/packs` and `GET /api/packs/available`. |
| `GET …/instruments/:pack/:name` | | That instrument's knobs and microphones. |
| `GET …/files/:file/hits` | `?sensitivity=&from=&to=` (0 to 100; seconds) | `{seconds, hits:[seconds]}`: where one of the job's song's recordings (`aud_…`, a WAV) has its hits, read on the host (`/api/projects/:id/files/:file/hits`, `sliceAtHits`): a Sampler's slices. 404 for a file that isn't the song's. |
| `GET …/scans/:id` | | The scan. 403 if it's another song's. |
| `GET …/scans/:id/strip/:page/:system` | | The system's strip (PNG). |
| `PATCH …/scans/:id/systems/:page/:system` | `{state?:'new'|'read'|'checked'|'approved', written?:[first, last], flags?:[line]}` (≤ 40 flags) | As `PATCH /api/scans/:id/systems/:page/:k`. |
| `GET …/attachments/:id` | | `{name, type, size, meta, data?}`. `data` (base64) comes for pictures, text, and MusicXML up to 1 MB (as UTF-8 text, whether it came as UTF-16 or zipped in an `.mxl`); `meta` is what the browser measured, or null. Only an attachment that the job's request, or an earlier one on its thread, named (403). 404 once it's gone. |
| `POST …/import` | `{attachment}` | What importing it brings (below), the studio's conversion **studio**: `{done:true, kind:'audio', how:'copied'|'converted'|'studio', file:AudioFile}`, `{done:true, kind:'notes', format:'midi'|'musicxml', name, song:Project, warnings}`, or after about 40 s of the studio still converting, `{done:false, line}` (the same call again waits on). 403 as `…/attachments/:id`; 415 for a picture or a text; 400 for a file that can't be read; 409 with the studio's reason, 504 when it never answered. |
| `POST …/progress` | `{line}` (≤ 200) | `{ok}`. The line under the bar. |
| `POST …/permission` | `{kind, detail, pack?}` (detail ≤ 300) | `{ok}`. `kind` is `install-pack` (with `pack`), `send-creation`, `bounce`, `render`, `screen`, `photo` or `microphone`; `render` only for a song that came from a creation (400). The job waits for the user once the turn ends. |
| `POST …/handoff` | `{brief}` (≤ 4000) | `{ok}`. Lines that mention a secret, hold a link or run a command are flagged (`briefWarnings`). |
| `POST …/finish` | `{label, reply, view?, go?, dock?}` (one line ≤ 80; ≤ 600; a view, a go and a dock, resolved: below) | `{ok}`. The agent is asked for one or two short sentences, about 200 characters at most; 600 is the server's limit. The view, the go and the dock are checked again (`checkView`, `checkGo`, `checkDock` in strict form, 400 with where the problem is; a dock without a view is refused), and every version the view or the dock names must be one the job kept (`before`, one from `…/version`, or `after`, kept when the turn ends): its revision goes with it. |
| `PUT …/details` | `{artist?, album?}` (each a name, or null to clear) | `{ok, artist, album}`, as `PUT /api/projects/:id/details` answers for the job's song: the library keeps them beside the song (no new revision, outside undo). 400 for a creation's song. |
| `POST …/new-song` | `{title, request, attachments?}` | `{project, title, job, opened}`: an empty song made under the title (the user's own songs), the request's attachments (or those of them named) copied to it (a melody's `take` follows its copy), the requester's most recently active studio asked to open it (`opened`: it did), and `request` started there from the same device as a request of its own, whether or not the studio could (its changes then saved here). 400 for no title or request, or an attachment that isn't the request's. `song_set` with `new`. |
| `GET …/songs` | | `{songs:[{id, title, modified, artist, album, creation, piece, creationId, here?}]}`: every song in the library, the latest worked on first (`here`: the job's own). `song_status` with `songs`. |
| `GET …/songs/:id/song`, `…/describe`, `POST …/songs/:id/measure`, `GET …/songs/:id/measure/:task` | as the job's own | Another of the user's songs, read and measured as it is now (the studio that has it open saves first). `meters` is refused (409): they are the open song's. The reading tools' `song`. |
| `POST …/songs/:id/request` | `{request}` | `{project, title, job}`: a request of its own started in another song, from the same device, with its own undo and its reply there. 400 for the job's own song; 409 when this request was handed on so itself. `song_set` with `in_song`. |
| `GET …/levels` | `?songs=id,id` | `{rows}`: those songs' levels as last measured ("An album's levels", below). |
| `POST …/levels` | `{songs:[ids]}` | The same, with those never measured or changed since put in the queue, waited for up to 40 s (the rest go on by themselves). `measure` `levels`. |
| `POST …/freeze` | `{tracks:[ids]}` (1 to 64) or `{stack}` | `{freezes:[{track, job, state:'frozen'|'waiting'|'rendering'|'failed', line?, error?}], refused:[{track, error}]}`: the host's own `POST /api/projects/:id/freeze` on the song as the job has it (the studio asked to save first), each track rendered in the host's queue and frozen to its render (one undo step each, "HO[LO]: Freeze <track>"), waited for up to about 40 s. One not done by then goes on and lands on its own. A track asked for while it's being rendered follows the same render (a new one takes its place when the track has changed since). 400 or 409 with the reason and `refused` when none can be. `apps/server/src/agent/job-routes/freeze.ts`. |
| `GET …/freeze` | `?jobs=bnc_…,bnc_…` (1 to 64) | The same answer for those freezes, waited for again (another song's is answered `failed`). |

**Listening.** A harness can cut a tool call at 60 s, so a listen comes in parts: the `listen` tool asks
for at most 40 s at a time, and the server takes at most 45 s. A listen hears only the requester's
studio, and is heard whole across its parts:
- The first part begins it, and the studio shows it's listening, with Done.
- A part ends `done` on `quietMs` of silence after a note, on Done, or when the part sent with `last`
  runs out. After `maxMs` it ends not done, and the tool asks for the next part.
- Every note's `time` counts from the listen's start, so parts concatenate. A note held over the end of
  a part goes whole to a later one; `pending` counts those.
- Between parts the studio keeps showing it listens, and what's played goes to the next part. With no
  next part within 15 s, the listen is over and what came after the last part is let go.
- Done pressed between parts ends the next part at once, with what was played up to Done.

### Measuring (`…/measure`)

`apps/server/src/agent/measure/`. Measurements run in child processes at the lowest priority
(`runner.ts`, `child.ts`): one lane for files (a take, a bounce, an attachment, a plugin's response, a
recording's notes) and one for renders (the mix, tracks, a plugin on its track's sound, a take through its effects), one
measurement at a time in each. A call waits up to 40 s (the tool's client gives it 50: Cursor cuts a
call at 60); while it waits, the job's line under the bar says how far the measurement has got ("Still
measuring the mix: 35% done, about 2 min left"), as each step comes from the child. The same question
about the song as it is now (its revision and the body) joins the measurement under way, or is
answered from the cache; a recording's notes are kept by its file and the engine's code instead
(below), whatever the song's revision. Renders are `renderSession` with `finish: false`, from two bars before `from`
(not measured), slower than real time; one estimated past ten minutes is refused (422, `reason:
'too-long'`) with what to do instead. What plays a HO[LO] Pack that isn't installed (asked of the same
source the render reads) is silent in a measurement, as in the studio: its tracks are muted with no
instrument to load, and plugins that play such a pack's kit or response are left out, in the measured
copy only; the result's `unplayable` lists them (`{tracks:[{id, name, pack}], plugins:[{id, name,
channel, pack}]}`), a silent track's level says `missing: pack`, and a plugin measured on such a
track, or one playing such a pack itself, fails with why. A measurement is cancelled when the last job
that asked for it is stopped or fails; when that job's turn simply ends, it runs on (up to 15 minutes)
for the next turn to collect. A lane's child is let go after a minute with nothing to do, and when the
server closes.

| Method and path | Body / query | Answer |
|---|---|---|
| `POST …/measure` | `{what:'take'\|'mix'\|'tracks'\|'plugin'\|'meters'\|'file'\|'notes'\|'melody'\|'depth'\|'check', track?, region?, plugin?, from?, to?, against?, grid?, through?:'recording'\|'effects', source?:'render'\|'bounce'\|'finished', attachment?, audio?, seconds?}` (ids and ticks) | `{done:true, task, result, cached?}`, or `{done:false, task, progress, eta, stage}` after 40 s (`eta` in seconds). `take`: an audio `track` (or a recording `attachment`), `region?`, `against` `'key'` (default), `'none'` or an instrument track's id, `grid` in ticks (240), `through` `'recording'` (default: its files, at once) or `'effects'`: rendered in the render lane as the track comes out of its plugins (a solo copy with its sends gone, out to a bare master, its fader, pan and stage left out, `finish:false`) over its regions' bars (`region`'s, within `from`–`to`; 422 where it plays nothing) and two bars before, the plugins' delay made up for as in the mix, then measured as its recordings are, with `through:{plugins, errors}` in the result. A region whose notes are edited is measured as it plays: its recording at the song's rate, stretched, with its patches in place (`renderNotePatch`, `assembleClip`), so a tuned note is measured where it now sings. `notes`: an audio `track` and `region?` (its only recording when left out): the recording's notes as the studio's Notes view finds them (`decodeWav` at its own rate, then `notesAndCurves`), each note's drift and vibrato as sung (over its held part, as a take's are measured), each note's level as recorded (`noteLevel`: dB of full scale over its held part, from the same power curve the studio reads it from, for the `level` macro and a MIDI track's velocities), and what kind of recording it looks like (`classifyRecording`): `{kind:'notes', file, name, seconds, notes, shapes:[{drift, vibrato:[Hz, ±cents]\|null}\|null], levels:[dB\|null], looks}`. Kept by the song's file and the engine's code (`engineCode`), not the song's revision, so the agent and the terminal find a file's notes once. `melody`: a recording `attachment` (WAV, FLAC or AIFF; 422 for the rest) or `audio`, one of the song's audio files by id: its notes found the same way (`decodeInput`, `notesAndCurves`) for `import` as notes and `analyze_played` to read as a melody, `{kind:'melody', name, seconds, notes:[{t, d, p (MIDI with cents, to a cent; null for a breath), u?, db?}], looks}`; kept by the attachment (or the song and file) and the engine's code. `mix`: rendered, or the newest file in `data/bounces/<song>/` with `source:'bounce'` (404 `reason:'no-bounce'` without one; `made` and `stale` say when it was made and whether the song changed after; one deleted in the studio's Songs is no longer among them), or with `source:'finished'` rendered and then finished as its bounces are (`finish()` over the render: the whole song only, 400 with `from`/`to`; 422 `reason:'no-finish'` for a song with none; `finished:{lufs, ceiling}` in the result); with `attachment` (a recording, as for `file`) or `against` (an audio track's id: its recordings as recorded, rendered alone without its plugins, fader or sends, over its regions, and left out of the mix's render) compared with that reference: `reference:{name, loudness, stereo, balance, ranges, mono}`, where `balance` is each third-octave band (25 Hz–16 kHz) of the mix against the reference, each spectrum set against its own power from 50 Hz to 10 kHz (`analysis/reference.ts`), and a one-channel file is read as the same on both sides. `tracks`: every track alone, or `track`, and with `against` a second track (masking). One track alone also carries `resonances` (`analysis/resonance.ts`: each frame's spectrum on a 1/24-octave grid, 60 Hz–12 kHz, against itself smoothed over an octave; a point standing 4 dB or more over its neighbours as the median of the frames it sounds in, and over 3 dB in half of them: `{hz, height, q, share, harmonicOf?}`, `harmonicOf` a MIDI pitch the part plays a fifth of the time or more of which it's a harmonic, first to sixth), and an audio track's `esses` and `plosives` (`analysis/bursts.ts`: ~5 ms frames; an ess is 5–10 kHz 6 dB over its usual level, within 6 dB of the 300 Hz–3 kHz body or over it, 20–300 ms; a plosive is under 150 Hz 12 dB over the 300 ms before and over the body, 10–80 ms: `{at, length, level, over, tick}`) and `essLevel`. Every track also carries `phone` (LU: its loudness through the phone stand-in against itself), and a mix `devices:[{mode, lufs, lows}]` (phone, laptop, earbuds, car, mono: loudness against the full mix, LU, and its 63–250 Hz octaves, dB). A stereo result (`mix`, a bounce, a file, and each track) carries `stereo` (`apps/server/src/agent/measure/analysis/stereo.ts`, measuring only, so outside HO[LO] Engine's code): `correlation` (the Analyzer's, −1…1), `side` (dB against the middle), `balance` (dB, right against left), `monoLoss` (LU: (L+R)/2 on both sides against the stereo), `octaves` (each band's `correlation`, `side`, `mono`; a track's only when it's measured alone) and, for the mix, `lowWorst` (below 250 Hz, the 3 s whose sides are least alike: `at`, `length`, `correlation`, and `tick`/`end` on the timeline); null for one channel. `depth`: every playing track, or `track`: each rendered alone dry (as `tracks` does), and each with sends (its own or its stage seats', above −144 dB) rendered again for what they add alone (`wetCopy`: its output to a muted bus, its sends and the buses they reach, a bare master; dry and wet add up to the two together to −100 dB): `tracks:[{id, name, silent, missing?, sends (bus names), lufs, wet (LU against the dry), top (4–16 kHz against 250 Hz–2 kHz, dB), plr, inserts (reverbs and delays on its chain)}]`, `spaces:[{bus, plugin, name, decay?, predelay?, echoes?}]` (the reverbs and delays on the buses reached, by their response) and `reacting` (buses reached with dynamics, which hear one track at a time here). `check`: the whole mix looked over (`measure/mixcheck.ts`), or `from`–`to` of it (as far as a minute goes: the result's `to` says), `track` the lead's track or bus, `attachment` or `against` a reference, as for `mix`. The song is rendered before its master on the render's threads, then put through the master by itself, as it is and 36 dB down, where nothing is squashed: what differs, third octave by third octave, is the distortion the master adds, a quarter second at a time, as it is and through the phone stand-in (`distortion`). Its loudest section (`loud`, 36 s of it at most) is rendered again with every track and bus kept apart (`taps`): who makes what (`shares`), the lead's level and tone (`lead`), the returns together (`reverb`), and, rendered once more without them, what the buses' dynamics take off at most (`ducks`) and how hollow copies laid over a sound leave it (`phase`). With a reference, `reference` and `like` set loud part against loud part and each section against the reference's own kind (tone, sides, how far the lows let go between hits), and `moves` are levels and broad EQ for the groups solved from their own sound. `plugin`: `track` is a track's, a bus's id or `master`; a Parametric EQ (`peq`) on a track or the master with a reference (`attachment` or `against`, as for `mix`) is matched to it (`method:'match'`): the sound the EQ gets (its track alone up to it, or the mix up to it with a reference track left out) against the reference, at the same loudness, fitted with at most six broad bands (shelves at the usual corners, bells of Q 0.7–2, each at most ±6 dB, the overall level left to a fader; `analysis/match.ts`, the engine's own curves), `match:{reference, tick, end, bands, before, after, full, half}` (`before`/`after`: how far from the reference, RMS dB over 40 Hz–12.5 kHz; `full`/`half`: the EQ's parameters, its bands first and the rest off); EQs, the reverbs (Space Reverb, Room Reverb, Smooth Hall, Envelope Reverb, Convolution Reverb), the delays (Tape Delay, Dual Delay), Stereo Width, the Imager and Band Spread by their response to an impulse, the rest on the track's own sound (not on a bus); a Stereo Width and a Parametric EQ with a band on the middle or the side alone are also read with an impulse all side (one channel turned over: `effectResponse`'s `side`), as `response.side`. `file`: an `attachment` (WAV, FLAC or AIFF; 422 for MP3, OGG, M4A), else the newest bounce. `meters` **studio**: `seconds?` (1–30, 8 by default), asked of the requester's studio as `agent-meters`, which has that long plus 4 s to answer. A failed measurement is 422 with its reason. |
| `GET …/measure/:task` | | As above, for a measurement of the job's song by id (404 once it's forgotten). |

**The terminal's measurements** (`holo measure`; `apps/server/src/agent/measure/terminal.ts`) are the
same, for any song, with the agent on or off. Each is planned as the agent's are
(`measure/plan.ts`) and run by the same runner, so the same question about the same song as it is now
is the same measurement whoever asks it, or comes from the cache. The studio with the song open saves
first; a measurement the terminal asked for runs to its end. Refusals say what to do in `holo`'s words
(`--from` and `--to`, `holo bounce`, `--source bounce`).

| Method and path | Body / query | Answer |
|---|---|---|
| `POST /api/projects/:id/measure` | As `POST …/measure`, with `file` (a recording sent first) where the agent gives an `attachment` | As `POST …/measure`. `meters` asks the studio with the song open (409 without one). |
| `GET /api/projects/:id/measure/:task` | | As `GET …/measure/:task`. |
| `POST /api/projects/:id/measure/files` | `?name=`; the recording as the body (`application/x-holo-audio`: WAV, FLAC or AIFF, ≤ 200 MB) | `{file, name, size}` (201). The same bytes always get the same `file` (`mfl_…`, from their SHA-256), so a recording sent again joins its measurement. Kept a day in `data/measure-files/<song>/`. 415 for anything but a recording; 413 past the size. |

**What was just played, for the terminal**: `GET /api/live/played?seconds=&project=` (1 to 60 s, 20
by default) asks the studio with `project` open (or the most recently active one) for its memory of
what was played, as `…/played` does (`agent-played`): `{notes:[PlayedNote]}`; 409 without a studio,
504 when it doesn't answer within 3 s. `POST /api/live/capture?project=` asks the same studio what its Capture would keep, as `…/capture`
does: `holo capture` applies the operations through the song's ops.

`agent-meters {id, seconds}` (server → studio, asked): the studio reads every channel's meter twenty
times a second while the song plays (`apps/web/src/app/agent-meters.ts`, keeping the last 30 s) and
acks `{playing, seconds, covered, channels:[{id, peak:[l, r], max:[l, r], gr, grMax, clipped}]}`:
dBFS over the last `covered` seconds of play (the `seconds` asked, or all of the play if it was
shorter) and since play started (null for silence), the deepest gain reduction (dB), and whether it
went past full scale; `seconds` is how much play was watched. When play started less than `seconds`
ago, it waits until it has watched that long (or play stops) before it answers, so a measurement
taken as playback starts isn't a second's worth. After play stops it answers what the last play
showed.

The results (`packages/agent/src/api.ts`, `MeasureResult`) are numbers: a take's notes (`tick`, `pitch`
with cents, `target`, `cents`, `inKey` or `ref`, `drift`, `vibrato:[Hz, ±cents]`, `grid` ms, `db`), its
phrases and a summary; the mix's loudness (integrated, momentary and short-term maxima, LRA, true and
sample peak, samples at full scale), its sections (markers, else every 8 bars) and octave bands with a
tilt; each track's loudness, peaks, octave bands and (audio tracks) its recordings' own level; a
plugin's third-octave response, decay, pre-delay and echoes, or its gain reduction and in/out levels;
a recording's notes as found (`AudioNotes`), with each one's drift and vibrato.
The analysis is `@holo/engine/analysis` (packages/engine/src/analysis/): pitch to a cent or two (YIN,
refined at the full rate); a note from silence starts where its voice does (its level within 20 dB
of its attack's loudest, and voiced: a soft attack or a scoop counts from its beginning, a breath or
an unvoiced consonant before it doesn't), out of the note before where the pitch moves; loudness by BS.1770-4 and EBU Tech 3341/3342 with the finish's own
K-weighting and true-peak interpolator, bands through the engine's FFT.

**Several songs at once.** One job runs per song, and a device may have one at work on each of
several songs: it asks on a song, opens another, asks there, and goes back and forth. Only the song
that's open is in the studio; the others' requests work on the host, as above, so a device carries no
more than its one song.
- **Leaving a song.** Before another song opens while this device's request is at work on the open
  one (or on its way to the host), the studio saves the open song first (`openSong` and
  `saveBeforeLeaving` in actions.ts, 4 s at most), so the agent's changes, saved on the host from then
  on, land on the song with everything done in the studio so far. The agent's batches are held
  meanwhile (they'd make the song unsaved again as fast as it's saved). What isn't saved in time stays
  on the device and is put together with the agent's when the song opens there again, as when a page
  goes. The studio then tells the server which song it has open at once. A batch held, or on its way
  to the studio as it leaves, is answered `{ok:false, reason:'not-open'}` (it never went in there),
  and the server saves it itself; `agent-flush` names its song, and is answered the same way. `…/state`
  answers what the studio showed on that song as it left it. Of two songs asked for one after the
  other while the first waits on the save, the last asked for opens.
- **Coming back.** The song opens as the host has it, with the history this device kept of it and
  the agent's changes since as their job's step (`behind`, above): one Undo takes the song back to
  before the request, whether the changes came while it was open or not. While a request is at work
  on a song, the device keeps the song as saved even when it has no history yet (`Keepable.agent` in
  kept-history.ts), so a song left before the agent's first change still gets its step.
- **How many at once.** The runner runs two jobs at a time. One more waits its turn there
  (`agent-queued`): "Waiting for another request to finish" under its request, for as long as that
  takes, and its limits count from when it starts.
- **What the studio shows.** Every device shows the same, whichever device asked: it's one studio.
  The bar's button turns for the open song's request only; its dot says a reply hasn't been read, on
  the open song or on another (both show when a reply waits elsewhere while the open song's request
  works). A reply is read once the bar or the page is open on its song on a device you're at, any
  device (`unseen` in agent.ts, by song; `POST /api/agent/seen`, and the host tells the others:
  `agent-seen`). You're at a device while HO[LO] is in view there and was used (a touch, a click, a
  key, the pointer moving, the wheel) in the last two minutes (`AWAY_MS` in
  apps/web/src/app/presence.ts): a reply that ends on a page left open on a computer you walked away
  from waits, a dot there and on every other device, until that page is used again or the reply is
  read elsewhere. A reply that waits for the asker's OK is read the same way, on whichever device shows
  it (its button stays on the asker's page). A request that was stopped leaves no reply to read.
  Notices outside HO[LO] go to every device with them on, whichever asked, while you're at none
  (below). With a reply waiting on another song, the bar offers a row
  for it under the field, "“Song”: a reply is waiting", which opens that song at the reply; a song
  still at work is found by typing ("“Song”: the agent is at work") and adds nothing to the bar
  otherwise. In the Songs dialog, a song a request works on has a ring in place of its icon, and one
  whose reply waits has a dot on it. Where a reply asks the studio to go (`go`) is a place in its own
  song, and only the studio that asked goes there: it isn't gone to while another song is open.
- **How every device knows.** Each allowed studio hears as a request starts, stops working (a
  permission asked) and ends, whichever song it has open (`agent-status`); its every word goes only to
  the asker's studios and those with its song open. As a studio connects (or says hello again), the
  host tells it how every song stands (`agent-signs`), and what changes after comes in order on the
  same channel, so a page back from the background, or opened fresh, starts from the host's word. The
  replies no device has seen are kept on the host (`agent_unseen`, for every request but one stopped,
  whether or not the asker has notices on), as is a request a restart of HO[LO] cut short; a song in
  the bin (or one binned as its request worked), or started over, has none left, and as HO[LO] starts
  it lets go of any kept with nowhere to be read. A studio takes `agent-status` from as soon as its
  channel is open, before the host's word that the agent is on for it has come back (or that it's
  allowed, just paired), as it takes `agent-signs`; only once it knows the agent is off does it let one
  go. Whether a reply that ended while a studio was away has been seen meanwhile is the
  host's to say: `catchUp` finds the requests a studio knew at work ended, and takes no reply as
  waiting from that alone; nor does an answer it reads tell a request as working once the host has
  said it's over (done, failed or stopped are for good). A conversation started over on one device
  goes on every device (`agent-reset`), whichever song each has open.

### An album's levels (`/api/levels`)

`apps/server/src/agent/measure/levels.ts`. Each song's loudness, its loudest 3 s, range and true peak,
as it plays in the studio and as its bounces are (its finish on), from one render of the whole song.
Songs › Levels shows them side by side (`apps/web/src/ui/Levels.tsx`), and so does `measure` `levels`.
- They're measured only when asked, one song at a time on the runner's render lane, and only while
  nothing else waits there: an agent's measurement waits for one song at most. A song may take up to an
  hour to render here (a call's own renders are refused past ten minutes).
- They're kept in the database (`song_levels`), with a key of what's heard of the song: a title, a
  comment or a cycle range changed leaves them good; anything heard marks them `stale`, and the next
  time they're asked for only those are measured again.
- `GET /api/levels?songs=id,id` answers `{rows}`; `POST /api/levels` (`{songs, again?}`) queues those never
  measured or stale (`again`: all of them); `DELETE /api/levels` stops the measuring, for every song.

## Live channel (`/api/live`)

The server hands the agent only `harnesses`, `agent-queued`, `agent-started`, `agent-progress`,
`agent-session`, `agent-done`, `agent-failed`, `agent-harness` and `history` (`AGENT_MESSAGES` in
`apps/server/src/live.ts`). The
agent's other traffic uses the existing `state`, `played`, `ack`, `transport`, `play-notes` and `saved`.

**Runner → server**
- `hello {role:'runner', name, key?, caps:{render, agent, keys?}}`. `caps.render` is unchanged; `caps.agent:
  true` means it runs agent jobs. Only a keyed runner with `caps.agent` is handed jobs, sign-ins and
  `agent-on`. `caps.keys: true`: it takes API keys for its harnesses (`agent-key`); a runner before this
  doesn't say it, and one that reaches the server over plain http across a network says no (a key going
  to it could be read on the way: only https, or this computer). `caps.speech: true`: it sets up and
  runs speech to text (below, "Speech to text"), and says where it stands as `speech-state`, then
  `speech-done` or `speech-failed` for each recording.
- `harnesses {list:[HarnessInfo], from?:'run'}`. Allowed devices hear the result as `agent-settings`.
  `from:'run'`: said again with no look made, because a run said what an alias stood for (Claude
  Code's) or what its account has left, or because only the limits were read again (`agent-limits`);
  the rest is as its last look found it, and it doesn't count as a look (`…/harnesses/look`).
- `agent-queued {job, why?:'harness'}`: the runner holds the job until another has finished (it runs
  two at once, and one a conversation), or, with `why: 'harness'`, until the job's harness has signed
  in or updated. The server lets it wait as long as that takes: no quiet and no ceiling count for it,
  and its line under the bar says "Waiting for another request to finish" ("Waiting for Claude Code to
  be ready" for its harness). Stop still stops it.
- `agent-started {job}`: a job it held starts. Its ceiling and its quiet count from now (any other
  message of the runner's about the job starts them too). A job that starts at once is said neither.
- `agent-progress {job, line}`
- `agent-session {job, session}`
- `agent-done {job, reply?, usage?}`. `usage: {input, cached, output, cost?}` is the tokens the turn used, as
  its harness counted them (below, "Usage"), and what it cost in US dollars at list prices where the harness
  says (Claude Code); the server keeps it by the job's harness, model and
  effort. `reply`, the harness's last chat message, stands as the reply only when
  the agent never called `finish`, even once asked for it (below, "End of the turn"). It's often markdown, so it's made plain first (`plainReply` in
  `apps/server/src/agent/plain.ts`): its markup goes, paragraphs, headings, list items and table rows
  keep a line each, and past 4,000 characters (`LAST_WORDS_CHARS`: the whole answer, short of a runaway
  one; the conversation scrolls) it's cut at the end of a sentence, with "…".
- `agent-failed {job, error, fresh?, usage?, why?, resets?}` (`usage` as for `agent-done`: a failed turn used what it
  used). `fresh: true`: the harness's model service refused the
  conversation itself, and the thread's next request starts a new conversation (below, "Ending early").
  `why` is said only when the harness made it plain: `usage` (its account is out of usage, or an API key
  out of credit; `resets`, in ms, when the limit that refused it starts again, when that's known),
  `signed-out`, `not-installed`, or `bad-key` (the API key it ran on was refused, or none is kept)
  (below, "Why a request failed, and Try again"). The server keeps what it knows of (`checkFailureKind`
  in `@holo/agent/limits`: a reset ahead, within 35 days).
- `agent-harness {harness, kind:'login'|'update'|'install'|'refresh'|'key', state:'running'|'done'|'failed', url?, code?, ask?:'code', line?, error?}`.
  A sign-in, an update or an install says `done` or `failed` only after the runner has looked at its
  harnesses again (its `harnesses` comes first). `key`: an API key added or removed (`agent-key`), said
  after the `harnesses` that has it (or no longer has it).

All of these but `hello` are taken only from a keyed runner. The `agent-*` messages about a job are
taken only from the runner it was handed to, while it runs.

**Server → runner** (keyed runners only)
- `agent-on {}`: the agent is on. Sent to a runner with `caps.agent` when it joins while the agent is
  on, and to every such runner when the agent is turned on (`PUT /settings`, or a pairing while it's
  off). Only then does the runner look for the harnesses. There is no `agent-off`: with the agent off,
  the runner is handed nothing.
- `agent-run {job, thread, harness, model, effort, middleC, prompt, freshPrompt?, token, session?, workspace, base, limitMs, auth?}`.
  `auth: 'key'`: billed to the harness's API key kept on the runner's computer, which the runner puts in
  the run's environment (docs/agent-harnesses.md, "On an API key"); anything else, the plan. Sent only to a
  runner with `caps.keyRuns` (one that keeps keys, `caps.keys`, but doesn't say that would run it on the plan).
  `thread` and `workspace` are both the name of the folder this harness works in, in this conversation
  (below, "Threads": the conversation's id for its first harness, the id and the harness for any
  other): the runner knows a job's conversation by it. `freshPrompt` is what a
  conversation started over in the middle of the turn is given instead of `prompt` (the same, with what
  was asked and answered so far: it never saw it); `base` is where the tools reach the server
  (`http://127.0.0.1:<port>`); `middleC` is `'C3'` or `'C4'`, as the studio names notes; `limitMs` is
  the job's ceiling (below), which the runner's own limit is set a minute past.
- `agent-cancel {job}`
- `agent-login {harness}`
- `agent-login-code {harness, code}`
- `agent-update {harness}`
- `agent-install {harness}`: run the harness's official installer (the runner's own fixed command),
  then look again.
- `agent-key {harness, key: string|null}`: keep `key` as the harness's API key (null: forget it), to a
  runner with `caps.keys` only. The runner keeps it in HO[LO]'s own folder on its computer
  (`agent-keys.json`, made with only its user's rights: 0600, or on Windows the folder's, the user's own
  %LOCALAPPDATA%; `packages/agent/src/harness/keys.ts`), checks only its shape (an Anthropic inference key
  for Claude Code, an OpenAI one for Codex, a Google one for Antigravity; Cursor takes none), says the list
  again with `key: {ends}` (its last four characters, all of it that ever leaves that computer; before its
  first look, after that look), then `agent-harness {kind:'key'}`. The server keeps nothing of it, and logs
  nothing.
- `agent-refresh {light?}`. Without `light` (Look again), the runner forgets any seal check that failed
  for a version, looks again, and answers `harnesses`, then `agent-harness {kind:'refresh', state:'done'}`
  for each harness. With `light: true` (Settings › Agent was opened), it looks again quietly, unless a
  look is under way: versions, sign-ins, models and efforts as they are now, each seal as remembered for
  its version; it answers `harnesses` only.
- `agent-limits {}`: Settings › Agent was opened. The runner asks each harness that's found, signed in
  and not signing in or updating what its account has left (`Harness.limits()`), and says the list
  again (`harnesses {from:'run'}`) if any answered. Nothing else is looked at, and nothing is asked
  while a look is under way (a look reads the limits too).
- `pairing-code {code, expires}` (the runner prints it)
- `speech-look`, `speech-install`, `speech-cancel`, `speech-remove` and `speech-run`, to a keyed runner with
  `caps.speech`: below, "Speech to text".

**Studio → server**
- `hello {role:'editor', name, agentToken?}`. A token that isn't an allowed device's leaves the studio
  without the agent.
- `state {state}`, as before, now also with `view` and `scan`; `hidden` when the page is hidden, and
  `revision`, the song's revision it carries on from (how the server knows it has picked up a job's
  changes saved there). Opening another song is how the server sees the requester leave a job's song:
  the studio says so at once, not at its next report, and the job's changes are saved on the server
  from then on.
- `played {events}`: what's played here, sent while a job of this device's listens (or the `holo`
  command's listen does).
- `history {action:'undo'|'redo'|'step', label, job?}`, sent only while the agent is on and this device
  is allowed. `step` is a step of the user's own, sent only while one of this device's jobs runs. From
  a device no longer allowed, it's answered with `agent-removed`.
- acks: `{type:'ack', id, ok, …}`. An ack is taken only from the connection the request went to.

**Server → studio**, asked (answered with an ack carrying the same `id`):
- `agent-ops {id, project, job, batch, ops, label, continues?}` (`continues`: the first go of the request
  this job carries on, whose undo step the batch joins): ack `{ok, revision?}` once applied and kept on the
  device (`keepNow`, docs/architecture.md: a reload or a closed tab after it brings the change back and
  saves it), or `{ok:false, error}`. A page that goes before then never acks, and the tool hears 409
  `away` (above).
- `agent-flush {id, project}`: save now; ack `{revision}`, or `{ok:false, reason:'not-open'}` when
  another song is open (the song is then as the host has it).
- `agent-played {id, seconds}`: ack `{notes:[PlayedNote]}` from the last minute of what was played here.
- `agent-capture {id}`: ack `{ops, notes, tracks, regions}`, what Capture would keep of the last phrase
  played here (not applied here: whoever asked applies it), or `{nothing}`; the phrase is forgotten.
- `agent-compare {id, job, from, to}`: ack once it has started playing.
- `agent-commands {id}`: ack `{commands:[{id, title}]}`, the bar's commands (by their fixed ids, not a
  marker's or a track's) this studio can run now.
- `agent-import-audio {id, project, attachment, name}`: ack `{file:AudioFile}` once the studio has
  fetched the attachment (`GET /api/agent/attachments/:id/data`), decoded it and uploaded it as a WAV
  (`POST /api/projects/:id/files`), or `{ok:false, error}` (another song open, a recording the browser
  can't read). Up to 10 minutes.
- `agent-front {id}`: ack `{ok:true, front, here}`, `front` being whether the page is in view
  (`document.visibilityState === 'visible'`), `here` whether you're at it (in view and used in the last
  two minutes: apps/web/src/app/presence.ts). When a reply's notices are due, every studio of an
  allowed device that last said it isn't hidden is asked; for a bounce's, the asking device's (below,
  "Notices outside HO[LO]"). One that doesn't answer in 1.5 s (a page its browser froze) doesn't hold a
  notice back.
- `transport {id, action, at?}`, the existing message.

**Server → studio**, told:
- `play-notes {events, track, port:'Agent'}`, the existing message.
- `agent-status {job:JobView, now}`, to allowed devices' studios: at each word, those of the
  requesting device (whichever song they have open) and those with the job's song open; every other
  as the job's `state` changes (it starts, works, asks for an OK, ends), for the ring and dot every
  device shows (above, "Several songs at once"). `JobView.title` is the song's
  title as the request was made: a studio with another song open names the job's song by it. `now` is the host's time (ms): a job's times are the host's, so the studio
  keeps how far its own clock is from it (`skew`, changed only by a second or more) and counts how long
  a request has worked on the host's clock (`serverNow`, `elapsedMs`). Its own requests are stamped
  with it too, so the page orders the conversation by one clock.
- `agent-listen {job, state:'on'|'off'}`. `on` goes to the requester's studios with the song open, `off`
  to all of the requester's studios. Nothing is sent between two parts of a listen; `off` follows when
  the listen is over.
- `agent-settings {enabled, harness, model, effort, harnesses}`, to allowed devices, when the settings or
  the runners' harnesses change. Other studios get `{enabled}` alone, and only when it changed.
- `agent-harness {…}`, to allowed devices, as from the runner (checked: only http(s) links, a printable
  code).
- `agent-removed {}`, to a device that was just removed.
- `agent-devices {}`, to allowed devices: the device list, or the requests waiting, changed.
- `agent-signs {jobs:[JobView], unseen:[project], now}`, to an allowed device's studio as it says
  hello (on connecting, and each time it says it again), and to every allowed studio as the agent is
  turned on: how every song stands. `jobs` are the requests at work on any song, whichever device
  asked, and for each song in `unseen` (a reply no device has seen, the song not in the bin) the
  request that replied, as held or as its conversation kept it. The studio takes the jobs it doesn't
  know (one it knows is caught up on as it was: `catchUp`), and `unseen` as which songs have a reply
  waiting. None while the agent is off.
- `agent-seen {project}`, to allowed devices: the song's conversation was seen on a device, started
  over, or the song went to the bin (or a request ended on a song binned as it worked). Its reply
  waits no more, on any device.
- `agent-reset {project}`, to allowed devices: the song's conversation was started over. The requests
  of the old one go from every studio (one still working stays), whichever song it has open.
- `agent-thread {project}`, to the allowed devices with that song open: what its conversation runs
  with changed (its own choice set or taken back, or the conversation started over), a failed
  request waits to carry on or no longer does, or what waits on the song changed (a request queued,
  reworded, taken out or started; the queue held). They read the conversation again.
- `saved {project, revision}`, when a job's batch was saved on the server (its studio away), to the
  studios with the song open.

**`PlayedNote`** is `{tick, time, pitch, velocity, length, port}`. `tick` is the song's tick when it
was played (null when the song wasn't playing); `time` is ms from the listen's start (or from the start
of the stretch `played` asked for); `length` is ms (null while still held).

**`JobView`** is:
`{id, project, device, harness?, stop?:{why, resets?}, continues?, state:'waiting'|'running'|'awaiting'|'done'|'failed'|'cancelled', request, line?, reply?, label?, permission?:{kind, detail, pack?}, brief?, briefWarnings?:[{line, kind:'command'|'url'|'secret'}], view?:{blocks, versions, dock?}, go?, error?, started, finished?}`.
- `waiting` lasts until the runner or the job's tools are first heard from.
- `briefWarnings` are the brief's lines (from 0) the studio flags, each once: `secret` for a line that
  mentions one (ssh, `.ssh`, `id_rsa`/`id_ed25519`, private keys, `.pem`, `.env`, credentials, tokens,
  passwords, API keys, secrets, keychains, `~/.aws`, `~/.config/gh`, `.netrc` and the like, `/etc/passwd`
  or `shadow`), else `url` for a link, else `command` for a command to run (`briefWarnings` in
  `apps/server/src/agent/jobs.ts`).
- The server keeps the last 50 ended jobs in memory; the bar reads older turns from the thread.

## Speech to text

For the agent's voice requests, a recording's words are written out on HO[LO]'s computer by HO[LO]'s own
engine (`host`), or, where the user chooses one, by a service on their own key (`openai`, `elevenlabs`). The
server runs no commands, so the runner sets the engine up and runs it, and calls a service with the key kept
on its computer (`@holo/agent/speech`); the server relays (`apps/server/src/speech.ts`) and keeps the
choice (`data/speech.json`, `host` until another is chosen). Nothing is downloaded until the user asks, and
nothing goes to a service until it's chosen.

**The services** (`cloud.ts`), each called from the runner with the mono 16-bit WAV the engine takes:
- **ElevenLabs** `scribe_v3` (`POST https://api.elevenlabs.io/v1/speech-to-text`, `xi-api-key`;
  `timestamps_granularity=word`, `tag_audio_events=true`): a time for every word, so its words are gathered
  into stretches at pauses of 0.8 s and at each sound it marks as not speech ("(humming)"), which comes back
  as `sounds`. `timing: 'words'`, with `words`. About $0.20 an hour of audio.
- **OpenAI** `gpt-transcribe` (`POST https://api.openai.com/v1/audio/transcriptions`, `Authorization:
  Bearer`): the words only, no times (OpenAI's only model with timestamps, `whisper-1`, shuts down on
  February 26, 2027, and its replacements return none). So that words and melodies keep their order, each
  stretch a run asks for (`stretches`) is cut from the recording and sent on its own; with none, the whole
  recording is one. `keywords` go as its `keywords[]`. At most 25 MB a request. `timing: 'none'`. $0.0045 a
  minute.
- A refusal is said plainly: the key refused (401), the account out of credit (402, or `insufficient_quota`
  / `insufficient_credits`), busy (429), anything else with the service's own words. Each request is given
  2 minutes.
- **Keys** are kept in the runner's keys file beside the harnesses' (`speech-openai`, `speech-elevenlabs`,
  `@holo/agent/keys`), checked by shape (an ElevenLabs key is `sk_…` or 32 hex digits), and never reach the
  server's disk: a key from Settings goes to the runner once, as `speech-key`, and what comes back is its
  last four characters.

**What it is.** sherpa-onnx's `sherpa-onnx-vad-with-offline-asr` (2.0.3) on ONNX Runtime, with NVIDIA's
Parakeet TDT 0.6B v3 as int8 ONNX (25 European languages, the language found by itself) and Silero VAD v5.
Silero finds each stretch of speech and Parakeet writes out its words, so singing and humming are left
out, and a long take is read a stretch at a time: decoding two minutes in one piece lost most of its words
and held 2.3 GB, where stretch by stretch it holds about 0.9 GB however long the take is. On a 16-core
Linux computer a 2-minute take takes about 10 s on 4 threads and 20 s on 1, loading the model (about 2 s)
included.

**Where it comes from.** `packages/agent/src/speech/pins.ts`, written by `tools/speech-pins.mjs`: each
file by its address, size and SHA-256. The program and ONNX Runtime come out of sherpa-onnx's
`sherpa-onnx-bin` and `sherpa-onnx-core` wheels on PyPI (a file there can never be replaced): Linux x64
and arm64 (glibc 2.17 or later), macOS Intel and Apple, Windows x64 and arm64. The model and the voice
detector come from Hugging Face at a fixed commit. About 705 MB in all (the model's encoder is 652 MB),
kept as about 705 MB. The weekly CI check (`.github/workflows/speech.yml`, `tools/speech-check.mjs`)
asks for every pinned file, and installs it on each system and writes out the model's own sample.

**On disk.** `<HO[LO] home>/speech/` (`holoHome`: `~/.local/share/holo`, `~/Library/Application
Support/HOLO`, `%LOCALAPPDATA%\HOLO`): `engine-<version>/` (`bin/` the program, and on Windows the
runtime's DLL beside it; `lib/` the runtime elsewhere, which the program finds there), `<model id>/`,
`ready.json` written last (no `ready.json`, nothing is installed), `.download/` for the wheels, and
`.installing` (its process id) while an install runs, one at a time. Each file downloads beside where it
goes (`.part`) and is moved into place only once its size and SHA-256 match; a download that stops
carries on with an HTTP range the next time (a server that won't send one is read from the start), and
one that isn't the file pinned is dropped. The disk's free space is checked first (what's left to come,
the engine taken out of its wheels, and 200 MB over). Once it's all there the program is run once with
`--help`: a computer that can't run it says so then. A Linux whose C library isn't glibc (Alpine's, in
Docker) can't, and is said to be `unsupported` before anything downloads; so is any other system. Once
the new one is ready, other versions' engines and models go.

**Running it.** Once per recording, gone when it's done: at the lowest priority (`setPriority` 19, below
normal on Windows), on one fewer thread than the computer has (at most four, at least one), and stopped
after a minute plus the recording's length (at most ten minutes). It reads a mono WAV of 16-bit or float
samples (24-bit and stereo it can't), so a recording is made one channel at 16 bits first (`engineWav`,
at its own rate: the program brings it to 16 kHz). It prints a line for each stretch, `0.358 -- 4.108:
Ask not what…`, read as `{start, end, text}`. A file it can't read is said only on its error stream (it
still exits 0), and is taken as a failure.

**Runner ↔ server** (keyed runners with `caps.speech`; `caps.speechKeys` when it reaches the server where a
key can't be read on the way: https, or this computer, as for the agent's keys):
- `speech-look {id?}` → `speech-state {answers?, state, error?, engine:{name, version}, model:{id, name},
  sizes:{download, disk}, memory, platform, keys:{openai?:{ends}, elevenlabs?:{ends}}, keyError?}`. `state` is `{state:'absent', bytes}` (bytes: a stopped
  install's, kept), `{state:'installing', done, total, line}`, `{state:'ready', bytes}` or
  `{state:'unsupported', why}`; `error` is the last install's failure, until another starts; `memory` is
  the computer's (the engine holds about 1 GB while it listens). Said too on connecting, and as an
  install goes (each new step, and at most every 0.4 s).
- `speech-install` (one at a time: asked again, where it stands), `speech-cancel` (what came is kept for
  next time), `speech-remove` (refused while installing).
- `speech-key {service, key|null}` → `speech-state`: kept (or forgotten) in the keys file, or `keyError`
  saying why its shape isn't one; taken only by a runner with `caps.speechKeys`.
- `speech-run {id, token, seconds, via?, stretches?, keywords?}` → `speech-done {id, segments, timing,
  words?, sounds?, ms}` or `speech-failed {id, error, reason?}` (`reason`, a service's refusal: `key`,
  `credit`, `busy`, `too-big`). `via` is `host` (the default), `openai` or
  `elevenlabs`; `stretches` are `[start, end]` seconds (at most 200) for a service without times. The runner
  fetches the recording from `GET /api/speech/audio/:token` (into a scratch folder for the engine, removed
  after). One at a time; three more wait their turn and any past that are refused, as is one for the engine
  while it installs.

**Routes** (an allowed device's token, or the runner key in `X-Holo-Runner-Key`; 401 otherwise):

| Route | Body | Answer |
| --- | --- | --- |
| `GET /api/speech` | | `{engine, runner, state, error?, engineInfo?, model?, sizes?, memory?, platform?, keys, keyError?, keysWelcome}`: `engine` is what's chosen; `runner` is `none` (no keyed runner), `old` (one older than speech to text) or `here`; the rest is what it says when asked afresh (waited for 1.5 s), `state: null` without an answer; `keysWelcome`: a key may be handed to it from here. |
| `PUT /api/speech/engine` | `{engine:'host'\|'openai'\|'elevenlabs'}` | Where it stands, with the choice kept. 400 `bad-engine`. |
| `POST /api/speech/install`, `…/cancel`, `…/remove` | | Where it stands after relaying the ask. 409 `no-runner`, `old-runner`, or `unsupported` for an install. |
| `PUT /api/speech/keys/:service` | `{key}` | `{ok}`: handed to the runner as `speech-key` (its shape is the runner's to check; what it kept comes back in `GET /api/speech`). Only an allowed device's page whose `Origin` is https or this computer (403 `not-secure`; not the runner key: `holo speech key set` writes its own); 409 `not-secure` for a runner without `caps.speechKeys`; 404 for a service that isn't one; 400 `bad-key`. |
| `DELETE /api/speech/keys/:service` | | `{ok}`: forgotten on the runner's computer. |
| `POST /api/speech/transcribe` `?engine=` | a WAV, FLAC or AIFF as `application/x-holo-audio`, at most 64 MB | `{segments:[{start, end, text}], timing, words?, sounds?, engine, ms, seconds}`, by the engine chosen (or the one asked). 400 `not-audio`, `bad-engine`; 409 `no-runner`, `old-runner`, `not-set-up`, `installing`, `unsupported` (the engine), `no-key` (a service with no key kept), `key-refused`, `no-credit`, `busy`, `too-big` (a service's refusal), `runner-gone`, `failed` (the runner's or the service's own words); 504 `quiet` past the engine's limit and 30 s more (a service: 150 s a stretch and the recording's length). |
| `GET /api/speech/audio/:token` **open** | | The recording handed to the runner, as a mono 16-bit WAV: its 128-bit token good once, for a minute (404 after). |

**Settings › Agent › Voice** (`VoiceSettings.tsx`, what each line says in `voice-rows.ts`), under the
agent's other settings, laid out as the harnesses are: a line each for **On this computer** (HO[LO]'s own
engine), **OpenAI** and **ElevenLabs**, with what picks it (the one chosen is lit and says **In use**),
its name, at its end the one thing that matters, and an arrow that opens it (the one in use starts so).
Over them, a line saying that a melody hummed in a request is read on HO[LO]'s computer, whichever is
picked; and when there's no runner, or one older than speech to text, that, with what to do.
- **On this computer** ends with **Set up**, asked first ("Download the speech engine and its model to
  HO[LO]'s computer (about 705 MB) and keep them there?"); then, while it downloads, a small bar, how far
  (in words alone on a phone) and **Stop**, with the step under the line; **Carry on** for a download
  stopped part way, the last one's failure under it; **Ready**, and opened, the room it takes and
  **Remove** (asked first); or **Can't run here**, and why, where it can't (it can't be picked). Opened, it
  says what it is (the model on the engine, 25 European languages) and that what's said goes nowhere else,
  and, on a computer with less than 3 GB of memory, that the engine holds about 1 GB while it works.
- **A service** ends with **Add a key** (it can't be picked without one) or its key by its last four
  characters. Opened: what it does with a take, what's sent to it, a link to its prices, and its key with
  **Replace** and **Remove** (asked first). The key goes in the same field as a harness's (not a password
  field, shown as dots), with where the service makes keys, from a page that came over https or from
  HO[LO]'s own computer; elsewhere, or to a runner that reaches the server where a key could be read on
  the way, it says to add it on HO[LO]'s computer instead (`holo speech key set SERVICE`).
- It's read when Settings opens, every second while the engine downloads, and for a little while after a
  key is handed over, until the runner says it kept it.

**The terminal.** `holo speech` (status: the engine, the keys kept, what's chosen), `holo speech install`
(Ctrl C stops it, to carry on later), `holo speech remove`, `holo speech key set|remove openai|elevenlabs`
(asked for and never shown, or piped in) and `holo speech words FILE [--via SERVICE] [--json]` work on this
computer's folder and keys file directly, as the runner does: the same files, so either sees what the other
set up. `holo speech use host|openai|elevenlabs` sets HO[LO]'s choice with the runner key.

## Voice requests

A request spoken into the bar's mic, with a melody hummed or sung in the same breath ("add a vocal track to
the second verse with this melody (hum hum hum), then two harmonies"), is split before it's sent, for the
user to look over: its words with `[melody 1]` where the humming was, and the humming as an attachment of its
own ("Melody 1.wav") that `import` with `as: "notes"` puts in the song.

**The split** (`packages/score/src/voice.ts`, `packages/agent/src/speech/voice.ts`):
1. **The melodies, by pitch alone** (`findMelodies`, on the note detection's notes and pitch curve). A note
   is held when the middle 60% of it (its scoop and release left out) moves less than 70 cents and it lasts
   0.12 s; each note's steadiness is weighed with its two neighbours either side. A run of mostly held notes
   (notes further apart than 1.2 s break it, unless what's between is a silent rest of up to 2.5 s) starts
   and ends on held notes, and its first and last phrases (between pauses of 0.35 s) are each judged on their
   own: one that isn't 60% held with notes of 0.2 s (a lone note, 0.4 s) is the speech either side and is
   left out. A run is a melody with at least 3 notes (2 when they last a second), 1.5 s long, 1.2 s of it
   held, 70% held, its median note 0.25 s. Keeping to one tuning isn't asked (real singers wander ±50 cents):
   it's measured (`tuned`) and said.
2. **The speech between** (`speechStretches`): frames within 40 dB of the take's loudest (never below −70
   dBFS) outside the melodies, gathered at gaps under 0.4 s, 0.25 s at least, 0.15 s either side.
3. **The words, around the melodies** (`voiceWords`), so none straddles a melody's edge: HO[LO]'s own engine
   is given the take with a second of silence put in at each melody's start and end, where its voice
   detector always ends a stretch, and its stretches are put back on the take's timeline (`withBreaks`);
   OpenAI is sent the speech and each melody a stretch at a time; ElevenLabs the take as it is (each word's
   time).
4. **Joined** (`joinVoice`). Words at a melody's very edge (within 0.3 s, over at most a third of it), when
   there are none inside it but vocables, are speech run on into it: they're speech again and the melody
   is trimmed. Other words inside a melody veto it, unless they're vocables ("mm", "la la", "doo": then
   they're left out), a service marked a sound there as humming or singing, or it was plainly sung (75%
   held, 2 s held, 4 notes or long ones: then they're its lyrics). A melody starts where the words before it
   end and ends where the words after start; two with nothing said between them, 3 s apart or less, are one
   (with no words at all, there's no knowing, and they stay two). The text is the words and the melodies in
   order, each `[melody k]`.

Speech to text not set up, refused or failed: the melodies come back alone (`text` their places), and why.

**How clearly it was heard** (`packages/agent/src/speech/quality.ts`, `takeQuality` in the measuring child,
then `withMelodies`): what in the take may make its melodies read wrong, said plainly for the user to send it
anyway or record it again. Nothing is held up by it. From the take and the note detection's 10 ms frames:
- **Very quiet**: the voice (the frames with a pitch, at their median; with none, the loudest twentieth of
  the take) under −45 dBFS.
- **Noisy**: the voice less than 20 dB over the background (the quietest twentieth of
  the frames, where the microphone didn't cut out). Notes are found where the voice is 12 dB over it. A made
  recording's digital silence is no background.
- **A low rumble**: under 60 Hz (wind, traffic, a fan, the microphone handled) within 20 dB of the voice
  over 90 Hz.
- **The microphone cut out**: exact digital silence with sound either side, a second or more of it in a
  stretch that's 70% silence (silences under 0.5 s apart are one: a microphone that stalls gives a scrap of
  sound now and then). A microphone's own background never falls silent.
- **Distorted (too loud)**: 0.02 s or more at full scale.
- **Sounds like a Bluetooth or headset microphone**: the background (frames quiet all through a 93 ms window) falls 20
  dB or more across 8 kHz, as a headset's sound does. Said only as the likely reason for one of the first
  three.
- **Thin**, in a take heard poorly (faint, or cut out): a melody with fewer than 6 notes, or a pitch for
  less than half of it; no melody at all. In a take heard clearly, what's found is what was sung.

Its thresholds come from real takes (kept privately, never in the repo): phone recordings through Bluetooth earbuds (the voice 13–17 dB over
the background, a rumble 15–18 dB under the voice, their background falling 23–27 dB across 8 kHz; one
with a stalled microphone for a minute and a half) against a clear take from the same phone and studio recordings
of solo singers (26 dB or more over the background, a rumble 25 dB or more under, a fall of 11 dB at most):
none of the clear ones says anything. `words` is short enough for a phone: "Hard to hear: very quiet, noisy
and a low rumble. Sounds like a Bluetooth or headset microphone. Melody 1: only 5 notes came through."

A recording brought into a song as notes (`import` with `as: "notes"`, the measure kind `melody`) and one
read by `analyze_played` get the same (`withLine`: fewer than 6 notes is thin), and the tool says it with
what it heard: the agent carries on, and its reply says what was wrong and that the user can record it
again.

**How well** (a private bench, never in the repo: 24 stretches of real solo singing from a choral dataset,
three songs, four voices, each between two public speech samples in English, German, Spanish and French,
and about 5 minutes of speech alone): by pitch alone, 19 of 24 melodies found and no false melody (none in
the speech alone either); with HO[LO]'s own engine's words, 22 of 24 right (one melody where the singing was,
the words either side), its edges 0.15 s from the truth at the median. The two misses are melodies found in
part. A hummed tune between speech is found whole.

**Routes** (an allowed device's token, the agent on; 401, 409 `off`):

| Route | Body | Answer |
| --- | --- | --- |
| `POST /api/agent/voice` | `{project, attachment}`: the take, sent as an attachment first (WAV, FLAC or AIFF: the bar records WAV) | `{id}`. 400 for what isn't an attachment's id; 404 for one that isn't this device's for this song; 415 `not-audio`. |
| `GET /api/agent/voice/:id` | | Waits up to 25 s: `{done:false, stage}` ("Finding the melodies", "Writing out the words"), or `{done:true, text, melodies:[{index, attachment, name, start, end, notes, lyrics?}], take, engine, wordsError?, quality}` (`engine` null when no words were written out; `quality` how clearly it was heard: `{peak, voice, room, rumble, narrow, cutOut, clipped, issues:[{kind, text, melody?}], words}`, `words` empty when clearly), or the refusal that stopped it. Only the device that asked; 404 for another, or one from before HO[LO] restarted. Kept 10 minutes. |

Each melody's attachment is its stretch of the take (0.15 s before it to 0.25 s after) as it was recorded,
in 32-bit float so no sample changes, with its notes in the meta as the studio measures a recording's
(`notes: [[start s, length s, MIDI pitch, velocity]…]`, from its own start) and `melody: {take, index, start,
end}`. The pitch step runs in the measuring child (`voice`, beside `notes` and `melody`).

**The bar's mic** (`apps/web/src/app/voice.ts`, `command-field.tsx`), at the field's very end with the
agent on and a song open (beside the paperclip):
- **Recording.** Pressed, anything playing stops (it would be heard in it; a song being recorded is said
  to be stopped first), and the field becomes a strip: a red dot, the level as it comes, how long so far of
  the two minutes it may run (`0:12 / 2:00`), **Stop** (it has the keys: Enter ends it) and × (as does
  Escape: nothing kept). The take is the microphone as it comes (the input chosen in Settings › Audio; no
  echo cancellation, noise suppression or gain), taken through the studio's own audio context with a
  capture node (`holo-capture` in the studio's worklet: one channel, blocks of 2048 frames with their
  peak), so nothing is compressed; where HO[LO] Engine plays the studio's sound, the browser's own recorder
  takes it, with no meter. Two minutes up, it stops as Stop does. Gone (the bar closed, another song
  opened under it), the microphone is let go.
- **Split.** Stopped, it's sent as a 16-bit WAV attachment ("Voice request.wav") and split
  (`POST /api/agent/voice`), the strip saying how far it's got ("Sending the recording…", "Finding the
  melodies…", "Writing out the words…"); × gives up on it.
- **To look over.** The words go in where the caret was when the mic was pressed (a space either side
  where they'd run into what's there), the field has the keys again with the caret after them, and the
  take and each melody are chips: **Recording · 0:21**, **Melody 1 · 0:04** (lengths to the nearest
  second). These are on the host already, and `ask()` sends their ids as they are. A melody's chip has ▶
  in place of its icon, playing its stretch of the take kept on the device (nothing fetched), one at a
  time; taking it off takes its `[melody k]` out of the words too. Why the words weren't written out is
  said under the field (the melodies are there all the same); a split that failed says why, and leaves the
  take as a file to send as it is.
- **Heard poorly.** What was heard poorly (the split's `quality.words`) is said over the field, with
  **Record again** and **Send anyway** (`TakeNotice` in `command-field.tsx`, beside the words where there's
  room, under them where there isn't). Record again takes the take's chips off and its words out of the field
  (as they were put in; changed since, only its `[melody k]`s) and records again where they were; Send anyway
  sends the request as Enter does. The words can be changed and sent as ever: it goes when the request is
  sent, another take is recorded, its files are all taken off, or another song opens. While it shows, the
  page's field keeps its words to two lines (they scroll), and on a phone or a tablet the one row that
  would say "Ask the agent" under it is left out (Send anyway says it), so a small phone has room for all.
- **What's said instead.** A page that isn't https or on HO[LO]'s own computer: "The microphone needs
  HO[LO] opened over https (Tailscale gives it that) or on its own computer". Refused: "Allow the
  microphone for this site in the browser's settings, then try again". None: "No microphone was found".
  Held by another app: "The microphone couldn't be opened: another app may be using it".

**Starting a new song by voice.**
- **From Songs › New:** with the agent on, a mic at the end of the name's field (`Songs.tsx`). Pressed, the song is made as Create makes it (under the name typed, where it was to go), opened, and its bar opens recording (`speakOnOpen` in `command-field.tsx`): "start it with piano and drums, follow the tempo of this melody (hum hum)", and the request is about that song, empty as it is (AGENT.md: the melody with `import` and `tempo: "adopt"` first, then the instruments). Thrown away (× or Escape) before anything was done in it (nothing to undo), the studio opens the song it came from again and the empty song is deleted.
- **From the bar in any song:** "start a new song called Rain with…" is `song_set` with `new: true`, its `title` and `request` (the rest of what was asked, in the user's words): the new song is made, the request's attachments are copied to it, the requester's studio opens it, and that request runs there as its own, its conversation and its one step to undo the new song's. The request that asked changes nothing in its own song, and ends saying the new one is open.

**The terminal.** `holo voice FILE [--via host|openai|elevenlabs] [--out DIR] [--json]` splits a take on
this computer the same way (HO[LO]'s own engine where it's set up, or a service on its kept key), says the
text and each melody (and what was heard poorly, as the bar says it; `quality` with `--json`), and with
`--out` keeps each as `DIR/Melody 1.wav`… for `holo import FILE --as notes`.
`holo voice --record [--seconds N]` records the take in the open studio first, the in-app agent on or not
(`apps/server/src/live-voice.ts`): `POST /api/live/voice {seconds?}` asks the most recently active studio
(`voice-record` on the live channel, with a one-time token); its bar opens recording, the strip saying
**For the terminal** ("Terminal" on a small phone, where the meter steps aside) and how long of the
seconds asked (else two minutes); Stop there, or the seconds up, sends the take as a 16-bit WAV to
`PUT /api/live/voice/:token` (once, at most 64 MB), and the POST answers it as `audio/wav`. × there, a
microphone refused, or a request already being recorded answers 409 with why; no studio open, 409. The
take is then split here as a file is, and with `--out` kept as `DIR/Take.wav` beside the melodies.

## A request's life

1. **Request.** The studio makes each file ready (a picture redrawn in the browser at up to 2048 px on
   its long side, a recording up to 25 MB measured when the browser decodes it, a MIDI file read into
   notes). It posts each to
   `/api/agent/attachments`, then what it measured to `…/meta`, then posts `/api/agent/requests` with
   their ids and the context.
2. **Server.** Checks the song is open in this device's studio (`not-open`), that no other job runs on
   it (`busy`), the attachments, and that there's a harness to run it (`no-runner`, `no-harness`,
   `not-sealed`, `signed-out`). It asks the studio to save (`agent-flush`, up to 10 s), then takes a
   restore point (`store.snapshotNow(project, 'Agent')`). It builds the prompt from the song as saved:
   1. the agent's rules (`packages/agent/AGENT.md`, at most 40,000 characters; a short fallback if it's
      missing);
   2. what the harness needs of the conversation before the request (below, "Threads"): "Since your
      last reply" for a harness that was there for all of it (what the user did since: undo, redo, their
      own steps, a turn that stopped or failed, a "Not now"; then `describeChanges(seen, now,
      {middleC})`, or "The song is as you left it."); "Since you were last here" for one the conversation
      went on without; "The conversation so far" and "The song now" for one that has no session of its
      own in it;
   3. "What the studio shows": the context, in words;
   4. "Attachments": each id, name, type, size, and a few words of what was measured;
   5. "The request": the user's words, or a preset's fixed words.

   It makes the job (`agj_…`, `waiting`) and its token, and sends `agent-run` to the runner that has
   the harness. It adds the turn, clears the thread's events, and starts the job's two limits: its
   quiet and its ceiling ("Ending early", below). A permission still waiting on that song is passed
   over (`done`).
3. **Runner.** It runs at most two jobs at once, one in each conversation's folder. It opens that workspace
   (`${XDG_CACHE_HOME:-~/.cache}/holo/agent/<workspace>`, mode 0700) and puts the token in
   `<workspace>/.holo-job` (mode 0600). It starts the harness sealed, with `@holo/agent`'s MCP server as
   its only tools (`HOLO_URL`, `HOLO_JOB`, `HOLO_JOB_TOKEN_FILE`, `HOLO_MIDDLE_C`, and `NODE_COMPILE_CACHE`,
   a folder beside the workspaces, so it starts sooner the next time), the prompt on stdin,
   and the thread's session resumed if it has one. The rules (`AGENT.md`) go where the harness reads
   them (a system prompt, or the workspace's `AGENTS.md`), not in the prompt too; a harness that reads
   `AGENTS.md` only when a conversation starts (Cursor, Codex) gets them at the head of a resumed turn's
   prompt, so the rules as they are now reach it. Each change the tools make is an `agent-ops` batch
   for the requester's studio, which merges it into the job's undo step (saved on the server while
   that studio is away, and picked up by it as that step). The runner stops the harness a minute past
   the job's `limitMs`, counted from the turn's start (the go asked for `finish` below included), if the
   server hasn't ended the job by then; a job without one gets an hour.
4. **End of the turn.** The agent calls `finish {label, reply}` (and `ask_permission`, `look` or
   `hand_off` before it if it needs to), then the harness exits.
   - A run that ends well without a `finish` that went through (the harness answered in its own chat,
     or gave up after `finish` refused its view) is carried on once in its conversation, with only
     `FINISH_NOW` (`packages/agent/src/harness/adapter.ts`) as the prompt, under the same job and token:
     one turn, one undo step. HO[LO]'s MCP server marks a `finish` that goes through with
     `.holo-finished` beside the job's token, cleared before each run; a refused one leaves none. If
     that go doesn't finish either, or fails, the first go's last words stand; a tripwire still stops it.
   - A refused `finish` answers that nothing has reached the user yet, why, and the view's grammar, so
     the model can write it again (or leave the view out and stop mentioning it).
   - The runner sends `agent-done` and removes the token file.
   - The server revokes the token, asks the studio to save, then stores the song as saved as the
     thread's `seen_doc`.
   - The job becomes `done`, or `awaiting` if a permission was asked.
5. **Permissions.** On the device that asked, the bar shows one button. A click runs the studio's own
   code:
   - `install-pack`: the Library's install queue;
   - `send-creation`: `sendToCreation`;
   - `bounce` ("Bounce the song"): `bounceSong`, kept with the song on the host and not downloaded (made in that
     studio's page, or by the host where its device has its bounces made there: Settings › Audio);
     the result says its length and its path under `bounces/`;
   - `render` ("Hear it as lantern-run"): the creation renders the song (`POST /api/projects/:id/render`),
     and the studio waits (up to 30 minutes) until it's back as a soloed audio track, or failed;
   - `screen`: one frame of what the user picks to share (a phone, which can't, takes a photo instead),
     shown before Send;
   - `photo`: the camera or a picture, redrawn as a JPEG, shown before Send;
   - `microphone`: a recording of up to two minutes, as WAV, measured.

   What was captured goes up as an attachment. The studio then posts
   `/permission {grant:true, result, attachments}`. The server starts the follow-up turn as a new job on
   the same thread (the same harness session). Its prompt says what was allowed and what happened, and
   lists the attachments. `{grant:false}` ends the job `done` with the reply "Not now", and the agent
   hears so next time.
6. **Ending early.** The job ends `cancelled` or `failed`, and its token is revoked, when:
   - someone presses Stop on the bar, at any time, whatever the limits below;
   - the requester undoes a step of the running job;
   - the requester's device is removed, or the agent is turned off;
   - it goes quiet for 15 minutes (`idleMs`): no tool call, no line under the bar, no message from its
     runner about it. A tool call under way (a render, a measurement) counts until it answers, so a
     long one never makes a job quiet. "It went quiet for 15 minutes"; "“gemini-4-neon” didn’t answer in
     15 minutes: its service may be busy" for one whose model never called a tool or said a line all that
     time (a model's service overloaded: its harness waits on it, and retries, saying nothing; Try again
     and Continue with… are under it as for any failure); "It didn’t start in 15 minutes" for one never
     heard from. A job its runner says it holds (`agent-queued`) isn't quiet: it waits
     its turn however long, and its quiet starts as it does;
   - it reaches its ceiling, however busy it is, against a run that never ends: 2 hours (`clockMs`), 3
     for a scan preset (`scanClockMs`), counted from when it starts (not while its runner holds it).
     "It took longer than 2 hours";
   - the runner drops for 15 s, or the harness fails.

   The runner is sent `agent-cancel`, except when the harness failed or the runner dropped. The agent
   hears next time that its turn didn't finish.

   **A restart of HO[LO]** (`Jobs.recover`, as it starts). A job's clocks, its token and its runner's
   word of it live in memory, so a turn that was working can't go on: it reads `failed`, with the
   error "HO[LO] restarted while it was working", and the agent hears so next time, in the same
   conversation. What it had changed is in the song, and is kept with its turn (`changes`, below). An
   update of HO[LO] waits for a working request (`busy` in `/api/health`), so this is for a crash or a
   reboot. The runner outlives HO[LO] and may still run that turn (nothing it does reaches a song: its
   token is gone); as it comes back it's sent `agent-cancel` for each such job, and again for any job
   it says it's at work on (`agent-queued`, `agent-started`, `agent-progress`, `agent-session`) that
   isn't running here, so the conversation's next request isn't kept waiting behind it. A turn waiting
   for the user's click (`awaiting`) still waits: its job is made again from its turn, and the click
   starts the follow-up as before. It's let go (`cancelled`) only when its conversation was started
   over, its device is no longer allowed, or it's from before turns kept who asked.

   **Cut short, a request carries on by itself, once** (`Jobs.carryOnPending`). A go that HO[LO]
   restarted under, or whose runner was given up on, is carried on as Try again would carry it (below,
   "Why a request failed, and Try again"): the same request, in the same conversation and session,
   told its last go didn't finish and to read the song before changing anything; one exchange on the
   page, one step to undo. Its turn says `auto`.
   - **When.** As soon as what it needs is there: the agent on, the device still allowed, a runner
     back with the harness the song runs with ready (signed in, limited, its model and effort
     chosen), nothing else at work on the song. It's looked at as a runner reports its harnesses, as
     a studio shows a song, and every 2 s meanwhile (`carryTickMs`). Every runner is sent
     `agent-cancel` for the go before it first: the runner outlives a restart, and one whose
     connection dropped may still be at it.
   - **Its studio.** What the go that was cut short changed in its studio is kept there and saved in
     that studio's own time, so it may not be in the song here yet. Its turn says `live` from the
     moment a batch is handed to its studio. Such a request waits for that studio to have the song
     open again, and begins only once that studio has saved (it's asked as the request begins; one
     that can't yet is asked again). One that changed nothing there gives its studio 20 s to come
     back (`carryStudioMs`: what the user did meanwhile is saved first), then carries on without it,
     its changes saved here for the studio to pick up, as a request whose studio went away.
   - **Not** later than 10 minutes after HO[LO] came back, or after its runner was given up on
     (`carryWindowMs`); nor for a request begun more than 4 hours ago (`carryOldMs`, a little over a
     request's longest life: a host switched off for the night doesn't start yesterday's request
     unattended); not once the conversation has moved on (a later request, Try again, started over);
     not once who asked has undone what it changed; never for a request the user stopped, or one that
     failed for another reason.
   - **Once a request.** A go that carried on by itself and is cut short too is left to the user: its
     reply offers Try again, and Continue with… where another harness is ready.
   - What waits to carry on is kept in memory: a second restart before it began leaves the request
     as cut short, with Try again.

   **A runner back in time keeps its jobs.** As its connection opens, the runner says what it's still
   at (`agent-started` for each job running, `agent-queued` for each held). A job whose runner went
   is given 15 s (`droppedMs`); told of in that time by a runner with the key, it's that connection's
   from then on and goes on as if nothing happened. Past it, it reads "The runner disconnected" and
   carries on by itself as above.

   The harness's session on the thread is carried on after all of these (after a stop, "Continue" goes on where it
   was), but one: a harness whose model service refused the conversation itself, as the error in the
   harness's own result says it (`refusedRequest` in `packages/agent/src/harness/adapter.ts`:
   Antigravity's `INVALID_ARGUMENT (code 400): …`; Claude Code's `API Error: 400 …`, and its `Prompt is
   too long` and `Request too large`, which it says once it couldn't compact the conversation to fit;
   Codex's showing the API's own JSON with an `invalid_request_error`, or `unexpected status 400 Bad
   Request: …`; never a tool's
   answer, the model's words or stderr, so never Cursor's, whose stream doesn't say why a run failed:
   docs/agent-harnesses.md, "A refused conversation", has each wording and where it was seen). That
   request is the conversation so far, so carried on it would be refused again, whatever was asked. The
   same 400s about the account (billing, credits, a quota, a disabled organization), a location, a model
   it can't use or a sign-in are ordinary failures: another conversation would fare no better. So is
   Codex's "ran out of room in the model's context window", the first time: Codex compacts that
   conversation before the next turn's first request. A resumed turn that fails so again in the
   conversation the last one failed so in counts as refused (`refusedIfRepeated`).
   A resumed turn refused before it called any tool starts again at once as a new conversation, in the
   same job, once (given the turn's `freshPrompt`: what was asked and answered so far, which it never
   saw). One refused later (its changes stand) fails; the runner's `agent-failed` says `fresh`, and the
   server forgets that harness's session on the thread and the song it last saw. The next request
   starts a new conversation on the same thread, told the conversation so far, and under "The song
   now" that it's a new conversation after a refused turn (when it's that harness's very next request:
   one made of another harness in between is told the turn failed by the record alone) and to read the
   song as it is now (not how it changed since a song it never saw). What was refused may have been in the conversation itself:
   should the new one be refused too, that turn fails as any other, and nothing starts over again by
   itself.

## Why a request failed, and Try again

A failed request's reply is its harness's own words. Under it the studio says what would help, from what
the host knows for sure (`JobView.stop`, a turn's `stop`: `afterFailure` in apps/web/src/app/agent.ts),
on the conversation's last exchange, for the device that asked:

| What's known | Under the reply |
|---|---|
| nothing (it may have been passing: the service overloaded, a rate limit by the minute, the network), or `interrupted` (HO[LO] or its runner stopped under it) | **Try again** |
| `usage` | "*Codex* is out of usage: its limit starts again in 2 h 10 min." ("Thu 3 Dec, 07:02" past a day; no time when the harness didn't say). No Try again; **Carry on at 14:05** where it said when (below). |
| `signed-out` | "*Codex* is signed out: sign it in again in Settings › Agent." No Try again. |
| `not-installed` | "*Codex* isn't installed on the host any more: Settings › Agent can install it." No Try again. |

**Never on a guess.** The runner's adapter says `why` (`kindOf` in
`packages/agent/src/harness/adapter.ts`), only for the error in the harness's own result (never a
tool's answer, the model's words or stderr), and only from:
- that error's fixed words, per harness (`Spec.classify`; docs/agent-harnesses.md, "Why a turn failed");
- the harness's own word that the account's limit refused the request (Claude Code's `rate_limit_event`
  with the status `rejected`, and no extra usage taking it);
- or the account's limits as they are then, with a window the model counts against used up (`usedUp`
  in `@holo/agent/limits`): what the run itself said of them (Claude Code), else asked of the harness
  (Codex, Antigravity), ten seconds at most, and only for an error that reads like a limit (the words
  decide whether the limits are read, never what they mean).

A failure HO[LO] ended itself (a tripwire, the ceiling, the quiet) has none. Cursor's stream says
nothing of why a run failed, so its failures always keep Try again.

**Try again** (`POST /api/agent/jobs/:job/continue`, `Jobs.carryOn`) starts a new job on the same
thread that **continues** the failed one, with the harness the host has chosen now, as a request
runs: the one that failed, in its same session; or, when another was chosen since, that one, which
takes the conversation over (below, "Threads"):
- it's the same request: its words (or its preset), what the studio showed then, the attachments still
  kept. Its prompt says the conversation as that harness needs it ("Since your last reply", which says
  the last turn failed and how; or, for another harness, the conversation so far, the go that failed
  its last turn), and the request under these words (`carryOnRequest` in
  apps/server/src/agent/prompt.ts): the last go didn't finish, what it changed is still in the song,
  read the song before changing anything, make a change again only if it isn't there;
- its `before` and `previous` are the first go's, so a view's versions and the A/B span the whole
  request;
- its `continues` (in the job's view, its turn and its `agent-ops`) is the request's **first** go,
  however many goes there have been. The page shows a request's goes as one exchange, its latest
  (`conversation()`), and the studio keeps them one undo step ("Undo grouping", below).

It works from what the turn kept, so also for a request HO[LO] restarted under (which carries on by
itself, once, when it can: above, "A request's life").

**Carry on when it resets.** A reply out of usage whose harness said when its limit starts again
(`stop.resets`, still ahead) offers "Carry on at 14:05" ("Carry on Thu 3 Dec, 07:02" past a day;
`resetOffer` in apps/web/src/app/agent.ts). Pressed, the host carries the request on by itself at
that time (`POST …/jobs/:job/wait`, `Jobs.waitForReset`), as Try again would: one exchange, one step
to undo.
- The reply then says "It carries on by itself at 14:05.", with **Don't carry on** (`DELETE`).
- It's carried on 15 s after the time the harness said (`waitMarginMs`: the vendor's clock and the
  host's aren't the same to the second). Its studio needn't be there: its changes are then saved on
  the host for the studio to pick up, as for a request whose studio went away, and its notice is
  sent as any reply's is.
- It's kept with its turn (`wait`, in the conversation's turn), so a restart of HO[LO] keeps it
  (`Jobs.recover`, for a conversation's last turn only). The studios with the song open are told to
  read the conversation again (`agent-thread`), and take whether a failed request waits from its turn.
- When the host can't carry it on at that time (it's off, its runner away, the harness not ready), it
  does as soon as it can, for a day (`waitWindowMs`); past that the reply is as it failed. Refused as
  it begins for a reason that won't pass, the wait ends there too.
- Called off, at once, by the conversation moving on: a later request, Continue with… or Try again on
  that request, a go cut short since, a conversation started over; and with the agent turned off or
  the device let go. Called off while its studio saves as it begins, it doesn't begin.
- Once the limit's time has passed, a reply that wasn't asked to wait offers Try again instead, and
  says "was out of usage: its limit has started again since".

**Continue with…** shows beside (or instead of) Try again where another harness is ready to take the
request, or the one that ran out has, by its limits, another model that still runs (`canMove` in
apps/web/src/ui/agent-chooser.ts). It opens the chooser under the reply (below, "A song's own
choice"); Continue is the same route with the harness, model and effort picked, so the request carries
on there as Try again does: one exchange, one step to undo, the new harness told the conversation so
far.

## The queue

A request sent while another works on its song waits its turn instead of being refused (`Jobs.ask`
with `queue`, which the studio's field always sends: the host decides). Only a queue: a waiting
request doesn't steer the one that works, and that one isn't told of it.

- **Kept** in `agent_queue(id, project, device, text, context, attachments, at)`: its words, the device
  that sent it, what its studio showed and the files that went with it, in the order sent, until one is moved. Five a song
  at most (`QUEUE_MOST`). A restart of HO[LO] keeps it. A scan's preset never waits (it's for the scan
  open now): it's refused as before while the song is busy.
- **Its turn.** When the request before it is done, the first that waits starts by itself
  (`queueNext`), as its device's request, with the harness the song runs with then. Its studio needn't
  still have the song open: its changes are then saved here for that studio to pick up, as for a
  request whose studio went away. A request sent while others wait joins them: it doesn't jump them.
- **Held.** After a request that failed or was stopped, what waits behind it doesn't start by itself
  (`held` in the conversation's answer): **Send** on the first lets it go, and the rest follow as each
  is done. So does carrying the failed request on to its end (Try again, Continue with…, by itself
  after a restart or at its limit's reset). One that can't start when its turn comes (its harness
  signed out) is held the same way, and Send says why.
- **While a reply waits for the user's OK**, what's behind it waits too: for the follow-up when it's
  allowed, or to go on at once when it's "not now". It needn't be answered: Send on the first passes
  the question over, as a new request always has (`asks` in the conversation's answer, with `held`).
  Dismissed, what waited behind it is held.
- **Nothing goes ahead of what waits.** A request that doesn't queue (a scan's task, a studio from
  before the queue) is refused while others wait on the song (409 `queue-waits`). One being started
  doesn't begin once the agent is turned off or its device let go meanwhile.
- **Reworded** by the device that sent it, **moved** a place at a time or **taken out** by any allowed device. It goes with its
  conversation started over, with the agent turned off, and with its device let go.
- **On the page** (`Queue` in apps/web/src/ui/AgentQueue.tsx), under the conversation: "Then", a row
  each with its words and a ⋯ menu: Move up, Move down, Edit (this device's own), Copy and Delete; held, "Waiting: Send lets them go
  on", and Send on the first; behind a reply's question, "Waiting for your answer above: or Send, to
  go on without it". A request the field sends while one works shows there, not as an exchange; one
  that can't join (five wait already) is said under the field, with what was typed and attached back
  in it. Across a phone on its side, typing, a line says how many wait. The studios with the song
  open are told to read it again (`agent-thread`) as what waits changes and as the request before it
  starts, ends, or asks; the page reads it again too when its live channel comes back.

## A song's own choice

A song's conversation runs with what Settings › Agent says, until the user picks something else for
it on the page. That choice is the song's alone: the other songs go on following Settings.

- **Kept** on the song's current thread (`agent_threads.own_harness`, `own_model`, `own_effort`; all
  null while it follows Settings), so it lasts until it's changed, taken back ("As in Settings"), or
  the conversation is started over. `Jobs.selection(project)` is what every request of the song runs
  with: a request, Try again, and the go after a restart.
- **A waiting OK's follow-up** is the exception: it runs with the harness that asked, and the model and
  effort its turn had, whatever was chosen since (it carries on that harness's own session).
- **Set** by `PUT /api/agent/threads/:project/choice`, or by `…/jobs/:job/continue` with a harness. Any
  allowed device may; not while a request works on the song. Only a choice a request could run with
  now is taken. Continue makes what was picked the song's own only once the request has gone ahead
  with it: refused on the way (the studio's save, the runner gone), the song is as it was.
- **When it can't run any more** (its harness gone from the host, a model it no longer offers), the
  song's requests are refused, never run with another harness; the refusal names the song's own
  choice, "the line at the top of the agent's page", not Settings › Agent, and that line says "not on
  the host now" of a harness no runner has.
- A song given a choice before its first request has a conversation with no turn yet. Its first
  request starts it as any first request does: with the harness that runs it, in the thread's own
  folder, told nothing happened "since".
- **Plan or API key** is part of the choice (`own_auth`; null: as Settings › Agent has it for the
  harness, `auths`; with nothing chosen there either, the plan where it's signed in, else a key kept for
  it). What's chosen is run on or refused, never swapped for the other: a plan's sign-in that lapsed
  doesn't turn into spending a key nobody chose. With two runners, a request goes to the one that can run
  it so (signed in for the plan, with the key and `caps.keyRuns` for the key). A request on the key goes
  to the runner as `agent-run {auth:'key'}` and its job and turn say `auth: 'key'`; one that can't be had
  is refused: `no-key` (none kept for it, or Cursor), `old-runner` (a runner without `caps.keyRuns`),
  `signed-out` on the plan ("sign in, or add an API key"; "or use its API key" when one is kept). Each harness's leg remembers what its session
  last ran on (`agent_legs.auth`): when that changes, Claude Code carries its session on (the first turn on
  the other billing pays for the conversation again), while Codex and Antigravity start a new session told
  the conversation so far, as a harness that takes a conversation over is (`Threads.billed`).

**The chooser** (`Chooser` in apps/web/src/ui/AgentChooser.tsx; its rules in `offers`,
ui/agent-chooser.ts) opens under the conversation from Continue
with… under a failed reply, on a phone on its side from the line under the page's header, and from the bar's command "Continue this conversation with…":

- **The harnesses that are ready, as buttons**: found, limited to HO[LO]'s tools, nothing under way on
  them (an update), and either on its plan (signed in, and not out of usage with every model: a limit
  every model shares used up, or, where every limit is by model, each of them) or on an API key kept for
  it (not the one that just ran out of credit or was refused). Antigravity is listed when it's ready,
  never picked ahead, and asks first as Settings' Use does, unless the conversation already runs with
  it.
- **Its plan or its API key** (a second row of buttons, `.talk-choose-auth`), for a harness that has a key:
  the half that can't carry the request on greyed. Picked ahead: under a failure, the other half than the
  one that failed (the plan for a key out of credit, the key for a plan used up); else the song's own
  choice, or Settings' ("Uses"). What's picked goes with the choice (`auth`).
- **Model and Effort** for the one picked, filled in: the song's own choice, else what that harness
  last ran with on this song, else Settings' (when it's the harness Settings uses), else its default.
  The user picks; HO[LO] doesn't judge which models are comparable. A harness with no defaults (Claude
  Code) needs both chosen first.
- **"As in Settings"**: the song follows Settings › Agent again. Always there outside a failure; under
  a failed request only when what Settings says can carry it on. When what Settings says is a harness
  that asks first, so does this, and it's never picked ahead.
- **One line** says what's left for what's picked ("Codex has 63% left this week"; on a key, what it spent
  through HO[LO] this month: "Claude Code on its API key: $41.20 through HO[LO] since 1 Dec"), then why
  the others aren't offered ("Cursor is signed out", "Codex is used up, resets in 2 h 10 min", "Claude
  Code’s API key is out of credit").
- Under a failed request (the conversation's last, asked from this device) its button is **Continue**,
  and the request carries on with what's picked. The harness that failed isn't offered there while
  what stopped it still holds: signed out, gone, or out of usage till a time still ahead (unless its
  limits go by model and show another model's still run: then with that model filled in), unless its
  other half can (its key for a plan used up or signed out, its plan for a key out of credit or refused).
  Once its limit has started again, or it's signed in or installed again, it's offered as any other.
  Picked ahead: the same harness on its other half, else another harness that's ready, else what Settings
  says, else the one that ran out with its other model.
- Otherwise the button is **Use for this song**: nothing runs, and the song's next request does with
  it. That's also the chooser under a failed request nothing can carry on (its only harness ran out),
  so what the song runs with can still be changed (`chooserFor`).

**The picker** (`RunsPicker` and `RunsMenu` in apps/web/src/ui/AgentRuns.tsx; its words in `runsPick`,
ui/agent-chooser.ts) is the quick way, in the page's field: a button with the mark of the company behind the model
(`CompanyMark.tsx`), the model and the effort ("Opus ·
Medium", with "· API" on a key), then what's left, and the menu it opens over the field (a sheet from the foot of a phone held
upright, in the keyboard's place).

- **It has all the room** between the buttons beside it. What's left is at its far end as it fits, measured as its
  words or width change: "63% left", or "63%", or not at all, before the model's name is cut. Its colour says how
  much: green from 80%, blue from half, yellow under half, red at a fifth or less. On an API key it's what the key
  has spent this month, with no colour.
- **Its border says what's left** too, of the tightest limit the model counts against: plain at half or more,
  yellow under half, red at a fifth or less. An API key has no such share and a harness that doesn't report
  one says nothing, so both stay plain. What stops it is red and said in words beside the model ("Used up",
  "Out of credit", "Key refused", "Not on the host now"). The colour is never the only sign: the button's
  title is the whole line ("Claude Code · Opus · medium · 20% left"), and the menu's head says it too.
- **A phone's sheet** is put away with Done in its head, which stays as the rest scrolls, with a swipe down, or with a
  tap on the page, some of which always shows over it.
- **The menu** has the harness's models (a field to type one in, where it lists none; one to find a model by
  its name, where it lists more than a dozen), its efforts in a dropdown, Plan or
  API key for a harness with a key, the other harnesses that are ready with what each has left, why the
  rest aren't offered, and As in Settings. It offers what the chooser does (`offers`) and sends the same
  choice (`setChoice`), at once: one at a time, in the order picked. A harness with no defaults is sent once
  both its model and its effort are chosen. Choosing the effort that's the model's default follows the default.
- It rests while a request works on the song, as the chooser does.

## Undo grouping (studio)

`apps/web/src/app/history.ts` is pure; `apps/web/src/app/actions.ts` applies it. `Step` is
`{project, label, job?}`.
- **`agent-ops` while a gesture or drag is in progress** is queued and applied, in order, after it
  ends, so the user's step lands first. A hold that lasts 15 s is let through.
- **A batch that was already applied** (the last 500 are remembered by id) is acked again and not
  re-applied. A refused one may be tried again.
- **Merging:** if the job is running and the top undo step is the job's, the ops merge into it (any
  redo is dropped), and the step keeps the song from before the job. Otherwise a new step is pushed,
  labeled "Agent: <the batch's label>".
- **A request tried again is one step.** A job that carries an earlier go on (`continues` on its
  `agent-ops`) joins that go's step while it's still on top: the step becomes this job's (undoing it
  stops this one, and its label is this one's), remembers the request's first go (`Step.first`) so a
  third go joins too, and keeps the song from before the request. When the user has edited since the
  go that failed, the new go opens a step of its own, as any job does.
- **No toasts.** The bar says what the agent is doing.
- **Finishing:** when `agent-status` says the job ended with a label, its steps, undone or not, are
  relabeled "Agent: <label>".
- **Undo and redo** keep `job`, and are reported as `history`.
- **A reload** brings the history back as this device kept it (`kept-history.ts`; docs/architecture.md,
  "Sessions and operations"), `job` and all. A running job's next batch still merges into its step
  (batches wait while what was kept comes back), and Undo of it after the reload stops the job as
  before. A job that ended while the page was away never told it its label: the steps take the label
  from the song's thread (`GET /api/agent/threads/:project`).
- **A song changed while it was closed** (a request started from another song, "The user's other songs")
  opens with that request's changes as its step (`pickUpClosed`), though this device had kept no history
  of it: Undo there goes back to the song before the request. Not once someone else has saved the song.
- **Picking up what was saved on the server** while the studio was away (`history.pickUp`, above "The
  studio that asked, away") makes the same step a live batch would: it joins the job's step on top, or
  opens one labeled "Agent: <label>", whose Undo goes back to the song before those changes (and before
  the job, when it all happened away), and stops the job if it's still running. Then:
  - with nothing of its own unsaved, the studio's song becomes the server's as the agent left it;
  - with changes of its own not saved yet (made just before the page went, or kept on the device and
    brought back by a reload), those are put onto the server's song (`mergeSongs` in
    apps/web/src/app/merge-songs.ts), and saved on top: nobody's changes are lost. The agent's are
    kept just as the server has them, ids and all (bars it copied, then changed, included), as the
    merge is of songs, not of the agent's operations made again. It compares this studio's song with
    the song its changes were made on, part by part: objects by key, lists of things with an id
    (tracks, regions, plugins, buses, markers, files) or an automation lane's setting or a send's bus
    by that, anything else (a region's notes, a tempo map) whole. That song is the one at the revision
    the studio carries on from, as last saved, opened or picked up here, and kept on the device with
    changes not saved yet (`baseSong` in kept-history.ts), so a reload has it too; else the song's
    history is asked for that very revision. It's never guessed: no other revision stands in for it.
    A batch of the job's that came here too, late (to a page frozen past its time), is taken back out
    of this studio's changes first, so it isn't made twice (the open song's last five are kept as they
    came, let go as another song opens);
  - where they can't be put together, the song becomes the server's, the step's Undo brings this
    studio's own back, and a notice says which: both changed the same thing differently (a region's
    notes, a track renamed two ways, one removed what the other changed), or the merged song would
    point at what it doesn't have where neither side did (a send at a bus, an automation lane at a
    plugin or a send, a note at an articulation, an audio region at a file, a channel's output, a
    score's group of parts at a track) or keep an id twice (`broken` in merge-songs.ts): "couldn't be
    put together"; what either side had already is no clash (the studio lets a region's notes keep
    an articulation the track it's moved to doesn't have); or what this studio's
    changes were made on isn't known: "The agent changed the song while this device had unsaved
    changes";
  - after a reload, the history kept at a revision of the run comes back with the step on top: joined
    to the job's step on top when it has one (it keeps the song from before the job), else a step whose
    Undo goes back to the song the history leads to (kept with it, else as the song's history kept that
    revision); the song is as the server has it with the run, if the agent saved again as the page
    opened. Kept at another revision, or at one not known with no job's step on top, it starts afresh
    as before. The server not answering, it's asked twice more, a few seconds apart; the history stays
    on the device till then.

  The studio then carries on from the server's revision; the job's later batches come live again and
  merge into the step. A batch already applied (the last 500 remembered, those picked up included)
  isn't applied again, here or there. The A/B and the view's versions work as after a reload: from the
  job's first step still in the history, and from the song's history.
- **The bar after a reload** follows this device's requests across it (`holo:agent-follow` in the
  browser's storage): those still working, and those that ended with the bar closed until it's opened.
  As the live channel opens, the host says how every song stands (`agent-signs`: every device's
  requests at work, and the replies no device has seen), and each request known at work is asked of
  the song's thread (`catchUp`): the bar's button turns while one works, with its line, or shows a
  reply is waiting, which the bar shows with its view when opened.
- **A/B** (`apps/web/src/app/compare.ts`) plays the bars from the song under the job's first step still
  in the undo history, then from the song now. Stop, or a change to the song, ends it.
- **The existing `ops` message** (from the `holo` command) is unchanged: one step per command,
  "AI: …", with a toast.

## What a reply shows (the view)

Under its sentence a reply can show a view: blocks the agent composes from a closed set of pieces, whose
controls act on the open song. Nothing in the code is a use case (there's no "A/B player"): an A/B is
two play buttons, a tuning report a list whose rows go to notes, a mix a table of sliders. What to show,
and whether to show anything, is the agent's call; `packages/agent/AGENT.md` gives it principles, not a
catalog. The format is `packages/agent/src/view.ts` (`@holo/agent/view`), shared by the agent, the
server and the studio, and importing only `@holo/session`.

**Blocks:** `text` (and `quiet`), `row`, `group` (with a `title`), `list` (rows of `text`, `detail`, and a
`do`), `table` (`head`, `rows` of words, numbers, or a text, button, slider or toggle), `button`
(a label and a `do`), `choice` (a switch of two to six options: the one clicked stays lit, or where each sets a value, the one
the song has), `slider` (drawn
as a knob with `knob`, but for a volume or a send, which travel as faders) and
`toggle` (bound to a setting), `select` (a menu: a setting of names, as a filter's type, or with `listen:<plugin>`
what a plugin listens to, its own sound or any other track or bus), `faders` (up to ten tracks, buses or the
master, as the Mixer has them: each its level on an upright fader, its live meter, mute and solo), `chart` (points `{y, x?, label?, go?}`, as a `line`, `bars` or `dots`,
with a `unit`, `min`, `max` and a `ref` line), `notes` and `wave` (a few bars of a track's notes, or its
recording, as the song is or as a version had it). A recording's `notes` are its sung notes where they play
now, faint where they were sung when an edit moved them, so a shifted or tuned take shows its edit.

**How they're drawn** is the studio's, never the agent's to say (`apps/web/src/ui/AgentView.tsx`): a group is a
plugin's panel, its title beside a lit badge in its track's colour when everything in it is one track's, else the
lamp's gold, numbered where a view has more than one; settings in turn at the top of a view share a panel, and knobs in turn sit side by side; a
chart, notes and a waveform are displays, as a plugin window's; its knobs are the plugins' metal ones, and a
slider has a metal cap. A bank of faders that doesn't fit in one row goes into even ones. On a touch screen a fader is
taken by its cap, and a swipe anywhere else on it scrolls the conversation.

**Finding one again** (`apps/web/src/app/agent-panels.ts`). Nothing a reply shows is pinned anywhere: it stays in the
message that made it. Typing in the field finds the panels the agent has made on the song (each with a title, and each
bank of faders) by their titles, tracks and settings, among the studio's commands and at most three at a time, each
with when it was made. Choosing one opens its message, scrolled to it, and lights it a moment. One made
again under the same title is listed once, where it was last made.

**Actions** (`do`): `play` (bars `from` to `to` of a version, or of the song as it is, with some tracks
`solo`; clicked again it stops), `go` (a bar, a track, a region, a track's `notes` from one position to
another of one pitch, a view, a plugin's window: a recording's notes are selected in the Audio Editor's Notes
view, numbered as it numbers them, and the `notes` view opens that view), `set` (a setting to a value), `keep` (a version made the
song again), `command` (one of the bar's commands, by id: the agent reads the list in `song_status`,
and a command added to the bar is the agent's to use too) and `ask` (a next request, sent when clicked).

**Settings** (a slider's, a toggle's, a `set`'s) are a channel's (a track's, a bus's, the master's):
`volume`, `pan`, `mute`, `solo`, `send:<bus>`, `fx:<plugin>:<param>`, or `on:<plugin>` (on or bypassed);
a `select` alone also takes `listen:<plugin>` (its side chain).
The agent names them as `TYPE[#N].PARAM`, `TYPE.on` and `TYPE.sidechain`; `finish` resolves its names to ids
(`packages/agent/src/tools/present.ts`) and refuses, with the reason, what isn't in the song.

**Versions.** `before` is the restore point taken as the job starts; `version` keeps more as the agent
makes them (`POST …/version`); `after`, the song as the turn left it, is kept at the turn's end when the
view names it; `previous` is the previous request's `before` (each turn keeps its own in `extra`), to
compare an earlier change, and is refused on a conversation's first request. A view that plays both
`before` and `after` is refused when the job's tools changed nothing: they'd be the same song. Each is a revision in the song's history (`GET /api/projects/:id/history/:rev`, 200 kept),
so a view still plays after a reload, and a version that has aged out says so.

**The dock.** `finish` may also give a `dock`: a few of the view's controls again, in one row a phone
keeps at hand once the reply has been read (the tray, below), for a reply that leaves something to decide
while the person listens or looks at the studio (three takes and Keep). It's kept in the view
(`View.dock`) and checked as its blocks are (`checkDock`: problems said at `dock[1]…`), then: `button`,
`choice` and `toggle` blocks only, with any action; at most 5 controls (each button and toggle, and each
option of a choice, is one); labels of at most 20 characters. A dock needs a view (the tool and the
server refuse one without), and its versions are kept and resolved with the view's. It's never drawn on
the page or in the bar, where the view holds the same controls. What goes in it is the agent's call, as
the view is; most replies have none.

**Limits:** 24 blocks at the top, 80 pieces in all (list items and table rows count), three deep, 10,000
characters as JSON; 24 list items or table rows, 6 columns, 6 options, 256 points, 8 versions a turn;
a dock's 5 controls and 20-character labels. Words are plain text, drawn as text.

**In the studio** (`apps/web/src/ui/AgentView.tsx`, `apps/web/src/app/agent-view.ts`) the view sits
between the reply and a brief, drawn with the studio's own buttons, switches, rows and canvases. It's
checked again before it's drawn. A click does only what the user could do themselves:
- A version plays through the A/B's player (`playPasses` in `actions.ts`) and stops if the song changes;
  the song as it is plays as playback does, so a slider moved while it plays is heard. A recording's
  note edits in the bars it plays are rendered first (a version's too), the transport waiting as Play
  waits for sounds, so an A/B is heard edited from its first note.
- A slider's drag (or a burst of keys) is one undo step, as a fader's; a `set` or a toggle is one too,
  named for the setting ("Vocal: Volume").
- `keep` replaces the song with the version, under its own id, as one undo step ("Keep “Lower”",
  "Keep the original").
- A `go` or a `command` closes the bar, and the page where it covers the studio (a phone held upright),
  so the studio shows; a sheet or a desktop's dock beside the studio stays open. The rest leave it open.
- A button that changes the song says how, in the studio's words: a `set` its setting and value, a
  `keep` its version, a `command` its own title, an `ask` its request.
- `go` on `finish` runs once, on the device that asked, as the reply arrives (not after a reload).

## The page (phones, tablets, and a desktop's dock)

On a phone or a tablet, and on a desktop with the agent on for this device (`usesPage` in
apps/web/src/app/page-layout.ts: every layout but a desktop's, and a desktop's too once `isOn`), the bar
opens as the page (`apps/web/src/ui/TalkPage.tsx`). Every opener only sets `bar`, so Ctrl /, the slash
button and the swipe down all bring it; a second press of the slash button puts it away.

- **Where it goes.** On a phone held upright, a solid panel between the control bar and the transport,
  the whole width; the transport and the tabs stay in sight and in reach. On a phone on its side, a
  sheet 340 px wide down the right edge, under the transport row; while its field has the keyboard it
  widens across the content column, its header goes, the newest turn folds to a line, and the field
  shows three lines. On a tablet, a sheet a third of the width (340 to 420 px) under the control bar,
  beside the studio; it and the Library or Inspector overlay close each other. A window narrower than
  1180 px is a tablet to the studio (app/layout.ts), so it gets the sheet. On a desktop with the agent
  on, a dock 380 px wide down the right side, under the control bar (`pageDocks`). It slides in and out
  over the studio in 0.2 s (not with reduced motion), kept drawn while it goes (`useDockLeaving` in
  ui/Bar.tsx). Only the dock moves: the studio is laid out again once each way, never for each frame
  of the slide, which a big song or a busy machine couldn't keep up with. In a window 1360 px wide or
  wider the studio gives it the room once it's out (`data-dock` on the page's root, styles/app.css)
  and takes it back in the frame it starts to leave in, so nothing is under a dock at rest; narrower,
  it stays over the studio's right edge, as a sheet is. It stays out while the studio is worked in: the studio's keys go to the studio unless
  they're typed in the dock, Ctrl / from the studio goes to its field, and Ctrl / from its field (or
  Escape there, or its header's button) slides it in. A plugin's window opens in the middle of what
  the dock leaves. With the agent off a desktop keeps the bar. Where the control bar, the
  transport and the column are is measured while it's open; it keeps to what shows above a keyboard
  that covers the page (iOS). On Android the keyboard makes the page shorter, so the field sits just
  above the transport.
- **What it holds.** A header (a grip on a phone held upright, where the song's name and the Commands
  button are in the control bar over it; Done on a sheet; "HO[LO]-agent" and a button that slides it in on a
  dock, as tall as the tracks' toolbar beside it), then the song's conversation, oldest first
  (`conversation()` in apps/web/src/app/agent.ts: every turn the host keeps, the jobs it told of
  standing for theirs, a request on its way and one turned down; its last is always what the bar would
  show). Earlier turns are a line each, the request then the start of the reply, opened with a tap; a
  reply's view is drawn only for a turn that's open. The newest is whole. The conversation starts
  under the header; one longer than the page scrolls, kept at its newest turn, at the foot beside the
  field. One shorter gives the room it leaves to its earlier turns: a turn whose line cuts it short
  shows its request over the start of its reply, on as many lines as there's room for (to three and
  six), the turn nearest the newest first, never so many that the page would scroll
  (`apps/web/src/ui/turn-room.ts`).
  Each request says when it was asked (`ui/said-at.ts`; the host keeps no time a reply ended), and it and its
  reply have a button that copies them whole; words held or dragged over are selected, to copy a part.
  A request working shows its line, how long it has worked (on the host's clock, a second at a time,
  only while it's shown) and Stop. With the agent on, the field is a box of its own: the files going with
  the request, the words, and under them a row with the paperclip, the picker ("A song's own choice"), the
  mic, Stop while a request works, and Send. Send asks the agent whatever row is lit in the list; with
  nothing found but "Ask the agent" there's no list. A phone on its side has no height for the box: its field stays one line, with what
  the conversation runs with in a line under the header, and Stop beside the working line.
  What's typed finds commands in a list over the field, its first row
  nearest it; the field grows with the words to six lines, Enter sends or runs the row, Shift Enter
  starts a new line. A row of the list closes the page, as the bar does.
- **Opening and closing.** It opens at the foot of the conversation and reads it afresh (again if the
  song changes while it's open). On a touch screen the field doesn't take the keyboard as it opens
  when there's a conversation to read. The Commands button closes it, and so do Done (a sheet's; on a
  phone held upright it shows only while the keyboard is up, when the control bar may be out of sight,
  and is always there for a screen reader), a swipe down from its header or from anywhere on a page
  with nothing above to scroll to (held upright) or to the right (a sheet), and a tab on a phone held
  upright. Holding the header still (the grip, and a little way under it), or
  drawing the page partway, fades it to almost clear (13%) while the finger stays, so the studio under
  it shows; it takes no taps while faded (`apps/web/src/ui/page-swipe.ts`).
- **Windows.** A window opened after it (a plugin's, an instrument's, a stage's) shows whole, over it:
  on a phone the window is a sheet over everything, and the page waits under it; on a tablet it floats,
  opening beside the sheet when there's room for it there, over it when there isn't. A press on the
  page brings it back over; a press on a window, that window (`windowOpened`, `windowLeft`).
- **Keys.** The page keeps the studio's keys while it covers the studio (held upright) or has the
  keyboard; a sheet beside the studio leaves them to it otherwise. What's over it takes them first: a
  dialog, or a window opened after it, so Escape closes that before the page. It's under dialogs
  (`--z-page`), so Ctrl / doesn't open it while one is up, and a dialog opened over it makes it inert.
  In its field, Up and Down choose a row of the list only while the words are on one line; in more,
  they move the caret.
- **Solid.** It's the studio's own surface, opaque, with nothing blurred behind it: no cost on a
  phone's GPU or memory beyond its own drawing.
- **What the conversation runs with.** One quiet line under the header (`RunsLine`; its words are
  `runsLine`'s in ui/agent-chooser.ts): the harness, its model and effort, and what's left of the
  account's usage for that model, "Codex · Gpt-6.1-sol · high · 63% left", with "This song:" before it
  when the song has its own choice. What's left is the tightest limit the model counts against (those
  every model shares, and its own group's), named when it isn't the week ("5-hour: 8% left"), in the
  warning color at a fifth or less, and "Used up, resets in 2 h 10 min" when gone (also on the
  harness's own word: its last request here refused for it, till a time still ahead, or with no time
  said). A share read an hour ago or more says so ("63% left, read 3 h ago"): the account may have
  been used since. Nothing is said of usage where nothing is known: a harness that reports none,
  an older Claude Code before its first request, a limit that has started again since it was read. The harness
  is the one a request would run with, as the host decides it: one named that no runner has now is
  still named, with "not on the host now". As the page opens the host is asked to look at
  its harnesses' limits again, as Settings › Agent asks it (`…/harnesses/look`: the host sees to how
  often). A press opens the chooser (above, "A song's own choice");
  not while a request works on the song.
- **Where it changed hands.** Between two turns that ran with another harness, or another model, one
  centered muted line: "Continued with Codex, Gpt-6.1-sol at high" (`movedLine`).
- **The panes under it rest.** Held upright, the views under the page are hidden and their frames
  skipped (`FramePause` in apps/web/src/ui/frame.ts; docs/architecture.md); the transport's display
  keeps going. They draw again as it
  closes or while it's held to see through.
- What's typed, and the files going with it, stay as the window crosses between the desktop's and
  the tablet's layouts (the bar becoming the sheet, or back).

### The tray (phones)

On a phone, once the page has shown a reply that has a dock, that row waits in the studio after the page
closes (`apps/web/src/ui/Tray.tsx`, `trayFor` in `apps/web/src/app/tray.ts`): above the transport held
upright, at the foot of the content column on its side. It's a row of the layout, so it covers nothing;
the view above it gives up its height. Its controls do what the view's do (a version plays, one is kept,
a setting set, a command run, a go taken, with the page's rules), each with its own short label; ^ opens
the page, and × or a swipe across it (either way, unless the row would scroll that way) puts it away.

- **When.** Only the song's newest exchange, once it has ended (not waiting for a click), with a dock
  that passes the check, that the page has shown on this device and that wasn't put away; only while
  the page is closed. The next request takes it: while a request works, or a reply hasn't been read, the
  bar's button's ring and dot are the only signs. A tablet and a desktop have none: their sheet or bar
  can stay open beside the studio.
- **Kept.** `holo:agent-tray` in the browser's storage, `{seen, gone}`: the jobs whose reply with a dock
  the page showed, and those whose tray was put away, as job ids (`agj_` and 12 hex digits; anything
  else is dropped as it's read), the latest 20 of each.
- **After a reload.** As a song opens on a phone (a reload, or another song), its conversation is
  read once, quietly, when a reply read here with a dock wasn't put away (`trayWantsThread`;
  `loadThread(project, false)`): only its turns are kept. The song's job that's working or waiting for
  a click isn't told of from there, so it's neither taken as seen nor as a reply waiting: the bar's
  button's ring and dot, and the requests followed, stay as they are. So the tray comes back without
  the page being opened, and nothing is asked when no tray could show.
- **Cost.** Hidden, it's nothing: no listeners, timers or observers until it shows, and that one read
  as a song opens.

## Notices outside HO[LO]

Settings › Agent has **Tell me outside HO[LO]**: Off, Long runs or Every reply, for this device only,
Off until it's chosen. Choosing one asks the browser's permission on that click, subscribes its push
manager to the host's key, and hands the host the subscription (`PUT /api/agent/push`); Off
unsubscribes, then `DELETE /api/agent/push`. Under the choice, what the browser needs first
(`notifySupport` in apps/web/src/app/notify.ts): a secure page (`pnpm tailnet on`, `pnpm lan on`), on an
iPhone or iPad HO[LO] opened from the Home Screen, or the notices it has blocked.

- **When one goes** (`Notify`, apps/server/src/agent/push.ts, on `jobs.onJobEnd`). To every device
  with notices on, whichever device's request it was, each by its own mode. Every reply: the job ended
  `done` or `failed`. Long runs: the same, after more than 60 s of the turn's own work (what follows an
  OK is a job of its own, begun at the click, so the wait for the OK never counts). Both: it ended
  `awaiting` (it needs the user's OK). Never for `cancelled`. Every ending but a cancel is kept as
  unseen (`agent_unseen`, by Jobs as the job ends, notices on or not: the newest 50 of each asking
  device's), for every device's dot ("Several songs at once"); all of them are the badge's count, on
  every device with notices on.
- **A bounce the host made** (`Notify.bounced`, on `HostBounces.onEnd`: docs/architecture.md, A bounce
  on the host). A device that asks the host for a bounce sends its agent token with the request, when
  it has one; done or failed, the host tells that device by the same rule (Every reply: always; Long
  runs: a bounce that took over 60 s; not while HO[LO] is in front), and only while the agent is on.
  The notice is "<song>: the bounce is ready (4:07)." or "<song>: the bounce failed.", `kind: 'bounce'`
  with its `song`, on a topic and a tag of its own, so it sits beside the agent's notice for that song
  and doesn't replace it. It counts as nothing unseen (the badge is the agent's replies). A tap brings
  the open studio to the front, or opens HO[LO] on the song; the bounce is there, waiting to be saved.
- **Not while you're at a device.** Every studio of an allowed device that last said it isn't hidden
  is asked `agent-front`, all at once; if one answers `front: true, here: true` within 1.5 s (in view,
  and used in the last two minutes), no device is told: the ring and the dot are where you are. A page
  left in view on a computer you walked away from answers `here: false`, so it holds nothing back. A
  studio from before `here` (a tab not reloaded since HO[LO] updated) answers only `front`: in view, it
  holds back its own device's notice, as before, and no other's. A frozen page (an
  iPhone in another app) may still read as not hidden, but can't answer, so the notices go. Nor is
  anything sent for a reply read while they asked (`isUnseen`). A bounce's notice is held back only
  while HO[LO] is in front on the device that asked for it (`front`, as before).
- **What goes.** `{title:'HO[LO] Desk', body:'<song>: a reply is ready.' | '…: it needs your OK to go on.' | '…: the request stopped.', project, job, unseen}`,
  about 200 bytes, the song's name on one line of at most 60 characters. Only the device that asked
  can give an OK, so another device's wait reads '…: it needs your OK on <device> to go on.' (the
  asking device's name, one line of at most 40 characters). Encrypted for the device
  (RFC 8291, aes128gcm, one record of 4096) and signed (RFC 8292: an ES256 JWT for the push service's
  origin, 12 hours, `sub` the project's URL), with `TTL: 43200`, `Urgency: normal` and
  `Topic` (the first 22 characters of base64url(sha256(song id)): a push service keeps only a song's
  latest for a device that's off). `send` gives up after 10 s and follows no redirect. 404 or 410
  deletes the subscription; any other failure is logged once and changes nothing. The log says each
  send.
- **Storage.** `push.key` in the data folder (a P-256 JWK, mode 0600, kept as `runner.key` is), made
  only when a device turns notices on (`GET /api/agent/push?key=1`), never as the server or a studio
  starts. `agent_push(device, endpoint, p256dh, auth, mode, added)` and
  `agent_unseen(job, device, project, at)`. Off, and removing the device, delete its `agent_push` row;
  its `agent_unseen` rows stay, every device's dot until one sees the song (or it's started over, or
  binned). On the device, the choice is kept as `holo:notices` (`{device, mode}`, in the browser's
  storage); Off clears it.
- **The service worker** (apps/web/src/sw-template.js, built as `sw.js`). `push`: shows the notice
  (`tag` the song, so a song's newest takes the place of the last; `data.url` `/?project=…&turn=…`) and
  sets the app badge to `unseen`. Every push shows one: an iPhone allows no silent pushes.
  `notificationclick`: a studio window already open (not `/remote`) comes in front and is posted
  `{type:'open-turn', project, job}`; with none, `/?project=…&turn=…` opens.
- **Opening at the reply.** main.tsx passes `open-turn` to `openTurn` (actions.ts); `startup()` reads
  `?turn=` (and takes it out of the address). The page opens at that turn once the studio has started
  (`audioReady`: on a phone, past Start the studio). If the notice is another song's, that song
  opens: a request at work on the one that's left carries on there.
- **Seen.** The page and the bar post `/api/agent/seen` as they open and as a reply ends while they're
  open, and set the badge to the answer; again whenever the host says the reply they show still waits
  (`agent-signs`, as the channel comes back: a seen it never heard). All of it only while you're at
  the device (`useSeenOnHost` and `barShows`, by presence.ts): a reply that ends while you're away
  waits until the page is used again. Every allowed studio hears `agent-seen`, and its dot for the
  song goes, and so do the notices that device still lists for it (`closeReadNotices`,
  apps/web/src/app/read-notices.ts: as HO[LO] opens, the songs the host's `agent-signs` doesn't list
  as unseen; as one is read anywhere, that song's; a bounce's stay). The badge counts only while the device has notices on
  (`unseen` is 0 otherwise, in `GET /api/agent/push` and here), so a device that never turned them on,
  or turned them off, shows none.
- **Keeping them going** (`syncPush`). When HO[LO] opens, and as it comes back in front, the studio
  reads `GET /api/agent/push` and sets the badge. With a choice kept on the device, it gives the host
  the browser's subscription again (`PUT`, with the kept mode) whenever the host doesn't have it: the
  browser renewed it (Firefox does now and then) and a notice sent to the old one got 410, so the host
  let it go; or the browser lost it with the site's data (subscribed afresh, the permission already
  given), or made it for another key. Only Off, chosen on the device, clears the choice (and
  unsubscribes the browser), so it's never undone. A choice kept as another device (this browser
  allowed again since, with a new id) counts for nothing; one made before the choice was kept on the
  device is taken from the host.
- **Where it works.** Android and computers, from a browser tab. An iPhone or iPad only from HO[LO]
  added to the Home Screen (iOS 16.4 or later), which keeps its own storage, so it's allowed as a
  device of its own.

Limits, plainly:
- An iPhone has no silent pushes, so a reply seen on another device updates its badge, and takes its
  notice off the list, only when HO[LO] next opens there, or (the badge) with its next notice.
- "Used in the last two minutes" is a guess at where you are: watching a long request work on a
  computer without touching it for two minutes counts as away, so your other devices are told, and
  the reply waits there until you move the pointer.
- The service worker exists only in production builds: a development server has no notices.
- The host needs outbound internet, to the push services over HTTPS.
- A subscription the browser renews while HO[LO] is closed reaches the host only when HO[LO] next opens
  on that device: the service worker holds no device token, so it has no `pushsubscriptionchange`
  handler. Until then the device gets no notices (the first one sent to the old subscription ends it
  on the host).

## Threads ("since your last reply")

`agent_threads(id, project, harness, session, seen_doc, seen_revision, events_json, created, updated, current, own_harness, own_model, own_effort)`
holds one current thread (`agt_…`) per song. `agent_turns(job, thread, request, reply, label, state, at, extra)`
holds its turns, the last 50, each with the `device` that asked; `extra` keeps the permission, the brief and its flagged lines, the view (its dock too) and
its go, the error, and the attachments, and what a turn needs to be read or carried on later: when it
began and ended and the song's title then, the harness, model and effort it ran with, what the studio
showed as it was asked (`context`) and its preset, what the agent was told the user did before it
(`heard`), what its tools changed (`changes`: each batch's label in order, with how many in a row had
it, 40 at most, written as each batch goes in), the revisions it calls `before` and `previous`, and
`stop` when HO[LO] knows why it didn't go on (`{why, resets?}`: `interrupted`, HO[LO] or its runner
stopped under it; `usage`, `signed-out`, `not-installed`, as its runner said), `continues`, the
first go of the request it carries on, `auto` when it carried on by itself, and `live` once some of
its changes went into its studio rather than straight into the song here. A turn in `GET /api/agent/threads/:project` says its `harness`,
`stop` and `continues` too. `reset` starts a new thread; the old one is kept but no longer current.

**A conversation isn't one harness's.** A request runs with the harness the host has chosen then, on
the song's current thread whichever harness ran before: changing the harness in Settings › Agent keeps
the conversation. Each harness has its own part in it, a **leg**
(`agent_legs(thread, harness, session, seen_doc, seen_revision, told, workspace, updated)`): its own
session there, the song as it last saw it, the last turn its session knows of (`told`), and the folder
its runs work in. A conversation's first harness works in a folder named for the thread alone, as
every conversation did before legs (so a version of HO[LO] from before them, gone back to, finds it
there too); any other in `<thread>_<harness>`. Two harnesses can't share a folder (each keeps files of
its own there). The thread's own `harness`, `session` and `seen_doc` are those of the leg that ran
last: `Threads.forRequest` gives the thread as the request's harness has it, and it's made so
(`Threads.use`) only once the request goes ahead, past everything that can still refuse it; the leg it
stood for is then kept as the thread had it. A permission's follow-up runs with the harness that asked
(the thread's, since nothing has run since). A session refused (`fresh`) is forgotten for that harness
alone.

**What each is told** (`historySections` in apps/server/src/agent/prompt.ts, from `Jobs.soFar`), before
the request, by how it stands in the conversation:

| The harness | Is told |
|---|---|
| has a session of its own here, and no turn was made without it | **Since your last reply**, as ever |
| has one, and turns were made with another harness that its session doesn't know of | **Since you were last here**: those turns, then what the user did and how the song differs from the one it last saw |
| has none, and the conversation has turns (another harness takes over; or its own session was refused or is gone) | **The conversation so far**: every turn; then **The song now**: to read the song as it is before changing it (the record isn't the song), with what the user did since |
| has none, in a new conversation | nothing, as ever |

A session carried on across an update of HO[LO] is told so too (`updatedLine`, in whichever of the
first two it gets): its leg keeps the version its session last ran on (`version`: set by the turn that
reaches it, or by a new session), and when that isn't HO[LO]'s now (or isn't known: a leg from before
it was kept) the line says it was updated, from which version to which, and that anything this
conversation found HO[LO] can't do may have changed. A session reads its tools as they are, but
believes what it found itself: without the line, a "buses can't send" from a turn before the fix
stays true for it. It's said once (the next turn that reaches the session keeps the new version).

A session knows the conversation up to the last of its harness's turns that **reached** it (`told`:
its tools were heard from, its runner said a line of it, or it ended well; `Jobs.reachedSession`). A
go that never got that far (the harness couldn't start, the runner was gone) told it nothing, so what
it missed is told it again the next time. Where that isn't known (a leg from before it was kept, a
turn no longer among the 50), what it missed is what was asked of another harness after its own last
turn. A harness that takes a conversation over is told so; one starting its own conversation over
(every turn of it was its own) is told that instead.

A turn of the record (`record`) says, as HO[LO] kept it with the turn: the request (one carried on
says so) and the harness it was asked of; what the user had allowed before it, and what the studio
reported, when it follows a permission; what was attached, by id while it's kept (the harness can
read it with `attachment_get`: an attachment named on the thread is the job's to read); what the
agent had been told the user did before it; what its tools changed (each batch's label, in order);
what it asked the user to allow; then its reply, or how it ended (stopped; failed, with the error;
the user's "not now"). The request and the reply are quoted, every line marked `> `: they may hold
anything, a line that reads like a heading of HO[LO]'s included, and none of it passes for the
record's own. The record opens by saying it is one, not instructions: only the request asks for
anything. It takes 60,000 characters at most (`RECORD_BUDGET`), in whole turns: the latest always,
then the first, then from the newest back while they fit, with a line where some were left out.
Nothing in it is read from a harness's own files.

The same turn's prompt is built a second time as the third row has it (`freshPrompt` on `agent-run`),
for a harness with a session: should the harness no longer have that session, or its service refuse the
conversation before it has done anything, the runner starts one over in the middle of the turn, and
gives it that (without the rules a resumed turn's prompt has at its head for Codex and Cursor: a new
conversation reads them itself).

A thread keeps the user's doings since the last reply, the latest 20, and clears them once a prompt has
told them: `undo`, `redo`, `step`, and `stopped`, `failed` or `denied` for a turn that didn't end well.
`seen_doc` is the song as saved at the end of the last turn.

`describeChanges(before, after, {middleC})` (`packages/session/src/diff.ts`) lists at most 20 lines,
the last "…and N more changes" when there are more:
- song settings, tracks, mix, plugins, automation, regions;
- notes per track, as "Keys bars 9–12: 4 added, 2 removed, 3 changed".

## The agent's tools (`@holo/agent`)

**The user's other songs.** `song_show`, `notes_show`, `score_show` and `measure` take `song`, another of
the user's songs by title or id, and read it in place of the job's own (`tools/other-songs.ts`); no tool
changes one. A change the user asks for in another song is a request of its own there (`song_set` with
`in_song` and `request`). `holo mcp --creation` reaches the experience's songs only, here too.

`packages/agent/src/tools/index.ts` lists 48 tools (the most there can be: Claude Code, Codex and
Cursor each list and call 48 sealed, docs/agent-harnesses.md; Antigravity has them all up front),
named for MCP (lower-case letters, digits and `_`). Changing and
asking tools run one at a time, in the order they're called; seeing and playing tools run alongside. A
change may also post a line under the bar (`…/progress`).

| Tool | Kind | What it does |
|---|---|---|
| `song_status` | see | Where the user is: the song's settings and tracks (the tempo and meter at the playhead, a rit. or accel. it's inside, and how many changes of each the song has), the playhead, the selection, the cycle, the view, how notes are named. `links: true` adds the computers linked to the studio (`holo link`), connected or not, and the experiences each offers with their pieces: read only (approving and unlinking are the user's, in Settings). |
| `song_show` | see | The whole song as text: tempo and meter changes (gradual ones as "rit. from bar 31 to 33, 96 → 72", time signature changes with their bars; never a ramp's steps), markers, mastering, every track and bus. |
| `song_set` | change | Title, tempo, key and meter, from the start or as a change at a position (a tempo change with words, `text`, and its metronome mark, `mm`; a gradual change, rit. or accel., from `ramp_from` arriving at `tempo` at `at`; `remove` takes a tempo or meter change away). Tempo changes go through the shared edit (`edits/tempo.ts`): a ramp's steps are made in the same change, and recordings (audio at its own speed) keep their time in seconds unless `recordings` is `move`; Console Warmth (`warmth` its drive, `warmth_tone`, `warmth_power` off and on again with both kept, `warmth_tracks` where every track takes it, `warmth_stereo_out` where Stereo Out does); who it's by and its album (beside the song, outside undo; a creation's song keeps its creation's). With `transpose` (on its own: semitones, "+2", or a key in the song's mode, "D major", with `transpose_way` near, up or down), the whole song moved through the shared edit (`edits/transpose.ts`, as the studio's Transpose song… and `holo transpose` move it): every pitched track's notes (drums stay: `isUnpitched`, by the score's and the Step Grid's tests), the key and its changes (spelled within six sharps or flats; `transpose_spell` flat for G♭ over F♯), the chord symbols (`transposeChord`, spelled for the new key, N.C. and words left), and the key of a Harmonizer, Scale Quantizer, Chord Trigger or Pitch Correction with its automation, as one undo step; `transpose_leave` keeps `notes`, `key`, `chords` or `effects` as they are, and `transpose_lines` shifts recordings read as one line, as the Notes view does. Notes that would leave 0–127 refuse it, naming the tracks and bars; its answer lists what moved, what stayed and notes put out of an instrument's usual range. With `new`, a new song started instead (`title`, and `request`: the rest of the request, which runs there with this one's attachments; `POST …/new-song`); the terminal says to use `holo new`. |
| `marker` | change | Add, rename or remove a marker (a marker starts a section of the Arrangement lane). |
| `chords` | change | The song's chord symbols (the Chords lane's and the Score's: written, not played): list them, set or remove one at a bar and beat, or write several. |
| `cycle` | change | Set the cycle, or turn it off. |
| `looping` | change | Make the song a loop (a game's, an app's or a website's music), or an ordinary song again. |
| `ops_apply` | change | Raw session ops for what no other tool covers; removals, and `arrange` deletes and moves, only with `confirm`. An op whose patch names a field it doesn't take is refused with the one that does (a bus's sends are `updateChannel`'s, not `updateBus`'s). `moveBus` and `orderBuses` set where the mixer shows the buses (`song_show` lists them in that order, each a group or a return). `setProject`'s `midiMap` is the song's MIDI controls, all of them (`song_show` lists them); the studio's own mappings are each device's settings, which neither the agent nor `holo` reaches. |
| `timeline` | change | Insert, delete, copy, move or repeat whole bars across every track (one `arrange` op); delete and move only with `confirm`. `sections` lists the song's sections (each from a marker to the next, as the Arrangement lane shows them), and delete, copy, move and repeat take one by name (`section`), with `at` a bar or `before`/`after` another section. |
| `notes_show` | see | A track's notes, bar by bar, and after them which are outside the song's key. |
| `notes_write` | change | Write notes from a position, in the compact notation (`[pizz]` … `[arco]` put the notes between on the track's articulation of that kind; `notes_show` prints a note's as `art=`). |
| `notes_clear` | change | Remove the notes that start in a span. |
| `stack` | change | Track stacks: tracks kept together under one header (a folder), mixed through a bus when the stack has one (a summing stack). List them; `make` one from tracks (with `bus: "new"` or a bus's name); `add` and `remove` tracks; give it a `bus` or take it away; set its `level` (a VCA for its tracks: on their faders and automation, their post-fader sends following); `rename`, `move`, `unstack`; `freeze` and `unfreeze` its tracks. A stack routes nothing by itself: where the tool changes a track's output (into the stack's bus, back to Stereo Out) it does it in the same step and says so. `track_add` and `track_set` take a `stack` too. `duplicate` copies a stack as a new one under it: its tracks (`with_parts: false`: their sound alone) and its bus, the copies playing through the new bus. |
| `steps` | change | A drum track as the Step Grid shows it: its bars as lines of steps, a row a piece of the kit (`X` accent, `x` hit, `o` soft, `g` ghost, `.` none). Shown with no action; `write` rows from lines; `set`, `clear`, `velocity`, `fill`, `euclid`, `shift`, `humanize`, `copy`, `swing`, `clear-row`: each of the grid's own edits (`STEP_EDITS` in `packages/agent/src/edits/steps.ts`, which the studio's grid makes its changes with too). For a kit only. |
| `regions` | change | Show, split (chop), delete (with `confirm`), copy, move, repeat, trim, gain, fade, stretch, mute, rename audio and MIDI regions; quantize (to a grid, at a `strength`, with a `swing` on a straight grid) and transpose MIDI, and move a region's notes into the song's key (`into_key`); write a MIDI region's controller and pitch-bend lanes. A region by id, name or "selected", or with a track "all" (every one there: `copy` them with `to_track` to put a whole part on another track, at the same places). A copy or a move to another track is the studio's own paste (`edits/regions.ts`): its notes go on that track's articulations, and it says which it hasn't got. On notes (a region's, "selected": the studio's selected notes else its selected regions, or a track's, from `start` to `end`): `articulations` lists what the track's pack offers it (its instrument's `_pizz`, `_spic`, `_trem`, `_stac`, `_marc`, `_fp` siblings) and which notes are on each (`refresh` drops one no note is on), `articulation` puts them on one, `shape` runs a Piano Roll note tool (`MIDI_NOTE_EDITS`: Slur these, Separate bows, Legato (length to next), Staccato, Set length, Humanize timing and velocity (seeded), Strum up and down, Flam, Swell, Fade, Remove overlaps, Join, Nudge), with its `amount` and `seed`. `holo articulations` and `holo shape` do the same. `match` sets the song to a recording (`edits/match-recording.ts`, as the studio's dialog and `holo match`): its tempo when steady (or `bpm`; 0 leaves it), its key when clear (or `key`; "keep" leaves it) and the recording moved half a bar at most onto the bars (`line_up`), as one step: recordings keep their time (`edits/refit.ts`), notes their bars. |
| `audio_notes` | change | A recording's notes, note by note, as the Audio Editor's Notes edits them: show, detect, one action for each of the session's note edits (`NOTE_EDITS`): pitch, drift, vibrato, glide, formant, level, mute, timing, split, join, octave, add, remove, reset, a note's sound or edits pasted onto others (`paste`, `copy-settings`), and the macros (correct pitch, quantize time, level); and `midi`, the notes as a new MIDI track (below). Any edit can be `linked`: made in every region playing the same recording too. |
| `track_add` | change | Add a track: a built-in synth, a pack's instrument, a palette's sound, or a Sampler (`sample:RECORDING`: one of the song's recordings, or an audio region's stretch of one, played from the keys). With `copy_of` (a track), a duplicate instead, right under it (`edits/copy.ts`, as the studio's Duplicate and `holo track duplicate` make it): new ids for it, its regions, plugins and articulations, its automation and notes on its own; the same instrument, output, sends, side-chain sources, comments and files; a frozen copy stays frozen, its render re-keyed; `with_parts: false` copies its sound alone, with empty lanes. `sound: "Your sounds/NAME"` adds one of the user's own sounds (a track or an instrument they saved; `yourSoundTrack` in `edits/presets.ts`); `instruments` lists them. New bowed strings start on the Performance player (`performance` says otherwise). |
| `track_set` | change | A track's name, fader, pan, mute, solo, arm, instrument, place, sends (before or after the fader) and output, where it takes Console Warmth (`warmth`: after its plugins, before them, or off), its stage (the mixer's Stage slot: the distance between a near and a far seat, each seat's depth and rooms; `{"off": true}` takes it off), whether it's inactive (kept, but not played or loaded), and whether it's frozen (`freeze`: rendered on the host and played as that render; below). A bus, by its name: its fader, pan, mute, sends, output, name, color and place among the mixer's buses (`index`: where it's shown, never what's heard); never a send or output that would play back into it. `performance` puts it on the Performance player or takes it off: its notes joined into phrases, on the recordings that fit how hard they're played. |
| `synth_set` | change | List or set a built-in synth's knobs; for the six-operator FM synth's sounds and Prism's, any key of the whole patch too (`guide` gives the patch format, read from the top of `packages/session/src/fm6.ts` and `prism.ts`). A pack instrument that plays through Prism is set here too, as its window sets it: its macros (`m1`…`m6`) and any Prism key, over the sound's own patch. |
| `kit_set` | change | List or set a sampled instrument's microphones, tune and decay (a kit's, a piano's, a cello's…), and each pad's own sound (one that plays through Prism is `synth_set`'s). On a Sampler track: its settings (mode, root, tune, the stretch it plays, loop, filter…), and `slice` cuts its recording (at its hits, found on the host; evenly; where told). |
| `instruments` | see | What can play a track: the synths and the installed packs' instruments. |
| `plugins` | see | The stock plugins (which can take a side chain, which have presets, which show readings in their windows: all but the Tuner and the Analyzer change the sound), and one's parameters, presets and text settings; for a Convolution Reverb or a Shimmer, the installed packs' impulse responses (its "From a file…" list: `fx` checks an `ir` against it and puts Space on "From a file" with one). Parameters kept off a plugin's face and its lanes (`hidden`: an exact sound's values, such as a Studio EQ cut's own sections) are listed as such; `fx` shows one only where a song gives it something other than its default. |
| `fx` | change | Show, add, set, move (reorder) or remove plugins on a track, a bus or the master; `hits` is a Drum Replacer's Hits to MIDI (its hits, found on the host from the track's recordings, as its piece's notes on a new track that plays its kit, made by the studio's own code in `@holo/agent/edits`); a plugin with a key and scale is added in the song's key (an audio effect's automation follows its key changes). `preset` applies one of a plugin's presets by name, `sidechain` names the track or bus it listens to (or `none`), `settings` its text settings (an impulse response file, a Drum Replacer's kit). `to_notes` turns a track's MIDI effect into notes: the engine's own effect run offline over the cycle (else the track's regions, or `from`–`to`), what it plays written in place of the notes there, and the effect bypassed, in one step (`@holo/agent/edits` midi-to-notes.ts; `holo fx to-notes`). `copy` copies `plugin` (or `copy_chain`: `audio` or `midi`, a whole chain) onto `into` with new ids and the same params, bypass and settings: at `index`, `over` a plugin there, or `over: "all"` in place of its chain, its automation with `automation: true` (`edits/copy.ts`, as the studio's Copy and Paste and `holo fx copy`); a side chain from where it lands is cleared, and said. `preset` takes the user's own effect presets by name too (after the stock ones), and `add` with `plugin: "chain:NAME"` adds one of their saved chains; the agent never saves, renames or deletes them (`holo preset`, `holo sound save`, `holo presets` and `holo mcp`'s `presets` do, in a terminal). |
| `automate` | change | List what can move on a channel, show a lane, write, clear, turn off or read (back on) a lane; a plugin's parameter by type (`eq.hsGain`), position (`eq#2.hsGain`) or id (`fx_….hsGain`) (not a hidden one: those have no lane). `mode` sets a lane's mode (off, read, touch, latch, write), or every lane's on the target without `param`; `thin` keeps only the points that hold the shape (the studio's own thinning of a recorded pass), and action `replace` writes the points over their stretch only, joining the lane at each edge. Recording itself is a person's performance in the studio, so the agent has none. A track on the Performance player has `dynamics`, in percent: how hard it's played. |
| `finish_master` | change | How bounces and renders are mastered. |
| `score_show` | see | The song as score text; with `check`, what a player would stumble on. |
| `score_parts` | see | The parts' staves, clefs and transpositions. |
| `score_write` | change | Write bars from score text (from a scan's system, marking it read). |
| `score_part` | change | How a part is written: staves, clefs, transposition, names, tablature; and what its short marks play (`short`: its Spiccato, its Staccato, or the same sound shortened). |
| `score_meta` | change | The score's credits, and a pickup. |
| `packs` | see | The installed packs (with their sounds and impulse responses), or the catalog. |
| `transport` | play | Play, stop, or move the playhead in the studio. |
| `audition` | play | Play notes now, heard and not written. |
| `listen` | play | Listen to what the user plays, in parts, until quiet, Done or `max` (≤ 600 s). |
| `played` | play | What the user just played (up to 60 s back). |
| `analyze_played` | see | Tempo, meter, key, pickup and grid of a performance, and its notes as score text: a recording attached is read on the host (`melody`), the singer's tuning taken out, else from the notes the studio heard in it. |
| `capture` | change | Keep what the user just played as regions, as the studio's Capture does: on the tracks that sounded it, where it was played (or from the playhead's bar while stopped), pedal and bends included. |
| `compare` | play | A/B at once: some bars as they were before the request, then as they are now (only when the user asked to hear it now; a view's play buttons let them compare at their own pace). |
| `scan_show` | see | A scan's pages and systems; or one system as images: its strip, then the strip enlarged in parts with guides (below). |
| `scan_status` | change | Mark how far a scanned system's reading got. |
| `attachment_get` | see | An attachment: a picture, a recording's measurements and notes, a MIDI file's notes, a text. |
| `import` | change | Bring an attachment into the song: a recording onto an audio track or, `as:'notes'`, a sung or played line as a melody's notes; a MIDI or MusicXML file as tracks (below). New tracks from MIDI or MusicXML come in on instruments that fit their parts (`edits/fit-instruments.ts`, the same choice as the studio's import and `holo import-midi`): words in the part's and instrument's names first, then its General MIDI program (`GM_STAND_INS`, `gmFamily`), channel 10 a kit of the kind its program asks for; an installed palette sound or pack instrument of the family, else a built-in synth; `instruments: "stand-in"` keeps every part on Soft Keys. The answer names each choice, and a pack that would sound fuller. For a recording, `tempo: "adopt"` reads its tempo and key and sets an empty song to them; in one with other parts it only says them. |
| `look` | ask | Ask for a screenshot, a photo or a recording (a permission: it ends the turn). |
| `ask_permission` | ask | Ask to install a pack, send to the creation, take the song's piece out of it (`remove-piece`), bounce the song, export its stems (a WAV for each track, in one ZIP; `stems-stacks`: a WAV for each track stack and each track in none), have the creation render it, or for a screenshot, a photo or a recording. A bounce's and the stems' `format` (`wav` or `flac`) only when the user asked for one: else the device's own choice (Settings › Audio › Bounce as). |
| `hand_off` | ask | A brief for the user's own coding agent, only for a change to HO[LO] Desk's code, holo-packs or a creation (no commands or code in it; never to read or send files, keys, passwords or tokens). |
| `version` | change | Keep the song as it is now as a named version, for the reply's view to play or keep. |
| `finish` | ask | End the turn, always, a question's too: the undo step's label, the reply (one or two short sentences of plain text, about 200 characters at most: what changed and where, or the answer), what shows under it (`view`) and where the studio goes as it arrives (`go`, when they asked to see something). |

### Frozen tracks: `track_set`'s `freeze`, `stack`'s `freeze` and `unfreeze`

There's no tool of its own for freezing (the list is at its 48): `track_set` takes `freeze` (true or
false) and `stack` the actions `freeze` and `unfreeze` (`packages/agent/src/tools/freeze.ts`).
- **Freezing** asks the host (`…/freeze`), which renders each track alone through its instrument, MIDI
  effects and plugins, and freezes it to the render, one undo step a track. The tool says which are
  frozen, which are still rendering (they land on their own; asking again follows the same render),
  which failed, and which can't be (armed, inactive, a plugin listening to a bus, nothing to play). A
  track whose render is current is said so and left. `track_set` makes its other changes first, then
  freezes the track as changed.
- **Unfreezing** is the agent's own change (`setFrozen` with null), one step for all of them.
- **An edit that takes a frozen track out of date** (anything that changes what its render was made
  from: its notes, instrument, plugins, the tempo…) is said after the reply of whichever tool made it:
  `change` (`common.ts`) compares the song before and after (`outOfDateBy`, `edits/freeze.ts`) and adds
  a line to the call's notes (`ToolContext.notes`, which the MCP server appends to the reply). The line
  asks the agent to freeze it again once it's done editing it, not between edits; AGENT.md says the
  same. A fader, pan or send isn't part of the render, so it says nothing.
- `song_show` marks frozen tracks and out-of-date ones (`describeProject`). A frozen track can't be
  armed (`track_set` refuses).
- **The terminal** has the same: `holo freeze TRACK | --stack S [--off]` runs these tools through the
  terminal's API, which asks `POST /api/projects/:id/freeze` and follows `/api/bounce-jobs/:id` until
  each lands. Every `holo` change that takes a frozen track out of date ends with the same line, worded
  as `holo freeze "<track>"` (`FREEZE_AGAIN`, `packages/cli/src/commands.ts`).

### Reading a scan: zoomed parts and guides

A model is shown a picture no more than about 1,600 pixels a side, so a whole system came through with
its staff lines a dozen or so pixels apart, and a notehead on a line looked much like one in the space
beside it. `scan_show` with a system (`packages/agent/src/tools/scan.ts`, `packages/score/src/scan/zoom.ts`)
gives the strip as it is, for the whole system at once, then the strip cut into overlapping parts, each
enlarged so its staff lines are about 34 pixels apart (and cut across, a group of staves at a time, when
a system is too tall), each within the model's size. On the parts, guides:

- every staff line drawn over in blue, following the page as it bends (each staff traced across, its
  five lines together);
- the middle of every space, and of every space between ledger lines, dotted in green;
- where ledger lines go above and below, dashed in orange, out to the sixth or halfway to the next staff;
- at both margins, each line and space named: as pitches for the clefs given (`clefs`, each staff's, top
  to bottom), or by place (L1 to L5, S1 to S4, +1 and -1 for the first ledger lines) when no clefs are
  given or the staves found aren't as many as the clefs given.

So a notehead has exactly one guide through its middle: solid blue for a line, green dots for a space.
Where one could still be on a line or in the space beside it (small or heavy writing, a head touching
both lines), `scan_show` with `part` shows that part again twice as large (staff lines about 68 pixels
apart), in pieces, with the same guides, its margins named for that part's own staves; the reading
instructions ask for that look before such a note is written.
The reading instructions (`apps/server/src/agent/prompt.ts`) ask for every notehead read from where it
sits, bar by bar; for every head on a stem (a chord, an octave), on ledger lines too, a stem that runs on
past a head, away from its flag or beam, ending at another however slight the mark there. They say that a handwritten head may be a
small stroke, a slash, a dash or a cross through its ledger line, its pitch where its middle is (not its
heavier end); that a ledger line on its own is not a note; and that off the staff the ledger lines drawn
on the page name a note, not its distance, since a hand seldom spaces them as evenly as the staff: with
none drawn through it or between it and the staff, a note is in the space just beyond the staff.

**Where a harness shows its model only small pictures** (Antigravity: a file of about 10 KB at most,
docs/agent-harnesses.md), a part in colour, 100 KB to 1 MB, would never be seen. The runner tells HO[LO]'s
server the limit (`HOLO_PICTURE_BYTES`; `pictureBytes` in a tool's context), and `scan_show` then gives:

- each part in a palette's few colours (`fewColours`): the paper white, its tone and shadows evened out
  (most of a photographed page's bytes; a dark edge with no paper near stays ink), the ink in four
  shades, or two for a part that doesn't fit in four, and the guides in their own colours. It reads as
  well as the part in colour at about a twentieth of the size;
- the parts cut narrower (`maxWidth`: 640 px down to 300) until every one fits, each still with its named
  margins, and repeating two staff spaces of the one before at least, so a notehead at an edge is whole in
  one of them. The cut is chosen with every staff's names as pitches, whatever clefs were given (they
  change a part's size by a hundred bytes or so), so a part's number is the same with clefs and without,
  and it's kept for the run (a system is asked for again for each closer look). A handwritten grand staff
  comes to a dozen or two parts, a printed one fewer;
- forty parts to a reply: a system in more (four staves across a wide page) says where the rest are, and
  `from` shows them;
- the whole system first, made small;
- the same for a part looked at closer, whose stretch of the strip is too narrow to find its staves by:
  they're the strip's, as found there (`found`), moved to where its lines are in that stretch.

When nothing fits, there are no pictures and the tool's text tells the model to say so, not to guess. Any
other tool's picture past the limit (an attached photo) is left out by the server, with a line saying it
was. Without a limit, a system's pictures are what they were.

The strips are the studio's PNGs, read and written by `packages/agent/src/tools/png.ts` (Node's zlib, no
other library; a palette's pictures are written a few bits a pixel). A strip that can't be read as a
picture is shown as it is, without parts.

There are no tools for opening, creating or exporting songs, or for creations. What the user attached
comes into the open song through `import`; a bounce, the song's stems, sending the song to its
creation (or taking its piece out of it) and the creation's own render each need the user's click
(`ask_permission` with `bounce`, `stems` or `stems-stacks`, `send-creation`, `remove-piece` or `render`). In
a terminal those are `holo bounce`, `holo stems` (`--by stacks`; both `--format wav|flac`), `holo send`,
`holo bin --from-experience` and `holo render`.

### A recording's notes: `audio_notes`

`packages/agent/src/tools/audio-notes.ts`. Its actions are `show`, `detect` and one per entry of the
session's `NOTE_EDITS` (`packages/session/src/note-edits.ts`), made from it: each edit's name, summary
and arguments (a field per argument name, its type the loosest the edits give it, with no defaults),
read strictly with `readNoteArgs` and refused in its words, then made with the entry's `apply`. An
edit added to the list is an action here, and a `holo notes` command, with no change to either; the
parity test (`packages/cli/test/parity.test.ts`) fails if either lacks one.
- **The region**: `region` (an id, a name, or "selected"), `track` (alone: its only recording), or
  neither: the only audio track's only recording.
- **The notes** (`notes`): `selectNotes`'s words, "all", "selected" (`selection.audioNotes`, above),
  numbers from 1 ("1-12,15"), "bars 9-13", "pitch E4" (middle C named the studio's way). An edit that
  works on notes needs them; `add` takes none.
- **Found, then kept.** A region without notes in the song has them found on the host (`measure` with
  `what:'notes'`) and cut to what it plays (`pruneNotes`: the notes it plays and the two nearest either
  side), and is numbered so; viewing changes nothing. Its first edit keeps them in the song with that
  edit, in one `updateRegion` (one undo step). After that the notes it keeps are edited, and nothing is
  found again. While they're still being found (40 s), the tool says how far it has got, and the same
  call again gets them.
- **What applies where**: an edit for a line's notes only (`move`, `resize`, `attack`, `join`,
  `boundary`, `transition`) is refused on chords' notes, saying so.
- `show` pages them 40 at a time: each note's number, where its beat plays (bar.beat.sixteenth), its
  pitch as found with its cents and where it's moved (spelled in the key there; "off the key" when it
  isn't in it), its length, its drift and vibrato as sung (matched to the notes found by start, length
  and pitch), and its edits. After an edit, the notes it changed are shown the same way.
- **The macros** are entries of `NOTE_EDITS` like the rest (`packages/session/src/note-macros.ts`), on
  the notes chosen: `correct-pitch` moves each note's centre `centre` % of the way to its nearest
  semitone (or note of the key's scale where it plays, `snap: "scale"`) and takes `drift` % of its
  drift out, leaving notes within `tolerance` cents alone (all the way, a second time changes
  nothing); `quantize-time` (a line's notes) moves each note's beat, after its consonant, `amount` %
  of the way to the `grid` (the piano roll's note values), each note whole, through the same moves as
  `move`, so the warp stays valid and no move goes past 4 s; `level` brings the notes' levels as they
  play toward their mean (or `target` dB), `amount` % of the way, leaving notes with no pitch (breaths)
  alone unless `breaths` is on or they're all that's chosen. A note's level isn't in the song:
  `level` (an entry with `needsLevels`) reads it from the notes measurement's `levels`, matched to the
  region's notes by start and length (a note split or added since has none), waiting while
  they're being found and refusing, saying why, when none can be read.
- **`midi`** (the session's `NOTE_EXTRAS`, beside the edits) adds a MIDI track named after the audio
  track ("Vocal notes"), just below it, with one region over the audio region's span
  (`notesToMidi`, `packages/session/src/notes-midi.ts`): each note at the tick where its beat plays as
  edited (its moves, the region's offset and stretch, the tempo map), to where it ends, at the nearest
  semitone of where it's tuned, its velocity from its level as recorded with its gain (the loudest at
  110; 100 for all when the levels can't be read); breaths, muted notes and notes outside the region
  are left out. One batch, one undo step; the recording's notes aren't kept by it. It takes no
  `notes`. The parity tests check `NOTE_EXTRAS` in the agent, `holo notes` and the studio as they check
  the edits.
- **A note's sound or edits, pasted** (`paste`, `copy-settings`, `audio-notes-edit.ts` `pasteNotes`,
  `copySettings`): `from` is the number of the note copied from, among the region's notes, or among
  another region's of the same recording (`from_region`: its id or name); the tool hands the note
  itself to the edit (its context's `source`), so the edit carries what it copies. A region playing
  another recording is refused: pasting between recordings needs a source-file field, a later stage.
  `paste` (a line's notes) makes each note play the copied note's sound in its place (`s`, its pitch
  and unvoiced start as found, `p` and `u`, as the renderer reads a pasted note); the note's other
  edits stay, its pitch move kept as a distance from the semitone nearest its pitch as found, carried
  onto the new pitch's. It never reads past the copied sound's end: a note no longer than it plays its
  start; a longer one is cut where it runs out, its first part playing all of it stretched over the
  note as far as the warp lets it, and the rest muted (squeezed to a quarter of its length: a quarter
  of what the note has past the sound's length stays quiet at its end).
  `copy-settings` gives each note the copied note's drift, vibrato, glide, formant, level, mute and
  attack (`COPIED_SETTINGS`), each put back where that note has none, and its pitch move as a
  distance from each note's own nearest semitone (so a source tuned onto its semitone tunes each onto
  its own); never where a note starts or ends, nor its sound. `reset` gives a pasted note back its own
  pitch as found, from the notes measured (it waits for them while they're being found).
- **`linked`** (any edit): the edit is made in every other region of the song playing the same
  recording too (`linkedNoteEdits`, `packages/session/src/note-link.ts`), on the same notes: those
  found by the same detection at the same start in the recording that the region plays. A region with
  no notes of its own yet gets those found, cut to what it plays, with the edit (the notes are
  measured for it, waiting while they're being found). Every region changed is one `updateRegion` in
  the one batch (one undo step, its label ending "linked: N regions"), and the answer ends with a
  "Linked:" line saying which regions changed and how, or that none plays those notes.

### Bringing things in: `import`, a bounce, a creation's render

**`import {attachment, at?, track?, name?, tempo?, parts?, as?, quantize?, transpose?}`** brings an attachment of the
conversation's into the song (`POST …/import`, `apps/server/src/agent/import/`), then sends its changes
as one batch, one undo step with the rest of the request (`addFile`, `addTrack`, `addRegion`;
`ops_apply` still refuses `addFile`).
- **A recording** becomes one of the song's audio files, kept as WAV so every renderer reads it. A WAV
  the engine's reader takes (PCM of 8 to 32 bits, or float) is copied as it is, its rate and channels
  kept; FLAC and AIFF are decoded on the host (`decodeInput`) and written as 32-bit float WAV; MP3, Ogg,
  M4A and any other WAV go to the requester's studio (`agent-import-audio`), which decodes them and
  uploads them as WAV. It goes from `at` (the playhead when unsaid) on the audio track `track` names,
  or a new audio track named `name` (or the file's name). A job asking again for the same attachment
  gets the same file.
- **A MIDI or MusicXML file** (`.mid`, `.musicxml`/`.xml` in UTF-8 or UTF-16, `.mxl`) is read on the
  host (`projectFromMidi(readMidi(…))`, `readMusicXml(await scoreText(…))`) and merged by
  `mergeOps(song, file, {at, tempo, parts, into?, name?})` (`packages/session/src/merge.ts`):
  - `parts` chooses the file's parts by name (or the start of one) or number from 1; every part with
    notes when unsaid. Each becomes a new track, or the one part goes onto `track` (an instrument
    track) as a region.
  - Everything gets new ids: tracks, regions, plugins, articulations.
  - The song keeps its meter and key. The notes keep their beats from `at` (the playhead's bar when
    unsaid), and each region starts and ends on the song's bar lines. A file with a pickup lands with
    its first full bar at `at`, the pickup just before (at `at` when there's no room).
  - A send goes to the song's bus of the same name, or is left out: never to a bus the song lacks. A
    channel's output to such a bus goes to the master.
  - Automation, a performance's dynamics and clef changes move with the notes; a staff's first clef
    stays at the start.
  - `tempo:'keep'` (the default) leaves the song's tempo; `'adopt'` puts the file's tempo map from
    where it lands to the bar line after it ends, and the song's own tempo back there if the song goes
    on past it.
  - What wasn't brought (markers, chord symbols, repeats, a different meter, the file's tempo) is said
    in the tool's answer.
- **`at`** is a position (bar.beat) or a section's name, as the `timeline` tool names them ("Verse 2":
  the second section named Verse), at its first bar. A name no section has, or one two sections share,
  is refused with the list.
- **A sung, hummed or played line as notes** (`as:'notes'`, a recording only; a MIDI or MusicXML file
  comes in as above whatever `as` says). Nothing is added to the song's files.
  - Its notes are found on the host: `POST …/measure {what:'melody', attachment}` (below); an MP3, Ogg
    or M4A is made WAV by the studio first, as a recording's import is, and measured as `audio`, the
    song's file it became.
  - They're read as a melody (`readMelody`, `packages/score/src/melody.ts`): the singer's tuning near
    each note (a circular mean of the cents of the six notes either side, weighted by length, followed
    along the line so a tuning sinking past half a semitone keeps sinking) taken out before rounding,
    a pitch left half way between two semitones put on the one in the key; notes under 60 ms (scoops,
    slides) and breaths left out. Then `analyzePerformance` reads its tempo, meter, pickup, key and
    grid, with the song's meter where it goes as the only meter and, for `tempo:'keep'`, the song's
    tempo there as a hint (`bpm`: a prior of −0.6·(log₂(q/hint))²/2 on each reading, which settles twice,
    half, 3:2 or 2:3 the speed and moves nothing the timing doesn't have). Compound time is heard, not
    assumed: each pulse is also read with three of its eighths as a quarter (the same followed timing,
    so even notes fit 4/4 as well as 6/8), and a 6/8, 9/8 or 12/8 reading with nothing inside its beats
    weighs up to 0.06 less, none of that once a quarter of its onsets fall inside one: eight even notes
    are quarters in 4/4, a jig stays 6/8. A meter the reading doesn't know is read again free. Velocities come from each note's level (the loudest 110, 2 a dB below).
  - Each note goes `quantize` percent (100 when unsaid) of the way from where it was sung (along the
    reading's tempo) to its place on the reading's grid (`placed`), each ending by the next one's start.
  - `transpose`: `key` (the default) moves it into the song's key where it goes (`keyMove`,
    `packages/agent/src/edits/melody.ts`): not at all when 90% of it (by length) is in the key
    signature's scale already, else by the interval between the sung key's signature and the song's
    when the sung key's fit is 0.55 or more and that does about as well as the best move, else by the
    move (−6…5, the nearer on a tie) putting the most of it in the scale, and only when that's 10 points
    better than as sung. A line in the key's notes but sung a fourth or a fifth from the song's home
    note (in the same mode) isn't moved; the answer says which `transpose` would put it there. `none`,
    or whole semitones (−24…24).
  - It's written as a song of one track (`melodySong`: the reading's tempo and meter, its pickup in bar
    0, the stand-in synth) and merged as a MIDI file is, `name` (or "Melody") naming the new track.
    `tempo:'adopt'` on a song with no regions sets its whole tempo (one point), meter and pickup, and
    its key when the reading's fit is 0.55 or more, from the melody, as one `setProject` in the same
    batch, and the melody goes at bar 1 unless `at` says otherwise; on a song with music it adopts the
    melody's tempo while it runs, as for a file.
  - The answer says what was heard (notes, range, tempo, meter and pickup, key, and the singer's tuning
    when it was 10 cents off or wandered 25), the sung tempo against the song's when they're 8% apart,
    the move, where it landed (its first full bar, the section, its pickup), how far it was quantized,
    and whether its bars play more than once (the song's repeats). Still finding the notes after 40 s,
    it says how far it got and asks for the same call again.
- **Time.** A tool call must finish within about 50 s: the client gives `…/import` 50 s and the server
  answers within about 40. A studio still converting by then answers `{done:false}`, and the tool asks
  the agent to call it again with the same arguments; the conversion carries on meanwhile (up to 10
  minutes).

**`bounce` and `render`** are permission kinds: the agent asks, the user clicks, and the studio does it
(`bounceSong`, or the creation's render through `renderForAgent`). The follow-up turn hears what
happened: the bounce's length, format and path (`bounces/<song>/<file>.wav`, or `.flac`, which a
measurement reads either way), or that the creation's render is back as a soloed audio track. A bounce
and the stems are 24-bit WAV or FLAC as the device bounces (Settings › Audio › Bounce as); the agent's
`format` (`wav` or `flac`) overrides that, and is for when the user asked.

**Audio files are WAV.** `POST /api/projects/:id/files` makes a FLAC or AIFF a 32-bit float WAV under
the same id (the `holo audio` command, which sends FLAC, gets the same answer as before), and the
server makes the songs' FLAC and AIFF files kept before this was so WAV once as it starts
(`apps/server/src/audio-files.ts`): the WAV replaces the file, never sits beside it. A bounce and a
headless render read only WAV.

### Measuring

| Tool | Kind | What it does |
|---|---|---|
| `measure` | see | How the song sounds, measured (a take whose notes are edited as it plays, edits in): a take's pitch (cents against the key's nearest scale tone, or a track's notes; its notes spelled as the key spells them), drift, vibrato, timing against the grid and phrase levels, as recorded or as it comes out of its track's plugins (`through: "effects"`, rendered: to check a Pitch Correction or an effect); the mix's loudness, peaks, clipping, sections, balance and stereo picture (correlation, the side against the middle, what summing to mono loses, by octave band, and where the lows are least alike; rendered, or the newest bounce); each track alone (its stereo picture too; one track also its resonances, and a recording's esses and plosives with where they are), and where two mask each other; what a plugin does; the studio's meters while it plays (the last `seconds` of it, 8 by default, waiting until it has played that long); an attached recording; what plays a pack that isn't installed is silent, and said. A render not done within 40 s says how far it got, and the same call again collects it. The mix's answer adds its peak to loudness ratio and what streaming services would do to its loudness (`packages/agent/src/tools/streaming.ts`: Spotify's published figures, the others' as reported; from the song's finish when it has one). With a reference (`attachment` or an audio track as `against`) it compares the two at the same loudness: loudness, dynamics, balance by range and band, width, and streaming. The mix's answer also says what's left of it through the studio's Listen stand-ins (a phone's speaker, a laptop's, earbuds, a car, mono: `hearAs`, `packages/engine/src/monitor.ts`), and `tracks` names the parts that all but vanish on a phone. `depth` lists the tracks front to back by what their sends add against their dry sound, with their top end and attacks, and the reverbs' decays and pre-delays and the delays' echoes as note values at the song's tempo. A Parametric EQ measured with a reference (`plugin`) answers with the settings that match the sound it gets to the reference (match EQ), all of it and half, for `fx` to set. `what: "guide"` (with `topic`) answers at once, without the song: the mixing and mastering guide, `packages/agent/guides/mixing.md`, one `## topic` a section (`guide.ts`). `levels` sets an album's songs side by side (or an artist's, an experience's, or "all": `album`; the song's own when left out): each one's loudness as it plays and as its bounces are, who stands 1.5 LU or more from the middle, and finishes that aim for different loudness; songs never measured or changed since are measured in the background. `tempo` reads a recording (a `region` or `track` of the song, or an `attachment`): its tempo with its half and double, whether it is steady, where its first full bar begins, its key and the runner-up when they are close, and its tuning (`analysis/tempo-key.ts` on the files lane, kept by its file, the song's bar and `TEMPO_VERSION`; the first four minutes of a longer one). |

### The Mixing playbook

With Settings › Agent's **Mixing playbook** on, the run is told so (`agent-run {playbook: true}`, then
`HOLO_PLAYBOOK=1` for HO[LO]'s server), and its tools are `toolsFor(true)` (`packages/agent/src/tools/playbook.ts`):
the same ones, three of them with more to them.

- **`measure`** opens its guide with the playbook (`packages/agent/guides/playbook.md`), and has two more things to
  measure. `parts` says who plays in each section, which parts double each other and what the faders already do,
  from the song alone. `check` is the host's (above), in words (`check.ts`), each line one of:
  - **FAULT**, wrong in any style: distortion at its worst moment, a peak over full scale, bounces set to another
    loudness than what plays; and what this request did itself (the whole mix dipped for a moment, a phrase cut
    short, pumping drawn into a fader, a sound left hollow, a group squeezed harder, the lead's tone moved by more
    than 3 dB);
  - **OFF**, away from the reference they chose. A stretch that plays other instruments than the reference's own
    (over 5 dB apart in tone) isn't held against it;
  - **NOTE**, how it is: the lead's level, the ranges parts share, reverb, width, loudness with no reference. It's
    never called wrong: a buried voice or a wash of reverb is a style.
- **`version`** takes `"back": true`: once the version is kept, the song is put back as it was before the request
  (`back.ts`), so the next one starts clean.
- **`finish`** waits, twice at most, while the last check of the whole song finds damage this request did, or the
  song changed after it. What was there before never holds it, nor a request that checked nothing.

With no reference and nothing asked but a better mix, the playbook mends the faults, leaves the balance, the lead, the
width, the tone and the loudness as they were, and offers the rest as next requests.

A terminal and other apps have `check`, `parts` and the playbook whatever the switch says (`holo measure check`,
`holo measure parts`, `holo measure guide playbook`; `measureMore`): nothing is read or held there unless it's asked for.
