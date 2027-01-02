// `pnpm agent:check`: the agent, end to end, in a real browser, with no harness signed in and no
// subscription. It starts a studio of its own (a server on a free port, a data folder removed after),
// the real runner, and for Claude Code and Codex the stand-in (packages/agent/stand-in): a program that
// answers as each does and, for a request, does what the request's script says through HO[LO]'s own
// tools. So everything between the bar and the song is the real thing: pairing, the runner, the
// adapters and their seal checks, the MCP server, the job's routes, the studio's undo step.
//
// What it asks, and fails on:
//
//   - a request: typed in the bar, it adds a track; the reply shows, the track is in the studio, and
//     one Undo takes it out again;
//   - a request's words copied: they can be selected, as the reply's can, the newest turn's and an
//     earlier turn's once it's opened (said under its row, which still folds it), on a computer and a
//     phone;
//   - freezing: the agent freezes a track (the host renders it), edits it, and freezes it again; the
//     studio shows it frozen, and the song on the host has it frozen to its second render (the first
//     let go of);
//   - a request while away: the studio's page is closed while the request works; its change is saved
//     on the host, the reply waits, and the studio that comes back has both;
//   - a reload of the page (a phone's browser does it by itself when the page takes too much memory):
//     what was typed in the bar is back in it (as it is when the bar is only closed and opened again,
//     unless a command was run from it); a request sent as the page went, which the host never
//     got, is back too, the field saying so, and sent again it's done; one the host did get isn't
//     offered again; the studio is where it was, its playhead and its selected track; and a change the
//     host hadn't saved yet is back, with the new track it made selected again;
//   - files picked: the field has a button on a computer (reached from the field by Tab) and on a touch
//     screen, which opens the device's chooser for any number of files; those picked show in the field,
//     one HO[LO] doesn't take is turned away with why, and the request goes with the rest;
//   - a restart of HO[LO]: while a request works HO[LO] says it's busy (an update waits for it); stopped
//     under it and started again, the request reads as cut short, saying why, and carries on by itself
//     once the runner is back, as one exchange; a reply that was waiting for the user's OK still shows
//     its button;
//   - Try again: a request that fails in passing shows Try again; pressed, the request carries on from
//     where it was, the page shows it as one exchange, and one Undo takes the whole request back;
//   - the Mixing playbook: off, a request's tools are as they were; turned on in Settings › Agent, the next
//     request has its tools (a version kept and the song put back);
//   - out of usage: a request its harness's limit refused says so, with when the limit starts again, and
//     doesn't offer Try again;
//   - a conversation moved to another harness (the host's choice changed from Claude Code to Codex): it
//     stays one conversation on the page; Codex is told all of it so far; gone back to, Claude Code
//     carries its own session on and is told only what it missed;
//   - continued with another harness, from the page: a request Claude Code's limit refused offers
//     Continue with…; Codex picked, the request carries on there (told the conversation so far) as one
//     exchange; the page's line says the song runs with Codex, a line says where it changed hands, and
//     the host's own choice in Settings is as it was; "As in Settings" from the bar's command takes the
//     song back to it;
//   - the queue: two requests sent while a first works wait under it, and start by themselves in the
//     order sent as each one before is done; behind a request that fails they're held, and Send on the
//     first lets them go;
//   - carry on when it resets: a request out of usage till a few seconds from now offers it; asked, the
//     reply says when it carries on, and at that time the request does, by itself, as one exchange;
//   - a voice request: spoken into the field's mic (the browser's fake microphone plays a take of
//     speech, a hummed tune and speech again), its strip records and Stop sends it; split on the host
//     (the real note detection; the words from a stand-in for HO[LO]'s own speech engine, installed in
//     the runner's home), the words come back in the field with [melody 1] where the tune was, the take
//     and the melody as chips, the melody's to hear; sent, the request imports the melody as notes on a
//     new track, and one Undo takes it out;
//   - a take heard poorly (the split's answer given what the host says of a faint one): it's said over
//     the field with Record again and Send anyway; Record again takes the take's words and files back
//     out and records again where they were, its words coming back once; Send anyway sends the request;
//   - a song started by voice: from Songs › New (thrown away, the empty song goes; spoken and sent, it's
//     built there at the melody's tempo), and from the bar in another song (the rest of the request
//     handed on to the new song, which opens);
//   - a take for the terminal: `holo voice --record` asks the open studio, its bar records ("For the
//     terminal") and stops by itself, and the terminal splits the take as it does a file;
//   - another device in step: a phone with another song open sees the ring on the song a request of
//     this device's works on, in Songs, then the dot once it has replied with no device showing it,
//     still there when the phone opens HO[LO] afresh, and gone once the reply is read on this device;
//   - away from this device: a reply that lands on the open conversation while you're at this page is
//     read there and leaves the phone no dot; one that lands after two minutes with the page left
//     alone waits, the dot on the phone and on this page's button, until the pointer moves here;
//   - the open song moved to the bin from Songs: a new, empty song opens in its place there (Songs open
//     still), another studio with it open says so and does the same, and the song stays in the bin.
//
//   pnpm build && pnpm agent:check
//
// Needs Playwright with its Chromium, as `pnpm ui:check` does: PLAYWRIGHT can be the path of its
// index.mjs when it isn't installed here; PLAYWRIGHT_CHROMIUM, a Chromium already on the machine.
// The runner's HOME and cache are folders of this check's own, and its PATH is Node's folder and the
// system's: the harnesses installed on this computer aren't looked for in your home, signed in or run.
// Linux and macOS (the stand-in's launchers are sh).
import { spawn } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { speechPlatform, thisMachine } from '../packages/agent/src/speech/install.ts';
import { PINS } from '../packages/agent/src/speech/pins.ts';
import { writeLaunchers } from '../packages/agent/stand-in/launcher.ts';
import { frozenState, newProject } from '../packages/session/src/index.ts';

const root = resolve(import.meta.dirname, '..');
const built = resolve(root, process.env.HOLO_WEB_DIR ?? 'apps/web/dist');
if (!existsSync(join(built, 'index.html'))) {
  console.error('The studio isn’t built: run pnpm build first.');
  process.exit(2);
}
const where = process.env.PLAYWRIGHT ?? 'playwright';
let chromium;
try {
  ({ chromium } = await import(where.startsWith('/') ? pathToFileURL(where).href : where));
} catch {
  console.error('Playwright isn’t here: install it, or give its index.mjs in PLAYWRIGHT (see the top of this file).');
  process.exit(2);
}

// ---- a studio of its own, and its runner ----

const port = await new Promise((ok, fail) => {
  const s = createServer();
  s.once('error', fail);
  s.listen(0, '127.0.0.1', () => {
    const { port: free } = s.address();
    s.close(() => ok(free));
  });
});
const scratch = mkdtempSync(join(tmpdir(), 'holo-agent-check-'));
const data = join(scratch, 'data');
const base = `http://127.0.0.1:${port}`;
const NODE = ['--disable-warning=ExperimentalWarning'];

const logs = { server: '', runner: '' };
const started = [];
function start(name, args, env) {
  const child = spawn(process.execPath, [...NODE, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => (logs[name] += d));
  child.stderr.on('data', (d) => (logs[name] += d));
  started.push(child);
  return child;
}

const startServer = () =>
  start('server', ['apps/server/src/main.ts'], {
    ...process.env,
    HOLO_PORT: String(port),
    HOLO_HOST: '127.0.0.1',
    HOLO_DATA_DIR: data,
    HOLO_WEB_DIR: built,
    // (the recognition engines off: nothing is fetched)
    HOLO_OMR_URL: '',
  });
let server = startServer();

let browser;
const tidy = () => {
  for (const child of started) child.kill();
  rmSync(scratch, { recursive: true, force: true });
};
process.on('exit', tidy);

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Wait until `test` answers something (it may throw meanwhile), or say what never came. */
async function until(what, test, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const found = await test();
      if (found) return found;
    } catch (e) {
      last = e;
    }
    await sleep(150);
  }
  throw new Error(`${what} (waited ${Math.round(ms / 1000)} s)${last ? `: ${last.message}` : ''}`);
}

async function api(path, { token, key, method = 'GET', body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'x-holo-runner-key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(answer)}`);
  return answer;
}

// ---- a voice request: the take the fake microphone plays, and a stand-in for the speech engine ----

/**
 * What the fake microphone plays: half a second of quiet, a second of noise (sound with no held pitch:
 * speech, as the note detection hears it), a tune hummed at 100 bpm (two quarters, two eighths, three
 * quarters and a half: eight notes, 4.8 s; three partials, 25 cents flat), a pause, a second of noise, and
 * quiet. 48 kHz, 16-bit, mono. (Eight equal notes would fit quarters at 100 as well as dotted quarters at
 * 150, and a reading may take either: the eighths and the half say which.)
 */
function voiceTake(path) {
  const rate = 48_000;
  const tune = [60, 62, 64, 65, 67, 65, 64, 62];
  // (in quarter notes)
  const beats = [1, 1, 0.5, 0.5, 1, 1, 1, 2];
  const out = new Float32Array(Math.round(8.8 * rate));
  // (xorshift: a plain linear generator's low bits repeat, and the detection hears that as a pitch)
  const noise = (from, seconds, seed) => {
    let x = seed;
    for (let i = 0; i < seconds * rate; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      out[Math.round(from * rate) + i] = ((x / 0xffffffff) * 2 - 1) * 0.05;
    }
  };
  noise(0.5, 1, 3);
  tune.forEach((p, k) => {
    const hz = 440 * 2 ** ((p - 0.25 - 69) / 12);
    const at = beats.slice(0, k).reduce((a, b) => a + b, 0);
    const start = Math.round((1.65 + at * 0.6) * rate);
    const n = Math.round((beats[k] ?? 1) * 0.6 * 0.85 * rate);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / 240, (n - i) / 240);
      const t = (2 * Math.PI * hz * i) / rate;
      out[start + i] = 0.25 * env * (Math.sin(t) + 0.4 * Math.sin(2 * t) + 0.2 * Math.sin(3 * t));
    }
  });
  noise(7.25, 1, 9);
  const b = Buffer.alloc(44 + out.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + out.length * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(out.length * 2, 40);
  out.forEach((v, i) => {
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2);
  });
  writeFileSync(path, b);
}

/**
 * The stand-in program: it prints a line for each stretch of sound in the recording, as the real one
 * prints each stretch of speech it hears, with words in place of what was said: the first stretch "Add a
 * vocal track with this melody", the last "then make it louder.", any between "Mm." (the humming).
 */
const SPEECH_STAND_IN = `import { readFileSync } from 'node:fs';
const wav = readFileSync(process.argv.at(-1));
let at = 12, fmt = null, data = null;
while (at + 8 <= wav.length) {
  const id = wav.toString('ascii', at, at + 4);
  const size = wav.readUInt32LE(at + 4);
  if (id === 'fmt ') fmt = { rate: wav.readUInt32LE(at + 12), bits: wav.readUInt16LE(at + 22) };
  if (id === 'data') data = { start: at + 8, size: Math.min(size, wav.length - at - 8) };
  at += 8 + size + (size & 1);
}
if (!fmt || !data) {
  console.error('Failed to read ' + process.argv.at(-1));
  process.exit(0);
}
const width = fmt.bits / 8;
const count = Math.floor(data.size / width);
const sample = (i) => (width === 2 ? wav.readInt16LE(data.start + i * 2) / 32768 : wav.readFloatLE(data.start + i * 4));
const frame = Math.round(fmt.rate * 0.02);
const stretches = [];
let from = -1, quiet = 0;
for (let f = 0; f * frame < count; f++) {
  let sum = 0, n = 0;
  for (let i = f * frame; i < Math.min(count, (f + 1) * frame); i++, n++) sum += sample(i) ** 2;
  const loud = Math.sqrt(sum / n) > 0.005;
  const t = (f * frame) / fmt.rate;
  if (loud) {
    if (from < 0) from = t;
    quiet = 0;
  } else if (from >= 0 && ++quiet * 0.02 >= 0.4) {
    stretches.push([from, t - quiet * 0.02 + 0.02]);
    from = -1;
  }
}
if (from >= 0) stretches.push([from, count / fmt.rate]);
const kept = stretches.filter(([a, b]) => b - a >= 0.2);
kept.forEach(([a, b], k) => {
  const words = k === 0 ? 'Add a vocal track with this melody' : k === kept.length - 1 ? 'then make it louder.' : 'Mm.';
  console.log(a.toFixed(3) + ' -- ' + b.toFixed(3) + ': ' + words);
});
`;

