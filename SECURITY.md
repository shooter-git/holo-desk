# Security policy

Please report security problems privately using GitHub's
[private vulnerability reporting](https://github.com/shooter-git/holo-desk/security/advisories/new)
for this repository. Don't open a public issue.

Include what you found, how to reproduce it and what an attacker could do with it. We'll acknowledge
your report within a few days and keep you informed while we fix it, and we're happy to credit you.

## How HO[LO] is meant to run

HO[LO] Desk has **no accounts and no passwords**. Anyone who can reach its port can open, change and
delete songs, import sample packs and write sessions into the creations folder it was given. So:

- it listens on `127.0.0.1` only (the default, and what the Docker setup publishes);
- your other devices reach it through Tailscale Serve, which only devices on your own tailnet can use;
- don't publish its port on a network you don't trust, or put it on the internet, without an
  authenticating proxy in front of it (and add the proxy's name to `HOLO_ALLOWED_HOSTS`, below).

## The agent

The agent in the studio is off until it's turned on in Settings › Agent. On, it carries out requests
typed in the studio's bar with the user's own Claude Code, Codex, Grok Build (Cursor) or Antigravity, which the runner
(`pnpm runner`) starts on the host. Unlike the rest of HO[LO], it has a list of who may use it. What
keeps it to the open song:

- **Other sites.** The live channel (`/api/live`, and any WebSocket upgrade) and every route under
  `/api/agent` refuse a request from a page on another site (its `Origin`), and a request for a name
  that isn't HO[LO]'s (its `Host`), which stops DNS rebinding. HO[LO]'s names are this computer, the
  local network, a tailnet and those in `HOLO_ALLOWED_HOSTS`. A request with no `Origin` passes: it
  comes from a program on a computer that can reach HO[LO] (the `holo` command, the runner), not from a
  page in a browser. See `apps/server/src/guard.ts`.
- **The runner key.** The server makes `runner.key` in its data folder (32 random bytes, mode 0600) the
  first time it starts. The runner reads it there (or from `HOLO_RUNNER_KEY`) and says it when it
  connects; the server compares it in constant time. The agent's jobs, and the pairing code, go only to
  a runner that said it. `holo pair` reads it the same way and sends it (`X-Holo-Runner-Key`) to be
  given a code, and `holo host open` to be given a ticket; any other key is refused. Renders work with or
  without it.
- **Devices.** The first device pairs with a 6-digit code that only the host prints: `holo pair` run
  there, or a keyed runner. It works once, for 10 minutes and 5 tries, and 20 wrong codes in an hour
  lock pairing for an hour. `holo pair` also prints links that fill the code in, with the code in the
  URL's fragment, which no server sees; the studio removes it from the address as soon as it reads it,
  and pairing still takes a press of **Pair**. In an installed copy, the window `holo host open` opens on the
  host (HO[LO] Desk in the Start menu or the apps) is allowed with no code: its address carries a ticket in
  its fragment, asked for with the runner key, which works once and for 10 minutes. On Linux another user of
  the same computer can read a browser's command line as it starts; a ticket used twice removes the device
  it allowed. Being on the same machine never counts as proof: a tailnet's proxy reaches HO[LO] from this
  computer too. A device that has lost its way back in (its site data
  cleared, the only allowed device lost) can pair with a new code the same way, and the allowed devices see it in
  their list at once; since that way stays open, once a device is allowed 10 wrong codes in a day lock
  pairing for a day. A later device asks to join, and a device already allowed approves or denies it.
  Each device holds a token of 32 random bytes; the server keeps only its sha256, compared in constant
  time. Removing a device in Settings › Agent takes effect at once: its requests are refused, its
  running job stops and its studio loses the agent.
- **Jobs.** Each request is a job with a token of its own, which the agent's tools must show at
  `/api/agent/jobs/:job/*`. The token works only while that job runs and only for the job's song (another
  song's scan or attachment is refused), and it's revoked when the job ends. Before each job the
  server takes a restore point of the song. The job's changes go only to the studio that asked, as one
  undo step; while that studio is away (its page in the background or closed), they're saved on the
  server as revisions by "Agent", and only that device picks them up as that step when it's back.
- **What a reply shows.** The view under a reply is data in a closed format (docs/agent.md, "What a
  reply shows"): plain text and a fixed set of pieces, with no markup, links, pictures from outside the
  song, or script. Its controls can only do what the user could do with a click (play some bars, go
  somewhere in the studio, set a setting, keep a version, run one of the bar's own commands, send a
  request they can read), and nothing happens until they click. The tool, the server and the studio
  each check it; a button that changes the song says how in the studio's own words, a command button
  shows the command's own title, and a request button shows the request it sends.
- **The harness, sealed.** The runner starts the harness with HO[LO]'s MCP tools and nothing else: no
  shell, file or web tools, and none of the user's own MCP servers, skills, hooks or settings. Each
  conversation has its own workspace, `${XDG_CACHE_HOME:-~/.cache}/holo/agent/<thread>` (an installed copy's own
  `agent/<thread>`, so uninstalling it removes them) (mode 0700). The
  harness gets an allowlisted environment (what a program needs to start and reach the network, and its
  own sign-in variables; never a model provider's API key from the runner's own environment, which would
  bill the key instead of the plan, never the ssh agent's `SSH_AUTH_SOCK` or any `SSH_*`, and a `PATH` without
  `node_modules/.bin`), the request on stdin and never in its arguments, and the job's token in a file
  only its owner can read. Git, which Cursor uses to fetch its plugins, never runs ssh (ssh would read
  the real `~/.ssh` whatever `HOME` says) and never reads the user's git config or asks for a password:
  `GIT_SSH_COMMAND=false`, GitHub's ssh addresses rewritten to anonymous https, `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_TERMINAL_PROMPT=0`. Tripwires stop the run, its whole process
  group, at the first sign of a tool other than HO[LO]'s. Each harness's flags are in
  `packages/agent/src/harness/`, and what each still does on its own (Codex reads the user's global
  `AGENTS.md`; Cursor connects the account's plugins but refuses calls to them; Antigravity's sign-in is
  linked into its private home, unread by HO[LO], and its tools are limited by a custom agent that a probe
  checks per version) is in [docs/agent-harnesses.md](docs/agent-harnesses.md).
- **Antigravity and Google's terms.** Google's Antigravity terms (clause 6, and the FAQ) allow another
  app to run the unmodified `agy` in headless mode. They forbid using its credentials in other software,
  modifying it or using it as a raw model proxy, and sharing one person's plan among several people.
  HO[LO] runs the official program unmodified, never reads its sign-in, and on its plan uses the
  subscription sign-in only (no API key is passed); on a Gemini API key the user added (below), the key,
  with no sign-in in its home and no keyring reachable. Every device allowed to use a host's agent runs on
  that host's sign-in or key.
  The sign-in has the `cloud-platform` scope; on a host without a keyring it's a file in `~/.gemini`, as
  Antigravity keeps it in a terminal.
- **API keys.** A harness may run on a model provider's API key instead of its plan: Claude Code an
  Anthropic key, Codex an OpenAI key, Antigravity a Gemini key (Cursor takes none).
  - **Where it's kept.** Only on the runner's computer, in HO[LO]'s own folder (`agent-keys.json` under
    the installed copy's folder, else `~/.local/share/holo`, `~/Library/Application Support/HOLO` or
    `%LOCALAPPDATA%\HOLO`). The file is written whole and renamed into place, with only its user's
    rights (0600; on Windows the folder's, the user's own). It's never in the server's data folder, its
    database or their backups, a song file, the studio's storage, or a log. What leaves that computer
    about a key is its last four characters.
  - **How it gets there.** From Settings › Agent, an allowed device's page sends it once to the server,
    which hands it to the runner over its own connection (`agent-key`) and keeps nothing. The server
    takes it only from a page whose origin is https or the host itself (localhost: what the browser
    counts as a secure context), never plain http across a network, where it could be read on the way;
    that's as far as the browser's own connection goes, so a proxy that ends https on another computer
    should be one the host trusts. A runner takes keys only when its own way to the server is https or
    the same computer (`caps.keys`). `holo agent key set` writes the file directly on that computer,
    asked for at the terminal without echo (or piped in), never as an argument. Settings' field for it
    isn't a password field (it shows dots all the same), so the browser doesn't offer to save the key in
    its password manager, where it would be kept, and maybe synced to the browser's account, outside HO[LO].
  - **Where it goes.** Only into the environment of a run on that key, of that harness. A plan's run never
    gets one: provider keys and provider addresses set where the runner starts (a `.env`) aren't passed to
    any harness, and Claude Code's run is stopped if its init says it would bill a key on the plan, or not
    the key on a key. HO[LO]'s MCP server drops any provider key it's handed, and errors say anything
    shaped like a key as `…`. Only a key's shape is checked: HO[LO] calls no provider's service.
  - **What it costs.** HO[LO] sums what the requests on a key used through it this month, and has no cap:
    set a spending limit with the provider. What's chosen (Uses, or the song's own choice) is what runs:
    a plan whose sign-in lapsed is refused, never swapped for spending the key.
- **Scope.** The agent works on the open song only. It can't change HO[LO]'s code, holo-packs,
  `packs.lock.json`, a creation's code or engine, or any file; asked to, it writes a brief for the user
  to paste into their own coding agent in that repository. A brief is only for such a change: asked to
  have files, keys, passwords or tokens read or sent, the agent refuses, and the studio flags any line
  of a brief that mentions a secret, holds a link or runs a command. Screenshots, photos and
  recordings are sent only after the user's click, and pictures are redrawn in the browser first,
  without their location data. Attachments are kept on the host for 7 days. HO[LO] itself never reads
  or writes the user's harness configuration (`~/.claude`, `~/.codex`, `~/.cursor`, `~/.gemini`), and never signs a
  harness out or switches its account. Two things change a harness, each only when an allowed device's
  user clicks it and confirms: **Update**, which runs the harness's own updater (`claude update`,
  `codex update`, `cursor-agent update`, `agy update`), and **Install**, offered only for a harness the host doesn't
  have, which runs its vendor's official installer, a fixed command in the runner's code (Claude Code's
  `curl -fsSL https://claude.ai/install.sh | bash`, Codex's `curl -fsSL https://chatgpt.com/codex/install.sh | sh`,
  Cursor's `curl https://cursor.com/install -fsS | bash`, Antigravity's
  `curl -fsSL https://antigravity.google/cli/install.sh | bash`, by `bash -o pipefail -c`). Nothing from the
  studio, the server or a request reaches either command: the server only names the harness. Both run
  as the user, with the user's own home and the harness's allowlisted environment, never while that
  harness has a job, and the confirmation says on which computer and what runs.
- **Attachments and imports.** Only an allowed device can send a file, and its token is checked
  before a byte of the body is read. A recording may be up to 200 MB and anything else 25 MB (a text
  100 KB): the body goes straight to disk and is cut off, and removed, past its type's limit, and a
  file whose first bytes aren't its type is removed. A file's bytes are given back only to the device
  that sent it, or to the device whose running job may read it (`GET /api/agent/attachments/:id/data`);
  a job reads only its conversation's attachments for its own song. The agent's `import` copies or
  converts such an attachment into that song's own audio folder, or reads a MIDI or MusicXML file into
  notes: nothing else on disk is read or written, and a file the studio says it converted must be one of
  that song's.

## Notices outside HO[LO]

A device allowed to use the agent can turn on **Tell me outside HO[LO]** in Settings › Agent (Off by
default, per device). Then, when a request ends, or stops to ask for its OK, whichever allowed device
asked, while you're at none of your devices (no studio on an allowed device has HO[LO] in front and
used in the last two minutes), the host sends it a notice through its browser's push service (Web
Push). See `apps/server/src/agent/push.ts`. A bounce the host made for a device (Settings › Audio,
Bounce on), done or failed, is told to that device only, while HO[LO] isn't in front there and the
agent is on: to say whom to tell, the device sends its agent token with its request for the bounce, as
it does with every request to the agent.