/**
 * HO[LO]'s own speech engine, as the runner finds it set up in its home: the files its install takes out
 * (empty), the model's files at their pinned sizes (sparse: nothing written), what says it's ready, and
 * the program, which runs the stand-in above. False where the engine has no build for this computer.
 */
function standInSpeech(home) {
  const p = speechPlatform(thisMachine());
  if (!('platform' in p)) return false;
  const dir =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'HOLO', 'speech')
      : join(home, '.local', 'share', 'holo', 'speech');
  const engine = join(dir, `engine-${PINS.engine.version}`);
  for (const w of PINS.engine.platforms[p.platform])
    for (const t of w.take) {
      mkdirSync(dirname(join(engine, t.to)), { recursive: true });
      writeFileSync(join(engine, t.to), '');
    }
  const script = join(scratch, 'speech-stand-in.mjs');
  writeFileSync(script, SPEECH_STAND_IN);
  const program = join(engine, 'bin', PINS.engine.command);
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(program, 0o755);
  for (const f of PINS.model.files) {
    const path = join(dir, PINS.model.id, f.to);
    mkdirSync(dirname(path), { recursive: true });
    const fd = openSync(path, 'w');
    ftruncateSync(fd, f.size);
    closeSync(fd);
  }
  writeFileSync(
    join(dir, 'ready.json'),
    JSON.stringify({ engine: PINS.engine.version, platform: p.platform, model: PINS.model.id }),
  );
  return true;
}

const take = join(scratch, 'voice-take.wav');
voiceTake(take);

// ---- in the studio ----

const field = (page) => page.locator('.talk-page .field textarea').first();
const track = (page, name) => page.locator(`.track-row div.name[title="${name}"]`);
const songTracks = async (id) => (await api(`/api/projects/${id}`)).tracks.map((t) => t.name);