- **What is sent.** About 200 bytes: "HO[LO] Desk", the song's name and what happened ("a reply is
  ready", "it needs your OK to go on", "the request stopped"; to a device other than the one that
  asked, a wait for an OK also names the device that asked, as you named it when you allowed it),
  the song's and the turn's ids, and how many replies are unseen. For a bounce: the name it was bounced under (the song's, cut to 60
  characters), "the bounce is ready" with its length or "the bounce failed", and the song's id.
  Never the request, the reply, why a bounce failed, or anything from the song. It's encrypted end
  to end for that device (RFC 8291, aes128gcm, a new key pair and salt each time): only the browser
  holding the subscription's private key and auth secret can read it.
- **What the push service sees.** The host's IP address, when each notice is sent and its size, which
  browser installation it's for (the subscription's endpoint), a topic header that's a hash of the
  song's id (another for its bounces), HO[LO]'s VAPID public key and the JWT's `sub`, which is the project's URL
  (`https://github.com/shooter-git/holo-desk`), never an email address. Never what a notice says.
- **Keys.** The VAPID key pair (RFC 8292, P-256) is made the first time a device turns notices on
  (it asks for the public key to subscribe with; until then the host makes none, however often a studio
  starts or Settings opens), as `push.key` in the data folder (a JWK, mode 0600, closed to its owner again whenever it's read, like
  `runner.key`). Each device's subscription (its endpoint, public key and auth secret) and the
  replies it hasn't seen are kept in HO[LO]'s database, per device, and deleted when the device turns
  notices off or is removed. A notice goes only to the device whose request it was.