/** A studio with the song open and started, as the paired device. */
async function open(ctx, id) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${base}/?project=${id}`);
  await page.getByRole('button', { name: 'Start the studio' }).click();
  await page.locator('.track-row').first().waitFor();
  return page;
}

/** The field's picker says (in its title) what the song's conversation runs with. */
const runsWith = (page, text) =>
  until(`the picker never said ${text}`, async () =>
    text.test((await page.locator('.talk-page .runs-pick').getAttribute('title')) ?? ''),
  );

/** The fake microphone's take recorded whole (the strip's time past its end), and Stop. */
async function speakTheTake(page) {
  const strip = page.locator('.voice-strip');
  await strip.locator('.voice-time', { hasText: /^0:0[7-9] \/ 2:00$/ }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(2000);
  await strip.getByRole('button', { name: 'Stop' }).click();
}

/** The words of the take, as the stand-in speech engine writes them out around its melody. */
const SAID = 'Add a vocal track with this melody [melody 1] then make it louder.';

/** The field says the take's words (the host has split it). */
async function saysTheTake(page) {
  await until(
    'the words never came back in the field',
    async () => (await field(page).inputValue()) === SAID,
    60_000,
  ).catch(async (e) => {
    throw new Error(`${e.message} (it says “${await field(page).inputValue()}”)`);
  });
}

/** A song of the library's, by its title (the newest of that name). */
const songTitled = async (title) =>
  (await api('/api/projects')).filter((p) => p.title === title).sort((a, b) => b.modified - a.modified)[0] ?? null;

/** Type a request in the bar and send it to the agent. */
async function ask(page, text) {
  // (the slash button in the control bar: with the agent on for this device, a desktop's bar is the dock)
  if (!(await page.locator('.talk-page').count())) await page.locator('.cb-bar').first().click();
  await field(page).waitFor();
  await field(page).fill(text);
  await page.locator('.talk-page .field-send[title^="Ask the agent"]').click();
}

/**
 * A phone, a device of its own let in from this one, with another song open and Songs open over it:
 * `sign(says)` is the ring's or the dot's mark on the song `title`'s row there; `songs()` opens it
 * afresh; `close()` puts it away.
 */
async function aPhone(ctx, token, title) {
  const asked = await api('/api/agent/devices/requests', { method: 'POST', body: { name: 'Phone' } });
  await api(`/api/agent/devices/requests/${asked.id}/approve`, { method: 'POST', token });
  const joined = await api(`/api/agent/devices/requests/${asked.id}?secret=${asked.secret}`);
  if (!joined.token) throw new Error('the phone was never let in');
  const doc = newProject('Agent check: elsewhere');
  const { id: other } = await api('/api/projects', { method: 'POST', body: { title: doc.title, doc } });
  const phones = await ctx.browser().newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  await phones.addInitScript(
    ([t, d]) => {
      try {
        localStorage.setItem('holo:agent-token', t);
        localStorage.setItem('holo:agent-device', d);
      } catch {
        // (a document with no storage of its own)
      }
    },
    [joined.token, joined.device.id],
  );
  const phone = await phones.newPage();
  phone.setDefaultTimeout(15_000);
  const songs = async () => {
    await phone.goto(`${base}/?project=${other}`);
    await phone.getByRole('button', { name: 'Start the studio' }).click();
    await phone.locator('button[title^="Songs"]:visible, button[aria-label^="Songs"]:visible').first().click();
    await phone.locator('.dialog.songs').waitFor();
  };
  const row = () => phone.locator('.song-row', { hasText: title });
  const sign = (says) => row().locator(`.song-sign[aria-label="${says}"]`).first();
  await songs();
  return { phone, songs, row, sign, close: () => phones.close() };
}

const SCENARIOS = {
  /** A request adds a track: the reply, the track, and one Undo that takes it out. */
  async request({ ctx, id }) {
    const page = await open(ctx, id);
    await ask(page, 'standin: track_add {"name": "Bass"}; finish Added a bass track');
    await page.locator('.talk-page .reply', { hasText: 'Added a bass track' }).waitFor();
    await track(page, 'Bass').waitFor();
    await page.locator('button[aria-label="Undo"]').first().click();
    await track(page, 'Bass').waitFor({ state: 'detached' });
    await page.close();
  },

  /**
   * Settings › Agent's Mixing playbook: off, a request's tools are as they were (`version` takes no "back",
   * so nothing is put back); turned on there, the next request has its tools, and the song goes back to
   * how the request found it once its version is kept.
   */
  async playbook({ ctx, id, token }) {
    const page = await open(ctx, id);
    const script = (reply) =>
      `standin: track_set {"track": "Keys", "volume": -12}; version {"name": "Quieter", "back": true}; finish ${reply}`;
    const volume = async () => (await api(`/api/projects/${id}`)).tracks.find((t) => t.name === 'Keys').channel.volume;
    await api(`/api/agent/settings`, { method: 'PUT', token, body: { playbook: false } });
    await ask(page, script('Without it'));
    await page.locator('.talk-page .reply', { hasText: 'Without it' }).waitFor();
    await until('the change was put back with the playbook off', async () => (await volume()) === -12);
    await page.locator('button[aria-label="Undo"]').first().click();
    await until('the undo didn’t land', async () => (await volume()) !== -12);
    const was = await volume();
    await page.locator('button[title^="Settings"], button[aria-label^="Settings"]').first().click();
    await page.getByRole('tab', { name: 'Agent' }).click();
    const row = page.locator('.agent-playbook');
    await row.getByRole('button', { name: 'On', exact: true }).click();
    await until(
      'the switch didn’t stay on',
      async () => (await api('/api/agent/settings', { token })).playbook === true,
    );
    await page.keyboard.press('Escape');
    await ask(page, script('With it'));
    await page.locator('.talk-page .reply', { hasText: 'With it' }).waitFor();
    await until('the song wasn’t put back with the playbook on', async () => (await volume()) === was);
    await api(`/api/agent/settings`, { method: 'PUT', token, body: { playbook: false } });
    await page.close();
  },

  /**
   * What a reply can hold of the mixer, and finding it again: a bank of faders and what a compressor
   * listens to, made two requests ago, found by typing its panel's name, its message opened at it. Its fader
   * moves the song's (one Undo puts it back), its menu sets the side chain; found again once folded. On a
   * phone a finger moves a fader by its cap, and beside the cap leaves it as it is.
   */
  async panels({ ctx, id, token, device }) {
    const page = await open(ctx, id);
    const view = [
      {
        group: [{ faders: ['Bass', 'Drums', 'master'] }, { select: { track: 'Bass', param: 'compressor.sidechain' } }],
        title: 'Low end',
      },
    ];
    await ask(
      page,
      `standin: track_add {"name": "Bass"}; track_add {"name": "Drums"}; fx {"action": "add", "target": "Bass", "plugin": "compressor"}; finish ${JSON.stringify({ label: 'Low end', reply: 'The low end is yours', view })}`,
    );
    await page.locator('.talk-page .v-bank .v-strip').nth(2).waitFor();
    for (const words of ['Another', 'And another']) {
      await ask(page, `standin: finish ${words}`);
      await page.locator('.talk.newest .reply', { hasText: words }).waitFor();
    }
    const song = () => api(`/api/projects/${id}`);
    const bass = async () => (await song()).tracks.find((t) => t.name === 'Bass');
    const find = async (on) => {
      await field(on).fill('low end');
      const row = on.locator('.talk-page [role="option"]').first();
      await row.locator('.title', { hasText: /^Low end$/ }).waitFor();
      if (!(await row.locator('.hint').innerText()).trim())
        throw new Error('the panel’s row doesn’t say when it was made');
      return row;
    };
    const inSight = (on) =>
      until('the panel found isn’t in sight', () =>
        on.evaluate(() => {
          const r = document.querySelector('.talk-turn.open [data-panel]')?.getBoundingClientRect();
          const t = document.querySelector('.talk-thread').getBoundingClientRect();
          return !!r && r.top < t.bottom - 40 && r.bottom > t.top + 40;
        }),
      );
    await find(page);
    await field(page).press('Enter');
    await inSight(page);
    await page.locator('.talk-turn.open [data-panel][data-found]').waitFor();
    if (await field(page).inputValue()) throw new Error('what was typed to find the panel is still in the field');

    const cap = (on) => on.locator('.talk-turn.open .v-strip').first().locator('.fader-cap');
    const at = async (loc) => {
      const r = await loc.boundingBox();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    const was = (await bass()).channel.volume;
    const from = await at(cap(page));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 15, { steps: 3 });
    await page.mouse.move(from.x, from.y + 30, { steps: 3 });
    await page.mouse.up();
    await until('the fader didn’t move the song’s', async () => (await bass()).channel.volume < was - 1);
    await page.locator('button[aria-label="Undo"]').first().click();
    await until('one Undo didn’t put the fader back', async () => (await bass()).channel.volume === was);

    await page.locator('.talk-turn.open .v-pick').click();
    await page
      .getByRole('menuitem', { name: 'Drums' })
      .or(page.locator('.menu .item', { hasText: 'Drums' }))
      .first()
      .click();
    await until('the menu didn’t set the side chain', async () => {
      const p = await song();
      const drums = p.tracks.find((t) => t.name === 'Drums').id;
      const comp = p.tracks.find((t) => t.name === 'Bass').channel.inserts.find((x) => x.type === 'compressor');
      return comp?.settings?.sidechain === drums;
    });
    // folded, and found again
    await page.locator('.talk-turn.open .talk-row').click();
    await page.locator('.talk-turn.open').waitFor({ state: 'detached' });
    await (await find(page)).click();
    await inSight(page);
    await page.close();

    const phones = await ctx.browser().newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    await phones.addInitScript(
      ([t, d]) => {
        try {
          localStorage.setItem('holo:agent-token', t);
          localStorage.setItem('holo:agent-device', d);
        } catch {
          // (a document with no storage of its own)
        }
      },
      [token, device.id],
    );
    try {
      const phone = await phones.newPage();
      phone.setDefaultTimeout(15_000);
      await phone.goto(`${base}/?project=${id}`);
      await phone.getByRole('button', { name: 'Start the studio' }).tap();
      await phone.locator('.track-row').first().waitFor();
      await phone.locator('button[aria-label^="Commands"]:visible').first().tap();
      await field(phone).waitFor();
      await (await find(phone)).tap();
      await inSight(phone);
      if (await phone.evaluate(() => document.activeElement?.matches('textarea')))
        throw new Error('a phone’s keyboard is left up over the panel it found');
      const touch = await phones.newCDPSession(phone);
      const drag = async (p, dy) => {
        const send = (type, y) =>
          touch.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x: p.x, y }] });
        await send('touchStart', p.y);
        for (let i = 1; i <= 6; i++) await send('touchMove', p.y + (dy * i) / 6);
        await send('touchEnd', null);
      };
      const start = (await bass()).channel.volume;
      // in the groove, away from the cap: the song's is left alone
      const c = await at(cap(phone));
      const groove = await phone.locator('.talk-turn.open .v-strip .fader').first().boundingBox();
      await drag({ x: c.x, y: groove.y + groove.height - 12 }, -40);
      await phone.waitForTimeout(600);
      if ((await bass()).channel.volume !== start) throw new Error('a swipe beside a fader’s cap moved it');
      await inSight(phone);
      await drag(await at(cap(phone)), 30);
      await until('a finger on the cap didn’t move the fader', async () => (await bass()).channel.volume < start - 1);
    } finally {
      await phones.close();
    }
  },

  /**
   * A request's words can be copied, as its reply's can: the newest turn's, and an earlier turn's once
   * it's opened, said under its row (a button, which a finger can't select in); the row still folds it.
   * Selected with the mouse on a computer's dock; on a phone's page, where a held finger selects, they
   * take a selection.
   */
  async copyRequest({ ctx, id, token, device }) {
    const first = 'standin: finish The first reply';
    const second = 'standin: finish The second reply';
    const page = await open(ctx, id);
    await ask(page, first);
    await page.locator('.talk-page .reply', { hasText: 'The first reply' }).waitFor();
    await ask(page, second);
    await page.locator('.talk-page .reply', { hasText: 'The second reply' }).waitFor();
    const selects = async (you, words, where) => {
      await you.click({ clickCount: 3 });
      const got = (await page.evaluate(() => String(document.getSelection()))).trim();
      if (got !== words) throw new Error(`the request ${where} selects as “${got}”, not its words`);
    };
    await selects(page.locator('.talk-page .talk.newest > .you'), second, 'last sent');
    const turn = page.locator('.talk-page .talk-turn').first();
    await turn.locator('.talk-row').click();
    await turn.locator('.talk > .you', { hasText: first }).waitFor();
    if (await turn.locator('.talk-row .you').isVisible())
      throw new Error('an opened turn says its request in its row as well as under it');
    await selects(turn.locator('.talk > .you'), first, 'of an opened turn');
    await turn.locator('.talk-row').click();
    await page.locator('.talk-page .talk-turn:not(.open)').first().waitFor();
    await page.close();

    const phones = await ctx.browser().newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    await phones.addInitScript(
      ([t, d]) => {
        try {
          localStorage.setItem('holo:agent-token', t);
          localStorage.setItem('holo:agent-device', d);
        } catch {
          // (a document with no storage of its own)
        }
      },
      [token, device.id],
    );
    try {
      const phone = await phones.newPage();
      phone.setDefaultTimeout(15_000);
      await phone.goto(`${base}/?project=${id}`);
      await phone.getByRole('button', { name: 'Start the studio' }).tap();
      await phone.locator('.track-row').first().waitFor();
      await phone.locator('button[aria-label^="Commands"]:visible').first().tap();
      const newest = phone.locator('.talk-page .talk.newest > .you', { hasText: second });
      await newest.waitFor();
      const opened = phone.locator('.talk-page .talk-turn').first();
      await opened.locator('.talk-row').tap();
      const under = opened.locator('.talk > .you', { hasText: first });
      await under.waitFor();
      // (the body's none reads as auto on what's in it, so only text says it can be selected)
      for (const [you, where] of [
        [newest, 'last sent'],
        [under, 'of an opened turn'],
      ]) {
        const how = await you.evaluate((el) => getComputedStyle(el).userSelect);
        if (how !== 'text') throw new Error(`a phone can’t select the request ${where} (${how})`);
      }
    } finally {
      await phones.close();
    }
  },

  /**
   * A voice request: spoken into the field's mic (the fake microphone's take), stopped, split on the host;
   * the words in the field with [melody 1] where the tune was, the take and the melody as chips (the
   * melody's heard); sent with the stand-in's script on a line of its own after the words, the melody
   * comes in as notes on a new track, and one Undo takes it out.
   */
  async voice({ ctx, id }) {
    const page = await open(ctx, id);
    // (the melody's attachment, as the host answered the split: for the stand-in's script)
    let split = null;
    page.on('response', async (res) => {
      if (!/\/api\/agent\/voice\/vox_/.test(res.url())) return;
      const body = await res.json().catch(() => null);
      if (body?.done) split = body;
    });
    if (!(await page.locator('.talk-page').count())) await page.locator('.cb-bar').first().click();
    await field(page).waitFor();
    await page.getByRole('button', { name: 'Speak a request' }).click();
    const strip = page.locator('.voice-strip');
    await strip.getByRole('button', { name: 'Stop' }).waitFor();
    // the meter moves with what's heard, and the time goes on
    await until('the strip’s meter never moved', async () => {
      const t = await strip.locator('.voice-level').evaluate((el) => getComputedStyle(el).transform);
      return t !== 'none' && t !== 'matrix(0, 0, 0, 1, 0, 0)';
    });
    await speakTheTake(page);
    await page.locator('.voice-stage').first().waitFor();
    const said = 'Add a vocal track with this melody [melody 1] then make it louder.';
    await until(
      'the words never came back in the field',
      async () => (await field(page).inputValue()) === said,
      60_000,
    ).catch(async (e) => {
      throw new Error(`${e.message} (it says “${await field(page).inputValue()}”)`);
    });
    const chips = page.locator('.talk-page .field .att');
    await chips.filter({ hasText: /^Recording · 0:(0\d|1\d)$/ }).waitFor();
    await chips.filter({ hasText: /^Melody 1 · 0:0[4-6]$/ }).waitFor();
    if ((await chips.count()) !== 2) throw new Error(`the field has ${await chips.count()} chips, not 2`);
    const hear = page.getByRole('button', { name: 'Hear Melody 1' });
    await hear.click();
    await page.getByRole('button', { name: 'Stop Melody 1' }).waitFor();
    // (it stops by itself at its end)
    await hear.waitFor({ timeout: 10_000 });
    const melody = split?.melodies?.[0];
    if (split?.melodies?.length !== 1 || !melody?.attachment)
      throw new Error(`the host found ${split?.melodies?.length ?? 'no'} melodies, not 1`);
    if (melody.notes !== 8) throw new Error(`the melody has ${melody.notes} notes, not 8`);
    // sent, with the stand-in's script after the words
    await field(page).fill(
      `${said}\nstandin: import {"attachment": "${melody.attachment}", "as": "notes", "name": "Vocal", "at": "1"}; finish Added the melody`,
    );
    await page.locator('.talk-page .field-send[title^="Ask the agent, with 2 files"]').click();
    await page.locator('.talk-page .reply', { hasText: 'Added the melody' }).waitFor({ timeout: 60_000 });
    await track(page, 'Vocal').waitFor();
    const vocal = (await api(`/api/projects/${id}`)).tracks.find((t) => t.name === 'Vocal');
    const notes = (vocal?.regions ?? []).reduce((n, r) => n + (r.notes?.length ?? 0), 0);
    if (notes !== 8) throw new Error(`the melody came in with ${notes} notes, not 8`);
    await page.locator('button[aria-label="Undo"]').first().click();
    await track(page, 'Vocal').waitFor({ state: 'detached' });
    await page.close();
  },

  /**
   * A take heard poorly: what the host says of one (the fake microphone's take is clear, and the host says
   * so: its split's answer is given the words a faint one gets) said over the field with Record again and
   * Send anyway. Record again takes the take's words and its two files back out, keeping what was typed
   * before, and records again where they were: the words come back once, the files two again. Send anyway,
   * after a line added to the words, sends the request, and what was said goes.
   */
  async voiceRetake({ ctx, id }) {
    const page = await open(ctx, id);
    const poorly = 'Hard to hear: very quiet, noisy and a low rumble. Sounds like a Bluetooth or headset microphone.';
    const heard = [];
    await page.route(/\/api\/agent\/voice\/vox_/, async (route) => {
      const res = await route.fetch();
      const body = await res.json().catch(() => null);
      if (body?.done) {
        heard.push(body.quality?.words);
        body.quality = { ...(body.quality ?? {}), words: poorly };
      }
      await route.fulfill({ response: res, json: body });
    });
    if (!(await page.locator('.talk-page').count())) await page.locator('.cb-bar').first().click();
    await field(page).waitFor();
    await field(page).fill('In the chorus:');
    const typed = `In the chorus: ${SAID}`;
    const back = (what) =>
      until(`the words never came back ${what}`, async () => (await field(page).inputValue()) === typed, 60_000).catch(
        async (e) => {
          throw new Error(`${e.message} (it says “${await field(page).inputValue()}”)`);
        },
      );
    const chips = page.locator('.talk-page .field .att');
    const notice = page.locator('.talk-page .take-note', { hasText: poorly });
    await page.getByRole('button', { name: 'Speak a request' }).click();
    await page.locator('.voice-strip .voice-stop').waitFor();
    await speakTheTake(page);
    await back('after the first take');
    await notice.waitFor();
    if ((await chips.count()) !== 2) throw new Error(`the field has ${await chips.count()} chips, not 2`);
    // (the host itself heard the fake microphone's take clearly)
    if (heard[0] !== '') throw new Error(`the host said “${heard[0]}” of a clear take`);
    // Record again: out, and recording where they were
    await notice.getByRole('button', { name: 'Record again' }).click();
    await page.locator('.voice-strip .voice-stop').waitFor();
    await notice.waitFor({ state: 'detached' });
    await speakTheTake(page);
    await back('once, after Record again');
    await notice.waitFor();
    if ((await chips.count()) !== 2) throw new Error(`after Record again the field has ${await chips.count()} chips`);
    // Send anyway, the words changed first: sent as they are, and what was said goes
    await field(page).fill(`${typed}\nstandin: finish Heard it`);
    await notice.waitFor();
    await notice.getByRole('button', { name: 'Send anyway' }).click();
    await page.locator('.talk-page .reply', { hasText: 'Heard it' }).waitFor({ timeout: 60_000 });
    if (await page.locator('.talk-page .take-note').count())
      throw new Error('what was said of the take stayed after sending');
    await page.close();
  },

  /**
   * A new song started by voice from Songs › New: its mic makes the song (under the name typed), opens it
   * and records in its bar. Thrown away with nothing done in it, the studio goes back to the song it came
   * from and the empty song goes. Spoken again and sent, the request builds it there: the melody as notes
   * with the song taking its tempo (100 bpm), and two instruments.
   */
  async voiceSheet({ ctx, id }) {
    const page = await open(ctx, id);
    const fromNew = async (name) => {
      await page.locator('button[title^="Songs"]:visible, button[aria-label^="Songs"]:visible').first().click();
      await page.locator('.dialog.songs header').getByRole('button', { name: 'New' }).click();
      await page.getByRole('textbox', { name: 'The new song’s name' }).fill(name);
      await page.getByRole('button', { name: 'Start it by voice' }).click();
      await page.locator('.voice-strip .voice-stop').waitFor();
    };
    // thrown away: back where it was, the empty song gone
    await fromNew('Given up');
    const given = await songTitled('Given up');
    if (!given) throw new Error('the New song sheet’s mic made no song');
    await page.locator('.voice-strip button[aria-label="Throw the recording away"]').click();
    const first = (await api(`/api/projects/${id}`)).title;
    await page.locator('.control-bar .btn.title', { hasText: first }).first().waitFor();
    await until('the song thrown away is still in the library', async () => !(await songTitled('Given up')));
    // spoken and sent
    await fromNew('Rain');
    const rain = await songTitled('Rain');
    if (!rain) throw new Error('the New song sheet’s mic made no song');
    await speakTheTake(page);
    await saysTheTake(page);
    await field(page).fill(
      `${SAID}\nstandin: import {"attachment": "@{Melody 1.wav}", "as": "notes", "tempo": "adopt", "name": "Vocal"}; track_add {"name": "Piano"}; track_add {"name": "Bass"}; finish Started Rain`,
    );
    await page.locator('.talk-page .field-send[title^="Ask the agent, with 2 files"]').click();
    await page.locator('.talk-page .reply', { hasText: 'Started Rain' }).waitFor({ timeout: 60_000 });
    const song = await api(`/api/projects/${rain.id}`);
    const names = song.tracks.map((t) => t.name);
    for (const n of ['Vocal', 'Piano', 'Bass'])
      if (!names.includes(n)) throw new Error(`Rain has no ${n} track (it has ${names.join(', ')})`);
    const bpm = song.tempo[0]?.bpm;
    if (!(Math.abs(bpm - 100) <= 2)) throw new Error(`Rain’s tempo is ${bpm}, not the melody’s 100`);
    await page.close();
  },

  /**
   * A new song started from the bar in another song: the request hands the rest of itself on to it
   * (song_set new), the studio opens it, and that request builds it there with the take's melody, copied
   * to it: its tempo the melody's, and its instruments. The song it came from is as it was.
   */
  async voiceNewSong({ ctx, id }) {
    const page = await open(ctx, id);
    const before = await songTracks(id);
    if (!(await page.locator('.talk-page').count())) await page.locator('.cb-bar').first().click();
    await field(page).waitFor();
    await page.getByRole('button', { name: 'Speak a request' }).click();
    await page.locator('.voice-strip .voice-stop').waitFor();
    await speakTheTake(page);
    await saysTheTake(page);
    const handed = JSON.stringify(
      `Piano and drums, the tempo of [melody 1]\nstandin: import {"attachment": "@@{Melody 1.wav}", "as": "notes", "tempo": "adopt", "name": "Vocal"}; track_add {"name": "Piano"}; track_add {"name": "Drums"}; finish Built Storm`,
    );
    await field(page).fill(
      `${SAID}\nstandin: song_set {"new": true, "title": "Storm", "request": ${handed}}; finish Started Storm`,
    );
    await page.locator('.talk-page .field-send[title^="Ask the agent, with 2 files"]').click();
    await until(
      'the new song never had its tracks',
      async () => {
        const storm = await songTitled('Storm');
        if (!storm) return false;
        const song = await api(`/api/projects/${storm.id}`);
        const names = song.tracks.map((t) => t.name);
        return ['Vocal', 'Piano', 'Drums'].every((n) => names.includes(n)) ? song : false;
      },
      60_000,
    ).then((song) => {
      const bpm = song.tempo[0]?.bpm;
      if (!(Math.abs(bpm - 100) <= 2)) throw new Error(`Storm’s tempo is ${bpm}, not the melody’s 100`);
    });
    // the studio has it open, its reply there
    await page.locator('.control-bar .btn.title', { hasText: 'Storm' }).first().waitFor();
    if ((await songTracks(id)).join() !== before.join()) throw new Error('the song the request came from changed');
    await page.close();
  },

  /**
   * A take for the terminal: `holo voice --record --seconds 9` (the real command, with the runner's home,
   * where the stand-in speech engine is) asks the open studio; its bar records, saying it's for the
   * terminal, and stops by itself; the terminal gets the take and splits it: the words, the melody, the
   * take and the melody kept with --out. The in-app agent has no part in it.
   */
  async voiceTerminal({ ctx, id }) {
    const page = await open(ctx, id);
    const out = join(scratch, 'voice-terminal');
    let said = '';
    let errors = '';
    const cli = spawn(
      process.execPath,
      [...NODE, 'packages/cli/src/main.ts', 'voice', '--record', '--seconds', '9', '--out', out, '--json'],
      {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: join(scratch, 'home'), LANG: 'C.UTF-8', HOLO_URL: base },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    cli.stdout.on('data', (d) => (said += d));
    cli.stderr.on('data', (d) => (errors += d));
    const ended = new Promise((ok) => cli.once('exit', ok));
    const strip = page.locator('.voice-strip');
    await strip.locator('.voice-for', { hasText: 'For the terminal' }).waitFor();
    await strip.locator('.voice-time', { hasText: /^0:0\d \/ 0:09$/ }).waitFor();
    // (it stops by itself at 9 s)
    await strip.waitFor({ state: 'detached', timeout: 20_000 });
    await page.locator('.bar-note', { hasText: 'The take went to the terminal' }).waitFor();
    const code = await Promise.race([ended, sleep(60_000).then(() => 'still running')]);
    if (code !== 0) throw new Error(`holo voice --record ended ${code}: ${errors.trim().split('\n').at(-1)}`);
    const split = JSON.parse(said);
    if (split.text !== SAID) throw new Error(`the terminal heard “${split.text}”`);
    // (the tune's eight notes, give or take one: on a busy machine the fake microphone can drop a moment
    // and split a note in two; `voice` asks for exactly eight)
    const notes = split.melodies?.[0]?.notes ?? 0;
    if (split.melodies?.length !== 1 || notes < 7 || notes > 9)
      throw new Error(`the terminal found ${split.melodies?.length} melodies (${notes} notes)`);
    for (const f of ['Take.wav', 'Melody 1.wav']) if (!existsSync(join(out, f))) throw new Error(`--out kept no ${f}`);
    await page.close();

    // a studio with no agent at all (a browser never paired): its bar records for the terminal all the same
    const bare = await ctx.browser().newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const plain = await bare.newPage();
      await plain.goto(`${base}/?project=${id}`);
      await plain.getByRole('button', { name: 'Start the studio' }).click();
      await plain.locator('.track-row').first().waitFor();
      const again = spawn(
        process.execPath,
        [...NODE, 'packages/cli/src/main.ts', 'voice', '--record', '--seconds', '3', '--json'],
        {
          cwd: root,
          env: { PATH: process.env.PATH, HOME: join(scratch, 'home'), LANG: 'C.UTF-8', HOLO_URL: base },
          stdio: 'ignore',
        },
      );
      const done = new Promise((ok) => again.once('exit', ok));
      await plain.locator('.bar .voice-strip .voice-for').waitFor();
      if (await plain.getByRole('button', { name: 'Speak a request' }).count())
        throw new Error('a studio with no agent offers the mic for requests');
      const code = await Promise.race([done, sleep(30_000).then(() => 'still running')]);
      if (code !== 0) throw new Error(`holo voice --record ended ${code} with no agent in the studio`);
    } finally {
      await bare.close();
    }
  },

  /**
   * Another device in step: a phone (a device of its own, let in from this one) with another song open
   * has Songs open as this device asks on its song: the ring turns on that song's row there, and once
   * the request has replied with no device showing it, the dot is on it instead. Reloaded, the phone
   * still has the dot (the host says so as it connects); the reply read on this device, it goes there.
   */
  async otherDevice({ ctx, id, token }) {
    const title = (await api(`/api/projects/${id}`)).title;
    const { songs: songsOnThePhone, row, sign, close } = await aPhone(ctx, token, title);
    try {
      if (await row().locator('.song-sign').count())
        throw new Error('the song showed the agent at work on the phone before anything was asked');

      // asked here; this page goes as the request works (no device shows its conversation)
      const desk = await open(ctx, id);
      await ask(desk, 'standin: wait 4000; track_add {"name": "Keys"}; finish Added keys');
      await sign('The agent is at work on this song').waitFor();
      await desk.close();
      await sign('A reply is waiting on this song').waitFor({ timeout: 30_000 });

      // the phone opened afresh: the host says the reply waits
      await songsOnThePhone();
      await sign('A reply is waiting on this song').waitFor();

      // read here: no dot for it on the phone any more
      const back = await open(ctx, id);
      await back.locator('.cb-bar').first().click();
      await back.locator('.talk-page .reply', { hasText: 'Added keys' }).waitFor();
      await row().locator('.song-sign').waitFor({ state: 'detached' });
      await back.close();
    } finally {
      await close();
    }
  },

  /**
   * Away from this device: asked here, with the conversation open on this page while you're at it, the
   * reply is read as it comes, and the phone keeps no dot for it. Asked again and then left alone (the
   * page's clock moved on two minutes with no touch, click or key), the reply that lands on the open
   * page isn't read for you: the phone shows the dot on the song, and so does this page's own button,
   * until the pointer moves here; then it goes on both.
   */
  async walkedAway({ ctx, id, token }) {
    const title = (await api(`/api/projects/${id}`)).title;
    // (the button's dot is for any song's reply: those other checks left waiting are read first)
    for (const p of await api('/api/projects'))
      await api('/api/agent/seen', { method: 'POST', token, body: { project: p.id } });
    const { sign, row, close } = await aPhone(ctx, token, title);
    try {
      const desk = await ctx.newPage();
      desk.setDefaultTimeout(15_000);
      // (the page's clock, to move on two minutes; it runs as it would until then)
      await desk.clock.install();
      await desk.goto(`${base}/?project=${id}`);
      await desk.getByRole('button', { name: 'Start the studio' }).click();
      await desk.locator('.track-row').first().waitFor();
      const waiting = desk.locator('.cb-bar.done, .cb-bar.busy.done');

      // at this device: read as it lands, no dot here or on the phone
      await ask(desk, 'standin: wait 3000; track_add {"name": "Keys"}; finish Added keys');
      await sign('The agent is at work on this song').waitFor();
      await desk.locator('.talk-page .reply', { hasText: 'Added keys' }).waitFor({ timeout: 30_000 });
      await row().locator('.song-sign').waitFor({ state: 'detached' });
      if (await waiting.count()) throw new Error('a reply read as it landed left a dot on its own page');

      // asked again (at length: the conversation scrolls to its foot as the reply lands, and the page's
      // own scrolling isn't you there), then left alone with it open: the reply waits on both
      const long = 'A pad under the chorus that fades out with the last bar, quiet enough to sit behind the keys. ';
      await ask(desk, `${long.repeat(30).trim()}\nstandin: wait 6000; track_add {"name": "Pad"}; finish Added a pad`);
      await sign('The agent is at work on this song').waitFor();
      await desk.clock.fastForward('02:05');
      await sign('A reply is waiting on this song').waitFor({ timeout: 30_000 });
      await desk.locator('.talk-page .reply', { hasText: 'Added a pad' }).waitFor();
      const scrolls = await desk.locator('.talk-page .reply', { hasText: 'Added a pad' }).evaluate((el) => {
        for (let p = el.parentElement; p; p = p.parentElement)
          if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollTop > 0) return true;
        return false;
      });
      if (!scrolls) throw new Error('the long reply never made its conversation scroll');
      await waiting.first().waitFor();

      // back at the desk: the pointer moves, and the reply is read there and gone from the phone
      await desk.mouse.move(400, 300);
      await desk.mouse.move(420, 320);
      await row().locator('.song-sign').waitFor({ state: 'detached' });
      await waiting.first().waitFor({ state: 'detached' });
      await desk.close();
    } finally {
      await close();
    }
  },

  /**
   * The open song moved to the bin from Songs: a new, empty song opens in its place (Songs still open,
   * the new one its open song); another studio with the song open says it went and opens one too; and
   * the song stays in the bin (no studio's save brings it back).
   */
  async binOpen({ ctx, id }) {
    const title = (await api(`/api/projects/${id}`)).title;
    const here = await open(ctx, id);
    const other = await ctx.browser().newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const there = await other.newPage();
      await there.goto(`${base}/?project=${id}`);
      await there.getByRole('button', { name: 'Start the studio' }).click();
      await there.locator('.track-row').first().waitFor();
      const untitled = async () => (await api('/api/projects')).filter((p) => p.title === 'Untitled').length;
      const before = await untitled();
      await here.locator('button[title^="Songs"]:visible, button[aria-label^="Songs"]:visible').first().click();
      // (from its row in the list, not the open song's card over it)
      await here
        .locator('.song-row')
        .getByRole('button', { name: `More for ${title}` })
        .first()
        .click();
      await here.getByRole('menuitem', { name: 'Move to the bin' }).click();
      await here.locator('.song-asking').getByRole('button', { name: 'Move' }).click();
      // here: an empty song in its place, Songs still open on it
      await here.locator('.control-bar .btn.title', { hasText: 'Untitled' }).first().waitFor();
      await here.locator('.dialog.songs').waitFor();
      // there: said so, and an empty song too
      await there.locator('.toast', { hasText: `“${title}” was moved to the bin on another device` }).waitFor();
      await there.locator('.control-bar .btn.title', { hasText: 'Untitled' }).first().waitFor();
      if ((await untitled()) !== before + 2) throw new Error('the two studios didn’t each open one new song');
      // and it stays in the bin
      await sleep(2000);
      if ((await api('/api/projects')).some((p) => p.id === id)) throw new Error('the song came back out of the bin');
    } finally {
      await other.close();
    }
    await here.close();
  },

  /**
   * The agent freezes a track (rendered on the host, frozen to its render through the studio), edits it
   * (it plays live, out of date), and freezes it again: the studio shows it frozen, and the song on the
   * host has it frozen to its second render, current, the first let go of.
   */
  async freeze({ ctx, id }) {
    const page = await open(ctx, id);
    await ask(
      page,
      'standin: track_add {"name": "Glass", "instrument": "synth:Soft Keys"}; notes_write {"track": "Glass", "at": "1", "notes": "C4:2 E4:2"}; track_set {"track": "Glass", "freeze": true}; notes_write {"track": "Glass", "at": "2", "notes": "G4:1"}; track_set {"track": "Glass", "freeze": true}; finish Froze Glass',
    );
    await page.locator('.talk-page .reply', { hasText: 'Froze Glass' }).waitFor({ timeout: 120_000 });
    await page.locator('.track-row .chip.freeze.fresh').waitFor();
    await until(
      'the song on the host never had Glass frozen to its second render, current, the first let go of',
      async () => {
        const song = await api(`/api/projects/${id}`);
        const glass = song.tracks.find((t) => t.name === 'Glass');
        const renders = (song.files ?? []).filter((f) => f.name === 'Glass (frozen).wav');
        // (the first render let go of with the refreeze: only the second is listed)
        return (
          renders.length === 1 && glass?.frozen?.file === renders[0]?.id && frozenState(song, glass.id) === 'fresh'
        );
      },
      30_000,
    );
    await page.close();
  },

  /** The studio goes while the request works: the change is saved on the host, and is there on return. */
  async away({ ctx, id, token }) {
    const page = await open(ctx, id);
    await ask(page, 'standin: wait 2500; track_add {"name": "Strings"}; finish Added strings while you were away');
    await page.locator('.talk-page .status').first().waitFor();
    await page.close();
    // (the host gives a studio that went with its page in view a quarter of a minute to come back)
    await until(
      'the request never ended with its studio away',
      async () => (await api(`/api/agent/threads/${id}`, { token })).thread?.turns.at(-1)?.state === 'done',
      60_000,
    );
    if (!(await songTracks(id)).includes('Strings'))
      throw new Error('the change made while away isn’t in the song on the host');
    const back = await open(ctx, id);
    await track(back, 'Strings').waitFor();
    await back.locator('.cb-bar').first().click();
    await back.locator('.talk-page', { hasText: 'Added strings while you were away' }).waitFor();
    await back.close();
  },

  /** The browser reloads the page: what was typed, a request it hadn't sent yet, and the studio's place come back. */
  async reload({ ctx, id, token }) {
    const typed = 'standin: track_add {"name": "Bass"}; finish Added a bass';
    const requests = '**/api/agent/requests';
    const bar = async (page) => {
      if (!(await page.locator('.talk-page').count())) await page.locator('.cb-bar').first().click();
      await field(page).waitFor();
    };
    const send = (page) => page.locator('.talk-page .field-send[title^="Ask the agent"]').click();
    const again = async (page) => {
      await page.reload();
      await page.getByRole('button', { name: 'Start the studio' }).click();
      await page.locator('.track-row').first().waitFor();
    };
    const turns = async () => (await api(`/api/agent/threads/${id}`, { token })).thread?.turns ?? [];
    // what the page sends there gets no answer until the page has gone: with `reaches`, the host has it
    // all the same; without, it never does (`only`: just the requests made that way)
    let gone = () => {};
    let holding = '';
    const hold = async (page, where, reaches, only = null) => {
      holding = where;
      const held = new Promise((ok) => {
        gone = ok;
      });
      await page.route(where, async (route) => {
        if (only && route.request().method() !== only) return route.continue();
        if (reaches) await route.fetch().catch(() => {});
        await held;
        await route.abort().catch(() => {});
      });
    };
    const letGo = async (page) => {
      gone();
      await page.unroute(holding);
    };
    const page = await open(ctx, id);

    // typed, and the bar closed to look at the studio: there when it opens again. A command run from
    // the field takes what found it
    await bar(page);
    await field(page).fill(typed);
    await field(page).press('Escape');
    await page.locator('.talk-page').waitFor({ state: 'detached' });
    await bar(page);
    await until('what was typed went with the bar closing', async () => (await field(page).inputValue()) === typed);
    await field(page).fill('metronome');
    await page.locator('.talk-page [role=option]', { hasText: 'Metronome' }).first().click();
    await page.locator('.talk-page').waitFor({ state: 'detached' });
    await bar(page);
    if ((await field(page).inputValue()) !== '') throw new Error('a command’s name stayed in the field after it ran');

    // typed and not sent, and the page goes: back in the field
    await field(page).fill(typed);
    await again(page);
    await bar(page);
    await until('what was typed didn’t come back', async () => (await field(page).inputValue()) === typed);

    // sent, and the page goes before the host has it: its words are back, the field says why, and the
    // host was never asked
    await hold(page, requests, false);
    await send(page);
    await until('the field kept the request it sent', async () => (await field(page).inputValue()) === '');
    await again(page);
    await letGo(page);
    await bar(page);
    await until(
      'a request the host never got didn’t come back',
      async () => (await field(page).inputValue()) === typed,
    );
    await page.locator('.talk-page .bar-note', { hasText: 'wasn’t sent before the page reloaded' }).waitFor();
    if ((await turns()).length) throw new Error('the host has a request the page never sent');
    await send(page);
    await page.locator('.talk-page .reply', { hasText: 'Added a bass' }).waitFor();
    await track(page, 'Bass').waitFor();

    // sent, and the page goes after the host has it (its answer never read): it isn't offered again
    const second = 'standin: track_add {"name": "Strings"}; finish Added strings';
    await hold(page, requests, true);
    await field(page).fill(second);
    await send(page);
    await until('the host never got the request', async () => (await turns()).some((t) => t.request === second));
    await again(page);
    await letGo(page);
    await bar(page);
    await page.locator('.talk-page .reply', { hasText: 'Added strings' }).waitFor();
    await track(page, 'Strings').waitFor();
    if ((await field(page).inputValue()) !== '') throw new Error('a request the host had was put back in the field');
    if ((await turns()).filter((t) => t.request === second).length !== 1)
      throw new Error('a request the host had was sent again');

    // the studio's place: the selected track and the playhead are where they were
    await track(page, 'Bass').click();
    await page.evaluate(() => document.activeElement?.blur());
    for (let i = 0; i < 3; i++) await page.keyboard.press('.');
    const position = async () => (await page.locator('.value.pos').first().textContent())?.trim();
    // (three bars on: bar 4)
    const at = await until('the playhead didn’t move to try the reload', async () => {
      const now = await position();
      return now && /^4\b/.test(now) ? now : null;
    });
    // (kept a moment after a move)
    await sleep(600);
    await again(page);
    await until(`the playhead wasn’t back at ${at}`, async () => (await position()) === at);
    await page.locator('.track-row.selected div.name[title="Bass"]').waitFor();

    // work the host never got (the page goes before it's saved): it's back, what was selected in it is
    // selected again, and it's saved now
    await hold(page, `**/api/projects/${id}`, false, 'PUT');
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+Alt+n');
    await page.locator('.track-row.selected div.name[title="Soft Keys"]').waitFor();
    await sleep(600);
    if ((await songTracks(id)).includes('Soft Keys')) throw new Error('the host has a change that was held back');
    await again(page);
    await letGo(page);
    await page.locator('.track-row.selected div.name[title="Soft Keys"]').waitFor();
    await until('work brought back after a reload was never saved', async () =>
      (await songTracks(id)).includes('Soft Keys'),
    );
    await until(`the playhead wasn’t still at ${at}`, async () => (await position()) === at);
    await page.close();
  },

  /** The field's own button picks the files that go with a request, on a computer and a touch screen. */
  async attach({ ctx, id, token, device }) {
    // a 2 × 2 picture, and a few words
    const picture = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC',
      'base64',
    );
    const files = [
      { name: 'page.png', mimeType: 'image/png', buffer: picture },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('slower in the bridge') },
    ];
    // a computer has it too (with no mouse to drop a file with), reached from the field by Tab
    const desk = await open(ctx, id);
    await desk.locator('.cb-bar').first().click();
    await field(desk).waitFor();
    const clip = desk.locator('.talk-page').getByRole('button', { name: 'Attach a file' });
    await clip.waitFor();
    // (the field takes the keys back as the song's conversation comes in: tried again until that's done)
    await until('Tab from the field doesn’t reach the paperclip', async () => {
      await field(desk).focus();
      await desk.keyboard.press('Tab');
      return clip.evaluate((el) => el === document.activeElement);
    });
    // (Enter pressed on the paperclip itself, so nothing taking the keys in between sends it to the field)
    const [picked] = await Promise.all([desk.waitForEvent('filechooser'), clip.press('Enter')]);
    if (!picked.isMultiple()) throw new Error('a computer’s chooser takes one file only');
    await picked.setFiles(files);
    await until(
      'the files picked on a computer aren’t in the field',
      async () => (await desk.locator('.talk-page .field .att').count()) === 2,
    );
    // (taken off again, so nothing goes with the requests after this one)
    await field(desk).focus();
    await desk.keyboard.press('Backspace');
    await desk.keyboard.press('Backspace');
    await until(
      'the files picked didn’t come off',
      async () => !(await desk.locator('.talk-page .field .att').count()),
    );
    await desk.close();

    // a phone, as the same device
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await phone.addInitScript(
      ([t, d]) => {
        try {
          localStorage.setItem('holo:agent-token', t);
          localStorage.setItem('holo:agent-device', d);
        } catch {
          // (a document with no storage of its own)
        }
      },
      [token, device.id],
    );
    try {
      const page = await phone.newPage();
      page.setDefaultTimeout(15_000);
      const thrown = [];
      page.on('pageerror', (e) => thrown.push(e.message));
      await page.goto(`${base}/?project=${id}`);
      await page.getByRole('button', { name: 'Start the studio' }).tap();
      await page.locator('.track-row').first().waitFor();
      await page.locator('button[aria-label^="Commands"]:visible').first().tap();
      await field(page).waitFor();
      const button = page.locator('.talk-page').getByRole('button', { name: 'Attach a file' });
      await button.waitFor();
      // the button opens the device's chooser, for any number of files
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.tap()]);
      if (!chooser.isMultiple()) throw new Error('the chooser takes one file only');
      await chooser.setFiles(files);
      const chips = page.locator('.talk-page .field .att');
      await until('the files picked aren’t in the field', async () => (await chips.count()) === 2);
      // one HO[LO] doesn't take is turned away, and the field says why
      const [again] = await Promise.all([page.waitForEvent('filechooser'), button.tap()]);
      await again.setFiles([{ name: 'clip.mov', mimeType: 'video/quicktime', buffer: Buffer.from('not taken') }]);
      await page.locator('.talk-page .bar-note', { hasText: 'can’t go with a request' }).waitFor();
      if ((await chips.count()) !== 2) throw new Error('a file HO[LO] doesn’t take went in the field');
      // sent: both go with the request
      const sent = page.waitForRequest((r) => r.url().endsWith('/api/agent/requests') && r.method() === 'POST');
      await field(page).fill('standin: finish Read them both');
      await page.locator('.talk-page .field-send[title^="Ask the agent"]').tap();
      const went = (await sent).postDataJSON();
      if (went.attachments?.length !== 2)
        throw new Error(`the request went with ${went.attachments?.length ?? 0} files, not the 2 picked`);
      await page.locator('.talk-page .reply', { hasText: 'Read them both' }).waitFor();
      if (await chips.count()) throw new Error('the files stayed in the field after they were sent');
      if (thrown.length) throw new Error(`the page threw: ${thrown[0]}`);
    } finally {
      await phone.close();
    }
  },

  /** A request that fails in passing is tried again: it carries on, as one exchange and one undo step. */
  async again({ ctx, id }) {
    const page = await open(ctx, id);
    await ask(
      page,
      'standin: track_add {"name": "Bass"}; fail-once The service is overloaded; track_add {"name": "Strings"}; finish Added a bass and strings',
    );
    await page.locator('.talk-page .reply', { hasText: 'The service is overloaded' }).waitFor();
    await track(page, 'Bass').waitFor();
    await page.locator('.talk-page button', { hasText: 'Try again' }).click();
    await page.locator('.talk-page .reply', { hasText: 'Added a bass and strings' }).waitFor();
    await track(page, 'Strings').waitFor();
    if (await page.locator('.talk-page .reply', { hasText: 'The service is overloaded' }).count())
      throw new Error('the go that failed still shows beside the one that carried it on');
    if (await page.locator('.talk-page button', { hasText: 'Try again' }).count())
      throw new Error('Try again is still offered after the request finished');
    // the whole request is one step: what both goes changed goes with one Undo
    await page.locator('button[aria-label="Undo"]').first().click();
    await track(page, 'Strings').waitFor({ state: 'detached' });
    await track(page, 'Bass').waitFor({ state: 'detached' });
    await page.close();
  },

  /** A request its harness's limit refused says so, with when it starts again, and isn't offered again as it is. */
  async usage({ ctx, id }) {
    const page = await open(ctx, id);
    await ask(page, 'standin: limit 7200');
    await page
      .locator('.talk-page .reply-after', {
        hasText: /Claude Code is out of usage: its limit starts again in (2 h|1 h 5\d min)\./,
      })
      .waitFor();
    if (await page.locator('.talk-page button', { hasText: 'Try again' }).count())
      throw new Error('Try again is offered for a request that’s out of usage');
    await page.close();
  },

  /** The conversation carries over when the harness changes, and each harness is told what it needs of it. */
  async move({ ctx, id, token }) {
    const use = (harness, model = '', effort = '') =>
      api('/api/agent/settings', { method: 'PUT', token, body: { harness, model, effort } });
    const said = (page, text) => page.locator('.talk-page .talk.newest .reply', { hasText: text }).waitFor();
    const page = await open(ctx, id);
    try {
      await ask(page, 'standin: track_add {"name": "Bass"}; finish Added a bass');
      await said(page, 'Added a bass');
      // another harness from here on: it never saw the conversation, and is told all of it
      await use('codex');
      await ask(page, 'standin: recall');
      await said(page, 'Told: The conversation so far, The song now. Turns in the record: 1.');
      // (one conversation still: the first exchange is there above it)
      await page.locator('.talk-page .talk-turn', { hasText: 'Added a bass' }).waitFor();
      // back to the first: its own session carried on, told what happened without it
      await use('claude', 'opus', 'low');
      await ask(page, 'standin: recall');
      await said(page, 'Told: Since you were last here. Turns in the record: 1.');
      if ((await page.locator('.talk-page .talk-turn').count()) !== 2)
        throw new Error('the conversation didn’t keep its two earlier exchanges across the harnesses');
    } finally {
      await use('claude', 'opus', 'low');
    }
    await page.close();
  },

  /** Out of usage, the request is carried on with another harness picked on the page: the song's own from then on. */
  async choose({ ctx, id, token }) {
    const page = await open(ctx, id);
    const newest = (text) => page.locator('.talk-page .talk.newest .reply', { hasText: text }).waitFor();
    const line = (text) => runsWith(page, text);
    const host = async () => {
      const { harness, model, effort } = await api('/api/agent/settings', { token });
      return JSON.stringify({ harness, model, effort });
    };
    const before = await host();
    await ask(page, 'standin: track_add {"name": "Bass"}; finish Added a bass');
    await newest('Added a bass');
    await line(/^Claude Code · Opus · low/);
    // Claude Code's account runs out: no Try again, but another harness is ready
    await ask(page, 'standin: limit 7200 claude; recall');
    await page.locator('.talk-page .reply-after', { hasText: 'Claude Code is out of usage' }).waitFor();
    if (await page.locator('.talk-page button', { hasText: 'Try again' }).count())
      throw new Error('Try again is offered for a request that’s out of usage');
    await line(/^Claude Code · Opus · low · Used up, resets in /);
    await page.locator('.talk-page button', { hasText: 'Continue with…' }).click();
    const chooser = page.locator('.talk-page .talk-choose');
    const picked = await chooser.locator('.talk-choose-seg .btn.on').textContent();
    if (picked?.trim() !== 'Codex')
      throw new Error(`the chooser picked ${picked?.trim() ?? 'nothing'} ahead, not Codex`);
    if (await chooser.locator('.talk-choose-seg .btn', { hasText: 'Claude Code' }).count())
      throw new Error('the chooser offers the harness that just ran out of usage');
    await chooser.locator('.btn.primary', { hasText: 'Continue' }).click();
    // carried on by Codex, which is told the conversation so far; one exchange for the one request
    await newest('Told: The conversation so far, The song now. Turns in the record: 2.');
    if (await page.locator('.talk-page .reply-after', { hasText: 'out of usage' }).count())
      throw new Error('the go that ran out of usage still shows beside the one that carried it on');
    await line(/^This song: Codex/);
    await page.locator('.talk-page .talk-moved', { hasText: /^Continued with Codex/ }).waitFor();
    if ((await host()) !== before) throw new Error(`the host’s own choice changed: ${before} is now ${await host()}`);
    const choice = (await api(`/api/agent/threads/${id}`, { token })).choice;
    if (choice?.harness !== 'codex') throw new Error(`the song’s own choice is ${JSON.stringify(choice)}`);
    // its next request runs with Codex too, in the session it now has
    await ask(page, 'standin: recall');
    await newest('Told: Since your last reply.');
    // back to what Settings says, from the bar's command
    await field(page).fill('continue this conversation');
    await page.locator('.talk-page [role=option]', { hasText: 'Continue this conversation with…' }).first().click();
    await chooser.locator('.talk-choose-seg .btn', { hasText: 'As in Settings' }).click();
    await chooser.locator('.btn.primary', { hasText: 'Use for this song' }).click();
    await line(/^Claude Code · Opus · low/);
    if ((await api(`/api/agent/threads/${id}`, { token })).choice !== null)
      throw new Error('the song still has its own choice after going back to Settings’');
    await page.close();
  },

  /** The field's picker: what's picked in its menu is the song's own at once; Stop stays in reach while the next is typed. */
  async picker({ ctx, id, token, device }) {
    const page = await open(ctx, id);
    const choice = async () => (await api(`/api/agent/threads/${id}`, { token })).choice;
    const pick = page.locator('.talk-page .runs-pick');
    const menu = page.locator('.runs-menu');
    // (a request first: its account's limits are then as that says them, not used up as an earlier check left them)
    await ask(page, 'standin: finish Ready');
    await page.locator('.talk-page .talk.newest .reply', { hasText: 'Ready' }).waitFor();
    await runsWith(page, /^Claude Code · Opus · low(?! · Used up)/);
    // another effort: kept for the song, the menu still open for more
    await pick.click();
    await menu.getByRole('combobox', { name: 'Effort' }).selectOption('high');
    await runsWith(page, /^This song: Claude Code · Opus · high/);
    await until('the effort picked never reached the host', async () => (await choice())?.effort === 'high');
    // another harness
    await menu.locator('.runs-row', { hasText: 'Codex' }).click();
    await runsWith(page, /^This song: Codex/);
    await until('the harness picked never reached the host', async () => (await choice())?.harness === 'codex');
    // Escape closes the menu, not the page, and the picker has the keys again
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    if (!(await page.locator('.talk-page').count())) throw new Error('Escape in the menu closed the page');
    if (!(await pick.evaluate((el) => el === document.activeElement))) throw new Error('the picker lost the keys');
    // and back to what Settings says
    await pick.click();
    await menu.locator('.runs-row', { hasText: 'As in Settings' }).click();
    await runsWith(page, /^Claude Code · Opus · low/);
    await until('the song kept its own choice', async () => (await choice()) === null);
    await page.keyboard.press('Escape');
    // while one works the picker rests, and Stop stays beside Send as the next is typed
    await ask(page, 'standin: wait 20000; finish Never said');
    const stop = page.locator('.talk-page .field-stop');
    await stop.waitFor();
    if (!(await pick.isDisabled())) throw new Error('what it runs with can be changed while a request works');
    await field(page).fill('and then the harp');
    if (!(await page.locator('.talk-page .field-send').isEnabled()))
      throw new Error('Send is off while a request works');
    await stop.click();
    await stop.waitFor({ state: 'detached' });
    if ((await field(page).inputValue()) !== 'and then the harp') throw new Error('Stop took what was being typed');
    if (await pick.isDisabled()) throw new Error('the picker still rests after Stop');
    await field(page).fill('');
    await page.close();

    // a phone's is a sheet: put away with Done, with a swipe down, and with a tap over it, the page staying
    const phones = await ctx.browser().newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    await phones.addInitScript(
      ([t, d]) => {
        try {
          localStorage.setItem('holo:agent-token', t);
          localStorage.setItem('holo:agent-device', d);
        } catch {
          // (a document with no storage of its own)
        }
      },
      [token, device.id],
    );
    try {
      const phone = await phones.newPage();
      phone.setDefaultTimeout(15_000);
      await phone.goto(`${base}/?project=${id}`);
      await phone.getByRole('button', { name: 'Start the studio' }).tap();
      await phone.locator('.track-row').first().waitFor();
      await phone.locator('button[aria-label^="Commands"]:visible').first().tap();
      const sheet = phone.locator('.runs-menu.sheet');
      const touch = await phones.newCDPSession(phone);
      const ways = {
        Done: () => sheet.getByRole('button', { name: 'Done' }).tap(),
        'a swipe down': async () => {
          const r = await sheet.boundingBox();
          const send = (type, y) =>
            touch.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x: 120, y }] });
          await send('touchStart', r.y + 60);
          for (let i = 1; i <= 8; i++) await send('touchMove', r.y + 60 + i * 30);
          await send('touchEnd', null);
        },
        'a tap over it': async () => {
          const r = await sheet.boundingBox();
          await phone.touchscreen.tap(195, r.y - 40);
        },
      };
      for (const [way, close] of Object.entries(ways)) {
        await phone.locator('.runs-pick').tap();
        await sheet.waitFor();
        await phone.waitForTimeout(250);
        await close();
        await sheet.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {
          throw new Error(`${way} didn’t put the picker’s sheet away`);
        });
        if (!(await phone.locator('.talk-page').count())) throw new Error(`${way} closed the page with the sheet`);
      }
    } finally {
      await phones.close();
    }
  },

  /**
   * An API key added in Settings › Agent, used, run out of credit: the reply says so, and the request is
   * carried on with the same harness's plan from the chooser. The key is kept on the runner's computer only.
   */
  async key({ ctx, id, token }) {
    // made up, built from parts: as an Anthropic key looks
    const made = ['sk-ant-api03', 'c'.repeat(24), 'Qx4F'].join('-');
    const page = await open(ctx, id);
    const newest = (text) => page.locator('.talk-page .talk.newest .reply', { hasText: text }).waitFor();
    const line = (text) => runsWith(page, text);
    try {
      // a request on the plan first (its account's limits as a run on it says them: an earlier check's
      // "limit" has since passed)
      await ask(page, 'standin: finish Ready on the plan');
      await newest('Ready on the plan');
      // Settings › Agent: Claude Code's key, added on its line and used
      await page.locator('button[title^="Settings"], button[aria-label^="Settings"]').first().click();
      await page.getByRole('tab', { name: 'Agent' }).click();
      // (every harness starts folded)
      await page.getByRole('button', { name: 'More of Claude Code' }).click();
      await page.getByRole('button', { name: 'Add an Anthropic API key' }).click();
      await page.locator('.harness-key-add input.harness-key-input').fill(made);
      await page.locator('.harness-key-add button[type="submit"]').click();
      await page.locator('.harness-key', { hasText: '…Qx4F' }).waitFor();
      await page.locator('.harness-uses .btn', { hasText: 'API key' }).click();
      await page.locator('.harness-uses .btn.on', { hasText: 'API key' }).waitFor();
      await page.keyboard.press('Escape');
      // kept on the runner's computer, nowhere in HO[LO]'s data
      const kept = join(scratch, 'home', '.local', 'share', 'holo', 'agent-keys.json');
      if (!readFileSync(kept, 'utf8').includes(made)) throw new Error('the key isn’t kept on the runner’s computer');
      for (const f of readdirSync(data, { recursive: true, withFileTypes: true }))
        if (f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(made.slice(8, 30)))
          throw new Error(`the key is in HO[LO]’s data: ${f.name}`);
      // a request on the key, which runs out of credit
      await ask(page, 'standin: credit; track_add {"name": "Keys"}; finish Added keys on the plan');
      await page
        .locator('.talk-page .reply-after', {
          hasText: 'Claude Code’s API key is out of credit: add credit at Anthropic, or carry on with something else.',
        })
        .waitFor();
      await line(/^Claude Code · API key · Opus · low · Out of credit/);
      if (await page.locator('.talk-page button', { hasText: 'Try again' }).count())
        throw new Error('Try again is offered for a key out of credit');
      // carried on with its plan: the same harness picked ahead, the key greyed
      await page.locator('.talk-page button', { hasText: 'Continue with…' }).click();
      const chooser = page.locator('.talk-page .talk-choose');
      const on = await chooser.locator('.talk-choose-seg .btn.on, .talk-choose-auth .btn.on').allTextContents();
      if (on.join(', ') !== 'Claude Code, Its plan')
        throw new Error(`the chooser picked ${on.join(', ') || 'nothing'} ahead, not Claude Code on its plan`);
      if (!(await chooser.locator('.talk-choose-auth .btn', { hasText: 'API key' }).isDisabled()))
        throw new Error('the chooser offers the key that just ran out of credit');
      await chooser.locator('.btn.primary', { hasText: 'Continue' }).click();
      await newest('Added keys on the plan');
      // (one exchange for the one request: the go on the key doesn't show beside the one that carried it on)
      if (await page.locator('.talk-page .reply-after', { hasText: 'out of credit' }).count())
        throw new Error('the go that ran out of credit still shows beside the one that carried it on');
      await line(/^This song: Claude Code · Opus · low/);
      const choice = (await api(`/api/agent/threads/${id}`, { token })).choice;
      if (choice?.auth !== 'plan') throw new Error(`the song’s own choice is ${JSON.stringify(choice)}`);
      if (!(await songTracks(id)).includes('Keys')) throw new Error('the request carried on didn’t add its track');
    } finally {
      await api('/api/agent/harnesses/claude/key', { method: 'DELETE', token }).catch(() => undefined);
      await api('/api/agent/settings', { method: 'PUT', token, body: { auths: { claude: 'plan' } } });
    }
    await page.close();
  },

  /**
   * A first install's case: Settings names no harness (whichever is ready: Claude Code here), and Claude
   * Code is on its plan, signed out, with a personal API key added. A request isn't run on the key nobody
   * chose; Continue with… under it offers Claude Code on its key, picked ahead, which carries it on.
   */
  async planOut({ ctx, id, token }) {
    // made up, built from parts: as a personal Anthropic key (the Console's kind now) looks
    const made = ['sk-ant-usr', 'd'.repeat(66), 'e'.repeat(24), 'Zz9q'].join('-');
    const out = join(scratch, 'home', '.standin-signed-out');
    const claudeIs = (signedIn) => async () =>
      (await api('/api/agent/settings', { token })).harnesses.find((h) => h.id === 'claude')?.signedIn === signedIn;
    const page = await open(ctx, id);
    try {
      // Settings › Agent: no harness chosen, the personal key added on Claude Code's line, Uses its plan
      await api('/api/agent/settings', { method: 'PUT', token, body: { harness: null, auths: { claude: 'plan' } } });
      await page.locator('button[title^="Settings"], button[aria-label^="Settings"]').first().click();
      await page.getByRole('tab', { name: 'Agent' }).click();
      const line = page.locator('.agent-harness', { has: page.locator('.harness-name', { hasText: 'Claude Code' }) });
      if (!(await line.locator('.harness-uses').count()))
        await line.getByRole('button', { name: 'More of Claude Code' }).click();
      await line.getByRole('button', { name: 'Add an Anthropic API key' }).click();
      await line.locator('.harness-key-add input.harness-key-input').fill(made);
      await line.locator('.harness-key-add button[type="submit"]').click();
      await line.locator('.harness-key', { hasText: '…Zz9q' }).waitFor();
      // Look again: a ring turns in it until the runner has looked (its request held a moment, to be seen)
      await page.route('**/api/agent/harnesses/refresh', async (route) => {
        await new Promise((r) => setTimeout(r, 700));
        await route.continue();
      });
      await page.getByRole('button', { name: 'Look again' }).click();
      await page.locator('.agent-look[aria-busy="true"] .ring').waitFor();
      if (process.env.AGENT_CHECK_SHOTS)
        await page.screenshot({ path: join(process.env.AGENT_CHECK_SHOTS, 'look-again.png') });
      await page.getByRole('button', { name: 'Look again' }).waitFor();
      await page.unroute('**/api/agent/harnesses/refresh');
      await page.keyboard.press('Escape');
      // signed out (Look again, as Settings' button asks)
      writeFileSync(out, '');
      await api('/api/agent/harnesses/refresh', { method: 'POST', token });
      await until('Claude Code never read as signed out', claudeIs(false));
      // turned down, not run on the key
      await ask(page, 'standin: track_add {"name": "Signed out"}; finish Added it on the key');
      await page
        .locator('.talk-page .talk.newest .reply', {
          hasText: 'Claude Code is signed out: sign in, or use its API key, in Settings › Agent',
        })
        .waitFor();
      // Continue with…: Claude Code on its key picked ahead, its plan greyed
      await page.locator('.talk-page button', { hasText: 'Continue with…' }).click();
      const chooser = page.locator('.talk-page .talk-choose');
      const on = await chooser.locator('.talk-choose-seg .btn.on, .talk-choose-auth .btn.on').allTextContents();
      if (on.join(', ') !== 'Claude Code, API key')
        throw new Error(`the chooser picked ${on.join(', ') || 'nothing'} ahead, not Claude Code on its key`);
      if (!(await chooser.locator('.talk-choose-auth .btn', { hasText: 'Its plan' }).isDisabled()))
        throw new Error('the chooser offers the plan that’s signed out');
      await chooser.locator('.btn.primary', { hasText: 'Continue' }).click();
      await page.locator('.talk-page .talk.newest .reply', { hasText: 'Added it on the key' }).waitFor();
      await runsWith(page, /^This song: Claude Code · API key/);
      const choice = (await api(`/api/agent/threads/${id}`, { token })).choice;
      if (choice?.harness !== 'claude' || choice?.auth !== 'key')
        throw new Error(`the song’s own choice is ${JSON.stringify(choice)}`);
      if (!(await songTracks(id)).includes('Signed out'))
        throw new Error('the request carried on didn’t add its track');
    } finally {
      rmSync(out, { force: true });
      await api('/api/agent/harnesses/claude/key', { method: 'DELETE', token }).catch(() => undefined);
      await api('/api/agent/settings', {
        method: 'PUT',
        token,
        body: { harness: 'claude', model: 'opus', effort: 'low', auths: { claude: 'plan' } },
      });
      await api('/api/agent/harnesses/refresh', { method: 'POST', token }).catch(() => undefined);
      await until('Claude Code never read as signed in again', claudeIs(true));
    }
    await page.close();
  },

  /** Requests sent while one works wait their turn, start by themselves in order, and are held behind a failure. */
  async queue({ ctx, id, token }) {
    const turns = async () => (await api(`/api/agent/threads/${id}`, { token })).thread?.turns ?? [];
    const rows = (page) => page.locator('.talk-page .talk-queued');
    const page = await open(ctx, id);
    await ask(page, 'standin: wait 6000; track_add {"name": "Bass"}; finish Added a bass');
    await page.locator('.talk-page .status').first().waitFor();
    await ask(page, 'standin: track_add {"name": "Strings"}; finish Added strings');
    await ask(page, 'standin: track_add {"name": "Pad"}; finish Added a pad');
    await rows(page).nth(1).waitFor();
    if ((await rows(page).count()) !== 2) throw new Error('the two requests sent meanwhile aren’t listed as waiting');
    // the second moved up from its menu, then down again: the order the host has each time
    const order = async () => (await api(`/api/agent/threads/${id}`, { token })).queue.map((q) => q.text.slice(-5));
    for (const [n, item, want] of [
      [1, 'Move up', 'a pad,rings'],
      [0, 'Move down', 'rings,a pad'],
    ]) {
      await rows(page).nth(n).locator('button[aria-haspopup="menu"]').click();
      await page.getByRole('menuitem', { name: item }).click();
      await until(`${item} never changed the order`, async () => (await order()).join() === want);
      // (and the page shows it)
      const shown = async () => (await rows(page).locator('.you').allTextContents()).map((t) => t.slice(-5)).join();
      await until(`${item} never showed`, async () => (await shown()) === want);
    }
    // a menu left open goes as its request starts
    await rows(page).first().locator('button[aria-haspopup="menu"]').click();
    await page.locator('.menu').waitFor();
    await page.locator('.menu').waitFor({ state: 'detached', timeout: 20_000 });
    // each starts by itself when the one before it is done, in the order sent
    await page.locator('.talk-page .talk.newest .reply', { hasText: 'Added a pad' }).waitFor({ timeout: 30_000 });
    for (const name of ['Bass', 'Strings', 'Pad']) await track(page, name).waitFor();
    if (await rows(page).count()) throw new Error('requests still show as waiting after they ran');
    const done = (await turns()).map((t) => [t.reply, t.state]);
    if (
      JSON.stringify(done) !==
      JSON.stringify([
        ['Added a bass', 'done'],
        ['Added strings', 'done'],
        ['Added a pad', 'done'],
      ])
    )
      throw new Error(`the requests ran as ${JSON.stringify(done)}`);
    // behind one that fails they're held, until Send on the first
    await ask(page, 'standin: wait 2000; fail The service is overloaded');
    await page.locator('.talk-page .status').first().waitFor();
    await ask(page, 'standin: track_add {"name": "Organ"}; finish Added an organ');
    await rows(page).first().waitFor();
    await page.locator('.talk-page .reply', { hasText: 'The service is overloaded' }).waitFor();
    const send = page.locator('.talk-page .talk-queued button', { hasText: 'Send' });
    await send.waitFor();
    if ((await turns()).length !== 4) throw new Error('a held request started by itself');
    await send.click();
    await page.locator('.talk-page .talk.newest .reply', { hasText: 'Added an organ' }).waitFor();
    await track(page, 'Organ').waitFor();
    await page.close();
  },

  /** Out of usage till a time: asked to, the request carries on by itself once the limit has started again. */
  async reset({ ctx, id, token }) {
    const turns = async () => (await api(`/api/agent/threads/${id}`, { token })).thread?.turns ?? [];
    const page = await open(ctx, id);
    // (a limit that starts again in a few seconds: the stand-in goes on once that time has passed)
    const until = Math.floor(Date.now() / 1000) + 6;
    await ask(
      page,
      `standin: limit-until ${until} claude; track_add {"name": "Strings"}; finish Added strings after the reset`,
    );
    await page.locator('.talk-page .reply-after', { hasText: 'Claude Code is out of usage' }).waitFor();
    await page.locator('.talk-page button', { hasText: /^Carry on at \d\d:\d\d$/ }).click();
    await page.locator('.talk-page .reply-after', { hasText: /^It carries on by itself at \d\d:\d\d\.$/ }).waitFor();
    await page.locator('.talk-page button', { hasText: 'Don’t carry on' }).waitFor();
    const [out] = await turns();
    if (typeof out?.wait !== 'number') throw new Error('the host doesn’t say the request waits for its limit');
    // at that time (a moment after the limit starts again) it carries on, nobody pressing anything
    await page
      .locator('.talk-page .talk.newest .reply', { hasText: 'Added strings after the reset' })
      .waitFor({ timeout: 45_000 });
    await track(page, 'Strings').waitFor();
    const all = await turns();
    if (all.length !== 2 || all[1].continues !== out.job || all[1].state !== 'done')
      throw new Error(`the request that waited reads ${JSON.stringify(all.map((t) => [t.state, t.continues]))}`);
    if (await page.locator('.talk-page .reply-after').count())
      throw new Error('the go that ran out of usage still shows beside the one that carried it on');
    await page.close();
  },

  /** HO[LO] restarts under a working request, and under a reply that waits for an OK. */
  async restart({ ctx, id, token }) {
    const lastTurn = async () => (await api(`/api/agent/threads/${id}`, { token })).thread?.turns.at(-1);
    const turns = async () => (await api(`/api/agent/threads/${id}`, { token })).thread?.turns ?? [];
    const page = await open(ctx, id);
    // a request at work: HO[LO] is busy, so an update waits; stopped under it anyway, it says why,
    // and carries on by itself once the runner is back
    await ask(page, 'standin: wait 4000; track_add {"name": "Strings"}; finish Added strings after all');
    await until('the request never started', async () => ['waiting', 'running'].includes((await lastTurn())?.state));
    if ((await api('/api/health')).busy !== true) throw new Error('HO[LO] didn’t say it’s busy while a request worked');
    await restart(token);
    const [cut] = await turns();
    if (cut?.state !== 'failed' || !/restarted/.test(cut.error ?? ''))
      throw new Error(`the request cut short reads ${cut?.state}: ${cut?.error ?? 'no reason given'}`);
    const carried = await until(
      'the request cut short never carried on by itself',
      async () => {
        const all = await turns();
        return all.length === 2 && all[1].state === 'done' ? all[1] : null;
      },
      40_000,
    );
    if (carried.continues !== cut.job) throw new Error('the go that carried on isn’t the same request’s');
    if ((await api('/api/health')).busy !== false)
      throw new Error('HO[LO] still says it’s busy after the request ended');
    if ((await songTracks(id)).filter((name) => name === 'Strings').length !== 1)
      throw new Error(`the request carried on left ${JSON.stringify(await songTracks(id))}`);
    await page.reload();
    await page.getByRole('button', { name: 'Start the studio' }).click();
    await page.locator('.track-row').first().waitFor();
    await track(page, 'Strings').waitFor();
    await page.locator('.cb-bar').first().click();
    // one exchange for the one request: its reply, not the go that was cut short
    await page.locator('.talk-page .reply', { hasText: 'Added strings after all' }).waitFor();
    if (await page.locator('.talk-page', { hasText: 'HO[LO] restarted while it was working' }).count())
      throw new Error('the go that was cut short still shows beside the one that carried it on');

    // a reply that waits for an OK: its button is there after a restart
    await ask(
      page,
      'standin: ask_permission {"kind": "bounce", "detail": "To hear the mix"}; finish Shall I bounce it?',
    );
    const allow = () => page.locator('.talk-page button', { hasText: 'Bounce the song' });
    await allow().waitFor();
    await restart(token);
    if ((await lastTurn())?.state !== 'awaiting')
      throw new Error('the reply no longer waits for its OK after the restart');
    await page.reload();
    await page.getByRole('button', { name: 'Start the studio' }).click();
    await page.locator('.track-row').first().waitFor();
    await page.locator('.cb-bar').first().click();
    await allow().waitFor();
    await page.close();
  },
};

const answering = () =>
  until('The studio didn’t start', async () => {
    if (server.exitCode !== null) throw new Error(`it stopped (${server.exitCode})`);
    return (await fetch(`${base}/api/health`)).ok;
  });

/** Whether both stand-in harnesses are ready, as the runner reports them. */
async function harnessesReady(token) {
  const { harnesses } = await api('/api/agent/settings', { token });
  const ready = (h) => h?.found && h.sealed && h.signedIn !== false;
  return ready(harnesses.find((h) => h.id === 'claude')) && ready(harnesses.find((h) => h.id === 'codex'));
}

/** HO[LO] stopped (as an update or a reboot stops it) and started again on the same data; its runner finds it again. */
async function restart(token) {
  const gone = new Promise((ok) => server.once('exit', ok));
  server.kill();
  await gone;
  server = startServer();
  await answering();
  await until('The runner never came back after the restart', () => harnessesReady(token), 40_000);
}

const failures = [];
try {
  await answering();
  const key = readFileSync(join(data, 'runner.key'), 'utf8').trim();
  const bin = writeLaunchers(join(scratch, 'bin'));
  mkdirSync(join(scratch, 'home'), { recursive: true });
  mkdirSync(join(scratch, 'creations'), { recursive: true });
  const speaks = standInSpeech(join(scratch, 'home'));
  start('runner', ['packages/cli/src/main.ts', 'runner', '--creations', join(scratch, 'creations')], {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: join(scratch, 'home'),
    XDG_CACHE_HOME: join(scratch, 'cache'),
    LANG: 'C.UTF-8',
    HOLO_URL: base,
    HOLO_DATA_DIR: data,
    HOLO_CLAUDE: bin.claude,
    HOLO_CODEX: bin.codex,
  });

  // this check is the device: paired with a code asked for as `holo pair` asks, then the agent's choices
  const { code } = await until('No pairing code came', () =>
    api('/api/agent/pairing', { method: 'POST', key, body: {} }),
  );
  const { token, device } = await api('/api/agent/pair', { method: 'POST', body: { code, name: 'Agent check' } });
  await api('/api/agent/settings', { method: 'PUT', token, body: { harness: 'claude', model: 'opus', effort: 'low' } });
  await until('The runner never reported the stand-in harnesses as ready', () => harnessesReady(token));

  browser = await chromium.launch({
    args: [
      '--autoplay-policy=no-user-gesture-required',
      // a voice request's microphone: the take above, played once each time it's opened, allowed
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${take}%noloop`,
    ],
    ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
  });
  const only = process.argv.slice(2);
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    if (only.length && !only.includes(name)) continue;
    if ((name === 'voice' || name === 'voiceRetake') && !speaks) {
      console.log('voice: not looked at (HO[LO]’s own speech engine has no build for this computer)');
      continue;
    }
    const doc = newProject(`Agent check: ${name}`);
    const { id } = await api('/api/projects', { method: 'POST', body: { title: doc.title, doc } });
    // a browser of its own for each, so nothing one keeps (its history, its followed requests) reaches the next
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(
      ([t, d]) => {
        try {
          localStorage.setItem('holo:agent-token', t);
          localStorage.setItem('holo:agent-device', d);
        } catch {
          // a document with no storage of its own (a blank one, before the studio's): nothing to set
        }
      },
      [token, device.id],
    );
    const errors = [];
    ctx.on('weberror', (e) => errors.push(e.error().message));
    const began = Date.now();
    try {
      await scenario({ ctx, id, token, device });
      if (errors.length) throw new Error(`the page threw: ${errors[0]}`);
      console.log(`${name}: as it should be (${((Date.now() - began) / 1000).toFixed(1)} s)`);
    } catch (e) {
      // (what the studio showed then, for whoever reads the failure: AGENT_CHECK_SHOTS names a folder)
      if (process.env.AGENT_CHECK_SHOTS)
        for (const [i, page] of ctx.pages().entries())
          await page.screenshot({ path: join(process.env.AGENT_CHECK_SHOTS, `${name}-${i}.png`) }).catch(() => {});
      // (a locator that never came is named on the lines after the first)
      const lines = String(e?.message ?? e).split('\n');
      const waited = lines.find((l) => /waiting for /.test(l));
      failures.push(`${name}: ${lines[0]}${waited ? ` (${waited.trim().replace(/^- /, '')})` : ''}`);
    }
    await ctx.close();
  }
} catch (e) {
  failures.push(String(e?.message ?? e));
} finally {
  await browser?.close();
}

if (failures.length) {
  console.error(`\n${failures.length} thing${failures.length === 1 ? '' : 's'} wrong:\n`);
  for (const f of failures) console.error(`  ${f}`);
  // what the host and its runner said, for whoever reads the failure
  for (const [name, text] of Object.entries(logs))
    console.error(`\n---- the ${name}'s last lines ----\n${text.split('\n').slice(-40).join('\n')}`);
  tidy();
  process.exit(1);
}
tidy();
console.log('\nNothing wrong.');