- **Endpoints.** A device's subscription is taken only if its endpoint is `https` on port 443, at most
  1000 characters, without a user or password, on `fcm.googleapis.com`, `*.push.apple.com`,
  `*.push.services.mozilla.com` or `*.notify.windows.com`, and its keys are a P-256 point and 16
  bytes. It's checked again before each send, and redirects aren't followed, so a device can't make
  the host send requests anywhere else. A push service's 404 or 410 deletes the subscription; any
  other failure is logged once and changes nothing.
- **Network.** Notices need the host to reach the internet: those push services, over HTTPS. With
  notices off on every device, none is sent and no push service is ever contacted.

## Installed plugins (HO[LO] Engine)

HO[LO] Engine hosts the audio plugins installed on its computer (docs/plugins.md). A plugin is native
code: it runs with your rights, as it does in any other host.

- **Only plugins it found itself.** The Engine loads a plugin only from its own scan of the plugin
  folders (each format's usual ones, the folders added in Settings › Plugins, `CLAP_PATH`, `LV2_PATH`,
  and format modules' `module.json`); a studio names a plugin by its format and id, never by a path,
  and is never told where one is. Each file is first looked at in a process of its own, which can crash
  or hang without harm.
- **In processes of their own.** Plugins run in `holo-plugins` helper processes, each plugin in its own
  by default, never in the Engine. They share only a block of memory for the sound with the Engine's
  render thread, and talk to it in JSON lines.
- **States are the plugin's own bytes.** A song carries each plugin's saved state, and the Engine
  hands it to the plugin as it is, as any host does with a project. A song from someone else can hand a
  plugin a state it wasn't made for; open songs from people you trust.
- **Who asks.** Only the studio the Engine accepted (a page from this computer, the local network or a
  tailnet, or an origin named with `--origin`) sends it plugin commands; the agent and `holo` reach a
  plugin through that studio, by the open song's plugins only, with the Engine's own operations
  (parameters, its window, its state), never anything else on the computer. Input the agent sends to a
  plugin's window goes to that window alone (on Windows as real input, the window brought to the front
  and the pointer moved there and back, since many plugins take no other; never where another window
  covers it).
- **Seeing windows** on macOS needs Screen Recording for HO[LO] Engine, which you grant yourself.
- **Format modules** (`module.json` in the Engine's add-ons folders) are programs you put there: the
  Engine runs them as it runs its own helper.
- **Updates.** A downloaded Engine downloads newer releases of itself from this repository's releases
  (or `HOLO_RELEASE_BASE`), over https only (plain http only from this computer itself), and uses one only
  when its sha256 is the release description's and, run once, it says the release's version. A format
  module that names an `updates` address in its `module.json` is updated from there the same way, by its
  own release's checksums: as trusted as the module you put there. Nothing a studio says chooses what's
  downloaded or from where; a studio can only ask it to move to what it has ready. `--no-update` turns it
  off.
- **Plugin hosts** (`holo-engine --serve URL`) are linked as `holo link` links are: asked for with a
  4-character code, approved only by a device allowed in Settings › Agent, given a token of their own
  (32 random bytes, kept in the Engine's settings folder, mode 0600; the server keeps its sha256), and
  unlinked at once in Settings. The token lets the host say what's installed on it, answer what's asked
  of its plugins, and upload the renders it was asked for, each with a single-use ticket; it opens no
  other route. A plugin host renders a song's freeze copy, which it fetches from the server as any
  studio does, so link only computers you trust with your songs.
- **Played live** (a studio's HO[LO] Engine playing a plugin host's plugins): the plugin host listens on
  port 47831 (`--serve-port`) while it serves, takes connections only from local-network and tailnet
  addresses, and only with a ticket its HO[LO] gave out for it (random, good once, for a minute). What
  crosses is the blocks' notes and sound, unencrypted, on your own network: don't forward that port to
  the internet.

## An experience's music, written on its own computer (the runner and links)

The server writes nothing into a creation whose music is private, nor into one on another computer:

- **The runner** (`holo runner`, on the computer HO[LO] runs on) writes a song sent into a private creation in
  its `--creations` folder: the song's file and its recordings, into the creation's `.holo/sessions/`, its
  pinned packs, and a commit in `.holo/`, never in the project's own repository. git runs without a shell,
  with hooks, the file-system monitor and signing off. Before writing, it checks that the project's own
  git ignores `.holo/` and tracks nothing in it, and that the piece's file is the one the song last had.
  It also takes a piece out of such a creation when asked (`music-remove`: a song moved to the bin, its
  piece taken out too): the piece's file, its recordings and its built music, with the same two
  checks, committed in `.holo/`. Nothing else is deleted.
- **A link** (`holo link URL --creation DIR`, on another computer) offers an experience's folder to a studio
  elsewhere. It connects out to the studio's live channel, so nothing reaches into its computer.
  - **Approval.** The first time, it asks (`POST /api/links/requests`, with its computer's name and its
    experiences), and both sides show a 4-character code. Only a device allowed in Settings › Agent (its token)
    sees who asks and approves or denies it, and only within 10 minutes; at most 5 ask at once.
  - **Its token.** Approval gives the link 32 random bytes, handed to it once (to the request's own
    secret) and kept on its computer in HO[LO]'s data folder (`links.json`, mode 0600), never in the
    project. The server keeps only its sha256, compared in constant time. It is not the runner key, not a
    device's token, and linking never needs the runner key copied anywhere.
  - **What it allows.** Said in the link's hello, the token makes the connection a link (`role: 'link'`),
    and nothing else: it is handed only the jobs for the experiences it offers, by their id (a song to write, a
    piece to bring in, a render), and only its answers to its own jobs are heard; anything else it says is
    dropped (a piece to take out, too, once the studio asks: see *On its computer*). It is never handed the
    agent's jobs, a pairing code, Tailscale or speech to text, and isn't
    told who else is connected. Its token opens no route but its own (`/api/links/self`, to see how it stands,
    to share one of its experiences no more, or to unlink itself).
  - **Stopping one experience.** **Stop sharing** in Settings (an allowed device) hands the link no more jobs
    for that experience, whatever the link offers, until **Share again**. The studio can only share again
    what it stopped itself: a folder its own computer stopped sharing (`holo unlink --creation`), or never
    shared, is out of its reach.
  - **Unlinking.** **Unlink** in Settings (an allowed device), or `holo unlink` there, deletes its hash at
    once: its connection is closed, and its next hello is refused. What waited for it fails.
  - **On its computer.** It acts only on the folders it was given, by their manifest id; which they are is
    kept beside its token (`links.json`), and `holo link` shares them again each time it's started. It runs in the
    background as you, started when you sign in (a systemd user service, a LaunchAgent or a sign-in task, for you
    alone), until `holo link off`, `holo unlink`, or HO[LO] is uninstalled there. It writes only
    what a Send writes: a song's file and its recordings, and the packs the songs play pinned beside the
    engine (in a private experience's `.holo/`, committed there as the runner does, with the same checks; or
    in a public one's sessions folder and pinned engine). It takes a piece out (its file, recordings and built
    music) only when the studio asks, with a Send's checks, as the runner does. It reads a piece and its
    recordings for the studio to open, and runs the experience's own render command, as the runner does. Started on a project from before ids,
    `holo link` gives it one, in its manifest, and says so.
- **What a link can't keep out.** The studio's other routes stay as open as the rest of HO[LO] (see *How
  HO[LO] is meant to run*): the link uses them as any device on your network can (it reads the song it
  writes, and uploads a piece's recordings into the song it becomes). A link, like any program on a
  computer that reaches HO[LO], can do what those routes do. The token keeps the creation transport to the
  computers you approved: only they are handed your Sends and renders, and only they can answer them.
- **Recordings keep their ids** across computers: an upload may name its recording's id and sha256
  (`POST /api/projects/:id/files?id=…&sha256=…`). The id is kept when the song has no file of that id and
  the bytes are those the hash says; the same bytes under that id are already there, so nothing is
  written; other bytes under it get a new id, which the answer says.

## Especially valuable reports

- anything that reads or writes files outside the data folder or a creation's declared sessions folder
  (sample pack imports, ZIP files, creation manifests, pack file paths);
- anything that runs code on the server from a song, a pack or a creation;
- anything that lets a web page on another origin talk to a running HO[LO], or gets a page from another
  site, or a request for another name, past the Origin and Host check;
- anything that makes the runner (`pnpm runner`) run something other than the render command a
  creation declares in its own `holo.creation.json` or a harness as `packages/agent/src/harness/` starts
  it, or write outside its scratch folders and the agent's workspaces;
- a request to the agent that changes anything but the open song of the studio that asked: another
  song, a file, HO[LO]'s code, a pack;
- a harness run that reaches a shell, a file, the web, or the user's own configuration, MCP servers,
  skills or hooks;
- a device token or a job token that works beyond its scope: after the device is removed or the job
  has ended, or for another job or song;
- a way to guess the pairing code, or to get past its tries and its lockout;
- a notice that reaches a device other than the one that asked, says more than it should, or a way to
  make the host send a push to a host outside the allowlist;
- a runner without the key being handed the agent's jobs or the pairing code;
- a link's token that works beyond a link's jobs for its own experiences, or after it was unlinked; a link
  approved without an allowed device; a Send or render handed to a computer that doesn't offer that
  experience's id; a link writing outside the folders it was given, or anything in them a Send doesn't write.
