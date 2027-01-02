// `pnpm ui:check`: the studio's layout, looked at in a real browser at a desktop's size, a tablet's
// and a phone's (upright and on its side). It opens every main view, the two big dialogs and the
// commands (the bar on a desktop, the agent's page elsewhere, and on a desktop with the agent on, where
// it's a dock beside the studio: with the agent off, and with it on and a conversation to show), and
// Settings › Agent with the agent on, and fails when:
//
//   - the page itself scrolls (something is wider or taller than the screen);
//   - a control can't be reached: cut off by its pane with no scroll that would bring it in;
//   - a control is covered by something that isn't a menu, a dialog or a window;
//   - undo and redo show more than once (the control bar's pair and an editor's own, side by side);
//   - the mixer's strips don't line up (pan, level, fader, buttons and name start at the same
//     height on every strip), or a fader has less than its least travel;
//   - with the page open, the transport or the tabs are covered (no dialog excuses it), or the page
//     lets the studio show through (it's solid: no blur, nothing see-through);
//   - a desktop's dock, in a window wide enough for the studio to give it the room, is over the studio
//     (or the studio hasn't taken the room back once it's closed);
//   - a request's working line, its time and Stop don't fit beside each other;
//   - the requests that wait on the song behind the one that works aren't listed whole, each with its
//     menu (Move up, Move down, Edit, Copy, Delete), and a held queue's first with Send;
//   - a reply out of usage doesn't offer to carry on when its limit starts again, or one that waits
//     for that doesn't say when it carries on, with a way to call it off;
//   - the page's line (what the song's conversation runs with, and what's left of its usage) or the
//     line where the conversation changed hands is missing or doesn't fit; or the chooser, opened from
//     that line and under a reply that ran out of usage, doesn't offer what it should, runs past the
//     page, or has Continue out of sight;
//   - a reply's view (or its dock) isn't laid out whole: a control runs past the view's edge (where
//     nothing scrolls it in), two controls are over each other, or a control's words don't fit in it
//     (crammed, cut off or ellipsized), a slider's or a list's words included. Besides the song's
//     conversation, two replies are looked at on their own: one comparing takes (choices of four and
//     three long-ish labels, each with a row of three buttons) and one with everything at once (a
//     choice of six, five long buttons, a table of six columns, long-named sliders, toggles, a list, a
//     chart, notes, a waveform, a group in a group);
//   - a reply that failed isn't whole: its harness's words, then Try again; or, out of usage, what HO[LO]
//     says of it (which harness, when its limit starts again);
//   - a reply's view is measured and laid out again while one of its sliders moves (it's laid out when
//     what it shows changes, or its width: not each time the page renders again);
//   - Settings › Agent's Tell me outside HO[LO] isn't whole: its three choices side by side, in the dialog;
//   - its Mixing playbook isn't: Off and On side by side, its name beside them (over them on a phone), with
//     its explanation open as well as folded;
//   - Settings › Agent, for a song with its own choice, doesn't say so over the harnesses (what it runs
//     with, and Follow these settings), whole and inside the dialog;
//   - Settings › Agent's harnesses aren't a line each, whole: not exactly one picked, what picks or opens
//     one not level with its name, a folded line with nothing at its end, something past its row; or,
//     opened, don't say their usage whole: a limit without its name, its bar and its words, bars of
//     different widths in one harness, or the requests' numbers not in their columns;
//   - with a reply that has a dock read and the page closed, a phone shows no tray, or one that isn't a
//     row of its own (or × leaves it there); a tablet or a desktop shows one;
//   - Songs' menu of a song, its New, or its open song's Export (with the bounces kept on the host, one's
//     delete asked) isn't whole, or Keep doesn't bring the bounce back; or an experience's song's Move to the
//     bin (whether its piece leaves the experience too) isn't whole, or Keep doesn't bring Songs back; or the
//     open song, an experience's whose piece changed there, doesn't say so, or its menu lacks Get its copy
//     from it (named, its title being as long as a menu item names);
//   - a song's Rename or its Artist and album, or Songs' New, isn't whole; or, on a touch screen, a field of
//     it, or Rename's or Save's button, is where the keyboard comes up (or the bar iOS floats over it);
//   - the Arrangement, Chords and Tempo lanes, switched on in Settings › View, cut a control off or don't go
//     when switched off again;
//   - the Mixer, the Piano Roll or the Score on its own (F, or the button at the end of its bar) doesn't
//     have the studio's middle to itself (the tracks or the splitter still there, or room left under
//     it), or F again doesn't bring the tracks back;
//   - the control bar's Tracks is lit while the Mixer fills the window, or pressed then, doesn't leave the
//     tracks on their own (the editor closed) with it lit;
//   - at any width from 740 to 1950 px, with a mouse or a finger, something in the control bar runs past
//     it or over something else, or the song's name is cut to a letter or two with no Songs button for it;
//   - Scan's list of a song's earlier scans, a delete asked, isn't whole, or Keep doesn't bring the scan back;
//   - a scan's review (Scan, over the whole studio) isn't whole, or its header's Commands button can't
//     be pressed; the commands opened from it don't come up over the review, under its header; Escape
//     closes the review instead of them; or, with the agent on, they don't offer to read the scan;
//   - a window opened from the Mixer (on a phone: synths', an organ's, an FM synth's, plugins laid out as
//     hardware or with a picture; on a desktop and a tablet: a synth's, a drum machine's long name, Punch,
//     Color Box's keys, Studio EQ's bands) isn't whole: wider than the screen, something in it scrolling
//     sideways or past its side, words cut short or painted over, controls over each other;
//   - a window's buttons (its header's and its preset's arrows, at rest, under a pointer and pressed; About
//     lit, its panel's words and its Close), on every screen, a synth's light page and a plugin's dark panel
//     among them: an icon or words fading into their face, a face turning from light to dark or back under a
//     pointer or a press (a phone keeps a tapped button's hover), About's words too faint to read;
//   - Settings › Audio's Bounce as (WAV, FLAC) or the Stems dialog's Format row (WAV, FLAC) isn't whole: a
//     choice cut off, wrapped onto two lines, or past the dialog, the two not side by side, or the words
//     under the Bounce as row cut off; or, with FLAC chosen, the stems' size isn't said with how big it
//     could be;
//   - the Cycle button's panel (a right-click on it, a phone's sheet) isn't whole: a button's words past its
//     face or the panel's side, or Learn MIDI control missing;
//   - the page throws.
//
// It starts a studio of its own (a server on a free port, a data folder that's removed after) with a
// small song made here, on the built-in synths, so nothing is fetched and nobody's songs are touched.
// The agent's host is played by the check itself (its routes answered in the browser), so no runner
// or harness is needed.
//
//   pnpm build && pnpm ui:check
//
// Needs Playwright with its Chromium (`npx playwright install chromium`). As for tools/screens.mjs,
// PLAYWRIGHT can be the path of its index.mjs when it isn't installed here; PLAYWRIGHT_CHROMIUM, a
// Chromium already on the machine. UI_CHECK_SHOTS=<folder> saves a picture of each view looked at;
// with UI_CHECK_VIEWS=<words>, only the views whose name has them are looked at (and pictured).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import {
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  TRACK_COLORS,
} from '../packages/session/src/index.ts';

const root = resolve(import.meta.dirname, '..');
// (HOLO_WEB_DIR, as for the server: a build somewhere else)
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

// ---- a song with enough in it: more strips than a phone is wide, slots of every kind ----

const BAR = PPQ * 4;
function song() {
  const p = newProject('UI check');
  const hall = p.buses[0];
  const plate = newBus('Plate');
  plate.channel.inserts.push(newPlugin('reverb'), newPlugin('eq'));
  p.buses.push(plate);
  const parts = [
    ['Keys', 'Electric Piano', ['eq', 'compressor', 'chorus', 'delay', 'limiter', 'studioeq']],
    ['A pad with a name too long for its strip', 'Ethereal Pad', ['eq', 'width']],
    ['Lead', 'Fat Mono', ['saturator', 'phaser', 'tremolo', 'punchcomp']],
    ['Bass', 'FM Bass', ['eq', 'buscomp']],
    ['Drums', 'Analog Machine', ['gate', 'compressor']],
    ['Organ', 'Tonewheel Jazz', ['rotary']],
    ['Bells', 'FM Bells', []],
    ['Strings', 'Strings Ensemble', ['eq', 'colorbox']],
    ['Pluck', 'Morph Pluck', ['tapecolor']],
    ['Sub', 'Sub Bass', ['vinylcolor']],
  ];
  p.tracks = parts.map(([name, preset, inserts], i) => {
    const t = newTrack(name, { type: 'synth', preset }, TRACK_COLORS[i % TRACK_COLORS.length]);
    t.channel.volume = -6 - i;
    t.channel.pan = ((i % 5) - 2) / 4;
    t.channel.inserts = inserts.map((type) => newPlugin(type));
    t.channel.sends = [{ bus: hall.id, level: -12, pre: false }];
    if (i % 2) t.channel.sends.push({ bus: plate.id, level: -18, pre: false });
    for (const start of [i % 3, 5 + (i % 3)]) {
      const r = newRegion(start * BAR, 4 * BAR);
      r.notes = [0, 1, 2, 3].flatMap((bar) =>
        [57, 60, 64].map((pitch) => ({ t: bar * BAR, d: BAR - 60, p: pitch + (i % 3) * 2, v: 80 })),
      );
      t.regions.push(r);
    }
    return t;
  });
  // two track stacks: a folder (the bass and the drums, its level down), and one mixed through a bus
  // of its own (the bells and the strings), so every view is looked at with stacks' headers among the
  // tracks, and the Mixer with their tabs' faders
  const group = newBus('Bells and strings');
  p.buses.push(group);
  p.stacks = [
    { id: 'stk_rhythm', name: 'Rhythm', volume: -4.5 },
    { id: 'stk_bells', name: 'Bells and strings, a stack with a long name', bus: group.id },
  ];
  for (const t of p.tracks) {
    if (t.name === 'Bass' || t.name === 'Drums') t.stack = 'stk_rhythm';
    if (t.name === 'Bells' || t.name === 'Strings') {
      t.stack = 'stk_bells';
      t.channel.output = group.id;
    }
  }
  // a string section on a pack of the check's own (stringsPack), offered its articulations: some of its
  // notes on pizzicato and tremolo
  const violins = newTrack('Violins', { type: 'sampler', pack: 'ui-strings', name: 'strings' }, '#59c3a1');
  const phrase = newRegion(0, 4 * BAR);
  phrase.notes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => ({
    t: (i * BAR) / 4,
    d: BAR / 4 - 40,
    p: 67 + (i % 5),
    v: 90,
    ...(i >= 4 && i < 8 ? { art: 'pizz' } : i >= 8 ? { art: 'trem' } : {}),
  }));
  violins.regions = [phrase];
  // (and an Arpeggiator: a MIDI effect's window, with its Turn into notes)
  violins.midiFx = [newPlugin('arpeggiator')];
  violins.articulations = [
    { id: 'pizz', name: 'Pizzicato', instrument: { type: 'sampler', pack: 'ui-strings', name: 'strings_pizz' } },
    { id: 'trem', name: 'Tremolo', instrument: { type: 'sampler', pack: 'ui-strings', name: 'strings_trem' } },
  ];
  p.tracks.push(violins);
  p.tracks[0].armed = true;
  // (in Touch: its A button shows on its header too, the most a header has)
  p.tracks[0].channel.automation = [
    {
      param: 'volume',
      mode: 'touch',
      points: [
        [0, -12],
        [BAR * 4, -3],
        [BAR * 8, -9],
      ],
    },
  ];
  // MIDI learn's controls, one with a long name for its target
  p.midiMap = [
    {
      port: 'A controller with a long name',
      channel: 1,
      message: 'cc',
      number: 21,
      target: p.tracks[1].id,
      param: 'volume',
      pickup: true,
    },
    { port: '*', channel: 10, message: 'note', number: 36, target: p.tracks[0].id, param: 'mute', button: 'toggle' },
  ];
  p.markers = [
    { id: 'mrk_intro', tick: 0, name: 'Intro' },
    { id: 'mrk_verse', tick: BAR * 4, name: 'A marker with a long name' },
  ];
  // tempo changes (a rit. among them) and a 2/4 bar, for the Tempo lane and every editor's grid
  p.tempo = [
    { tick: 0, bpm: 96, text: 'Moderato', mm: true },
    { tick: BAR * 4, bpm: 96, text: 'rit.', ramp: BAR * 6, to: 72 },
    { tick: BAR * 6, bpm: 72, mm: true },
    { tick: BAR * 8, bpm: 96, text: 'a tempo' },
  ];
  p.meter = [
    { tick: 0, num: 4, den: 4 },
    { tick: BAR * 8, num: 2, den: 4 },
    { tick: BAR * 8 + PPQ * 2, num: 4, den: 4 },
  ];
  return p;
}

// ---- a studio of its own ----

const port = await new Promise((ok, fail) => {
  const s = createServer();
  s.once('error', fail);
  s.listen(0, '127.0.0.1', () => {
    const { port: free } = s.address();
    s.close(() => ok(free));
  });
});
const data = mkdtempSync(join(tmpdir(), 'holo-ui-check-'));
stringsPack(join(data, 'packs', 'ui-strings'));

/**
 * A pack of the check's own: a string section and its articulations (pizzicato, spiccato, tremolo,
 * staccato), each a short tone, so the Piano Roll's articulations are looked at with nothing fetched.
 */
function stringsPack(dir) {
  mkdirSync(join(dir, 'samples'), { recursive: true });
  const rate = 22050;
  const frames = Math.floor(rate / 4);
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + frames * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++)
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 261.63 * i) / rate) * 8000 * (1 - i / frames)), 44 + i * 2);
  writeFileSync(join(dir, 'samples', 'tone.wav'), wav);
  const zone = {
    file: 'tone.wav',
    root: 60,
    lo: 0,
    hi: 127,
    lovel: 0,
    hivel: 127,
    gain: 0,
    start: 0,
    end: frames,
    loopStart: 0,
    loopEnd: 0,
    rate,
    rr: 0,
  };
  const inst = (name, title) => ({
    name,
    title,
    category: 'Strings',
    release: 0.3,
    attack: 0.002,
    oneShot: false,
    velocityRange: 12,
    zones: [zone],
  });
  const pack = {
    id: 'ui-strings',
    name: 'UI check strings',
    license: 'CC0',
    credit: 'Made by the check',
    source: { kind: 'local' },
    root: 'samples',
    instruments: [
      inst('strings', 'Strings'),
      inst('strings_pizz', 'Strings Pizzicato'),
      inst('strings_spic', 'Strings Spiccato'),
      inst('strings_trem', 'Strings Tremolo'),
      inst('strings_stac', 'Strings Staccato'),
    ],
  };
  writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify(pack, null, 2));
}
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'apps/server/src/main.ts'], {
  cwd: root,
  // (the recognition engines off: nothing is fetched, and a scan's review says they're off)
  env: {
    ...process.env,
    HOLO_PORT: String(port),
    HOLO_HOST: '127.0.0.1',
    HOLO_DATA_DIR: data,
    HOLO_WEB_DIR: built,
    HOLO_OMR_URL: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
let browser;
const tidy = () => {
  server.kill();
  rmSync(data, { recursive: true, force: true });
};
process.on('exit', tidy);

async function up() {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`The studio didn’t start:\n${serverLog}`);
}

// ---- a scan of a page, its two systems not read yet ----

/** A grey picture `w` × `h` as a PNG (no library: a stored row of each, deflated). */
function png(w, h) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((w + 1) * h, 0xe8);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function makeScan(project) {
  const call = async (method, path, body, type = 'application/json') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': type },
      body: type === 'application/json' ? JSON.stringify(body) : body,
    });
    if (!res.ok) throw new Error(`The scan couldn’t be made (${path}): ${res.status} ${await res.text()}`);
    return res.json();
  };
  const scan = await call('POST', '/api/scans', { project, title: 'Hymn, page 1' });
  await call('PUT', `/api/scans/${scan.id}/pages/0`, png(1200, 800), 'image/png');
  for (const k of [0, 1]) await call('PUT', `/api/scans/${scan.id}/strips/0/${k}`, png(1200, 160), 'image/png');
  const system = (k) => ({
    k,
    top: k * 400,
    bottom: k * 400 + 400,
    left: 40,
    right: 1160,
    staves: 2,
    bars: [40, 600, 1160],
    state: 'new',
  });
  await call('PUT', `/api/scans/${scan.id}`, {
    ...scan,
    pages: [{ n: 0, w: 1200, h: 800, type: 'png', systems: [system(0), system(1)] }],
  });
}

// ---- the song's bounces: four, so three show and the rest are asked for ----

/** A quarter of a second of silence as a WAV (16-bit, two channels, 48 kHz). */
function wav() {
  const frames = 12000;
  const b = Buffer.alloc(44 + frames * 4);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + frames * 4, 4);
  b.write('WAVEfmt ', 8, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(48000, 24);
  b.writeUInt32LE(48000 * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(frames * 4, 40);
  return b;
}

async function makeBounces(project) {
  // (names of their own: bounces made in the same second under one name are one file)
  for (const name of ['Layout check', 'Layout check (cycle)', 'Layout check with a longer name than most', 'Take 4']) {
    const res = await fetch(`${base}/api/projects/${project}/bounces?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav(),
    });
    if (!res.ok) throw new Error(`The bounce couldn’t be made: ${res.status} ${await res.text()}`);
  }
}

// ---- what's wrong on the page as it stands (runs in the page) ----

function problems() {
  const out = [];
  const vw = innerWidth;
  const vh = innerHeight;
  const name = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 36);
    return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''} “${label}”`;
  };
  const de = document.documentElement;
  if (de.scrollWidth > vw + 1) out.push(`the page scrolls sideways (${de.scrollWidth} px wide on a ${vw} px screen)`);
  if (de.scrollHeight > vh + 1) out.push(`the page scrolls down (${de.scrollHeight} px tall on a ${vh} px screen)`);

  const shown = (el) => {
    if (el.closest('[inert]')) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // the part of a control that can be seen, clipped by every pane around it, and whether one of them
  // could scroll the rest in
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    let [x0, y0, x1, y1] = [r.left, r.top, r.right, r.bottom];
    let scrollX = false;
    let scrollY = false;
    for (let e = el.parentElement; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      const b = e.getBoundingClientRect();
      if (/auto|scroll/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1) scrollX = true;
      if (/auto|scroll/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1) scrollY = true;
      // (the tracks scroll by their own hand: view.ts)
      if (e.classList.contains('track-list')) scrollY = true;
      if (s.overflowX !== 'visible') [x0, x1] = [Math.max(x0, b.left), Math.min(x1, b.right)];
      if (s.overflowY !== 'visible') [y0, y1] = [Math.max(y0, b.top), Math.min(y1, b.bottom)];
      if (s.position === 'fixed') break;
    }
    [x0, y0, x1, y1] = [Math.max(x0, 0), Math.max(y0, 0), Math.min(x1, vw), Math.min(y1, vh)];
    return { r, x0, y0, x1, y1, scrollX, scrollY };
  };
  const controls =
    'button, a[href], input, select, textarea, [role=button], [role=slider], [role=tab], [role=switch], [role=checkbox], [tabindex]:not([tabindex="-1"])';
  const over =
    '[role=dialog], [role=menu], .view-menu, .scrim, .bar-scrim, .toast, .banner, .overlay-panel, .plugin-window, .sheet-scrim';
  const said = new Set();
  for (const el of document.querySelectorAll(controls)) {
    if (el.disabled || !shown(el)) continue;
    // (a window's scrim on a phone is what's behind it, there to be pressed beside it: not a control to reach)
    if (el.classList.contains('sheet-scrim')) continue;
    const c = seen(el);
    const w = Math.max(0, c.x1 - c.x0);
    const h = Math.max(0, c.y1 - c.y0);
    const say = (what) => {
      const line = `${what}: ${name(el)}`;
      if (!said.has(line)) out.push(line);
      said.add(line);
    };
    if (w / c.r.width < 0.98 && !c.scrollX)
      say(`cut off sideways (${Math.round((w / c.r.width) * 100)}% shows, nothing scrolls it in)`);
    else if (h / c.r.height < 0.98 && !c.scrollY)
      say(`cut off in height (${Math.round((h / c.r.height) * 100)}% shows, nothing scrolls it in)`);
    else if (w > 4 && h > 4 && w / c.r.width >= 0.98 && h / c.r.height >= 0.98) {
      const top = document.elementFromPoint((c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2);
      if (!top || top === el || el.contains(top) || top.contains(el)) continue;
      // (a label is its field's; what's over the studio on purpose isn't a fault of what's under it, and
      // a plugin's or an instrument's window is over the agent's page on purpose too)
      if (top.closest('label')?.contains(el) || (top.closest(over) && !el.closest(over))) continue;
      if (top.closest('.plugin-window, .sheet-scrim') && el.closest('.talk-page')) continue;
      // (an organ's presets are keys, the sharps over the naturals as on a keyboard)
      if (top.closest('.preset-key.sharp') && el.closest('.preset-key')) continue;
      // (an open menu is over everything on purpose, a dialog included: Songs' menu of a song)
      if (top.closest('.menu, .menu-backdrop') && !el.closest('.menu')) continue;
      // (and the picker's, in the agent's page's field, its scrim on a phone too)
      if (top.closest('.runs-menu, .runs-scrim') && !el.closest('.runs-menu')) continue;
      // (so is a button's own panel, the Cycle's or the metronome's)
      if (top.closest('.metro-menu') && !el.closest('.metro-menu')) continue;
      // (the splitter under the tracks answers a little past its edge, so the foot of the row that
      // meets it is under that: the tracks scroll it clear, with room to spare past the last of them)
      if (top.closest('.splitter') && el.closest('.track-list')) continue;
      // (and the commands are over a scan's review on purpose, opened from its header)
      if (top.closest('.bar-scrim, .talk-room') && el.closest('.scan-window')) continue;
      say(`covered by ${name(top)}`);
    }
  }

  // undo and redo: one pair on screen, the control bar's or (where that has none) the editor's own
  const undos = [...document.querySelectorAll('button[aria-label="Undo"]')].filter(shown);
  if (undos.length > 1) out.push(`undo and redo are on screen ${undos.length} times: ${undos.map(name).join(', ')}`);

  // the mixer: every strip's rows start at the same height, and a fader has its travel. On a phone on
  // its side it's a list of rows instead: every row's fader starts and ends at the same place, has its
  // travel, and nothing in the list is wider than it (it scrolls up and down only)
  for (const mixer of document.querySelectorAll('.mixer.rows')) {
    if (!shown(mixer)) continue;
    const faders = [...mixer.querySelectorAll(':scope > * .strip-fader, :scope > * .stack-tab-fader')].map((f) =>
      f.getBoundingClientRect(),
    );
    for (const [edge, at] of [
      ['left', (r) => r.left],
      ['right', (r) => r.right],
    ]) {
      const xs = faders.map(at);
      if (xs.length && Math.max(...xs) - Math.min(...xs) > 1)
        out.push(
          `the mixer’s rows don’t line up at their faders’ ${edge} (${Math.round(Math.max(...xs) - Math.min(...xs))} px apart)`,
        );
    }
    const short = faders.map((r) => r.width).filter((w) => w < 95);
    if (short.length)
      out.push(
        `${short.length} of the mixer’s faders have ${Math.round(Math.min(...short))} px of travel (96 at least)`,
      );
    if (mixer.scrollWidth > mixer.clientWidth + 1)
      out.push(`the mixer’s rows are wider than the list (${mixer.scrollWidth} px in ${mixer.clientWidth})`);
  }
  for (const mixer of document.querySelectorAll('.mixer:not(.rows)')) {
    if (!shown(mixer)) continue;
    const strips = [...mixer.querySelectorAll(':scope > .strip')];
    for (const part of ['.strip-pan', '.db-readout', '.strip-fader', '.strip-chips', '.strip-name']) {
      const tops = strips.map((s) => s.querySelector(part)?.getBoundingClientRect().top).filter((t) => t !== undefined);
      if (tops.length && Math.max(...tops) - Math.min(...tops) > 1)
        out.push(
          `the mixer’s strips don’t line up at ${part} (${Math.round(Math.max(...tops) - Math.min(...tops))} px apart)`,
        );
    }
    const short = strips
      .map((s) => s.querySelector('.strip-fader')?.getBoundingClientRect().height ?? 999)
      .filter((h) => h < 95);
    if (short.length)
      out.push(
        `${short.length} of the mixer’s faders have ${Math.round(Math.min(...short))} px of travel (96 at least)`,
      );
  }
  return out;
}

// ---- checks some views make besides (each runs in the page, and says what's wrong) ----

/** With the page open, the transport and the tabs are still in reach: nothing is over them, a dialog neither. */
function transportClear() {
  const out = [];
  const parts = '.phone-transport button, .tabbar button, .app > .control-bar .transport button';
  for (const el of document.querySelectorAll(parts)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || !el.checkVisibility()) continue;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (top && (top === el || el.contains(top))) continue;
    const what = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '')
      .trim()
      .slice(0, 30);
    out.push(
      `the page covers “${what}”${top ? ` (${top.tagName.toLowerCase()}.${String(top.className).split(' ')[0]} is over it)` : ''}`,
    );
  }
  return out;
}

/**
 * A desktop's dock is beside the studio where the window is wide enough for the studio to give it the
 * room (styles/app.css: 1360 px), not over it: the studio ends where the dock begins.
 */
function dockBeside() {
  const dock = document.querySelector('.talk-page')?.getBoundingClientRect();
  const studio = document.querySelector('.app-body')?.getBoundingClientRect();
  if (!dock || !studio) return ['the dock didn’t open'];
  if (innerWidth < 1360) return [];
  return Math.abs(studio.right - dock.left) > 1
    ? [`the dock begins at ${Math.round(dock.left)} px and the studio ends at ${Math.round(studio.right)} px`]
    : [];
}

/** The page (or the bar) is solid: nothing blurred behind it, and nothing of the studio shows through. */
function solid() {
  const el = document.querySelector('.talk-page') ?? document.querySelector('.bar');
  if (!el) return ['the commands didn’t open'];
  const s = getComputedStyle(el);
  const out = [];
  if (s.backdropFilter && s.backdropFilter !== 'none') out.push(`it blurs what's behind it (${s.backdropFilter})`);
  // (an opaque colour is computed as rgb(r, g, b); one that isn't says its alpha last)
  const alpha = s.backgroundColor.match(/^rgba\((?:[^,]+,){3}\s*([\d.]+)\)$/);
  const a = alpha ? Number(alpha[1]) : 1;
  if (s.backgroundColor === 'transparent' || a < 1)
    out.push(`its background lets the studio through (${s.backgroundColor})`);
  if (Number(s.opacity) < 1) out.push(`it's see-through (opacity ${s.opacity})`);
  return out;
}

/**
 * A request working: its line, how long it has worked and Stop sit side by side, within the page, and
 * the time (a minute or more, from a job started 65 s before) moves.
 */
async function workingFits() {
  const status = document.querySelector('.talk-page .talk.newest .status, .bar .talk .status');
  if (!status) return ['no request shows as working'];
  const page = (status.closest('.talk-page') ?? status.closest('.bar')).getBoundingClientRect();
  const line = status.querySelector('.bar-line');
  const time = status.querySelector('.talk-time');
  // (the field as a box has Stop beside Send; elsewhere it's on the line)
  const inField = document.querySelector('.talk-page .field.boxed .field-stop');
  const stop = inField ?? [...status.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Stop');
  const out = [];
  if (!line || !stop) return ['the working line or Stop is missing'];
  if (document.querySelector('.talk-page')) {
    const said = time?.textContent ?? '';
    const seconds = said.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    if (!/^\d+:\d\d(:\d\d)?$/.test(said) || !(seconds >= 60))
      out.push(`the time it has worked says “${said}” (a minute or more)`);
    await new Promise((ok) => setTimeout(ok, 1300));
    if (time?.textContent === said) out.push(`the time it has worked stays at “${said}”`);
  }
  if (inField) {
    const r = inField.getBoundingClientRect();
    if (r.left < page.left - 1 || r.right > page.right + 1 || r.width < 28) out.push('the field’s Stop isn’t whole');
  }
  const parts = [line, time, inField ? null : stop].filter(Boolean).map((e) => e.getBoundingClientRect());
  for (const r of parts)
    if (r.left < page.left - 1 || r.right > page.right + 1) out.push('a part of it is outside the page');
  for (let i = 1; i < parts.length; i++)
    if (parts[i].left < parts[i - 1].right - 1) out.push('its line, its time and Stop overlap');
  if (line.getBoundingClientRect().width < 60) out.push('its line has no room to say anything');
  return out;
}

/**
 * A window opened with the page's sheet open shows whole: on screen, and nothing over it (the sheet
 * goes under it); the sheet is still open.
 */
function windowClear() {
  const win = document.querySelector('.plugin-window');
  if (!win) return ['no window opened'];
  const out = [];
  const r = win.getBoundingClientRect();
  if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
    out.push('the window is partly off the screen');
  const inset = 6;
  const points = [
    [r.left + inset, r.top + inset],
    [r.right - inset, r.top + inset],
    [r.left + inset, r.bottom - inset],
    [r.right - inset, r.bottom - inset],
    [(r.left + r.right) / 2, (r.top + r.bottom) / 2],
  ];
  for (const [x, y] of points) {
    const top = document.elementFromPoint(x, y);
    if (top && !win.contains(top))
      out.push(
        `something is over the window at (${Math.round(x)}, ${Math.round(y)}): ${top.tagName.toLowerCase()}.${String(top.className).split(' ')[0]}`,
      );
  }
  if (!document.querySelector('.talk-page')) out.push('the sheet closed: it should only go under the window');
  return out;
}

/**
 * A window opened, whole (on a phone, a tablet or a desktop): nothing past its sides or its header's (a
 * name cut off on either side included), nothing in it that scrolls sideways, no words cut short (at a
 * side, by an ellipsis, by a box that hides lines, by a limit on lines) nor painted over by something
 * drawn after them (a neighbour's face over a word's end), no controls over each other.
 */
function windowWhole() {
  const win = document.querySelector('.plugin-window');
  if (!win) return ['no window opened'];
  const out = [];
  const name = (el) =>
    `${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/)[0]}${el.textContent?.trim() ? ` "${el.textContent.trim().slice(0, 24)}"` : ''}`;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05;
  };
  const w = win.getBoundingClientRect();
  if (w.left < -1 || w.right > innerWidth + 1) out.push('the window is wider than the screen');
  const clips = (el) => {
    for (let a = el.parentElement; a && a !== win; a = a.parentElement)
      if (getComputedStyle(a).overflowX !== 'visible') return true;
    return false;
  };
  // (a pixel is enough: a phone lets a box whose contents are wider by one pan sideways, and every way at
  // once; the window's body, which never pans sideways, would cut that pixel off)
  for (const el of win.querySelectorAll('*')) {
    if (!shown(el)) continue;
    const cs = getComputedStyle(el);
    if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth)
      out.push(`${name(el)} scrolls sideways (${el.scrollWidth} px in ${el.clientWidth})`);
    if (el.classList.contains('plugin-body') && el.scrollWidth > el.clientWidth)
      out.push(`the window's body is narrower than what's in it (${el.scrollWidth} px in ${el.clientWidth})`);
    const r = el.getBoundingClientRect();
    if ((r.right > w.right + 1 || r.left < w.left - 1) && !clips(el))
      out.push(`${name(el)} runs past the window's side`);
  }
  // words: wherever they're shown, inside whatever clips them and inside the window
  const texts = document.createTreeWalker(win, NodeFilter.SHOW_TEXT);
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !shown(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const t = range.getBoundingClientRect();
    if (!t.width) continue;
    let box = w;
    for (let a = el; a && a !== win; a = a.parentElement)
      if (getComputedStyle(a).overflowX !== 'visible') {
        box = a.getBoundingClientRect();
        break;
      }
    const cs = getComputedStyle(el);
    const cut =
      t.left < Math.max(box.left, w.left) - 1 ||
      t.right > Math.min(box.right, w.right) + 1 ||
      (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1);
    if (cut) out.push(`words cut short: ${name(el)}`);
    // up and down: lines past a box that hides them (not one that scrolls them), or past a limit on lines
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.overflowY === 'auto' || c.overflowY === 'scroll') break;
      if (c.overflowY !== 'hidden' && c.overflowY !== 'clip') continue;
      const b = a.getBoundingClientRect();
      if (t.bottom > b.bottom + 1 || t.top < b.top - 1) out.push(`lines cut off: ${name(el)}`);
      break;
    }
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 1)
      out.push(`lines cut off: ${name(el)}`);
    // painted over: what's on top at points along each of its lines is it, or what holds it (a knob's or a
    // picture's clear corners aside: controls over each other are found below)
    if (el instanceof SVGElement) continue;
    // (only where it shows: inside every box that scrolls or clips it, so what has scrolled under the
    // header or out of the window isn't counted)
    let view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.overflowX === 'visible' && c.overflowY === 'visible') continue;
      const b = a.getBoundingClientRect();
      view = {
        left: Math.max(view.left, b.left),
        top: Math.max(view.top, b.top),
        right: Math.min(view.right, b.right),
        bottom: Math.min(view.bottom, b.bottom),
      };
    }
    for (const r of range.getClientRects()) {
      if (r.width < 2) continue;
      const y = r.top + r.height / 2;
      const hidden = [0.04, 0.25, 0.5, 0.75, 0.96].some((f) => {
        const x = r.left + r.width * f;
        if (x < view.left || y < view.top || x >= view.right || y >= view.bottom) return false;
        const hit = document.elementFromPoint(x, y);
        return hit && !el.contains(hit) && !hit.contains(el) && !(hit instanceof SVGElement) && hit.tagName !== 'IMG';
      });
      if (hidden) {
        out.push(`words painted over: ${name(el)}`);
        break;
      }
    }
  }
  const controls = [
    ...win.querySelectorAll('button, select, input, [role="radio"], .knob, .knob-label, .knob-value'),
  ].filter(shown);
  const boxes = controls.map((el) => el.getBoundingClientRect());
  for (let i = 0; i < controls.length; i++)
    for (let j = i + 1; j < controls.length; j++) {
      if (controls[i].contains(controls[j]) || controls[j].contains(controls[i])) continue;
      // (an organ's presets are keys, the sharps over the naturals)
      if (controls[i].closest('.preset-key') && controls[j].closest('.preset-key')) continue;
      const ox = Math.min(boxes[i].right, boxes[j].right) - Math.max(boxes[i].left, boxes[j].left);
      const oy = Math.min(boxes[i].bottom, boxes[j].bottom) - Math.max(boxes[i].top, boxes[j].top);
      if (ox > 3 && oy > 3) out.push(`${name(controls[i])} and ${name(controls[j])} are over each other`);
    }
  return [...new Set(out)];
}

/**
 * In the page: a picture of something (a PNG, base64, `scale` pixels a CSS pixel) and two boxes in it, the
 * one whose face it's drawn on (`box`: a ring just inside its edges, its corners left out) and the one its
 * ink is in (`ink`, the same box less that ring where it isn't given): the face's luminance, and how far the
 * ink stands from it as a contrast ratio (its strongest pixels, a few strays left out); the face as its
 * lightness (CIE L*, 0 to 100).
 */
async function inkOnFace({ png, box, ink, scale }) {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(img.width, img.height);
  const g = canvas.getContext('2d');
  g.drawImage(img, 0, 0);
  const { data } = g.getImageData(0, 0, img.width, img.height);
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = (x, y) => {
    const i = (Math.min(img.height - 1, Math.max(0, y)) * img.width + Math.min(img.width - 1, Math.max(0, x))) * 4;
    return 0.2126 * lin(data[i]) + 0.7152 * lin(data[i + 1]) + 0.0722 * lin(data[i + 2]);
  };
  const px = (r) => ({
    x: Math.round(r.x * scale),
    y: Math.round(r.y * scale),
    w: Math.round(r.w * scale),
    h: Math.round(r.h * scale),
  });
  const b = px(box);
  const k = Math.max(3, Math.floor(Math.min(b.w, b.h) / 12));
  const ring = [];
  for (let x = Math.floor(b.w * 0.2); x < b.w * 0.8; x++)
    for (const y of [k, k + 1, b.h - k - 2, b.h - k - 1]) ring.push(lum(b.x + x, b.y + y));
  for (let y = Math.floor(b.h * 0.2); y < b.h * 0.8; y++)
    for (const x of [k, k + 1, b.w - k - 2, b.w - k - 1]) ring.push(lum(b.x + x, b.y + y));
  ring.sort((p, q) => p - q);
  const face = ring[ring.length >> 1] ?? 0;
  const m = k + 2;
  const n = ink ? px(ink) : { x: b.x + m, y: b.y + m, w: b.w - 2 * m, h: b.h - 2 * m };
  const ratios = [];
  for (let y = n.y; y < n.y + n.h; y++)
    for (let x = n.x; x < n.x + n.w; x++) {
      const l = lum(x, y);
      ratios.push((Math.max(l, face) + 0.05) / (Math.min(l, face) + 0.05));
    }
  ratios.sort((p, q) => q - p);
  // (and the face's lightness as an eye sees it, 0 to 100)
  const lightness = face > 216 / 24389 ? 116 * Math.cbrt(face) - 16 : (24389 / 27) * face;
  return {
    face: lightness,
    ink: ratios[Math.min(ratios.length - 1, Math.max(3, Math.floor(ratios.length * 0.0015)))] ?? 1,
  };
}

/**
 * The Tempo lane's first change taken hold of and dragged up (a finger held on it first, then moved; a
 * mouse pressed and moved): its tempo goes up, as one step Undo names and takes back. Fails where the
 * drag changes nothing.
 */
async function tempoDrag(page, finger) {
  const box = await page.locator('.song-lanes').boundingBox();
  if (!box) return ['the Tempo lane isn’t there'];
  // (the lanes' third row; the line in its upper part, the song's first change at its left edge)
  const row = box.height / 3;
  const x = box.x + 2;
  const y = box.y + row * 2 + row * 0.3;
  if (finger) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, py) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: py }] });
    await touch('touchStart', y);
    await page.waitForTimeout(700);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', y - i * 5);
      await page.waitForTimeout(30);
    }
    await touch('touchEnd', y);
    await cdp.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x, y - i * 5);
    await page.mouse.up();
  }
  await page.waitForTimeout(250);
  const undo = page.locator('button[aria-label="Undo"]').first();
  const said = (await undo.getAttribute('title')) ?? '';
  if (!said.includes('Tempo Change'))
    return [`dragging the Tempo lane’s first change up didn’t make a tempo change (Undo says “${said}”)`];
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(150);
  return [];
}

/**
 * An open window's buttons seen in every state they can be in: its header's (power, About, Close) and its
 * preset's arrows at rest, under a pointer and pressed (forced, so nothing is pressed for real; on a touch
 * screen what's drawn under a pointer is what a phone would keep on a button after it's tapped), then About
 * opened: its button lit, its panel's words and its Close. Fails where a button's icon or words fade into
 * its face (under 3:1), where a pointer or a press turns its face from light to dark or back, or where
 * About's words can't be read (under 4.5:1).
 */
async function windowStates(page, press) {
  const out = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const quiet = await page.addStyleTag({
    content: '*, *::before, *::after { transition: none !important; animation: none !important; }',
  });
  const scale = await page.evaluate(() => devicePixelRatio);
  const view = page.viewportSize();
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const shot = async (el, inner) => {
    const box = await el.boundingBox();
    if (!box || box.width < 8 || box.height < 8) return null;
    const x = Math.max(0, Math.floor(box.x - 4));
    const y = Math.max(0, Math.floor(box.y - 4));
    const clip = {
      x,
      y,
      width: Math.min(view.width, Math.ceil(box.x + box.width + 4)) - x,
      height: Math.min(view.height, Math.ceil(box.y + box.height + 4)) - y,
    };
    const png = (await page.screenshot({ clip })).toString('base64');
    const rel = (r) => ({ x: r.x - x, y: r.y - y, w: r.width, h: r.height });
    return page.evaluate(inkOnFace, { png, box: rel(box), ink: inner ? rel(inner) : null, scale });
  };
  const STATES = [
    ['at rest', []],
    ['under a pointer', ['hover']],
    ['pressed', ['hover', 'active']],
  ];
  const states = async (selector, what, list = STATES) => {
    const els = await page.locator(selector).all();
    for (const [i, el] of els.entries()) {
      if (!(await el.isVisible()) || (await el.isDisabled())) continue;
      const name = await el.evaluate((e) => e.getAttribute('aria-label') || e.textContent.trim() || e.className);
      await el.evaluate((e, i) => e.setAttribute('data-ui-state', String(i)), i);
      const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await cdp.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `[data-ui-state="${i}"]`,
      });
      let rest = null;
      for (const [state, forced] of list) {
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: forced });
        await frame();
        const m = await shot(el);
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
        if (!m) continue;
        rest ??= m;
        if (m.ink < 3) out.push(`${what} “${name}” ${state}: its ink fades into its face (${m.ink.toFixed(2)}:1)`);
        if (Math.abs(m.face - rest.face) > 35)
          out.push(
            `${what} “${name}” ${state}: its face turns from ${rest.face > m.face ? 'light to dark' : 'dark to light'}`,
          );
      }
      await el.evaluate((e) => e.removeAttribute('data-ui-state'));
    }
  };
  try {
    await page.mouse.move(0, 0);
    await states('.plugin-window header button, .plugin-window .pro-toolbar .pro-step', 'the header’s button');
    const about = page.locator('.plugin-window header .about-btn').first();
    if (await about.count()) {
      await press(about);
      await page.mouse.move(0, 0);
      await page.locator('.plugin-about').waitFor();
      await frame();
      await states('.plugin-window header .about-btn', 'About, open,', [['lit', []]]);
      await states('.plugin-about button', 'About’s');
      const card = page.locator('.plugin-about').first();
      for (const p of await card.locator('p').all()) {
        const m = await shot(card, await p.boundingBox());
        if (m && m.ink < 4.5) out.push(`About’s words can’t be read on its panel (${m.ink.toFixed(2)}:1)`);
      }
      await press(about);
      await page.mouse.move(0, 0);
    }
  } finally {
    await quiet.evaluate((el) => el.remove());
    await cdp.detach();
  }
  return [...new Set(out)];
}

/** Typing on a phone on its side, with the keyboard up: the sheet is across the column, over it. */
function wide() {
  const sheet = document.querySelector('.talk-page');
  if (!sheet?.hasAttribute('data-wide')) return ['the sheet didn’t widen across the column for the keyboard'];
  const r = sheet.getBoundingClientRect();
  const column = document.querySelector('.phone-main').getBoundingClientRect();
  const out = [];
  if (Math.abs(r.left - column.left) > 1)
    out.push(`it starts at ${Math.round(r.left)}, not the column's ${Math.round(column.left)}`);
  if (r.bottom > visualViewport.height + 1) out.push('it reaches under the keyboard');
  return out;
}

/**
 * Settings' Kept on this device (on Audio, or a phone's Storage page): its table counted (song audio,
 * each row's name and size whole and inside the dialog), and Details and Clear under it.
 */
function keptFits() {
  const table = document.querySelector('.kept-table');
  if (!table) return ['Kept on this device isn’t in Settings'];
  const box = (table.closest('.content') ?? document.documentElement).getBoundingClientRect();
  const rows = [...table.querySelectorAll('.kept-row')];
  const buttons = [...(table.parentElement?.querySelectorAll('.kept-actions button') ?? [])];
  const clear = buttons.find((b) => b.textContent.trim() === 'Clear…');
  const out = [];
  if (!clear) out.push('it has no Clear');
  if (table.textContent.startsWith('Counting')) out.push('it’s still counting');
  else if (!rows[0]?.textContent.startsWith('Song audio')) out.push(`it says “${table.textContent}”`);
  for (const el of [...rows.flatMap((r) => [...r.children]), ...buttons]) {
    const r = el.getBoundingClientRect();
    const what = el.textContent.trim().slice(0, 30);
    if (el.scrollWidth > el.clientWidth + 1) out.push(`“${what}” is cut off`);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the dialog`);
  }
  return out;
}

/**
 * Settings › Audio's Bounce as and the Stems dialog's Format: each a row of choices whole (each button's
 * words on one line, the buttons side by side and inside the dialog), and what's said under Bounce as
 * not cut off; the Stems dialog with FLAC chosen saying the ZIP's size with how big it could be, and its
 * files named .flac. (Self-contained: a check runs in the page by its source.)
 */
function bounceFormatsFit() {
  const whole = (group, names) => {
    if (!group) return [`there's no ${names.join(' / ')} row`];
    const box = (group.closest('.content, .dialog') ?? document.documentElement).getBoundingClientRect();
    const buttons = [...group.querySelectorAll('button')];
    const out = [];
    const words = buttons.map((b) => b.textContent.trim());
    if (words.join('|') !== names.join('|')) out.push(`its choices are “${words.join(' / ')}”`);
    const tops = new Set();
    for (const b of buttons) {
      const r = b.getBoundingClientRect();
      const what = b.textContent.trim();
      tops.add(Math.round(r.top));
      if (b.scrollWidth > b.clientWidth + 1) out.push(`“${what}” is cut off`);
      // (its words on one line: every piece of them at one height)
      const range = document.createRange();
      range.selectNodeContents(b);
      const lines = new Set([...range.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.bottom)));
      if (lines.size > 1) out.push(`“${what}” wraps onto ${lines.size} lines`);
      if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the dialog`);
    }
    if (tops.size > 1) out.push('its choices aren’t side by side');
    return out;
  };
  const stems = document.querySelector('.dialog.stems');
  if (!stems) {
    const group = document.querySelector('[role="group"][aria-label="Bounce as"]');
    const out = whole(group, ['WAV', 'FLAC']);
    const said = group?.nextElementSibling;
    if (said && said.scrollWidth > said.clientWidth + 1) out.push('what’s said under it is cut off');
    return out;
  }
  const out = whole(stems.querySelector('[role="group"][aria-label="Format"]'), ['WAV', 'FLAC, about half the size']);
  const count = stems.querySelector('.stems-count');
  if (!count) out.push('it says nothing of the stems');
  else {
    if (!/about .+, up to /.test(count.textContent)) out.push(`it says “${count.textContent}”`);
    if (count.scrollWidth > count.clientWidth + 1) out.push('their count and size are cut off');
  }
  const file = stems.querySelector('.stem-file');
  if (file && !file.textContent.endsWith('.flac')) out.push(`a stem's file is “${file.textContent}”`);
  return out;
}

/**
 * The Cycle button's panel: its buttons' words inside their faces, and the faces inside the panel. (The
 * panel is in the transport, whose own buttons are narrow squares: its buttons aren't to take their width.)
 */
function cyclePanelFits() {
  const panel = document.querySelector('.metro-menu');
  if (!panel) return ['the panel isn’t open'];
  const box = panel.getBoundingClientRect();
  const out = [];
  const buttons = [...panel.querySelectorAll('button')];
  if (!buttons.some((b) => b.textContent.trim() === 'Learn MIDI control')) out.push('there’s no Learn MIDI control');
  for (const b of buttons) {
    const what = b.textContent.trim().slice(0, 24);
    const r = b.getBoundingClientRect();
    // (measured from the words themselves: centred ones run out of both sides, and a scroll width counts one)
    const range = document.createRange();
    range.selectNodeContents(b);
    const t = range.getBoundingClientRect();
    if (t.left < r.left - 1 || t.right > r.right + 1)
      out.push(`“${what}” runs out of its button (${Math.round(t.width)} px in ${Math.round(r.width)})`);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the panel`);
  }
  return out;
}

/**
 * Transpose song…: its choices, what moves and what it says it will do, whole and inside the dialog
 * (nothing past its side, no control's words cut off), with its Transpose button there to press.
 * (Self-contained: a check runs in the page by its source.)
 */
function matchFits() {
  const dialog = document.querySelector('.dialog.match-recording');
  if (!dialog) return ['there’s no match dialog'];
  const box = dialog.getBoundingClientRect();
  const out = [];
  for (const el of dialog.querySelectorAll('button, label, p')) {
    const r = el.getBoundingClientRect();
    const what = el.textContent.trim().slice(0, 40);
    if (r.width && (r.left < box.left - 1 || r.right > box.right + 1)) out.push(`“${what}” runs past the dialog`);
    if (el.matches('button') && el.scrollWidth > el.clientWidth + 1) out.push(`“${what}” is cut off`);
  }
  const words = dialog.textContent;
  if (!/104/.test(words)) out.push(`it didn’t hear 104 BPM: “${words.slice(0, 160)}”`);
  if (!/A minor/.test(words)) out.push('it didn’t hear A minor');
  if (!/2\d cents sharp/.test(words)) out.push('it doesn’t say the tuning');
  return out;
}

function transposeFits() {
  const dialog = document.querySelector('.dialog.transpose-song');
  if (!dialog) return ['there’s no Transpose song dialog'];
  const box = dialog.getBoundingClientRect();
  const out = [];
  for (const el of dialog.querySelectorAll('button, select, label, .transpose-report p, .transpose-what')) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const what = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the dialog`);
    if (el.matches('button, select') && el.scrollWidth > el.clientWidth + 1) out.push(`“${what}” is cut off`);
  }
  const go = [...dialog.querySelectorAll('button.primary')].find((b) => /^Transpose song/.test(b.textContent.trim()));
  if (!go) out.push('it has no Transpose song button');
  else if (go.disabled)
    out.push(`its button is off: “${dialog.querySelector('.transpose-warning')?.textContent ?? ''}”`);
  if (!dialog.querySelector('.transpose-report')) out.push('it says nothing of what it will move');
  return out;
}

/**
 * Settings › Other devices › Linked music: a computer asking (its words, Approve and Deny) and the links
 * (each one's words and its Unlink), whole and inside the dialog.
 */
function linkedFits() {
  const section = document.querySelector('.linked-music');
  if (!section) return ['Linked music isn’t in Settings › Other devices'];
  const box = (section.closest('.content') ?? document.documentElement).getBoundingClientRect();
  const out = [];
  const asks = section.querySelectorAll('.agent-ask');
  const links = section.querySelectorAll('.linked-item');
  if (asks.length !== 1) out.push(`it shows ${asks.length} computers asking, not 1`);
  if (links.length !== 2) out.push(`it lists ${links.length} links, not 2`);
  const buttons = (row) => [...row.querySelectorAll('button')].map((b) => b.textContent.trim());
  for (const row of asks)
    if (buttons(row).join() !== 'Approve,Deny') out.push(`an ask has ${buttons(row).join(', ') || 'no buttons'}`);
  // (the first, connected, has its ⓘ; the second, away, says what to do)
  const heads = [...links].map((row) => buttons(row.querySelector('.linked-head')).join());
  if (heads.join(' | ') !== ',Unlink | What to do,Unlink') out.push(`its computers have ${heads.join(' | ')}`);
  // each experience says how it stands, with the one button that suits it
  const shares = [...section.querySelectorAll('.linked-share')].map((row) => buttons(row).join());
  const want = ['Stop sharing', 'Share again', 'What to do,Copy', 'Stop sharing', 'What to do'];
  if (shares.join(' | ') !== want.join(' | ')) out.push(`its experiences have ${shares.join(' | ')}`);
  for (const el of [
    ...asks,
    ...links,
    ...section.querySelectorAll('button, kbd, .linked-about > span, .share-words > span, .share-steps > *'),
  ]) {
    const r = el.getBoundingClientRect();
    const what = el.textContent.trim().slice(0, 30);
    if (el.matches('button') && el.scrollWidth > el.clientWidth + 1) out.push(`“${what}” is cut off`);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the dialog`);
  }
  return out;
}

/**
 * Settings › Agent's Tell me outside HO[LO]: its three choices whole and side by side, and what's said
 * under them, inside the dialog.
 */
function noticesFit() {
  const row = document.querySelector('.agent-notices');
  if (!row) return ['Tell me outside HO[LO] isn’t in Settings › Agent'];
  const box = (row.closest('.content') ?? document.documentElement).getBoundingClientRect();
  const buttons = [...row.querySelectorAll('.seg .btn')];
  const out = [];
  if (buttons.map((b) => b.textContent.trim()).join(', ') !== 'Off, Long runs, Every reply')
    out.push(`its choices are ${buttons.map((b) => `“${b.textContent.trim()}”`).join(', ')}`);
  if (new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size > 1)
    out.push('its choices aren’t side by side');
  for (const el of [...buttons, ...row.querySelectorAll('.muted')]) {
    const r = el.getBoundingClientRect();
    const what = el.textContent.trim().slice(0, 30);
    if (el.scrollWidth > el.clientWidth + 1) out.push(`“${what}” is cut off`);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the dialog`);
  }
  if (!row.querySelector('.seg .btn.on')) out.push('none of its choices shows as chosen');
  return out;
}

/**
 * Settings › Agent's Mixing playbook: Off and On whole and side by side, its name on their line (or over
 * them, at their left edge, where there's one column), and what its ⓘ unfolds inside the dialog.
 */
function playbookFits() {
  const row = document.querySelector('.agent-playbook');
  if (!row) return ['the Mixing playbook isn’t in Settings › Agent'];
  const box = (row.closest('.content') ?? document.documentElement).getBoundingClientRect();
  const out = [];
  const buttons = [...row.querySelectorAll('.seg .btn')];
  if (buttons.map((b) => b.textContent.trim()).join(', ') !== 'Off, On')
    out.push('the playbook’s choices aren’t Off and On');
  const seg = row.querySelector('.seg').getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(row.previousElementSibling);
  const name = range.getBoundingClientRect();
  const beside = Math.abs((name.top + name.bottom - seg.top - seg.bottom) / 2) < 4 && name.right <= seg.left;
  const over = Math.abs(name.left - seg.left) < 2 && name.bottom <= seg.top && seg.top - name.bottom < 12;
  if (!beside && !over) out.push('the playbook’s name isn’t beside its choices, nor just over them');
  const hint = row.querySelector('.set-hint:not([hidden])')?.getBoundingClientRect();
  if (hint && (hint.left < box.left - 1 || hint.right > box.right + 1))
    out.push('the playbook’s explanation runs past the dialog');
  return out;
}

/**
 * Settings › Agent, the open song with its own choice: a note over the harnesses saying what the song runs
 * with instead, and Follow these settings, its words and button whole and inside the dialog.
 */
function songChoiceFits() {
  const note = document.querySelector('.agent-song-choice');
  if (!note) return ['Settings › Agent doesn’t say the song has its own choice'];
  const out = [];
  const words = note.textContent.replace(/\s+/g, ' ').trim();
  if (
    !/runs with its own choice: Antigravity on its plan, .+\. What’s picked here is for the songs without one\./.test(
      words,
    )
  )
    out.push(`its note says “${words.slice(0, 120)}”`);
  const box = (note.closest('.content') ?? document.documentElement).getBoundingClientRect();
  const button = [...note.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Follow these settings');
  if (!button) out.push('its note has no Follow these settings');
  for (const el of [note, ...(button ? [button] : [])]) {
    const r = el.getBoundingClientRect();
    const what = el.textContent.trim().slice(0, 30);
    if (el.scrollWidth > el.clientWidth + 1) out.push(`“${what}” is cut off`);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`“${what}” runs past the dialog`);
  }
  const list = document.querySelector('.agent-harnesses');
  if (list && note.getBoundingClientRect().top > list.getBoundingClientRect().top)
    out.push('its note isn’t over the harnesses');
  return out;
}

/**
 * Settings › Agent's harnesses, a line each: every line whole (what picks it level with its name, its
 * end's words and buttons none cut off or past its row), the one in use picked and no other, a folded
 * line saying something at its end; opened, every limit whole (its name, its bar, its words), one
 * harness's bars the same width, and the requests' numbers in their columns. The four of `harnesses()`
 * are there: two with limits, one whose limits go by groups of models, one that reports none.
 */
/**
 * Settings › Agent's API keys: each open harness that takes one has Uses (its plan and its key, the one used
 * picked); Claude Code's key is said by its end, with Replace and Remove; and, adding Antigravity's, the
 * field, Cancel and Save are whole, side by side or wrapped, inside the dialog.
 */
function keyFits() {
  const out = [];
  const dialog = document.querySelector('.dialog');
  const box = dialog?.getBoundingClientRect();
  if (!dialog || !box) return ['Settings isn’t open'];
  const field = dialog.querySelector('.harness-key-add input.harness-key-input');
  if (!field) return ['adding a key shows no field'];
  // never a password field (browsers offer to save those, and sync them), and the key shown as dots
  if (field.type === 'password') out.push('the key’s field is a password field: browsers offer to save the key');
  if (getComputedStyle(field).webkitTextSecurity !== 'disc') out.push('the key’s field shows the key, not dots');
  for (const el of dialog.querySelectorAll(
    '.harness-key-add input, .harness-key-add button, .harness-uses .btn, .harness-key-acts .btn',
  )) {
    const r = el.getBoundingClientRect();
    const what = `“${(el.getAttribute('aria-label') ?? el.textContent ?? el.id).trim().slice(0, 30)}”`;
    if (r.width < 8 || r.height < 8) out.push(`${what} has no room`);
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${what} runs past the dialog`);
    if (el.scrollWidth > el.clientWidth + 1 && el.tagName === 'BUTTON') out.push(`${what}’s words don’t fit`);
  }
  const uses = [...dialog.querySelectorAll('.harness-uses')];
  if (!uses.length) out.push('no harness says what it uses');
  if (!uses.some((u) => u.querySelector('.btn.on')?.textContent?.trim() === 'API key'))
    out.push('Claude Code’s Uses doesn’t have its key picked');
  if (!dialog.textContent?.includes('…Qx4F')) out.push('Claude Code’s key isn’t said by its end');
  return out;
}

function usageFits() {
  const out = [];
  const rows = [...document.querySelectorAll('[aria-label="Harness"] .agent-harness')];
  if (rows.length !== 4) return [`Settings › Agent lists ${rows.length} harnesses, not 4`];
  const picked = rows.filter((row) => row.querySelector('.harness-radio')?.checked);
  if (picked.length !== 1 || !picked[0].classList.contains('current'))
    out.push(`${picked.length} harnesses show as the one in use, not 1`);
  for (const row of rows) {
    const name = row.querySelector('.harness-name')?.textContent.trim() ?? 'A harness';
    const box = row.getBoundingClientRect();
    for (const el of row.querySelectorAll('span, a, button, div, input')) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const what = `${name}: “${(el.textContent.trim() || el.getAttribute('aria-label') || '').slice(0, 30)}”`;
      if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`${what} runs past its row`);
      if (!el.children.length && el.scrollWidth > el.clientWidth + 1) out.push(`${what} is cut off`);
    }
    const middle = (el) => {
      const r = el?.getBoundingClientRect();
      return r ? r.top + r.height / 2 : Number.NaN;
    };
    const level = middle(row.querySelector('.harness-name'));
    for (const [what, el] of [
      ['what picks it', row.querySelector('.harness-radio')],
      ['what opens it', row.querySelector('.harness-more')],
    ])
      if (!(Math.abs(middle(el) - level) <= 2)) out.push(`${name}: ${what} isn’t level with its name`);
    if (!row.classList.contains('open')) {
      if (!row.querySelector('.harness-end')?.textContent.trim()) out.push(`${name} says nothing at its line’s end`);
      continue;
    }
    const usage = row.querySelector('.harness-usage');
    if (!row.querySelector('.harness-states')?.textContent.trim()) out.push(`${name}, opened, doesn’t say its states`);
    if (!usage) {
      out.push(`${name} says nothing of its usage`);
      continue;
    }
    const meters = [...usage.querySelectorAll('.usage-meter')];
    for (const m of meters) {
      const label = m.querySelector('.usage-label')?.textContent.trim();
      const bar = m.querySelector('.usage-bar')?.getBoundingClientRect();
      const words = m.querySelector('.usage-left')?.textContent.trim();
      if (!label || !words) out.push(`${name}: a limit has no ${label ? 'words' : 'name'}`);
      if (!bar || bar.width < 60 || bar.height < 4)
        out.push(`${name}: ${label ?? 'a limit'}’s bar is too small to read`);
    }
    const widths = new Set(
      meters.map((m) => Math.round(m.querySelector('.usage-bar')?.getBoundingClientRect().width ?? 0)),
    );
    if (widths.size > 1) out.push(`${name}: its bars aren’t the same width (${[...widths].join(', ')})`);
    if (name === 'Grok Build (Cursor)' && meters.length) out.push('Cursor shows a limit, though it reports none');
    if (name !== 'Grok Build (Cursor)' && !meters.length) out.push(`${name} shows none of its limits`);
    // each row of the requests' numbers under its heading
    const head = [...(usage.querySelector('.usage-head')?.children ?? [])];
    for (const line of usage.querySelectorAll('.usage-row:not(.usage-head)')) {
      [...line.children].slice(1).forEach((cell, i) => {
        const over = head[i + 1]?.getBoundingClientRect();
        if (over && Math.abs(cell.getBoundingClientRect().right - over.right) > 1)
          out.push(`${name}: “${cell.textContent.trim()}” isn’t under “${head[i + 1].textContent.trim()}”`);
      });
    }
  }
  return out;
}

/**
 * Settings › Agent › Voice, a line each as the harnesses are: HO[LO]'s own engine downloading (its bar, how
 * far, Stop, what it's fetching), OpenAI in use with its key, ElevenLabs offering to add one. Every line
 * whole (what picks it and what opens it level with its name, nothing cut off or past its row), the one in use
 * picked and no other, a folded line saying something at its end, the bar wide enough to read; opened, the
 * one in use says what's sent and its key by its end, with Replace and Remove. Adding ElevenLabs' key: the
 * field (not a password field, shown as dots), Cancel and Save whole inside the dialog.
 */
function voiceFits() {
  const out = [];
  const dialog = document.querySelector('.dialog');
  const rows = [...document.querySelectorAll('[aria-label="Voice"] .agent-harness')];
  if (rows.length !== 3) return [`Settings › Agent › Voice lists ${rows.length} engines, not 3`];
  const picked = rows.filter((row) => row.querySelector('.harness-radio')?.checked);
  if (picked.length !== 1 || !picked[0].classList.contains('current'))
    out.push(`${picked.length} voice engines show as the one in use, not 1`);
  const middle = (el) => {
    const r = el?.getBoundingClientRect();
    return r ? r.top + r.height / 2 : Number.NaN;
  };
  for (const row of rows) {
    const name = row.querySelector('.harness-name')?.textContent.trim() ?? 'A voice engine';
    const box = row.getBoundingClientRect();
    for (const el of row.querySelectorAll('span, a, button, div, input, label')) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const what = `${name}: “${(el.textContent.trim() || el.getAttribute('aria-label') || '').slice(0, 30)}”`;
      if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`${what} runs past its row`);
      if (!el.children.length && el.tagName !== 'INPUT' && el.scrollWidth > el.clientWidth + 1)
        out.push(`${what} is cut off`);
    }
    const level = middle(row.querySelector('.harness-name'));
    for (const [what, el] of [
      ['what picks it', row.querySelector('.harness-radio')],
      ['what opens it', row.querySelector('.harness-more')],
    ])
      if (!(Math.abs(middle(el) - level) <= 2)) out.push(`${name}: ${what} isn’t level with its name`);
    if (!row.classList.contains('open') && !row.querySelector('.harness-end')?.textContent.trim())
      out.push(`${name} says nothing at its line’s end`);
    // (a phone's folded line says how far in words alone, as the harnesses' do)
    const bar = row.querySelector('.voice-bar')?.getBoundingClientRect();
    if (bar?.width && (bar.width < 40 || bar.height < 4)) out.push(`${name}: its download’s bar is too small to read`);
  }
  const [host, openai, elevenlabs] = rows;
  const far = host.querySelector('.harness-end .usage-left');
  if (!far?.getBoundingClientRect().width || !/^\d+%$/.test(far.textContent.trim()))
    out.push('HO[LO]’s own engine, downloading, doesn’t say how far it’s got');
  if (![...host.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Stop'))
    out.push('HO[LO]’s own engine, downloading, has no Stop');
  if (!openai.classList.contains('open')) out.push('OpenAI, in use, isn’t opened');
  else {
    if (!openai.querySelector('.harness-key-line')?.textContent.includes('…T7mQ'))
      out.push('OpenAI’s key isn’t said by its end');
    if (openai.querySelector('.harness-end')?.textContent.includes('T7mQ'))
      out.push('OpenAI, opened, says its key twice');
    const acts = [...openai.querySelectorAll('.harness-key-acts .btn')].map((b) => b.textContent.trim());
    if (acts.join() !== 'Replace,Remove') out.push(`OpenAI’s key has ${acts.join(', ') || 'no buttons'}`);
    if (!openai.querySelector('.voice-about a[href^="https://"]')) out.push('OpenAI, opened, doesn’t link its prices');
  }
  const field = elevenlabs.querySelector('.harness-key-add input.harness-key-input');
  if (field) {
    if (field.type === 'password') out.push('the key’s field is a password field: browsers offer to save the key');
    if (getComputedStyle(field).webkitTextSecurity !== 'disc') out.push('the key’s field shows the key, not dots');
    const box = dialog?.getBoundingClientRect();
    for (const el of elevenlabs.querySelectorAll('.harness-key-add input, .harness-key-add button')) {
      const r = el.getBoundingClientRect();
      const what = `“${(el.getAttribute('aria-label') ?? el.textContent ?? el.id).trim().slice(0, 30)}”`;
      if (r.width < 8 || r.height < 8) out.push(`${what} has no room`);
      if (box && (r.left < box.left - 0.5 || r.right > box.right + 0.5)) out.push(`${what} runs past the dialog`);
    }
  } else if (![...elevenlabs.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Add a key'))
    out.push('ElevenLabs, with no key, offers none');
  return out;
}

/**
 * The mic in use, in the field's place: one line (the red dot, the meter, how long of two minutes, Stop
 * and ×) in the middle of the field's height, level with the slash before it, all of it whole inside the
 * field, the meter wide enough to read, and Stop with the keys.
 */
function voiceStripFits() {
  const out = [];
  const strip = document.querySelector('.voice-strip');
  if (!strip) return ['the mic’s strip isn’t there'];
  const box = strip.closest('.field').getBoundingClientRect();
  const parts = [...strip.children].filter((el) => el.getBoundingClientRect().width);
  for (const el of strip.querySelectorAll('span, button')) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const what = `“${(el.textContent.trim() || el.getAttribute('aria-label') || el.className).slice(0, 30)}”`;
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${what} runs past the field`);
    if (!el.children.length && el.scrollWidth > el.clientWidth + 1) out.push(`${what} is cut off`);
  }
  const middles = parts.map((el) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  });
  if (Math.max(...middles) - Math.min(...middles) > 3) out.push('the strip isn’t one line');
  // the line in the middle of the field, the slash level with it
  const across = (el) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  };
  const line = across(strip.querySelector('.voice-stop'));
  if (Math.abs(line - (box.top + box.height / 2)) > 1.5)
    out.push(`the strip’s line is ${(line - (box.top + box.height / 2)).toFixed(1)} px off the field’s middle`);
  const slash = strip.closest('.field').querySelector(':scope > svg');
  if (slash && Math.abs(across(slash) - line) > 1.5)
    out.push(`the slash is ${(across(slash) - line).toFixed(1)} px off the strip’s line`);
  const meter = strip.querySelector('.voice-meter')?.getBoundingClientRect();
  if (!meter || meter.width < 40) out.push('the strip’s meter is too small to read');
  if (!/^0:0\d \/ 2:00$/.test(strip.querySelector('.voice-time')?.textContent.trim() ?? ''))
    out.push('the strip doesn’t say how long of two minutes');
  if (document.activeElement !== strip.querySelector('.voice-stop')) out.push('Stop doesn’t have the keys');
  return out;
}

/**
 * A voice request to look over: its words in the field with each `[melody k]`, three chips (the take and
 * two melodies, each melody's with a button to hear it) in a row of their own over the words, lined up
 * with them, the words with most of the field's width; every chip, the paperclip (a touch screen) and the
 * mic whole inside the field, none over another.
 */
function voiceReviewFits() {
  const out = [];
  const field = document.querySelector('.talk-page .field');
  if (!field) return ['the page’s field isn’t there'];
  const box = field.getBoundingClientRect();
  const words = field.querySelector('textarea')?.value ?? '';
  if (!words.includes('[melody 1]') || !words.includes('[melody 2]')) out.push('the words aren’t in the field');
  const chips = [...field.querySelectorAll('.att')];
  if (chips.length !== 3) out.push(`the field has ${chips.length} chips, not 3`);
  for (const k of [1, 2])
    if (!field.querySelector(`button[aria-label="Hear Melody ${k}"]`)) out.push(`Melody ${k} can’t be heard`);
  // the chips over the words, the first lined up with them; the words not squeezed beside them
  const text = field.querySelector('textarea')?.getBoundingClientRect();
  if (text) {
    if (chips.some((c) => c.getBoundingClientRect().bottom > text.top + 1)) out.push('a chip isn’t over the words');
    const first = chips[0]?.getBoundingClientRect();
    if (first && Math.abs(first.left - text.left) > 2) out.push('the chips aren’t lined up with the words');
    if (text.width < box.width / 2)
      out.push(`the words have ${Math.round(text.width)} px of the field’s ${Math.round(box.width)}`);
  }
  const parts = [...field.querySelectorAll('.att, .att-add')];
  const named = (el) => `“${(el.textContent.trim() || el.getAttribute('aria-label') || el.className).slice(0, 30)}”`;
  for (const el of [...parts, ...field.querySelectorAll('.att > *')]) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) out.push(`${named(el)} has no room`);
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.bottom > box.bottom + 0.5)
      out.push(`${named(el)} runs past the field`);
    if (el.classList.contains('att-name') && el.scrollWidth > el.clientWidth + 1) out.push(`${named(el)} is cut off`);
  }
  for (const [i, a] of parts.entries())
    for (const b of parts.slice(i + 1)) {
      const p = a.getBoundingClientRect();
      const q = b.getBoundingClientRect();
      if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1)
        out.push(`${named(a)} is over ${named(b)}`);
    }
  return out;
}

/**
 * A take heard poorly, over the field: what was heard poorly, read whole, then Record again and Send
 * anyway, each a button to press (a mouse's 26 px, a finger's 32), inside the page, over neither the
 * words nor each other; the notice between the conversation and the field.
 */
function takeNoticeFits() {
  const out = [];
  const note = document.querySelector('.talk-page .take-note');
  if (!note) return ['what was heard poorly isn’t said'];
  const words = note.querySelector('.take-words');
  if (!words?.textContent.startsWith('Hard to hear')) out.push('the notice doesn’t say what was heard poorly');
  const box = note.getBoundingClientRect();
  const field = document.querySelector('.talk-page .field')?.getBoundingClientRect();
  if (field && box.bottom > field.top + 1) out.push('the notice is over the field');
  const least = matchMedia('(pointer: coarse)').matches ? 32 : 26;
  const buttons = [...note.querySelectorAll('button')];
  const names = buttons.map((b) => b.textContent.trim());
  if (names.join(' | ') !== 'Record again | Send anyway')
    out.push(`the notice offers ${names.join(', ') || 'nothing'}`);
  const w = words?.getBoundingClientRect();
  for (const b of buttons) {
    const r = b.getBoundingClientRect();
    const name = `“${b.textContent.trim()}”`;
    if (r.height < least) out.push(`${name} is ${Math.round(r.height)} px high`);
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.right > innerWidth)
      out.push(`${name} runs past the notice`);
    if (b.scrollWidth > b.clientWidth + 1) out.push(`${name} is cut off`);
    if (w && r.left < w.right - 1 && w.left < r.right - 1 && r.top < w.bottom - 1 && w.top < r.bottom - 1)
      out.push(`${name} is over the words`);
  }
  const [a, b] = buttons.map((x) => x.getBoundingClientRect());
  if (a && b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
    out.push('the buttons are over each other');
  if (words && words.scrollWidth > words.clientWidth + 1) out.push('the words are cut off');
  return out;
}

/**
 * What's typed in over Songs (New, Rename, Artist and album): on a touch screen a sheet by the top, its
 * fields (and Rename's or Save's button) above where a keyboard and the bar iOS floats over it start. No
 * browser here has a keyboard to bring up, so where it starts is reckoned: 57% down an upright screen (as
 * on an iPhone 852 px tall), higher on a short one, 38% down one on its side. Each field has room to type.
 */
function typedClear() {
  const touch = matchMedia('(pointer: coarse)').matches;
  const form = document.querySelector(touch ? '.songs-sheet.typed' : '.songs-sheet.typed, .list-item.renaming');
  if (!form) return ['what’s typed in isn’t open (on a touch screen, in a sheet of its own)'];
  const out = [];
  const fields = [...form.querySelectorAll('input.input')];
  if (!fields.length) out.push('there’s no field to type in');
  for (const f of fields)
    if (f.getBoundingClientRect().width < 120) out.push(`“${f.getAttribute('aria-label')}” has no room to be typed`);
  if (!touch) return out;
  const upright = innerHeight >= innerWidth;
  const line = innerHeight * (upright ? (innerHeight < 600 ? 0.46 : 0.57) : 0.38);
  for (const el of [...fields, ...form.querySelectorAll('.song-typed .btn')]) {
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > line)
      out.push(`“${el.getAttribute('aria-label') ?? el.textContent}” is where the keyboard comes up`);
  }
  return out;
}

/**
 * Songs › New with the agent on: the name and, at its end, the mic that starts the song by voice, level
 * on one line inside the sheet, the mic a button to press (a mouse's 26 px, a finger's 32 at least), the
 * name with room to type.
 */
function newSongFits() {
  const out = [];
  const sheet = document.querySelector('.songs-sheet');
  const name = sheet?.querySelector('.song-new-name')?.getBoundingClientRect();
  const mic = sheet?.querySelector('button[aria-label="Start it by voice"]')?.getBoundingClientRect();
  if (!sheet || !name) return ['Songs › New isn’t open'];
  if (!mic) return ['Songs › New has no mic, the agent on'];
  const box = sheet.getBoundingClientRect();
  if (Math.abs(name.top + name.height / 2 - (mic.top + mic.height / 2)) > 2)
    out.push('the mic isn’t level with the name');
  if (mic.left < name.right - 0.5) out.push('the mic is over the name');
  if (mic.right > box.right + 0.5 || name.left < box.left - 0.5) out.push('the name or the mic runs past the sheet');
  // (a mouse's icon buttons are 26 px; a finger's, 32 at least)
  const least = matchMedia('(pointer: coarse)').matches ? 32 : 26;
  if (mic.width < least || mic.height < least)
    out.push(`the mic is ${Math.round(mic.width)}×${Math.round(mic.height)} px`);
  if (name.width < 120) out.push('the name has no room to be typed');
  return out;
}

/**
 * A reply with a dock read, the page closed: on a phone its row waits in the studio, one row of its own
 * on the screen (the view ends above it; held upright, the transport starts below it), with × and ^.
 */
function tray() {
  const el = document.querySelector('.tray');
  if (!el) return ['no tray once a reply with a dock was read and the page closed'];
  const out = [];
  const r = el.getBoundingClientRect();
  if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
    out.push('the tray is partly off the screen');
  if (r.height > 52) out.push(`the tray is ${Math.round(r.height)} px tall: more than a row`);
  const view = document.querySelector('.phone-view')?.getBoundingClientRect();
  if (view && view.bottom > r.top + 1) out.push('the view reaches under the tray');
  const transport = document.querySelector('.phone-dock .phone-transport')?.getBoundingClientRect();
  if (transport && transport.top < r.bottom - 1) out.push('the tray reaches over the transport');
  const controls = [...el.querySelectorAll('.dock-view .btn')];
  if (controls.length < 2) out.push(`the tray shows ${controls.length} of the dock's controls`);
  const tops = controls.map((b) => b.getBoundingClientRect().top);
  if (tops.length && Math.max(...tops) - Math.min(...tops) > 1) out.push('the dock’s controls aren’t in one row');
  for (const name of ['Put this away', 'Open the conversation'])
    if (!el.querySelector(`button[aria-label="${name}"]`)) out.push(`the tray has no “${name}”`);
  return out;
}

/** No tray: put away, or not a phone (a tablet's sheet, or a desktop's bar or dock, stays open beside the studio). */
function noTray() {
  return document.querySelector('.tray') ? ['a tray shows'] : [];
}

/**
 * A reply's view (and a dock) laid out whole: every control inside the view, or in a box of it that
 * scrolls (a table), no two over each other, and each control's words whole inside it: none spilling
 * past its edge, none cut off or ellipsized (a slider's name and a list's rows too).
 */
function viewFits() {
  const out = [];
  const said = new Set();
  const say = (line) => {
    if (!said.has(line)) out.push(line);
    said.add(line);
  };
  const words = (el) =>
    (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 36);
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.checkVisibility({ visibilityProperty: true });
  };
  // a box between the control and the view that scrolls sideways (a table does; a choice must not)
  const scrolled = (el, view) => {
    for (let e = el.parentElement; e && e !== view; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (/auto|scroll/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1) return e;
    }
    return null;
  };
  for (const view of document.querySelectorAll('.convo .agent-view, .convo .dock-view')) {
    if (!shown(view)) continue;
    // (its box, padding included: a list's rows reach into it on purpose, their words in line with the rest)
    const { left, right } = view.getBoundingClientRect();
    const controls = [...view.querySelectorAll('button, input, select, textarea')].filter(shown);
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      const box = scrolled(el, view);
      if (box && !box.matches('.v-table')) say(`a box scrolls sideways to show “${words(el)}”: ${box.className}`);
      else if (!box && (r.left < left - 1 || r.right > right + 1))
        say(
          `“${words(el)}” runs past the reply's view (${Math.round(r.left - left)} to ${Math.round(r.right - right)} px)`,
        );
      // its words (and icon): all of what it holds, inside its own box
      const range = document.createRange();
      range.selectNodeContents(el);
      const w = range.getBoundingClientRect();
      if (w.width > 0 && (w.left < r.left - 1 || w.right > r.right + 1 || w.top < r.top - 1 || w.bottom > r.bottom + 1))
        say(
          `the words of “${words(el)}” run past it (${Math.round(w.width)} px of words in ${Math.round(r.width)} px)`,
        );
    }
    // a bank of faders: each strip has its cap, its meter and its name, in rows as even as they go
    for (const bank of view.querySelectorAll('.v-bank')) {
      const strips = [...bank.querySelectorAll('.v-strip')];
      const rows = new Map();
      for (const s of strips) {
        const top = Math.round(s.getBoundingClientRect().top);
        rows.set(top, (rows.get(top) ?? 0) + 1);
        for (const part of ['.fader-cap', 'canvas', '.v-name', '.v-db'])
          if (![...s.querySelectorAll(part)].some(shown)) say(`“${words(s)}”: a fader’s ${part} isn’t there`);
      }
      const sizes = [...rows.values()];
      if (sizes.length > 1 && Math.max(...sizes) - Math.min(...sizes) >= sizes.length)
        say(`a bank’s ${strips.length} faders stand in uneven rows: ${sizes.join(', ')}`);
    }
    // words a box hides: ellipsized, or clipped by it
    for (const el of view.querySelectorAll('span, div')) {
      const st = getComputedStyle(el);
      if (st.overflowX === 'visible' || !shown(el) || el.matches('.v-table, .seg')) continue;
      if (el.scrollWidth > el.clientWidth + 1)
        say(`“${words(el)}” is cut off (${el.scrollWidth} px in ${el.clientWidth})`);
    }
    for (let i = 0; i < controls.length; i++)
      for (let j = i + 1; j < controls.length; j++) {
        const [a, b] = [controls[i], controls[j]];
        if (a.contains(b) || b.contains(a)) continue;
        const p = a.getBoundingClientRect();
        const q = b.getBoundingClientRect();
        const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        if (x > 1 && y > 1) say(`“${words(a)}” and “${words(b)}” are over each other`);
      }
  }
  return out;
}

/**
 * A reply's view is laid out again only when what it shows changes, or its width: not each time the page
 * renders again. Moving one of its sliders (the song changes, the page renders again with it) lays out
 * nothing (ui/view-fit.ts marks each time it measures with data-measuring).
 */
async function fitsOnce() {
  const view = document.querySelector('.talk.newest .agent-view, .bar .talk .agent-view');
  const slider = view?.querySelector('.v-slider input');
  if (!slider) return ['the newest reply has no slider to move'];
  let passes = 0;
  const count = (records) => {
    for (const r of records) if (r.oldValue === null) passes++;
  };
  const watch = new MutationObserver(count);
  watch.observe(view, { attributes: true, attributeFilter: ['data-measuring'], attributeOldValue: true });
  const was = slider.value;
  slider.focus();
  for (let i = 0; i < 5; i++) {
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 30)));
  }
  // (and the gesture ends, after its idle time)
  await new Promise((ok) => setTimeout(ok, 500));
  count(watch.takeRecords());
  watch.disconnect();
  slider.blur();
  const out = [];
  if (slider.value === was) out.push('the reply’s slider didn’t move');
  if (passes) out.push(`moving a reply’s slider laid its view out again ${passes} times`);
  return out;
}

/**
 * The page's conversation in its room: it starts under the header, with nothing left blank over it; an
 * earlier turn shown on more than a line never makes it longer than the page; and a phone held upright
 * has a grip for a header (the song's name and the way to close it are in the control bar), a sheet Done.
 */
function threadRoom() {
  const page = document.querySelector('.talk-page');
  const thread = page?.querySelector('.talk-thread');
  const body = thread?.firstElementChild;
  if (!page || !thread || !body) return [];
  const out = [];
  const scrolls = thread.scrollHeight > thread.clientHeight + 1;
  const over = body.getBoundingClientRect().top - thread.getBoundingClientRect().top;
  if (!scrolls && over > 1) out.push(`${Math.round(over)} px is left blank over the conversation`);
  // a folded turn says when it was asked, whole, at the end of its line (its request's, opened out)
  for (const row of thread.querySelectorAll('.talk-turn:not(.open) > .talk-row')) {
    const when = row.querySelector('.when');
    const w = when?.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const you = row.querySelector('.you').getBoundingClientRect();
    if (!w?.width || when.scrollWidth > when.clientWidth + 1) out.push('a folded turn doesn’t say when it was asked');
    else if (w.right > r.right || r.right - w.right > 24) out.push(`“${when.textContent}” isn’t at its line’s end`);
    else if (w.left < you.right - 1 || w.top > you.bottom) out.push(`“${when.textContent}” isn’t beside its request`);
  }
  // when each was asked, and its copy button, inside its bubble and clear of what's under it
  for (const at of thread.querySelectorAll('.talk > .you .said-at')) {
    const a = at.getBoundingClientRect();
    const b = at.closest('.you').getBoundingClientRect();
    if (a.width && (a.bottom > b.bottom || a.top < b.top || a.right > b.right || a.left < b.left))
      out.push(`“${at.textContent.trim()}” is outside its bubble`);
  }
  const roomy = thread.querySelectorAll('.talk-row[data-roomy]').length;
  if (roomy && scrolls) out.push(`${roomy} earlier turn(s) opened out, and the conversation no longer fits the page`);
  for (const row of thread.querySelectorAll('.talk-turn.open > .talk-row[data-roomy]'))
    out.push(`an opened turn is still laid out as a line with room ("${row.textContent.slice(0, 30)}")`);
  const head = page.querySelector('.talk-head');
  const done = head?.querySelector('.talk-done');
  if (head && done && getComputedStyle(head).display !== 'none') {
    const upright = document.documentElement.dataset.layout === 'phone-portrait';
    // (a desktop's dock: its name, and a button that slides it in, as tall as the tracks' toolbar beside it)
    const dock = document.documentElement.dataset.layout === 'desktop';
    const h = head.getBoundingClientRect().height;
    const d = done.getBoundingClientRect();
    if (upright && h > 30) out.push(`the header is ${Math.round(h)} px tall: it should be a grip`);
    if (upright && d.width > 2) out.push('Done shows on a phone held upright with no keyboard up');
    if (dock) {
      if (d.width < 20 || done.getAttribute('aria-label') !== 'Close') out.push('the dock’s header has no Close');
      if (head.textContent.trim() !== 'HO[LO]-agent') out.push(`the dock’s header says "${head.textContent.trim()}"`);
      const tools = document.querySelector('.tracks-toolbar')?.getBoundingClientRect();
      const foot = head.getBoundingClientRect().bottom;
      if (tools && tools.height > 0 && Math.abs(tools.bottom - foot) > 1)
        out.push(
          `the dock’s header ends at ${Math.round(foot)} px, the tracks’ toolbar at ${Math.round(tools.bottom)} px`,
        );
    } else {
      if (!upright && d.width < 30) out.push('the sheet’s header has no Done');
      if (head.textContent.trim() !== 'Done') out.push(`the header says more than Done ("${head.textContent.trim()}")`);
    }
  }
  return out;
}

/**
 * The commands opened from a scan's review: over it (what's in the middle of where they are is theirs),
 * under its header (whose Commands button, beside Close, stays in reach), and the review still there.
 */
function scanOver() {
  const head = document.querySelector('.scan-window .scan-bar');
  const el = document.querySelector('.talk-page') ?? document.querySelector('.bar');
  if (!head) return ['the review closed'];
  if (!el) return ['the commands didn’t open'];
  const out = [];
  const r = el.getBoundingClientRect();
  const mid = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!mid || !el.contains(mid)) out.push(`they're under the review (${mid?.className ?? 'nothing'} is over them)`);
  if (el.classList.contains('talk-page') && r.top < head.getBoundingClientRect().bottom - 1)
    out.push('the page covers the review’s header');
  // (the page keeps it in reach to put the page away; a desktop's bar is a menu: a press outside closes it)
  const button = el.classList.contains('talk-page') ? head.querySelector('.cb-bar') : null;
  if (button) {
    const b = button.getBoundingClientRect();
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    if (!at || !button.contains(at))
      out.push(`the header’s Commands button is covered by ${at?.className ?? 'nothing'}`);
  }
  return out;
}

/** With the agent on, the commands opened over a scan's review offer to read it. */
function scanOffered() {
  const rows = [...document.querySelectorAll('.talk-page [role=option], .bar [role=option]')].map((e) =>
    e.textContent.trim(),
  );
  return rows.some((t) => t.startsWith('Read this scan'))
    ? []
    : [`they don't offer to read the scan (${rows.slice(0, 4).join(' / ') || 'nothing listed'})`];
}

/**
 * The page's line under its header (what the song's conversation runs with, and what's left of its
 * usage): there, whole, inside the page; and the line where the conversation changed hands, between
 * two turns.
 */
function runsFit() {
  const out = [];
  const page = document.querySelector('.talk-page');
  const line = page?.querySelector('.runs-pick, .talk-runs');
  if (!page || !line) return ['the page doesn’t say what the conversation runs with'];
  const box = page.getBoundingClientRect();
  const r = line.getBoundingClientRect();
  const picker = line.classList.contains('runs-pick');
  const words = picker ? line.title : line.textContent.trim();
  if (!/^(This song: )?Antigravity · Gemini-4-neon · high · (\d+% left|Used up, resets .+)$/.test(words))
    out.push(`the page’s line says “${words}”`);
  if (r.left < box.left - 1 || r.right > box.right + 1) out.push('the page’s line runs past the page');
  if (line.scrollWidth > line.clientWidth + 1) out.push('the page’s line is cut off');
  if (picker) {
    if (!['plain', 'half', 'low'].includes(line.dataset.tone))
      out.push(`the picker’s border is “${line.dataset.tone}”`);
    const field = line.closest('.field').getBoundingClientRect();
    if (r.left < field.left || r.right > field.right) out.push('the picker runs past the field');
    // (a long model's name may end in …, with enough of it to tell; its effort is whole)
    // every button of the box is inside it
    for (const el of line.closest('.field').querySelectorAll('button')) {
      const b = el.getBoundingClientRect();
      if (b.width && (b.left < field.left || b.right > field.right || b.top < field.top || b.bottom > field.bottom))
        out.push(`the field’s “${el.getAttribute('aria-label')}” is outside it`);
    }
    const model = line.querySelector('.runs-model');
    // (a phone of an ordinary width, a tablet and a desktop have room for the sample's whole name)
    if (innerWidth >= 375 && model && model.scrollWidth > model.clientWidth + 1)
      out.push('the picker’s model is cut short');
    // it has all the room between the buttons beside it, and says what's left there where that fits
    const beside = [line.previousElementSibling, line.nextElementSibling].map((el) => el?.getBoundingClientRect());
    if (!beside[0] || !beside[1] || r.left - beside[0].right > 8 || beside[1].left - r.right > 8)
      out.push('the picker leaves room beside it empty');
    const left = line.querySelector('.runs-usage');
    if (innerWidth >= 390 && r.width >= 220 && left && !left.getBoundingClientRect().width)
      out.push('the picker has room for what’s left, and doesn’t say it');
    const rest = line.querySelector('.runs-rest');
    if (!model || (model.scrollWidth > model.clientWidth + 1 && model.clientWidth < 40))
      out.push('the picker’s model has no room');
    if (!line.querySelector('.company-mark')?.getBoundingClientRect().width)
      out.push('the picker has no company’s mark');
    // the words have a line of their own, over the buttons
    const text = line.closest('.field').querySelector('textarea').getBoundingClientRect();
    if (text.bottom > r.top + 1 || text.width < field.width * 0.85) out.push('the words have no line of their own');
    {
      const e = rest?.getBoundingClientRect();
      if (!e?.width || e.right > r.right) out.push('the picker’s effort is cut off');
    }
  }
  for (const moved of page.querySelectorAll('.talk-moved')) {
    const m = moved.getBoundingClientRect();
    if (!/^Continued with /.test(moved.textContent)) out.push(`a changed-hands line says “${moved.textContent}”`);
    if (m.left < box.left - 1 || m.right > box.right + 1 || moved.scrollWidth > moved.clientWidth + 1)
      out.push('a changed-hands line doesn’t fit the page');
  }
  if (!page.querySelector('.talk-moved')) out.push('no line says where the conversation changed hands');
  return out;
}

/**
 * The chooser, open under a reply that ran out of usage: the harnesses that are ready as buttons (not
 * one that's used up; the one that ran out only as its limits show another of its models still runs),
 * the model and effort of the one picked, why the others aren't offered, and Continue; each whole,
 * inside the page, and big enough for a finger where that's what presses it, with Continue in sight.
 */
function chooserFits() {
  const out = [];
  const page = document.querySelector('.talk-page');
  const chooser = page?.querySelector('.talk-choose');
  const thread = page?.querySelector('.talk-thread');
  if (!page || !chooser || !thread) return ['the chooser isn’t open'];
  const box = page.getBoundingClientRect();
  const seen = thread.getBoundingClientRect();
  const offered = [...chooser.querySelectorAll('.talk-choose-seg .btn')].map((b) => b.textContent.trim());
  if (offered.join(', ') !== 'Claude Code, Grok Build (Cursor), Antigravity')
    out.push(`the chooser offers ${offered.join(', ') || 'nothing'}`);
  if (chooser.querySelector('.talk-choose-seg .btn.on')?.textContent.trim() !== 'Claude Code')
    out.push('the chooser picks no harness ahead');
  if (chooser.querySelectorAll('.talk-choose-run select').length !== 2)
    out.push('the chooser has no Model and Effort for the harness picked');
  const note = [...chooser.querySelectorAll('.talk-choose-note')].map((n) => n.textContent).join(' ');
  if (!/Codex is used up/.test(note)) out.push(`the chooser doesn’t say why Codex isn’t offered: “${note}”`);
  const finger = matchMedia('(pointer: coarse)').matches;
  for (const el of chooser.querySelectorAll('button, select, .talk-choose-title, .talk-choose-note')) {
    const r = el.getBoundingClientRect();
    const what = `the chooser’s “${(el.getAttribute('aria-label') ?? el.textContent).trim().slice(0, 30)}”`;
    if (!r.width || !r.height) out.push(`${what} doesn’t show`);
    if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`${what} runs past the page`);
    // (where the page is short, a phone on its side, its top is a scroll away: its last row is what's in sight)
    if (el.closest('.btns') && (r.top < seen.top - 1 || r.bottom > seen.bottom + 1))
      out.push(`${what} is out of sight`);
    if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1) out.push(`${what} is cut off`);
    if (finger && el.matches('button, select') && r.height < 32) out.push(`${what} is ${Math.round(r.height)}px tall`);
  }
  if (page.querySelector('.talk.newest > .btns')) out.push('the failed reply keeps its buttons beside the chooser');
  const go = [...chooser.querySelectorAll('.btns .btn')].map((b) => b.textContent.trim());
  if (go.join(', ') !== 'Not now, Continue') out.push(`the chooser ends with ${go.join(', ')}`);
  return out;
}

/**
 * The chooser opened from the page's line, nothing having failed: the song follows Settings, so that's
 * what's picked, and its button is for the song's next requests.
 */
function chooserFromLine() {
  const out = [];
  const chooser = document.querySelector('.talk-page .talk-choose');
  if (!chooser) return ['the page’s line doesn’t open the chooser'];
  const on = chooser.querySelector('.talk-choose-seg .btn.on')?.textContent.trim();
  if (on !== 'As in Settings') out.push(`the chooser opens on “${on}”, though the song follows Settings`);
  const go = [...chooser.querySelectorAll('.btns .btn')].map((b) => b.textContent.trim());
  if (go.join(', ') !== 'Not now, Use for this song') out.push(`the chooser ends with ${go.join(', ')}`);
  if (document.querySelector('.talk-runs')?.getAttribute('aria-expanded') !== 'true')
    out.push('the page’s line doesn’t say the chooser is open');
  return out;
}

/**
 * The picker's menu: over the field (a phone's, a sheet from the foot of the screen), inside the window,
 * every row and button whole and big enough for a finger, one model and one effort picked, the other
 * harnesses, and As in Settings, which the song follows.
 */
function runsMenuFits() {
  const menu = document.querySelector('.runs-menu');
  if (!menu) return ['the picker’s menu isn’t open'];
  const out = [];
  const box = menu.getBoundingClientRect();
  if (box.left < -1 || box.top < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1)
    out.push('the picker’s menu is partly off the screen');
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + 12);
  if (!top || !menu.contains(top)) out.push(`the picker’s menu is under ${top?.className ?? 'something'}`);
  const field = document.querySelector('.talk-page .field').getBoundingClientRect();
  if (!menu.classList.contains('sheet') && box.bottom > field.top + 1) out.push('the picker’s menu is over the field');
  const finger = matchMedia('(pointer: coarse)').matches;
  for (const el of menu.querySelectorAll('button')) {
    const r = el.getBoundingClientRect();
    const what = `the menu’s “${el.textContent.trim().slice(0, 30)}”`;
    if (r.left < box.left || r.right > box.right) out.push(`${what} runs past it`);
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${what} is cut off`);
    if (finger && r.height < 36) out.push(`${what} is ${Math.round(r.height)}px tall`);
  }
  // a phone's sheet: Done in reach, and enough of the page over it to press
  if (menu.classList.contains('sheet')) {
    const done = [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Done');
    const d = done?.getBoundingClientRect();
    if (!d || d.height < 44 || document.elementFromPoint(d.left + d.width / 2, d.top + d.height / 2) !== done)
      out.push('the picker’s sheet has no Done in reach');
    if (box.top < 100) out.push(`the picker’s sheet leaves ${Math.round(box.top)} px over it to press`);
  }
  if (menu.querySelectorAll('[aria-label="Model"] [aria-checked="true"]').length !== 1)
    out.push('the menu doesn’t have one Model picked');
  // the effort's dropdown says the one it runs at, inside the menu, and big enough to press
  const effort = menu.querySelector('select[aria-label="Effort"]');
  const e = effort?.getBoundingClientRect();
  if (effort?.selectedOptions[0]?.textContent !== 'High')
    out.push(`the menu’s Effort says “${effort?.selectedOptions[0]?.textContent}”`);
  else if (e.left < box.left || e.right > box.right || e.width < 100 || (finger && e.height < 40))
    out.push(`the menu’s Effort is ${Math.round(e.width)} by ${Math.round(e.height)} px`);
  const settings = [...menu.querySelectorAll('.runs-row')].at(-1);
  if (!settings?.textContent.startsWith('As in Settings')) out.push('the menu doesn’t end with As in Settings');
  if (settings?.getAttribute('aria-checked') !== 'true')
    out.push('As in Settings isn’t ticked, though the song follows it');
  return out;
}

/**
 * A reply out of usage: it offers to carry on once the limit has started again ("Carry on …"); or,
 * asked to, it says when it carries on by itself, with "Don't carry on" instead.
 */
function waitOffered() {
  const out = [];
  const newest = document.querySelector('.talk-page .talk.newest');
  if (!newest) return ['the page shows no newest turn'];
  const buttons = [...newest.querySelectorAll('.btns .btn')].map((b) => b.textContent.trim());
  const lines = [...newest.querySelectorAll('.reply-after')].map((l) => l.textContent.trim());
  const waits = lines.some((l) => /^It carries on by itself /.test(l));
  if (waits) {
    if (!buttons.includes('Don’t carry on')) out.push(`a reply that waits has ${buttons.join(', ') || 'no buttons'}`);
    if (buttons.some((b) => /^Carry on /.test(b))) out.push('a reply that waits still offers to carry on');
  } else if (!buttons.some((b) => /^Carry on /.test(b)))
    out.push(`a reply out of usage has ${buttons.join(', ') || 'no buttons'}, and no Carry on`);
  if (buttons.includes('Try again')) out.push('a reply out of usage offers Try again');
  return out;
}

/**
 * The first waiting request's menu, which this device sent: whole on the screen, Move up off (it's first),
 * then Move down, Edit, Copy and Delete.
 */
function queueMenuFits() {
  const menu = document.querySelector('.menu');
  if (!menu) return ['a waiting request’s menu isn’t open'];
  const out = [];
  const r = menu.getBoundingClientRect();
  if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight)
    out.push('the menu is partly off the screen');
  const items = [...menu.querySelectorAll('.item')].map((b) => `${b.textContent.trim()}${b.disabled ? ' (off)' : ''}`);
  // (Copy needs a page that may write to the clipboard)
  const want = ['Move up (off)', 'Move down', 'Edit', ...(navigator.clipboard ? ['Copy'] : []), 'Delete'];
  if (items.join(', ') !== want.join(', ')) out.push(`the menu has ${items.join(', ')}`);
  return out;
}

/**
 * The requests that wait on the song, under its conversation: a row each, whole and inside the page,
 * each with its menu; a held queue's first has Send, and no other.
 */
function queueFits() {
  const out = [];
  const page = document.querySelector('.talk-page');
  const queue = page?.querySelector('.talk-queue');
  if (!page || !queue) return ['the page doesn’t list the requests that wait'];
  const box = page.getBoundingClientRect();
  const rows = [...queue.querySelectorAll('.talk-queued')];
  if (rows.length !== 2) out.push(`the page lists ${rows.length} waiting requests, not 2`);
  const held = /^Waiting/.test(queue.querySelector('.talk-queue-title')?.textContent ?? '');
  rows.forEach((row, i) => {
    const what = `the waiting request “${row.querySelector('.you')?.textContent.trim().slice(0, 24)}”`;
    for (const el of row.querySelectorAll('.you, button')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) out.push(`${what} has a part that doesn’t show`);
      if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`${what} runs past the page`);
    }
    const buttons = [...row.querySelectorAll('button')].map(
      (b) => b.getAttribute('aria-label') ?? b.textContent.trim(),
    );
    if (!buttons.some((b) => b.startsWith('More for '))) out.push(`${what} has no menu`);
    if (buttons.includes('Send') !== (held && i === 0))
      out.push(`${what}: Send ${buttons.includes('Send') ? 'shows' : 'is missing'}`);
  });
  return out;
}

/**
 * The control bar at the window's width, looked at in the page: what's wrong with it, or null. It's no
 * wider than the window, nothing runs past it or sits over something else in it, and the song's name
 * isn't cut to a letter or two without the Songs button standing in for it.
 */
const BAR_FITS = () => {
  if (document.documentElement.dataset.layout?.startsWith('phone')) return null;
  const bar = document.querySelector('.control-bar');
  if (!bar) return 'no control bar';
  const b = bar.getBoundingClientRect();
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
  const name = (el) => el.getAttribute('aria-label') || el.title || el.className;
  const items = [...bar.querySelectorAll('button, .lcd')].filter(shown);
  for (const el of items) {
    const r = el.getBoundingClientRect();
    if (r.left < b.left - 0.5 || r.right > b.right + 0.5) return `${name(el)} runs past the bar`;
  }
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      if (items[i].contains(items[j]) || items[j].contains(items[i])) continue;
      const p = items[i].getBoundingClientRect();
      const q = items[j].getBoundingClientRect();
      if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1)
        return `${name(items[i])} is over ${name(items[j])} by ${Math.round(Math.min(p.right, q.right) - Math.max(p.left, q.left))} px`;
    }
  const title = bar.querySelector('.brand .title');
  if (!shown(bar.querySelector('.cb-songs')) && !(shown(title) && title.getBoundingClientRect().width >= 24))
    return "the song's name is cut to a letter or two, with no Songs button in its place";
  if (b.right > innerWidth + 0.5) return 'the bar is wider than the window';
  return null;
};

const CHECKS = {
  typedClear,
  linkedFits,
  bounceFormatsFit,
  cyclePanelFits,
  transposeFits,
  matchFits,
  runsFit,
  queueFits,
  waitOffered,
  chooserFromLine,
  runsMenuFits,
  queueMenuFits,
  chooserFits,
  scanOver,
  scanOffered,
  transportClear,
  dockBeside,
  solid,
  workingFits,
  windowClear,
  windowWhole,
  wide,
  keptFits,
  noticesFit,
  playbookFits,
  songChoiceFits,
  usageFits,
  keyFits,
  voiceFits,
  voiceStripFits,
  voiceReviewFits,
  takeNoticeFits,
  newSongFits,
  tray,
  noTray,
  viewFits,
  threadRoom,
  fitsOnce,
};

// ---- the agent's host, played here: on, this device allowed, and a song's conversation ----

/**
 * Two replies looked at on their own, as the newest turn (the bar shows only that one): takes compared
 * in two places, each with a row of buttons; and everything at once, as many and as long as a view can
 * have them.
 */
const NEWEST = {
  compare: {
    what: 'a reply comparing takes',
    turn(doc, now) {
      const lead = doc.tracks[2].id;
      const take = (label, version, from, to) => ({ label, do: { play: { from, to, version } } });
      const solo = (label, version) => ({ button: label, do: { play: { from: 1, to: 5, version, solo: [lead] } } });
      return {
        job: 'agj_00000000000e',
        request: 'The lead sounds thin: try a few other voices for it',
        reply:
          'I made three other voices for the lead, each kept as a version. Play each against the old one, then keep the one you like.',
        label: 'Lead voices',
        state: 'done',
        at: now - 100_000,
        view: {
          blocks: [
            {
              group: [
                {
                  choice: [
                    take('The old lead', 'before', 1, 5),
                    take('Glassy Pad Lead', 'Glassy', 1, 5),
                    take('Warm Saw Lead', 'Warm saw', 1, 5),
                    take('Soft Organ Lead', 'Soft organ', 1, 5),
                  ],
                },
                {
                  row: [
                    solo('Solo Glassy Pad Lead', 'Glassy'),
                    solo('Solo Warm Saw Lead', 'Warm saw'),
                    solo('Solo Soft Organ Lead', 'Soft organ'),
                  ],
                },
              ],
              title: 'Compare in the intro (bars 1–4)',
            },
            {
              group: [
                {
                  choice: [
                    take('Glassy Pad Lead', 'Glassy', 5, 9),
                    take('Warm Saw Lead', 'Warm saw', 5, 9),
                    take('Soft Organ Lead', 'Soft organ', 5, 9),
                  ],
                },
                {
                  row: [
                    { button: 'Keep Glassy Pad Lead', do: { keep: 'Glassy' } },
                    { button: 'Keep Warm Saw Lead', do: { keep: 'Warm saw' } },
                    { button: 'Keep Soft Organ Lead', do: { keep: 'Soft organ' } },
                  ],
                },
              ],
              title: 'Compare in the verse (bars 5–8) and choose',
            },
          ],
          versions: { before: 3, after: 4, Glassy: 4, 'Warm saw': 5, 'Soft organ': 6 },
        },
      };
    },
  },
  crowded: {
    what: 'a reply with everything at once',
    turn(doc, now) {
      const [keys, , lead, bass, drums] = doc.tracks.map((t) => t.id);
      const delay = doc.tracks[0].channel.inserts.find((p) => p.type === 'delay').id;
      const hall = doc.buses[0].id;
      const play = (version) => ({ play: { from: 9, to: 13, version, solo: [keys, drums] } });
      const takes = [
        ['Take one, close and dry', 'Take one'],
        ['Take two, with the room around it', 'Take two'],
        ['Take three, an octave up', 'Take three'],
        ['Take four, at half time', 'Take four'],
        ['Take five, doubled and wide', 'Take five'],
        ['Take six, the long one with the fills', 'Take six'],
      ];
      return {
        job: 'agj_00000000000f',
        request: 'Show me every take of the chorus and every setting I might want, all at once',
        reply: 'Here is all of it at once: six takes, what to keep, how they measure, and the settings to try.',
        label: 'Everything at once',
        state: 'done',
        at: now - 100_000,
        view: {
          blocks: [
            { text: 'Six takes of the chorus, bars 9–12, each with the drums', quiet: true },
            { choice: takes.map(([label, version]) => ({ label, do: play(version) })) },
            {
              row: [
                { button: 'Keep take one as it was played', do: { keep: 'Take one' } },
                { button: 'Keep take two with the room sound', do: { keep: 'Take two' } },
                { button: 'Keep take three an octave higher', do: { keep: 'Take three' } },
                { button: 'Ask for a seventh take in half time', do: { ask: 'Write a seventh take, in half time' } },
                { button: 'Open the chorus where it starts', do: { go: { bar: 9, track: keys } } },
              ],
            },
            {
              table: {
                head: ['Take', 'Bars', 'Notes', 'Loudest', 'Timing', ''],
                rows: takes
                  .slice(0, 5)
                  .map(([label, version], i) => [
                    label,
                    '9–12',
                    40 + i * 6,
                    `−${(6 + i * 0.7).toFixed(1)} dB`,
                    i % 2 ? 'a little behind the beat' : 'tight',
                    { button: 'Play', do: play(version) },
                  ]),
              },
            },
            {
              slider: { track: keys, param: `fx:${delay}:highcut` },
              label: 'The high cut of the keys’ delay, over the whole long chorus',
            },
            { slider: { track: bass, param: 'volume' }, label: 'Bass level' },
            {
              group: [
                ...[
                  ['time', 'Time'],
                  ['feedback', 'How often it repeats'],
                  ['highcut', 'High cut'],
                  ['mix', 'Mix'],
                ].map(([id, label]) => ({ slider: { track: keys, param: `fx:${delay}:${id}` }, label, knob: true })),
                { slider: { track: keys, param: 'pan' }, knob: true },
              ],
              title: 'The keys’ delay',
            },
            // a bank of faders, a name too long for its strip among them, and what an effect listens to
            {
              group: [
                { faders: [...doc.tracks.slice(0, 5).map((t) => t.id), hall, 'master'] },
                { select: { track: keys, param: `fx:${delay}:division` } },
              ],
              title: 'The balance',
            },
            {
              row: [
                { slider: { track: keys, param: `send:${hall}` }, label: 'How much of the keys goes to the hall' },
                { slider: { track: lead, param: 'pan' }, label: 'Where the lead sits' },
              ],
            },
            {
              row: [
                { toggle: { track: drums, param: 'mute' }, label: 'Mute the drums while you listen' },
                { toggle: { track: bass, param: 'solo' }, label: 'Solo the bass' },
                { toggle: { track: keys, param: `on:${delay}` }, label: 'The keys’ delay on' },
              ],
            },
            {
              list: [
                {
                  text: 'The chorus from its first bar, with every take one after another',
                  detail: 'bars 9–12, the loudest part of the song, where the takes differ the most',
                  do: { go: { bar: 9 } },
                },
                {
                  text: 'Take six on its own',
                  detail: 'the long one, with the fills at its end',
                  do: play('Take six'),
                },
                { text: 'What the takes have in common', detail: 'the same four chords, at the same tempo' },
              ],
            },
            {
              chart: takes.map(([label], i) => ({ y: -6 - ((i * 7) % 5) * 0.8, label })),
              kind: 'bars',
              unit: 'dB',
              ref: -6,
            },
            {
              group: [
                { notes: { track: keys, from: 9, to: 13 } },
                { wave: { track: keys, from: 9, to: 13 } },
                {
                  group: [
                    { text: 'A group inside a group, with its own buttons', quiet: true },
                    { button: 'Go to the start of the chorus', do: { go: { bar: 9 } } },
                    { button: 'Go to the end of the song', do: { go: { bar: 17 } } },
                  ],
                  title: 'And inside it another group, its title long enough for two lines',
                },
              ],
              title: 'The keys in the chorus, as notes and as a waveform',
            },
          ],
          versions: Object.fromEntries([
            ['before', 3],
            ['after', 4],
            ...takes.map(([, version], i) => [version, 4 + i]),
          ]),
        },
      };
    },
  },
  // a request that failed in passing: its harness's own words, then Try again
  again: {
    what: 'a reply that failed, with Try again',
    shows: '.btns .btn',
    turn(_doc, now) {
      return {
        job: 'agj_00000000000e',
        request: 'Double the keys an octave up in the last chorus, and open the filter over its last two bars',
        reply: null,
        label: null,
        state: 'failed',
        at: now - 100_000,
        harness: 'claude',
        model: 'opus',
        effort: 'high',
        error: 'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.',
      };
    },
  },
  // the same, with requests that wait behind it: held, the first of them has Send
  held: {
    what: 'a reply that failed, with requests held behind it',
    shows: '.btns .btn',
    held: true,
    turn(doc, now) {
      return NEWEST.again.turn(doc, now);
    },
  },
  // a request its harness's limit refused: what it said, then what HO[LO] knows of it, and no Try again
  usage: {
    what: 'a reply that ran out of usage',
    shows: '.reply-after',
    turn(_doc, now) {
      return {
        job: 'agj_00000000000e',
        request: 'Double the keys an octave up in the last chorus',
        reply: null,
        label: null,
        state: 'failed',
        at: now - 100_000,
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        error:
          'RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 51h7m.',
        stop: { why: 'usage', resets: now + 51 * 3_600_000 + 7 * 60_000 },
      };
    },
  },
  // the same, asked to carry on once its limit has started again: when it will, and a way to call that off
  waiting: {
    what: 'a reply that waits for its limit to start again',
    shows: '.reply-after + .reply-after',
    turn(doc, now) {
      const resets = now + 2 * 3_600_000 + 10 * 60_000;
      return {
        ...NEWEST.usage.turn(doc, now),
        error: 'You’ve hit your usage limit. Your limit will reset at 2:05 PM.',
        stop: { why: 'usage', resets },
        wait: resets + 15_000,
      };
    },
  },
};

/**
 * A conversation of three turns (a list, a brief, a choice with sliders; the third ran with another
 * harness than the two before it); `running`, a fourth that has worked 65 s; `newest`, a fourth from NEWEST.
 */
function conversation(doc, id, running, newest, own = false) {
  const now = Date.now();
  const ran = (harness, model, effort) => ({ harness, model, effort });
  const [keys, , , bass, drums] = doc.tracks.map((t) => t.id);
  const turns = [
    {
      job: 'agj_00000000000a',
      request: 'Tighten the hats in bars 3–4',
      reply: 'Quantized the hats in bars 3–4 to sixteenths at 70% strength.',
      label: 'Tighten hats',
      state: 'done',
      at: now - 600_000,
      ...ran('antigravity', 'gemini-4-neon', 'high'),
      view: {
        blocks: [
          {
            list: [
              { text: 'Bars 3–4 before', detail: 'loose', do: { play: { from: 3, to: 5, version: 'before' } } },
              { text: 'Bars 3–4 after', detail: 'tight', do: { play: { from: 3, to: 5, version: 'after' } } },
              { text: 'The drums', do: { go: { track: drums } } },
            ],
          },
        ],
        versions: { before: 1, after: 2 },
      },
    },
    {
      job: 'agj_00000000000b',
      request: 'Write a brief for my own agent to add a tempo map',
      reply: 'Here is a brief for your harness.',
      label: 'Brief',
      state: 'done',
      at: now - 400_000,
      ...ran('antigravity', 'gemini-4-neon', 'high'),
      brief: 'Add a tempo map to the song.\nRun `pnpm test` when done.\nThe format is at https://example.com/tempo.',
      briefWarnings: [
        { line: 1, kind: 'command' },
        { line: 2, kind: 'url' },
      ],
    },
    {
      job: 'agj_00000000000c',
      request: 'Write three bass lines for the verse, and let me hear each against the drums before I pick',
      reply: 'I wrote three bass takes for the verse, each kept as a version: play them and keep the one you like.',
      label: 'Three bass takes',
      state: 'done',
      at: now - 200_000,
      // (another harness than the turn before it: a line between them says the conversation changed hands)
      ...ran('claude', 'opus', 'high'),
      view: {
        blocks: [
          { text: 'Bars 5–12, with the drums', quiet: true },
          {
            choice: [
              { label: 'Take 1', do: { play: { from: 5, to: 13, solo: [bass, drums] } } },
              { label: 'Take 2', do: { play: { from: 5, to: 13 } } },
              { label: 'Take 3', do: { play: { from: 5, to: 13 } } },
            ],
          },
          { slider: { track: bass, param: 'volume' }, label: 'Bass level' },
          { slider: { track: keys, param: 'volume' }, label: 'Keys level' },
          { button: 'Keep Take 3', do: { keep: 'after' } },
        ],
        versions: { before: 2, after: 3 },
        // its takes and Keep again, for a phone's tray once it has been read
        dock: [
          {
            choice: [
              { label: 'Take 1', do: { play: { from: 5, to: 13, solo: [bass, drums] } } },
              { label: 'Take 2', do: { play: { from: 5, to: 13 } } },
              { label: 'Take 3', do: { play: { from: 5, to: 13 } } },
            ],
          },
          { button: 'Keep Take 3', do: { keep: 'after' } },
        ],
      },
    },
  ];
  const job = running
    ? {
        id: 'agj_00000000000d',
        project: id,
        device: 'dev_uicheck0000',
        state: 'running',
        request: 'Make the chorus lift: double the keys an octave up and open the filter over the last two bars',
        line: 'Writing the keys an octave up in bars 13–20',
        started: now - 65_000,
      }
    : null;
  if (job)
    turns.push({ job: job.id, request: job.request, reply: null, label: null, state: 'running', at: job.started });
  if (newest) turns.push(NEWEST[newest].turn(doc, now));
  // what waits on the song behind a request that works (one of this device's, one of another's), or,
  // held, behind one that failed
  const waits = running || NEWEST[newest]?.held;
  const queue = waits
    ? [
        {
          id: 'agq_00000000000a',
          text: 'Then write a counter-melody for the second verse, an octave above the lead, and keep it sparse',
          device: 'dev_uicheck0000',
          at: now - 30_000,
        },
        { id: 'agq_00000000000b', text: 'Bounce it when that’s done', device: 'dev_another000', at: now - 10_000 },
      ]
    : [];
  return {
    thread: { id: 'agt_uicheck', harness: 'claude', turns },
    job,
    // (the song's own choice, in the scenario that has one: Antigravity on its plan, as Settings has it)
    choice: own ? { harness: 'antigravity', model: 'gemini-4-neon', effort: 'high' } : null,
    queue,
    held: queue.length > 0 && !running,
    now,
  };
}

/**
 * The four harnesses as a host might have them, for Settings › Agent: Claude Code with its week nearly
 * used and a five-hour limit that has started again since it was read, Codex with its week used up,
 * Cursor (which reports no limits; its version doesn't work with this HO[LO], nor does the next one), and
 * Antigravity, whose limits go by groups of models, in use.
 */
function harnesses(now) {
  const hour = 3_600_000;
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'];
  const one = (id, name, version, more) => ({ id, name, found: true, sealed: true, signedIn: true, version, ...more });
  return [
    one('claude', 'Claude Code', '2.1.322', {
      plan: 'max',
      // an API key beside its plan, which its requests use (only its last four characters reach the studio)
      key: { ends: 'Qx4F' },
      models: ['opus', 'sonnet'],
      efforts,
      mustChoose: true,
      limits: {
        at: now - 9 * hour,
        groups: [
          {
            windows: [
              { minutes: 10080, used: 0.88, resets: now + 51 * hour },
              { minutes: 300, used: 0.4, resets: now - 4 * hour },
            ],
          },
        ],
      },
    }),
    one('codex', 'Codex', '0.167.1', {
      plan: 'plus',
      models: ['gpt-6-luna'],
      efforts,
      defaultModel: 'gpt-6-luna',
      update: { available: true, latest: '0.170.0' },
      limits: {
        at: now - 60_000,
        note: '1 early reset of its limit available, in Codex',
        groups: [
          {
            windows: [
              { minutes: 10080, used: 1, resets: now + 55 * hour },
              { minutes: 300, used: 0.4, resets: now + 1.4 * hour },
            ],
          },
        ],
      },
    }),
    one('cursor', 'Grok Build (Cursor)', '2026.11.11-043ef28', {
      plan: 'Pro+',
      models: ['auto'],
      efforts: [],
      defaultModel: 'auto',
      update: { available: true, latest: '2026.12.29-c9d2c23', held: 'wait' },
      broken: 'wait',
    }),
    one('antigravity', 'Antigravity', '1.5.18', {
      models: ['gemini-4-neon', 'claude-opus-5-5'],
      efforts,
      modelEfforts: { 'gemini-4-neon': efforts, 'claude-opus-5-5': [] },
      limits: {
        at: now - 60_000,
        groups: [
          {
            name: 'Gemini Models',
            models: ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Argon', 'Orchestrator (Neon)', 'Gemini 3.8 Flash'],
            windows: [
              { minutes: 10080, used: 0.627, resets: now + 134 * hour },
              { minutes: 300, used: 0.12, resets: now + 4.5 * hour },
            ],
          },
          {
            name: 'Claude and GPT models',
            models: ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'GPT-OSS 120B'],
            windows: [
              { minutes: 10080, used: 0 },
              { minutes: 300, used: 0 },
            ],
          },
        ],
      },
    }),
  ];
}

/** What the requests of the last 30 days used, by harness and model. */
const USED = [
  { harness: 'claude', model: 'opus', effort: 'high', requests: 98, input: 412_000, cached: 2_950_000, output: 61_400 },
  {
    harness: 'claude',
    model: 'sonnet',
    effort: 'medium',
    requests: 26,
    input: 88_000,
    cached: 512_000,
    output: 12_300,
  },
  {
    harness: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'high',
    requests: 1204,
    input: 91_240_000,
    cached: 310_000_000,
    output: 2_044_000,
  },
  { harness: 'codex', model: 'gpt-6-luna', effort: 'low', requests: 12, input: 96_000, cached: 610_000, output: 5_200 },
  { harness: 'cursor', model: 'auto', effort: '', requests: 9, input: 54_000, cached: 141_000, output: 3_900 },
];

/**
 * A browser where the agent is on and this device allowed: its token is kept as a paired device's is,
 * and the agent's routes are answered here (the live channel's hello with a token the host doesn't
 * know is only that: no device).
 */
async function withAgent(ctx, doc, id, running, newest, own = false) {
  await ctx.addInitScript(() => {
    localStorage.setItem('holo:agent-token', 'ui-check-token');
    localStorage.setItem('holo:agent-device', 'dev_uicheck0000');
  });
  // Settings › Agent › Voice: HO[LO]'s own engine downloading, OpenAI in use on a key, ElevenLabs keyless
  await ctx.route('**/api/speech**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        engine: 'openai',
        runner: 'here',
        state: {
          state: 'installing',
          done: 293_000_000,
          total: 702_000_000,
          line: 'Downloading the speech model, Parakeet TDT 0.6B v3 (671 MB)',
        },
        engineInfo: { name: 'sherpa-onnx', version: '2.0.3' },
        model: { id: 'parakeet-tdt-0.6b-v3-int8', name: 'Parakeet TDT 0.6B v3' },
        sizes: { download: 702_000_000, disk: 900_000_000 },
        memory: 16 * 1024 ** 3,
        platform: 'linux-x64',
        keys: { openai: { ends: 'T7mQ' } },
        keysWelcome: true,
      }),
    }),
  );
  await ctx.route('**/api/agent**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/agent')
      return json({
        enabled: true,
        allowed: true,
        pairing: false,
        runner: { connected: true, keyed: true, state: 'ready' },
      });
    if (path === '/api/agent/settings')
      return json({
        enabled: true,
        harness: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        harnesses: harnesses(Date.now()),
        usage: {
          days: 30,
          rows: USED,
          // what Claude Code's API key spent this month (it runs on it: `auths`)
          keys: {
            since: Date.now() - 2 * 86_400_000,
            rows: [{ harness: 'claude', requests: 12, input: 40_000, cached: 610_000, output: 9_800, cost: 41.2 }],
          },
        },
        auths: { claude: 'key' },
      });
    if (path === '/api/agent/devices')
      return json({
        devices: [{ id: 'dev_uicheck0000', name: 'UI check', added: 1, seen: 1, current: true }],
        requests: [],
      });
    if (path === '/api/agent/harnesses/look') return json({ ok: true });
    if (path.startsWith('/api/agent/threads/')) return json(conversation(doc, id, running, newest, own));
    // this device's notices outside HO[LO]: on, for long runs (Settings › Agent says when they come)
    if (path === '/api/agent/push')
      return json({
        key: `B${'A'.repeat(86)}`,
        mode: 'long',
        endpoint: 'https://fcm.googleapis.com/fcm/send/ui-check',
        unseen: 2,
      });
    if (path === '/api/agent/seen') return json({ unseen: 0 });
    // a voice request: its take sent, split, and two melodies found in it
    if (path === '/api/agent/attachments') return json({ id: 'att_uichecktake' });
    if (path === '/api/agent/voice') return json({ id: 'vox_uicheck00001' });
    if (path === '/api/agent/voice/vox_uicheck00001')
      return json({
        done: true,
        text: 'Add a vocal track to the second verse with this melody [melody 1], then two tracks of harmonies under it, and this as the bridge [melody 2]',
        melodies: [
          { index: 1, attachment: 'att_uicheckmel1', name: 'Melody 1.wav', start: 0.1, end: 0.5, notes: 8 },
          { index: 2, attachment: 'att_uicheckmel2', name: 'Melody 2.wav', start: 0.5, end: 0.8, notes: 5 },
        ],
        take: 'att_uichecktake',
        engine: 'host',
        // heard poorly: said over the field, with Record again and Send anyway
        quality: {
          words:
            'Hard to hear: very quiet, noisy and a low rumble. Sounds like a Bluetooth or headset microphone. Melody 2: only 5 notes came through.',
        },
      });
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Not here"}' });
  });
}

// ---- the screens, and what's opened on each ----

const touch = { hasTouch: true, isMobile: true };
const SCREENS = [
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
  { name: 'small desktop', viewport: { width: 1180, height: 700 } },
  // (narrower than a desktop, with a mouse: the tablet's layout under the mouse's smaller controls)
  { name: 'narrow window', viewport: { width: 1024, height: 700 } },
  { name: 'tablet', viewport: { width: 1024, height: 768 }, ...touch },
  { name: 'phone', viewport: { width: 390, height: 844 }, ...touch },
  { name: 'small phone', viewport: { width: 320, height: 568 }, ...touch },
  { name: 'phone on its side', viewport: { width: 844, height: 390 }, ...touch },
];

/**
 * Settings' page `name`, open: its tab, or on a phone its row in the list of pages (`phoneName` where
 * a phone has it as a page of its own: Bounces, Storage), from a page back to the list first.
 */
async function settingsTo(page, press, name, phoneName = name) {
  await page.locator('.dialog.settings').waitFor();
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.count()) return press(tab);
  const back = page.locator('.dialog.settings .dialog-back');
  if (await back.count()) await press(back);
  const row = page.locator('.settings-row', {
    has: page.locator('.settings-row-name', { hasText: new RegExp(`^${phoneName}$`) }),
  });
  await press(row);
}

/** A control by the start of its title or its name (the one that shows: a bar keeps some for other widths). */
const control = (page, text) =>
  page.locator(`button[title^="${text}"]:visible, button[aria-label^="${text}"]:visible`).first();

/**
 * The commands: on a desktop the bar (Ctrl /), elsewhere the page (the slash button, Done to close);
 * `agentOn`, a desktop has the page too, as its dock (the slash button, its header's Close). Each says
 * what's checked besides.
 */
function commands(page, layout, press, agentOn = false) {
  const dock = layout === 'desktop' && agentOn;
  const page_ = layout !== 'desktop' || dock;
  const open = () => (page_ ? press(control(page, 'Commands')) : page.keyboard.press('Control+/'));
  // (a phone held upright has a grip for a header, and across a phone on its side, typing, the sheet has
  // none: the Commands button, over or beside it, puts it away; a tablet's sheet has Done, a dock Close)
  const shut = () =>
    !page_
      ? page.keyboard.press('Escape')
      : dock
        ? press(page.locator('.talk-head button[aria-label="Close"]'))
        : layout === 'tablet'
          ? press(page.locator('.talk-head button', { hasText: 'Done' }))
          : press(control(page, 'Commands'));
  const field = () => page.locator('.talk-page .field textarea, .bar .field input').first();
  const name = dock
    ? 'Commands dock'
    : layout === 'desktop'
      ? 'Commands'
      : layout === 'phone-portrait'
        ? 'Commands page'
        : 'Commands sheet';
  const checks = dock ? ['transportClear', 'dockBeside', 'solid'] : page_ ? ['transportClear', 'solid'] : ['solid'];
  const typed = [
    `${name}, typed`,
    async () => {
      await open();
      await field().fill('mix');
    },
    // (with the agent on, what's typed stays through the bar closing: emptied, as a search that's done
    // with is, so the views after this one open on an empty field)
    async () => {
      await field().fill('');
      await shut();
    },
    checks,
  ];
  if (layout === 'phone-portrait') return [[name, open, shut, checks], typed];
  // a plugin's window opened beside the sheet: whole, over it. The mixer is shown first (on a phone its
  // tab, elsewhere X), and the slot pressed is one the sheet leaves in sight
  const mixer = () =>
    layout === 'phone-landscape'
      ? press(page.locator('.tabbar button', { hasText: 'Mixer' }).first())
      : page.keyboard.press('x');
  const windowed = [
    `${name}, a plugin's window opened`,
    async () => {
      await mixer();
      await page.waitForTimeout(300);
      // (a phone on its side has rows, their slots folded away: the first row's FX opens its own,
      // before the sheet comes up over the rows' ends)
      if (layout === 'phone-landscape') {
        await press(page.locator('.mixer.rows .strip-more:not(.none)').first());
        await page.waitForTimeout(300);
      }
      await open();
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        const sheet = document.querySelector('.talk-page').getBoundingClientRect().left;
        const slot = [...document.querySelectorAll('.mixer .slot.filled')].find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right < sheet;
        });
        slot?.scrollIntoView({ block: 'center' });
        slot?.setAttribute('data-ui-check', 'slot');
      });
      await press(page.locator('[data-ui-check="slot"] .grow'));
    },
    async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
      await shut();
      await page.waitForTimeout(250);
      if (layout === 'phone-landscape') await press(page.locator('.tabbar button', { hasText: 'Tracks' }).first());
      else await page.keyboard.press('x');
    },
    ['windowClear'],
  ];
  // on its side, typing widens the sheet across the column, over the keyboard (one coming up is played:
  // what shows of the page gets shorter, as on an iPhone)
  const keyboard = (up) =>
    page.evaluate((up) => {
      const view = window.visualViewport;
      if (up) Object.defineProperty(view, 'height', { configurable: true, get: () => Math.round(innerHeight / 2) });
      else delete view.height;
      view.dispatchEvent(new Event('resize'));
    }, up);
  if (layout === 'phone-landscape')
    return [
      [name, open, shut, checks],
      [
        `${name}, typing`,
        async () => {
          await open();
          await field().focus();
          await keyboard(true);
        },
        async () => {
          await keyboard(false);
          await shut();
        },
        [...checks, 'wide'],
      ],
      windowed,
    ];
  if (dock) return [[name, open, shut, checks], typed, windowed];
  if (layout === 'tablet') return [[name, open, shut, checks], windowed];
  return [[name, open, shut, checks]];
}

/**
 * With the agent on: the page (a desktop's dock) with the song's conversation, or a request working; and the
 * newest reply's dock, once it has been read: on a phone the tray, put away with ×, and nowhere else.
 */
function agentViews(page, layout, finger, running) {
  const press = (loc) => (finger ? loc.tap() : loc.click());
  const [, open, shut, checks] = commands(page, layout, press, true)[0];
  const where = layout === 'desktop' ? 'Dock' : 'Page';
  // Settings › Agent, this device allowed: its harness, what it asks first, its notices, its devices
  const settings = [
    'Settings › Agent',
    async () => {
      await press(control(page, 'Settings'));
      await settingsTo(page, press, 'Agent');
      await page.locator('.agent-notices .seg .btn.on').waitFor();
      await page.locator('.agent-notices').scrollIntoViewIfNeeded();
    },
    () => page.keyboard.press('Escape'),
    ['noticesFit', 'playbookFits', 'usageFits'],
  ];
  const playbook = [
    'Settings › Agent, the playbook explained',
    async () => {
      await press(control(page, 'Settings'));
      await settingsTo(page, press, 'Agent');
      const row = page.locator('.agent-playbook');
      await row.scrollIntoViewIfNeeded();
      await press(row.locator('.set-info'));
      await row.locator('.set-hint:not([hidden])').waitFor();
    },
    () => page.keyboard.press('Escape'),
    ['playbookFits'],
  ];
  // the same, every harness opened: its states, every limit, its plan, the requests by model
  const usage = [
    'Settings › Agent, usage unfolded',
    async () => {
      await press(control(page, 'Settings'));
      await settingsTo(page, press, 'Agent');
      // (every harness starts folded)
      await page.locator('[aria-label="Harness"] .harness-more').first().waitFor();
      for (let i = 0; i < 4; i++) {
        const more = page.locator('[aria-label="Harness"] .harness-more[aria-expanded="false"]').first();
        if (!(await more.count())) break;
        await more.scrollIntoViewIfNeeded();
        await press(more);
      }
      await page.locator('.usage-through').nth(3).waitFor();
    },
    () => page.keyboard.press('Escape'),
    ['usageFits'],
  ];
  // the same, adding Antigravity's API key (Claude Code runs on its own): Uses, the key's line, the field
  const keys = [
    'Settings › Agent, adding a key',
    async () => {
      await press(control(page, 'Settings'));
      await settingsTo(page, press, 'Agent');
      // (every harness starts folded)
      await page.locator('[aria-label="Harness"] .harness-more').first().waitFor();
      for (let i = 0; i < 4; i++) {
        const more = page.locator('[aria-label="Harness"] .harness-more[aria-expanded="false"]').first();
        if (!(await more.count())) break;
        await more.scrollIntoViewIfNeeded();
        await press(more);
      }
      const add = page.getByRole('button', { name: 'Add a Gemini API key' });
      await add.scrollIntoViewIfNeeded();
      await press(add);
      await page.locator('.harness-key-add input.harness-key-input').waitFor();
      await page.locator('.harness-key-add').scrollIntoViewIfNeeded();
    },
    () => page.keyboard.press('Escape'),
    ['keyFits'],
  ];
  // Settings › Agent › Voice: HO[LO]'s own engine downloading, OpenAI in use, ElevenLabs without a key
  const openVoice = async () => {
    await press(control(page, 'Settings'));
    await settingsTo(page, press, 'Agent');
    await page.locator('.voice-engines .harness-radio').first().waitFor();
    // the one in use opened (every engine starts folded)
    const more = page.locator('.voice-engines .agent-harness.current .harness-more[aria-expanded="false"]');
    if (await more.count()) await press(more);
    await page.locator('.voice-engines').scrollIntoViewIfNeeded();
  };
  const voice = ['Settings › Agent › Voice', openVoice, () => page.keyboard.press('Escape'), ['voiceFits']];
  // the same, adding ElevenLabs' key
  const voiceKey = [
    'Settings › Agent › Voice, adding a key',
    async () => {
      await openVoice();
      const add = page.locator('.voice-engines .harness-end .btn', { hasText: 'Add a key' });
      await add.scrollIntoViewIfNeeded();
      await press(add);
      await page.locator('.voice-engines .harness-key-add input.harness-key-input').waitFor();
      await page.locator('.voice-engines .harness-key-add').scrollIntoViewIfNeeded();
    },
    () => page.keyboard.press('Escape'),
    ['voiceFits'],
  ];
  // the mic: a request being recorded (the fake microphone's beep), then one to look over, its words in
  // the field and its take and two melodies as chips
  const speak = async () => {
    await open();
    await press(page.getByRole('button', { name: 'Speak a request' }));
    await page.locator('.voice-strip .voice-stop').waitFor();
  };
  const spoken = async () => {
    // (what was put in the field goes, so the views after this one open on an empty field)
    for (let i = 0; i < 4 && (await page.locator('.talk-page .att-x').count()); i++)
      await press(page.locator('.talk-page .att-x').first());
    await page.locator('.talk-page .field textarea').fill('');
    await shut();
  };
  // Songs › New, the agent on: the mic that starts the song by voice
  const sheetMic = [
    'Songs › New, the agent on',
    async () => {
      await press(control(page, 'Songs'));
      await press(page.locator('.dialog.songs header').getByRole('button', { name: 'New' }));
      await page.locator('.songs-sheet .song-new-name').waitFor();
    },
    async () => {
      await press(page.locator('.songs-sheet').getByRole('button', { name: 'Close' }));
      await page.keyboard.press('Escape');
    },
    ['newSongFits'],
  ];
  const recording = [
    `${where}: recording a request`,
    async () => {
      await speak();
      await page.waitForTimeout(1200);
    },
    async () => {
      await press(page.locator('.voice-strip button[aria-label="Throw the recording away"]'));
      await shut();
    },
    [...checks, 'voiceStripFits'],
  ];
  const review = [
    `${where}: a voice request to look over`,
    async () => {
      await speak();
      await page.waitForTimeout(900);
      await press(page.locator('.voice-strip .voice-stop'));
      await page.locator('.talk-page .field .att').nth(2).waitFor();
    },
    spoken,
    [...checks, 'voiceReviewFits', 'takeNoticeFits'],
  ];
  // the reply read on the page (or the bar), then closed
  const read = async () => {
    await open();
    await page.waitForTimeout(300);
    await shut();
  };
  const tray = layout.startsWith('phone')
    ? [
        ['Tray', read, null, ['tray', 'transportClear', 'viewFits']],
        ['Tray, put away', () => press(page.locator('.tray button[aria-label="Put this away"]')), null, ['noTray']],
      ]
    : [['No tray', read, null, ['noTray']]];
  return running
    ? [
        [
          `${where}: working turn`,
          open,
          shut,
          [...checks, 'workingFits', 'threadRoom', 'queueFits', ...(layout === 'phone-landscape' ? [] : ['runsFit'])],
        ],
        [
          `${where}: a waiting request’s menu`,
          async () => {
            await open();
            const more = page.locator('.talk-queued button[aria-haspopup="menu"]').first();
            await more.scrollIntoViewIfNeeded();
            await press(more);
            await page.locator('.menu').waitFor();
          },
          async () => {
            await page.keyboard.press('Escape');
            await page.locator('.menu').waitFor({ state: 'detached' });
            await shut();
          },
          ['queueMenuFits'],
        ],
      ]
    : [
        settings,
        playbook,
        usage,
        keys,
        recording,
        review,
        sheetMic,
        voice,
        voiceKey,
        [`${where} with a thread`, open, shut, [...checks, 'viewFits', 'fitsOnce', 'threadRoom', 'runsFit']],
        // the picker's menu; on a phone on its side, the chooser from the page's line
        ...(layout === 'phone-landscape'
          ? []
          : [
              [
                `${where}: the picker’s menu`,
                async () => {
                  await open();
                  await press(page.locator('.runs-pick'));
                  await page.locator('.runs-menu').waitFor();
                  await page.waitForTimeout(250);
                },
                async () => {
                  await page.keyboard.press('Escape');
                  if (!(await page.locator('.talk-page').count()))
                    throw new Error('Escape closed the page, not the menu');
                  await page.locator('.runs-menu').waitFor({ state: 'detached' });
                  await shut();
                },
                ['runsMenuFits'],
              ],
            ]),
        ...(layout !== 'phone-landscape'
          ? []
          : [
              [
                `${where}: the chooser, from its line`,
                async () => {
                  await open();
                  await press(page.locator('.talk-runs'));
                  await page.locator('.talk-choose .btn.primary').waitFor();
                },
                shut,
                [...checks, 'chooserFromLine'],
              ],
            ]),
        // a desktop's dock, typed in (the commands it finds, over its field) and with a plugin's window opened
        ...(layout === 'desktop' ? commands(page, layout, press, true).slice(1) : []),
        // an earlier turn opened: its view drawn
        [
          `${where} with a thread, a turn opened`,
          async () => {
            await open();
            await press(page.locator('.talk-row').last());
          },
          shut,
          [...checks, 'viewFits', 'threadRoom'],
        ],
        ...tray,
        ...scanViews(page, layout, press, true),
      ];
}

/** The page (a desktop's dock) with a reply of NEWEST's as its newest turn: its view laid out whole. */
/** Settings › Agent for a song with its own choice: the note over the harnesses. */
function songChoiceViews(page, finger) {
  const press = (loc) => (finger ? loc.tap() : loc.click());
  return [
    [
      'Settings › Agent, the song’s own choice',
      async () => {
        await press(control(page, 'Settings'));
        await settingsTo(page, press, 'Agent');
        await page.locator('.agent-song-choice').waitFor();
        await page.locator('.agent-song-choice').scrollIntoViewIfNeeded();
      },
      () => page.keyboard.press('Escape'),
      ['songChoiceFits'],
    ],
  ];
}

function replyViews(page, layout, finger, newest) {
  const press = (loc) => (finger ? loc.tap() : loc.click());
  const [, open, shut, checks] = commands(page, layout, press, true)[0];
  const where = layout === 'desktop' ? 'Dock' : 'Page';
  return [
    [
      `${where}: ${NEWEST[newest].what}`,
      async () => {
        await open();
        const shows = NEWEST[newest].shows ?? '.agent-view';
        await page.locator(`.talk.newest ${shows}, .bar .talk ${shows}`).first().waitFor();
      },
      shut,
      // (a reply with no view of the agent's has none to fit)
      NEWEST[newest].shows
        ? [
            ...checks,
            ...(newest === 'usage' || newest === 'waiting' ? ['waitOffered'] : []),
            ...(newest === 'held' ? ['queueFits'] : []),
          ]
        : [...checks, 'viewFits'],
    ],
    // out of usage: Continue with… opens the chooser under it
    ...(newest === 'usage'
      ? [
          [
            `${where}: the chooser, under a reply that ran out of usage`,
            async () => {
              await open();
              await press(page.locator('.talk.newest .btns .btn', { hasText: 'Continue with…' }));
              await page.locator('.talk-choose .btn.primary').waitFor();
            },
            shut,
            [...checks, 'chooserFits'],
          ],
        ]
      : []),
  ];
}

/** What to look at on a screen: each opens something, and says how to close it again (and what's checked besides). */
/**
 * A scan's review, opened from the Score (on a phone held upright, behind its ⋯), then the commands
 * from its header's button, closed with Escape (the review stays), and the review closed. With the
 * agent on, the commands must offer to read the scan.
 */
function scanViews(page, layout, press, agent) {
  const toScan = async () => {
    await page.keyboard.press('n');
    await page.waitForTimeout(300);
    if (layout === 'phone-portrait') {
      await press(control(page, 'More'));
      await press(page.getByRole('menuitem', { name: 'Scan…' }));
    } else await press(control(page, 'Scan sheet music'));
  };
  const open = async () => {
    await toScan();
    await press(page.locator('.scan-earlier .scan-open').first());
    await page.locator('.scan-row').first().waitFor();
  };
  // an earlier scan's delete, asked first: the question laid out whole, and Keep bringing the scan back
  const ask = async () => {
    await toScan();
    await press(page.locator('.scan-earlier button[title="Delete this scan"]').first());
    await page.locator('.scan-earlier-row.asking').waitFor();
  };
  const keep = async () => {
    await press(page.locator('.scan-earlier-row.asking').getByRole('button', { name: 'Keep' }));
    if (!(await page.locator('.scan-earlier .scan-open').count())) throw new Error('Keep didn’t bring the scan back');
    await press(page.locator('.scan-window button[title="Close"]'));
    await page.keyboard.press('n');
  };
  const commandsOpen = async () => {
    await press(page.locator('.scan-window .cb-bar'));
    await page.locator('.talk-page, .bar').first().waitFor();
  };
  const shut = async () => {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    if (!(await page.locator('.scan-window .scan-bar').count()))
      throw new Error('Escape closed the review, not the commands');
    if (await page.locator('.talk-page, .bar').count()) throw new Error('Escape left the commands open');
    await press(page.locator('.scan-window button[title="Close"]'));
    await page.keyboard.press('n');
  };
  return [
    ['Scan, an earlier scan’s delete asked', ask, keep],
    ['Scan review', open, null],
    ['Scan review, its commands', commandsOpen, shut, agent ? ['scanOver', 'scanOffered'] : ['scanOver']],
  ];
}

/**
 * The Step Grid: the song's Drums selected and shown as steps, both from the bar (its commands are
 * the one way that's the same on every screen), then the Piano Roll again for the views after it.
 */
function stepGrid(page, layout, press) {
  const sheet = layout !== 'desktop';
  const open = () => (sheet ? press(control(page, 'Commands')) : page.keyboard.press('Control+/'));
  const field = () => page.locator('.talk-page .field textarea, .bar .field input').first();
  const run = async (typed) => {
    await open();
    await field().fill(typed);
    await page.keyboard.press('Enter');
    // (a sheet stays for the next command: put away, as a person would)
    if (
      sheet &&
      (await field()
        .isVisible()
        .catch(() => false))
    )
      await press(control(page, 'Commands'));
  };
  return [
    'Step Grid',
    async () => {
      await run('Select track: Drums');
      await run('Step Grid');
      if (layout.startsWith('phone')) await press(page.locator('.tabbar button', { hasText: 'Step Grid' }).first());
      await page.locator('.steps .step').first().waitFor();
    },
    async () => {
      await run('Piano Roll');
      if (layout.startsWith('phone')) await press(page.locator('.tabbar button', { hasText: 'Tracks' }).first());
      else if (!(await page.locator('.roll').count())) await page.keyboard.press('p');
      if (await page.locator('.steps').count())
        throw new Error('the Step Grid is still there after the Piano Roll was asked for');
    },
  ];
}

/**
 * The Piano Roll with other tracks' notes faint behind the one being edited: all of them, with the menu
 * that names them open (the bar's chip; on a phone held upright, ⋯), then only those selected with it.
 */
function otherNotesViews(page, layout, press) {
  const phone = layout.startsWith('phone');
  const sheet = layout !== 'desktop';
  const command = async (typed) => {
    await (sheet ? press(control(page, 'Commands')) : page.keyboard.press('Control+/'));
    const field = page.locator('.talk-page .field textarea, .bar .field input').first();
    await field.fill(typed);
    await page.keyboard.press('Enter');
    if (sheet && (await field.isVisible().catch(() => false))) await press(control(page, 'Commands'));
  };
  const roll = async () => {
    if (phone) await press(page.locator('.tabbar button', { hasText: 'Piano Roll' }).first());
    else if (!(await page.locator('.roll').count())) await page.keyboard.press('p');
    await page.locator('.roll').waitFor();
  };
  const menu = async () => {
    if (layout === 'phone-portrait') {
      await press(control(page, 'More'));
      await press(page.getByRole('menuitem', { name: /^Other tracks/ }));
    } else await press(page.locator('.others-chip'));
    await page.getByRole('menuitemradio', { name: 'All tracks' }).or(page.getByText('All tracks')).first().waitFor();
  };
  const back = async () => {
    await page.keyboard.press('Escape');
    if (phone) await press(page.locator('.tabbar button', { hasText: 'Tracks' }).first());
    else await page.keyboard.press('p');
    await command('Select track: Keys');
  };
  /** The menu names just these tracks as shown. */
  const names = (want, not) => async () => {
    const words = (await page.locator('.menu').first().textContent()) ?? '';
    return [
      ...want.filter((n) => !words.includes(n)).map((n) => `the menu doesn't name ${n} among the tracks shown`),
      ...not.filter((n) => words.includes(n)).map((n) => `the menu names ${n} among the tracks shown`),
    ];
  };
  return [
    [
      'Piano Roll, all tracks’ notes',
      async () => {
        await command('Select track: Violins');
        await roll();
        await command('Show all tracks’ notes');
        await menu();
      },
      async () => {
        await page.keyboard.press('Escape');
        await command('Show only the selected tracks’ notes');
        await back();
      },
      // (the Drums are pads, not pitches)
      [names(['Keys', 'Lead', 'Sub'], ['Drums'])],
    ],
    [
      'Piano Roll, selected tracks’ notes',
      async () => {
        const row = (i) => page.locator('.track-row').nth(i);
        await row(0).click({ button: 'right', position: { x: 20, y: 10 } });
        await press(page.getByRole('menuitem', { name: /^Select more tracks/ }));
        // (a phone's rail is all track; a wide header is pressed by the name, clear of its buttons)
        for (const i of [1, 2]) await (phone ? press(row(i)) : row(i).click({ position: { x: 20, y: 10 } }));
        await roll();
        await menu();
      },
      back,
      [names(['Keys', 'A pad with a name'], ['Drums', 'Sub'])],
    ],
  ];
}

/**
 * The Piano Roll's articulations, on the Violins (the check's own pack offers them all): the
 * Articulation lane, a row for each, dragged along with the pointer (a finger on a touch screen) to put
 * the notes it crosses on Spiccato, which the song then has; and the articulation menu, from the bar's
 * chip (on a phone held upright, from its ⋯).
 */
function articulationViews(page, layout, press, finger) {
  const phone = layout.startsWith('phone');
  const sheet = layout !== 'desktop';
  const command = async (typed) => {
    await (sheet ? press(control(page, 'Commands')) : page.keyboard.press('Control+/'));
    const field = page.locator('.talk-page .field textarea, .bar .field input').first();
    await field.fill(typed);
    await page.keyboard.press('Enter');
    if (sheet && (await field.isVisible().catch(() => false))) await press(control(page, 'Commands'));
  };
  const roll = async () => {
    await command('Select track: Violins');
    if (phone) await press(page.locator('.tabbar button', { hasText: 'Piano Roll' }).first());
    else if (!(await page.locator('.roll').count())) await page.keyboard.press('p');
    await page.locator('.roll').waitFor();
  };
  const back = async () => {
    await page.locator('.roll .lane-label select').selectOption('velocity');
    if (phone) await press(page.locator('.tabbar button', { hasText: 'Tracks' }).first());
    else await page.keyboard.press('p');
  };
  /** The song's Violins notes, as the host has them once the studio has saved. */
  const arts = async () => {
    const songId = new URL(page.url()).searchParams.get('project');
    const res = await fetch(`${base}/api/projects/${songId}`);
    const p = await res.json();
    const doc = p.doc ?? p;
    return doc.tracks.find((t) => t.name === 'Violins').regions.flatMap((r) => r.notes.map((n) => n.art ?? '-'));
  };
  /** Drag along the lane, at a height (its share of the lane from the top), from one share of its width to another. */
  const drag = async (y, x0, x1) => {
    const box = await page.locator('.roll > .cell').last().boundingBox();
    const at = (x) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
    const [a, b] = [at(x0), at(x1)];
    if (finger) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y }] });
      for (let i = 1; i <= 10; i++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: a.x + ((b.x - a.x) * i) / 10, y: a.y }],
        });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    } else {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 10 });
      await page.mouse.up();
    }
  };
  return [
    [
      'Articulation lane',
      async () => {
        await roll();
        await page.locator('.roll .lane-label select').selectOption('art');
        await page.waitForTimeout(200);
      },
      back,
      [
        async () => {
          // the lane's five rows, Arco at the bottom and Spiccato in the middle: dragged along the first
          // fifth of a row, the first note goes onto its articulation, and the song has it so
          const wrong = [];
          for (const [kind, y] of [
            ['-', 0.92],
            ['spic', 0.5],
          ]) {
            // (from a finger's width in: nearer the picker, a phone's browser gives the touch to it)
            await drag(y, 0.04, 0.2);
            let now = [];
            for (let i = 0; i < 40; i++) {
              now = await arts();
              if (now[0] === kind) break;
              await page.waitForTimeout(250);
            }
            if (now[0] !== kind)
              wrong.push(
                `dragging the Articulation lane's ${kind === '-' ? 'Arco' : 'Spiccato'} row left the notes ${now.join(' ')}`,
              );
          }
          return wrong;
        },
      ],
    ],
    ...(layout === 'phone-portrait'
      ? [
          [
            'Shape menu',
            async () => {
              await roll();
              await press(control(page, 'More'));
              await press(page.getByRole('menuitem', { name: /^Shape/ }));
              await page.getByRole('menuitem', { name: /Humanize timing/ }).waitFor();
            },
            async () => {
              await page.keyboard.press('Escape');
              await press(page.locator('.tabbar button', { hasText: 'Tracks' }).first());
            },
          ],
        ]
      : []),
    ...(layout === 'desktop'
      ? [
          [
            'Score technique menu',
            async () => {
              await command('Select track: Violins');
              await page.keyboard.press('Shift+N');
              await page.locator('.score-palette').waitFor({ timeout: 30_000 });
              await press(page.locator('.score-palette button[title^="Clef, time"]'));
              await page.getByRole('menuitem', { name: /pizz\./ }).waitFor();
              await page.getByRole('menuitemradio', { name: /Spiccato/ }).waitFor();
            },
            async () => {
              await page.keyboard.press('Escape');
              await page.keyboard.press('Escape');
              if (await page.locator('.score-page').count()) await page.keyboard.press('n');
            },
          ],
          [
            'Piano Roll keys: nudge, copy and paste',
            async () => {
              await roll();
              await page.keyboard.press('Escape');
            },
            back,
            [
              async () => {
                // all of the part, a step later with →, copied, and pasted at the playhead (the top): the
                // song has twice the notes, those pasted where the part was before the nudge
                const starts = async () => {
                  const songId = new URL(page.url()).searchParams.get('project');
                  const doc = await (await fetch(`${base}/api/projects/${songId}`)).json();
                  const t = (doc.doc ?? doc).tracks.find((x) => x.name === 'Violins');
                  return t.regions.flatMap((r) => r.notes.map((n) => r.start + n.t)).sort((a, b) => a - b);
                };
                const before = await starts();
                await page.keyboard.press('Control+a');
                await page.keyboard.press('ArrowRight');
                await page.keyboard.press('Control+c');
                await page.keyboard.press('Home');
                await page.keyboard.press('Control+v');
                for (let i = 0; i < 40; i++) {
                  const now = await starts();
                  if (now.length === before.length * 2) {
                    // (each note a step on, and all of them again from the top)
                    const want = [...before.map((t) => t + PPQ / 4), ...before.map((t) => t - before[0])].sort(
                      (a, b) => a - b,
                    );
                    return now.every((t, k) => t === want[k])
                      ? []
                      : [
                          `nudged and pasted, the notes start at ${now.slice(0, 6).join(', ')}…, not ${want.slice(0, 6).join(', ')}…`,
                        ];
                  }
                  await page.waitForTimeout(250);
                }
                return [
                  `nudged, copied and pasted, the part has ${(await starts()).length} notes, not ${before.length * 2}`,
                ];
              },
            ],
          ],
        ]
      : []),
    [
      'Articulation menu',
      async () => {
        await roll();
        if (layout === 'phone-portrait') {
          await press(control(page, 'More'));
          await press(page.getByRole('menuitem', { name: /^Articulation/ }));
        } else await press(page.locator('.art-chip'));
        await page.getByRole('menuitemradio', { name: /Pizzicato/ }).waitFor();
      },
      async () => {
        await page.keyboard.press('Escape');
        if (phone) await press(page.locator('.tabbar button', { hasText: 'Tracks' }).first());
        else await page.keyboard.press('p');
      },
    ],
  ];
}

/**
 * Windows opened from the Mixer: on a phone looked at whole, synths' windows (their picture under a named
 * header, their knobs in groups) and the plugins laid out as hardware or with a picture; everywhere, their
 * buttons in every state they can be in (a synth's light page and a plugin's dark panel on a desktop, a
 * tablet and a narrow window).
 */
function windowViews(page, layout, press) {
  const phone = layout.startsWith('phone');
  const rows = layout === 'phone-landscape';
  const tab = (label) => press(page.locator('.tabbar button', { hasText: label }).first());
  const mixer = () => (phone ? tab('Mixer') : page.keyboard.press('x'));
  const strip = (track) =>
    page.locator('.mixer .strip').filter({ has: page.locator('.strip-name', { hasText: new RegExp(`^${track}$`) }) });
  const view = (label, track, slot) => [
    label,
    async () => {
      await mixer();
      await page.waitForTimeout(300);
      if (rows) {
        // (on its side the Mixer is rows, their slots folded away: the row's FX opens them)
        const more = strip(track).locator('.strip-more').first();
        await more.scrollIntoViewIfNeeded();
        await press(more);
        await page.waitForTimeout(250);
      }
      const opener = slot
        ? strip(track).locator('.slot.filled', { hasText: slot }).first().locator('.grow')
        : strip(track).locator('.slot-edit').first();
      await opener.scrollIntoViewIfNeeded();
      await press(opener);
      await page.locator('.plugin-window').waitFor();
      await page.waitForTimeout(400);
    },
    async () => {
      await press(page.locator('.plugin-window header button[aria-label="Close"]').first());
      await page.waitForTimeout(250);
      if (phone) await tab('Tracks');
      else await page.keyboard.press('x');
    },
    ['windowWhole', () => windowStates(page, press)],
  ];
  if (!phone)
    return [
      view('a synth’s window, its buttons', 'A pad with a name too long for its strip'),
      // (a name as long as its header has room for: its own size where the room left of it gives way)
      view('a drum machine’s window (its name whole in its header)', 'Drums'),
      view('the Punch Compressor’s window, its buttons', 'Lead', 'Punch'),
      // (keys wider than a knob: the window as wide as its sections are measured to want)
      view('Color Box’s window (its keys clear of its knobs)', 'Strings', 'Color Box'),
      view('Studio EQ’s window (its bands’ names whole)', 'Keys', 'Studio EQ'),
      view('an Arpeggiator’s window (Turn into notes in its header)', 'Violins', 'Arp'),
    ];
  return [
    view('a synth’s window (its picture, its knobs in groups)', 'A pad with a name too long for its strip'),
    view('an organ’s window (its drawbars)', 'Organ'),
    view('an FM synth’s window (its screen)', 'Bass'),
    view('the Punch Compressor’s window', 'Lead', 'Punch'),
    view('the Bus Compressor’s window', 'Bass', 'Bus Comp'),
    view('Tape Color’s window (its reels)', 'Pluck', 'Tape Col.'),
    view('Vinyl Color’s window (its turntable)', 'Sub', 'Vinyl'),
    view('an Arpeggiator’s window (Turn into notes in its header)', 'Violins', 'Arp'),
  ];
}

/** Settings › Other devices › Linked music, as an allowed device is told it: a computer asking, two links. */
const LINKS = {
  canApprove: true,
  past: [],
  requests: [
    {
      id: 'lkr_1',
      name: 'the-composers-long-laptop-name',
      code: 'K7QM',
      created: Date.now(),
      creations: ['Moon Garden', 'The Lighthouse Keeper’s Daughter'],
    },
  ],
  links: [
    {
      id: 'lnk_1',
      name: 'work-laptop',
      added: Date.now() - 86_400_000,
      seen: Date.now(),
      connected: true,
      stays: false,
      creations: [
        { id: 'exp_1', name: 'moon-garden', title: 'Moon Garden', layout: 'private', state: 'connected', waiting: 0 },
        { id: 'exp_4', name: 'reef', title: 'The Reef at Night', layout: 'private', state: 'stopped', waiting: 2 },
        { id: 'exp_5', name: 'attic', title: 'Attic Rooms', layout: 'private', state: 'missing', waiting: 0 },
      ],
      lastSend: { piece: 'title-theme', creation: 'Moon Garden', at: Date.now() - 3_600_000, commit: 'a'.repeat(40) },
    },
    {
      id: 'lnk_2',
      name: 'an-older-desktop-in-the-other-room',
      added: Date.now() - 7 * 86_400_000,
      seen: Date.now() - 2 * 86_400_000,
      connected: false,
      stays: false,
      creations: [
        {
          id: 'exp_2',
          name: 'lighthouse',
          title: 'The Lighthouse Keeper’s Daughter',
          layout: 'public',
          state: 'offline',
          waiting: 1,
        },
        { id: 'exp_3', name: 'tide', title: 'Tide Pools', layout: 'private', state: 'left', waiting: 0 },
      ],
      lastSend: null,
    },
  ],
};

/** An experience on a linked computer that isn't connected, as the host lists it in Songs. */
const LINKED_EXPERIENCE = {
  id: 'exp_ui_check',
  layout: 'private',
  name: 'lighthouse',
  title: 'The Lighthouse Keeper’s Daughter',
  exportHelp: null,
  renderHelp: null,
  canRender: true,
  on: 'an-older-desktop-in-the-other-room',
  connected: false,
  state: 'offline',
  seen: Date.now() - 2 * 86_400_000,
  engine: null,
  pieces: [
    {
      piece: 'storm-at-the-lamp-room',
      title: 'Storm at the Lamp Room',
      modified: new Date().toISOString(),
      tracks: 12,
      edited: 3,
      project: null,
    },
  ],
};

/**
 * A private experience's song, and the experience it's in (linked here, connected), for its Move to the
 * bin: its piece changed there since the song had it (said under its name).
 */
const BIN_EXPERIENCE = {
  id: 'exp_ui_bin',
  layout: 'private',
  name: 'harbour-lights',
  title: 'Harbour Lights, the Second Winter',
  exportHelp: null,
  renderHelp: null,
  canRender: true,
  on: 'an-older-desktop-in-the-other-room',
  connected: true,
  engine: null,
  pieces: [
    {
      piece: 'storm-at-the-lamp-room-at-midnight',
      title: 'Storm at the Lamp Room',
      modified: new Date().toISOString(),
      tracks: 12,
      edited: 3,
      project: 'prj_uicheckbin',
      changed: true,
    },
  ],
};
const BIN_SONG = {
  id: 'prj_uicheckbin',
  title: 'Storm at the Lamp Room',
  revision: 3,
  created: new Date().toISOString(),
  modified: new Date().toISOString(),
  creation: 'harbour-lights',
  piece: 'storm-at-the-lamp-room-at-midnight',
  artist: null,
  album: null,
  creationId: 'exp_ui_bin',
};

function views(page, layout, finger) {
  const phone = layout.startsWith('phone');
  const press = (loc) => (finger ? loc.tap() : loc.click());
  const lanes = async (on) => {
    await press(control(page, 'Settings'));
    await settingsTo(page, press, 'View');
    // (a phone folds View's groups: each unfolded)
    const folded = page.locator('.view-fold .set-fold-head[aria-expanded="false"]');
    while (await folded.count()) await press(folded.first());
    for (const name of ['Arrangement lane', 'Chords lane', 'Tempo lane']) {
      const box = page.locator('.view-item', { hasText: name }).locator('input');
      await box.scrollIntoViewIfNeeded();
      if ((await box.isChecked()) !== on) await press(box);
    }
    // (left on its first tab, as the views after this one find it)
    await settingsTo(page, press, 'General');
    await page.keyboard.press('Escape');
    if (on) await page.locator('.song-lanes').waitFor();
    else if (await page.locator('.song-lanes').count())
      throw new Error('the lanes are still there with View’s three off');
  };
  // a track's menu (a right-click, or a finger held), and its Automation… modes
  const trackMenu = [
    'A track’s menu, its automation modes',
    async () => {
      // (a right-click: what a finger held raises too, where the browser does)
      await page
        .locator('.track-row')
        .first()
        .click({ button: 'right', position: { x: 20, y: 10 } });
      await press(page.getByRole('menuitem', { name: 'Automation…' }));
      await page.getByRole('menuitemradio', { name: 'Touch' }).waitFor();
    },
    () => page.keyboard.press('Escape'),
  ];
  // a fader's menu (in the Mixer): Learn MIDI control and Forget MIDI control
  const learnMenu = [
    'A fader’s menu, MIDI learn',
    async () => {
      if (phone) await page.locator('.tabbar button', { hasText: 'Mixer' }).first().tap();
      else await page.keyboard.press('x');
      const fader = page.locator('.strip .fader').first();
      await fader.waitFor();
      await fader.click({ button: 'right', position: { x: 6, y: 6 } });
      await page.getByRole('menuitem', { name: 'Learn MIDI control' }).waitFor();
    },
    async () => {
      await page.keyboard.press('Escape');
      if (phone) await page.locator('.tabbar button', { hasText: 'Tracks' }).first().tap();
      else await page.keyboard.press('x');
    },
  ];
  // the Cycle button's panel (a right-click, or a finger held): the loop, where Play starts, MIDI learn
  const cyclePanel = [
    'The Cycle button’s panel',
    async () => {
      await page.locator('.transport .btn.cycle').click({ button: 'right' });
      await page.locator('.metro-menu').waitFor();
    },
    async () => {
      await page.keyboard.press('Escape');
      await page.locator('.metro-menu').waitFor({ state: 'detached' });
    },
    ['cyclePanelFits'],
  ];
  // a track's menu down to Duplicate and Save as a sound (it grew: a short screen scrolls it)
  const duplicateMenu = [
    'A track’s menu, Duplicate and Save as a sound',
    async () => {
      await page
        .locator('.track-row')
        .first()
        .click({ button: 'right', position: { x: 20, y: 10 } });
      await page
        .getByRole('menuitem', { name: /^Duplicate\b/ })
        .first()
        .waitFor();
      await page.getByRole('menuitem', { name: 'Save its instrument as a sound…' }).scrollIntoViewIfNeeded();
    },
    () => page.keyboard.press('Escape'),
  ];
  // a plugin's menu in the Mixer: Copy, Copy chain, Save chain…
  const pluginMenu = [
    'A plugin’s menu, Copy and Save chain',
    async () => {
      if (phone) await page.locator('.tabbar button', { hasText: 'Mixer' }).first().tap();
      else await page.keyboard.press('x');
      const slot = page.locator('.strip .slot.filled').first();
      // (a phone on its side shows its strips without their slots: nothing to open there)
      if (
        !(await slot.waitFor({ timeout: 3000 }).then(
          () => true,
          () => false,
        ))
      )
        return;
      await slot.click({ button: 'right', position: { x: 6, y: 6 } });
      await page.getByRole('menuitem', { name: 'Save chain…' }).scrollIntoViewIfNeeded();
    },
    async () => {
      await page.keyboard.press('Escape');
      if (phone) await page.locator('.tabbar button', { hasText: 'Tracks' }).first().tap();
      else await page.keyboard.press('x');
    },
  ];
  // the Library's Your sounds, with a sound saved on the host (taken away again after)
  const origin = () => new URL(page.url()).origin;
  const yourSounds = [
    'The Library, Your sounds',
    async () => {
      const kept = await page.request.post(`${origin()}/api/presets`, {
        data: {
          kind: 'track',
          type: 'Keys',
          name: 'A saved sound with a name long enough to wrap',
          data: {
            family: 'Keys',
            instrument: { type: 'synth', preset: 'Soft Keys' },
            midiFx: [],
            inserts: [],
            space: null,
            volume: 0,
            pan: 0,
          },
        },
      });
      yourSounds.id = (await kept.json()).id;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      if (phone) await page.locator('.tabbar button', { hasText: 'Library' }).first().tap();
      else await page.keyboard.press('y');
      const section = page.locator('details.your-sounds');
      await section.waitFor();
      await section.locator('summary').click();
      await section.locator('.list-item').first().scrollIntoViewIfNeeded();
    },
    async () => {
      await page.request.delete(`${origin()}/api/presets/${yourSounds.id}`);
      if (phone) await page.locator('.tabbar button', { hasText: 'Tracks' }).first().tap();
      else await page.keyboard.press('y');
    },
  ];
  // Match the song to this recording…, from the commands, for a recording made here (a click at 104 with
  // chords): what was heard, its choices and what changes, whole; closed again without matching
  const matchDialog = [
    'Match the song to a recording',
    async () => {
      const rate = 22050;
      const n = rate * 14;
      const pcm = Buffer.alloc(44 + n * 2);
      pcm.write('RIFF', 0);
      pcm.writeUInt32LE(36 + n * 2, 4);
      pcm.write('WAVEfmt ', 8);
      pcm.writeUInt32LE(16, 16);
      pcm.writeUInt16LE(1, 20);
      pcm.writeUInt16LE(1, 22);
      pcm.writeUInt32LE(rate, 24);
      pcm.writeUInt32LE(rate * 2, 28);
      pcm.writeUInt16LE(2, 32);
      pcm.writeUInt16LE(16, 34);
      pcm.write('data', 36);
      pcm.writeUInt32LE(n * 2, 40);
      const beat = (rate * 60) / 104;
      for (let i = 0; i < n; i++) {
        const root = [57, 62, 64, 57][Math.floor(i / beat / 4) % 4];
        let v = 0;
        for (const s of [0, 3, 7])
          v += 0.08 * Math.sin((2 * Math.PI * 440 * 2 ** ((root + s - 69 + 0.2) / 12) * i) / rate);
        const since = i % beat;
        v +=
          0.4 * Math.exp(-since / 400) * Math.sin((since * 2 * Math.PI * (Math.floor(i / beat) % 4 ? 900 : 70)) / rate);
        pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32000), 44 + i * 2);
      }
      await page.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const files = new DataTransfer();
        files.items.add(new File([bytes], 'A demo with a long name, take 3.wav', { type: 'audio/wav' }));
        const area = (c) => c.getBoundingClientRect().width * c.getBoundingClientRect().height;
        const el = [...document.querySelectorAll('.tracks canvas')].sort((a, b) => area(b) - area(a))[0];
        const r = el.getBoundingClientRect();
        const where = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files, ...where }));
      }, pcm.toString('base64'));
      const offer = page.locator('.toast', { hasText: 'sounds like' });
      await offer.waitFor({ timeout: 30_000 });
      await press(offer.getByRole('button', { name: 'Match…' }));
      await page.locator('.match-said').waitFor();
    },
    async () => {
      await press(page.locator('.dialog.match-recording').getByRole('button', { name: 'Cancel' }));
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
    },
    ['matchFits'],
  ];
  const dialogs = [
    trackMenu,
    duplicateMenu,
    learnMenu,
    cyclePanel,
    pluginMenu,
    yourSounds,
    matchDialog,
    ['Songs', () => press(control(page, 'Songs')), () => page.keyboard.press('Escape')],
    // a song's ⋯ menu: Rename, Artist and album, Move to the bin, its length and tracks, its dates
    [
      'Songs, a song’s menu',
      async () => {
        await press(control(page, 'Songs'));
        await press(page.locator('.dialog.songs .song-more').first());
        await page.locator('.menu .item.danger').waitFor();
        if (!(await page.locator('.menu .note').first().textContent())?.includes('track'))
          throw new Error('a song’s menu doesn’t say its length and tracks');
      },
      async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      },
    ],
    // New: a name, where the song goes, Create, and Import apart
    [
      'Songs › New',
      async () => {
        await press(control(page, 'Songs'));
        await press(page.locator('.dialog.songs header').getByRole('button', { name: 'New' }));
        await page.locator('.songs-sheet .song-new-name').waitFor();
      },
      async () => {
        await press(page.locator('.songs-sheet').getByRole('button', { name: 'Close' }));
        await page.keyboard.press('Escape');
      },
      ['typedClear'],
    ],
    // a song's Rename, and its Artist and album: in its row with a mouse, in a sheet by the top on a touch screen
    ...['Rename', 'Artist and album'].map((item) => [
      `Songs › ${item}`,
      async () => {
        await press(control(page, 'Songs'));
        await press(page.locator('.dialog.songs .song-more').first());
        await press(page.locator('.menu .item', { hasText: item }));
        const field = page.locator(finger ? '.songs-sheet.typed .input' : '.list-item.renaming .input').first();
        await field.waitFor();
        if (!(await field.evaluate((el) => el === document.activeElement)))
          throw new Error('the field doesn’t have the keyboard as it opens');
      },
      async () => {
        await page.keyboard.press('Escape');
        await page.locator('.songs-sheet, .list-item.renaming').waitFor({ state: 'detached' });
        await page.keyboard.press('Escape');
      },
      ['typedClear'],
    ]),
    // the open song's Export: its audio and files, and its bounces kept on the host, all of them, one's
    // delete asked: the question whole, and Keep bringing it back
    [
      'Songs › Export, a bounce’s delete asked',
      async () => {
        await press(control(page, 'Songs'));
        await press(page.locator('.song-open').getByRole('button', { name: 'Export' }));
        await press(page.locator('.songs-sheet .song-kept-all'));
        await press(page.locator('.songs-sheet button[title="Delete this bounce"]').first());
        await page.locator('.songs-sheet .song-kept.asking').waitFor();
      },
      async () => {
        await press(page.locator('.songs-sheet .song-kept.asking').getByRole('button', { name: 'Keep' }));
        if ((await page.locator('.songs-sheet button[title="Delete this bounce"]').count()) !== 4)
          throw new Error('Keep didn’t bring the bounce back');
        await press(page.locator('.songs-sheet').getByRole('button', { name: 'Close' }));
        await page.keyboard.press('Escape');
      },
    ],
    ['Settings', () => press(control(page, 'Settings')), () => page.keyboard.press('Escape')],
    // Settings › Other devices › Linked music: a computer asking, and two links (one away), as an allowed device sees them
    [
      'Settings › Other devices, linked music',
      async () => {
        await page.route('**/api/links', (route) => route.fulfill({ json: LINKS }));
        await press(control(page, 'Settings'));
        await settingsTo(page, press, 'Other devices');
        await page.locator('.linked-music .linked-item').first().waitFor();
        // nothing is explained until it's asked for: no line to run in sight, no steps
        if (await page.locator('.linked-music :is(kbd, .share-steps):visible').count())
          throw new Error('Linked music explains itself before it’s asked');
        // (one's What to do unfolded, with its line to run)
        await press(
          page.locator('.linked-share', { hasText: 'Attic Rooms' }).getByRole('button', { name: 'What to do' }),
        );
        await page.locator('.linked-music').scrollIntoViewIfNeeded();
      },
      async () => {
        await settingsTo(page, press, 'General');
        await page.keyboard.press('Escape');
        await page.unroute('**/api/links');
      },
      ['linkedFits'],
    ],
    // Songs, with an experience on a linked computer that isn't connected, opened: its computer said beside it
    [
      'Songs, an experience on a linked computer',
      async () => {
        await page.route('**/api/creations', async (route) => {
          const here = await (await route.fetch()).json();
          await route.fulfill({ json: [...here, LINKED_EXPERIENCE] });
        });
        await press(control(page, 'Songs'));
        const head = page.locator('.song-group-head', { hasText: LINKED_EXPERIENCE.title });
        await head.waitFor();
        await head.scrollIntoViewIfNeeded();
        await press(head);
        await page.locator('.share-status', { hasText: 'is offline' }).waitFor();
        await press(page.locator('.share-status').getByRole('button', { name: 'What to do' }));
      },
      async () => {
        await page.keyboard.press('Escape');
        await page.unroute('**/api/creations');
      },
    ],
    // an experience's song to the bin: whether its piece leaves the experience too, in a dialog of its own
    // (ticked, so its button is the one that removes)
    [
      'Songs, an experience’s song to the bin',
      async () => {
        await page.route('**/api/creations', async (route) => {
          const here = await (await route.fetch()).json();
          await route.fulfill({ json: [...here, BIN_EXPERIENCE] });
        });
        await page.route('**/api/projects', async (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          const here = await (await route.fetch()).json();
          await route.fulfill({ json: [...here, BIN_SONG] });
        });
        await press(control(page, 'Songs'));
        const head = page.locator('.song-group-head', { hasText: BIN_EXPERIENCE.title });
        await head.waitFor();
        await head.scrollIntoViewIfNeeded();
        // (unfolded, as a view before may have left it)
        if ((await head.getAttribute('aria-expanded')) !== 'true') await press(head);
        const row = page.locator('.dialog.songs .song-row', { hasText: BIN_SONG.title });
        await row.scrollIntoViewIfNeeded();
        if (!(await row.textContent())?.includes('changed there'))
          throw new Error('a song whose piece changed in its experience doesn’t say so');
        await press(row.locator('.song-more'));
        await press(page.getByRole('menuitem', { name: 'Move to the bin' }));
        await page.locator('.dialog.bin-song').waitFor();
        await press(page.locator('.bin-song .bin-with-piece input'));
        await page.locator('.bin-song .btn.danger').waitFor();
      },
      async () => {
        await press(page.locator('.dialog.bin-song').getByRole('button', { name: 'Keep' }));
        await page.locator('.dialog.songs').waitFor();
        await page.keyboard.press('Escape');
        await page.unroute('**/api/creations');
        await page.unroute('**/api/projects');
      },
    ],
    // the open song, an experience's whose piece changed there: Songs says so under it, and its menu has Get
    // its copy from it (one undo step), named: its title as long as a menu item names
    [
      'Songs, the open song an experience’s, changed there: its menu',
      async () => {
        const open = new URL(page.url()).searchParams.get('project');
        const piece = { ...BIN_EXPERIENCE.pieces[0], piece: 'the-open-song', title: 'The open song', project: open };
        const named = { ...BIN_EXPERIENCE, title: 'Harbour Lights 2', pieces: [piece] };
        await page.route('**/api/creations', async (route) => {
          const here = await (await route.fetch()).json();
          await route.fulfill({ json: [...here, named] });
        });
        await page.route('**/api/projects', async (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          const here = await (await route.fetch()).json();
          await route.fulfill({
            json: here.map((r) =>
              r.id === open ? { ...r, creation: named.name, piece: piece.piece, creationId: named.id } : r,
            ),
          });
        });
        await press(control(page, 'Songs'));
        const head = page.locator('.song-group-head', { hasText: named.title });
        await head.waitFor();
        await head.scrollIntoViewIfNeeded();
        if ((await head.getAttribute('aria-expanded')) !== 'true') await press(head);
        const row = page.locator('.dialog.songs .song-row.active');
        await row.scrollIntoViewIfNeeded();
        if (!(await row.textContent())?.includes('changed there'))
          throw new Error('the open song whose piece changed in its experience doesn’t say so');
        await press(row.locator('.song-more'));
        await page.getByRole('menuitem', { name: /Get its copy from Harbour Lights 2/ }).waitFor();
      },
      async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.unroute('**/api/creations');
        await page.unroute('**/api/projects');
      },
    ],
    // the Arrangement, Chords and Tempo lanes, switched on in Settings › View: the tracks with all three
    // under the ruler
    [
      'Tracks, with the Arrangement, Chords and Tempo lanes',
      () => lanes(true),
      () => lanes(false),
      [() => tempoDrag(page, finger)],
    ],
    // Settings › Audio: the rate, where bounces are made, the devices
    [
      'Settings › Audio',
      async () => {
        await press(control(page, 'Settings'));
        await settingsTo(page, press, 'Audio', 'Bounces');
        await page.getByText('Bounce on', { exact: true }).scrollIntoViewIfNeeded();
      },
      async () => {
        // (left on its first tab, as the views after this one find it)
        await settingsTo(page, press, 'General');
        await page.keyboard.press('Escape');
      },
    ],
    // Settings › MIDI › Controls: MIDI learn's, each with its range, pickup, encoder and button
    [
      'Settings › MIDI, its controls',
      async () => {
        await press(control(page, 'Settings'));
        await settingsTo(page, press, 'MIDI');
        await page.locator('.midi-controls .mapping').first().scrollIntoViewIfNeeded();
      },
      async () => {
        await settingsTo(page, press, 'General');
        await page.keyboard.press('Escape');
      },
    ],
    // Settings › Audio (a phone's Bounces) › Bounce as: WAV or FLAC, kept on this device
    [
      'Settings › Audio, Bounce as',
      async () => {
        await press(control(page, 'Settings'));
        await settingsTo(page, press, 'Audio', 'Bounces');
        await page.getByText('Bounce as', { exact: true }).scrollIntoViewIfNeeded();
      },
      async () => {
        await settingsTo(page, press, 'General');
        await page.keyboard.press('Escape');
      },
      ['bounceFormatsFit'],
    ],
    // Export stems with FLAC chosen: its Format row, and the size said with how big it could be
    [
      'Export stems, as FLAC',
      async () => {
        await press(control(page, 'Songs'));
        await press(page.locator('.song-open').getByRole('button', { name: 'Export' }));
        await press(page.locator('.songs-sheet').getByRole('button', { name: /^Stems/ }));
        const format = page.locator('.dialog.stems [role="group"][aria-label="Format"]');
        await press(format.getByRole('button', { name: /^FLAC/ }));
        await format.scrollIntoViewIfNeeded();
      },
      async () => {
        await press(page.locator('.dialog.stems').getByRole('button', { name: 'Cancel' }));
      },
      ['bounceFormatsFit'],
    ],
    // Transpose song…, from the commands: down a tone, what it moves and leaves (the drum machine), before it's applied
    [
      'Transpose song',
      async () => {
        const sheet = layout !== 'desktop';
        await (sheet ? press(control(page, 'Commands')) : page.keyboard.press('Control+/'));
        const field = page.locator('.talk-page .field textarea, .bar .field input').first();
        await field.fill('Transpose song');
        await page.keyboard.press('Enter');
        await page.locator('.dialog.transpose-song').waitFor();
        await page.locator('.dialog.transpose-song select[aria-label="Semitones"]').selectOption('-2');
      },
      async () => {
        await press(page.locator('.dialog.transpose-song').getByRole('button', { name: 'Cancel' }));
      },
      ['transposeFits'],
    ],
    // Settings › Audio (a phone's Storage): what this device keeps for HO[LO], and Clear
    [
      'Settings › Audio, kept on this device',
      async () => {
        await press(control(page, 'Settings'));
        await settingsTo(page, press, 'Audio', 'Storage');
        await page.locator('.kept-table').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => !document.querySelector('.kept-table')?.textContent.startsWith('Counting'));
      },
      async () => {
        await settingsTo(page, press, 'General');
        await page.keyboard.press('Escape');
      },
      ['keptFits'],
    ],
  ];
  if (phone) {
    const tab = (label) => [label, () => page.locator('.tabbar button', { hasText: label }).first().tap(), null];
    return [
      ['Tracks', null, null],
      // the headers, pulled out of the rail over the lanes
      [
        'Track headers',
        () => press(control(page, 'Track headers')),
        () => press(control(page, 'Put the track headers away')),
      ],
      tab('Mixer'),
      tab('Piano Roll'),
      tab('Play'),
      tab('Library'),
      tab('Tracks'),
      ...dialogs,
      ...commands(page, layout, press),
      ...scanViews(page, layout, press, false),
      stepGrid(page, layout, press),
      ...articulationViews(page, layout, press, finger),
      ...otherNotesViews(page, layout, press),
      ...windowViews(page, layout, press),
    ];
  }
  const key = (label, k) => [label, () => page.keyboard.press(k), () => page.keyboard.press(k)];
  // the editor on its own (F, or the button at the end of its bar): the tracks out of sight, and it has
  // the whole middle, with no splitter (the Mixer's strips their full height); F again, the tracks are back
  const alone = (label, k, button) => [
    `${label} on its own`,
    async () => {
      await page.keyboard.press(k);
      if (button) await press(page.locator('.pane-fill'));
      else await page.keyboard.press('f');
      await page.locator('.center.editor-full .editor-pane.full').waitFor();
      // (the Score is looked at engraved: its engraver loads the first time it's shown)
      if (k === 'n') await page.locator('.score-page svg').first().waitFor({ timeout: 30_000 });
      const seen = await page.evaluate(() => {
        const middle = document.querySelector('.center').getBoundingClientRect();
        const pane = document.querySelector('.editor-pane').getBoundingClientRect();
        return {
          tracks: !!document.querySelector('.center .tracks'),
          // (the one above the editor: the Piano Roll has its own, over its lane)
          splitter: !!document.querySelector('.editor-pane > .splitter'),
          short: Math.round(middle.height - pane.height),
        };
      });
      if (seen.tracks || seen.splitter || seen.short > 1)
        throw new Error(`the ${label} on its own doesn't have the middle to itself: ${JSON.stringify(seen)}`);
    },
    async () => {
      await page.keyboard.press('f');
      await page.locator('.center .tracks').waitFor();
      await page.keyboard.press(k);
    },
  ];
  // the control bar's Tracks: unlit while the editor fills the window, and pressed, the tracks on their
  // own (the editor closed) and it lit
  const tracksButton = [
    'Tracks from the Mixer on its own',
    async () => {
      await page.keyboard.press('x');
      await page.keyboard.press('f');
      await page.locator('.center.editor-full').waitFor();
      const button = page.locator('.control-bar button[aria-label="Tracks"]');
      if ((await button.getAttribute('aria-pressed')) !== 'false')
        throw new Error('the Tracks button is lit while the Mixer fills the window');
      await press(button);
      await page.locator('.center .tracks').waitFor();
      if (await page.locator('.editor-pane').count()) throw new Error('an editor is still open after Tracks');
      if ((await button.getAttribute('aria-pressed')) !== 'true')
        throw new Error("the Tracks button isn't lit with the tracks on their own");
    },
    async () => {
      // (the editor on its own is kept while it's closed: put back under the tracks, and closed, for the views after)
      await page.keyboard.press('x');
      await page.keyboard.press('f');
      await page.keyboard.press('x');
    },
  ];
  return [
    ['Tracks', null, null],
    key('Mixer', 'x'),
    key('Piano Roll', 'p'),
    alone('Mixer', 'x', true),
    alone('Piano Roll', 'p', false),
    alone('Score', 'n', false),
    tracksButton,
    key('Inspector', 'i'),
    key('Library', 'y'),
    key('Automation', 'a'),
    ...dialogs,
    ...commands(page, layout, press),
    ...scanViews(page, layout, press, false),
    stepGrid(page, layout, press),
    ...articulationViews(page, layout, press, finger),
    ...otherNotesViews(page, layout, press),
    ...windowViews(page, layout, press),
  ];
}

const failures = [];
try {
  await up();
  const doc = song();
  const made = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: doc.title, doc }),
  });
  if (!made.ok) throw new Error(`The song couldn’t be made: ${made.status} ${await made.text()}`);
  const { id } = await made.json();
  await makeScan(id);
  await makeBounces(id);

  browser = await chromium.launch({
    args: [
      '--autoplay-policy=no-user-gesture-required',
      // the mic's views: the browser's own fake microphone (a beep), allowed
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
  });
  const shots = process.env.UI_CHECK_SHOTS ? resolve(process.env.UI_CHECK_SHOTS) : null;
  const only = process.env.UI_CHECK_VIEWS?.toLowerCase() ?? null;
  if (shots) mkdirSync(shots, { recursive: true });
  // a screen's studio, opened and started, in a browser of its own; what's wrong on each view is said
  const look = async (name, screen, list, agent) => {
    const ctx = await browser.newContext(screen);
    if (agent) await withAgent(ctx, doc, id, agent.running, agent.newest, agent.own);
    const page = await ctx.newPage();
    // (one stand-in answer nothing asks for stays: taking the page's last away while another is still being given
    // answers that one twice, which ends this check)
    await page.route('**/nothing-asks-for-this', (route) => route.fallback());
    // (a view that can't be opened is a finding, not something to wait half a minute for)
    page.setDefaultTimeout(8000);
    const fail = (view, what) => failures.push(`${name} › ${view}: ${what}`);
    let view = 'opening';
    page.on('pageerror', (e) => fail(view, `the page threw: ${e.message}`));
    await page.goto(`${base}/?project=${id}`);
    const start = page.getByRole('button', { name: 'Start the studio' });
    await start.waitFor();
    await (screen.hasTouch ? start.tap() : start.click());
    await page.locator('.track-row').first().waitFor();
    await page.waitForTimeout(600);
    const layout = await page.evaluate(() => document.documentElement.dataset.layout ?? '');
    let looked = 0;
    for (const [what, open, shut, checks = []] of list(page, layout, !!screen.hasTouch)) {
      if (only && !what.toLowerCase().includes(only)) continue;
      view = what;
      try {
        if (open) await open();
        await page.waitForTimeout(450);
        if (shots) await page.screenshot({ path: join(shots, `${`${name} ${what}`.replace(/[^\w]+/g, '-')}.png`) });
        for (const problem of await page.evaluate(problems)) fail(what, problem);
        // (a check is looked at in the page, by its name; or it's a function of its own, run from here)
        for (const check of checks)
          for (const problem of typeof check === 'function' ? await check() : await page.evaluate(CHECKS[check]))
            fail(what, problem);
        if (shut) await shut();
        if (shut) await page.waitForTimeout(250);
        looked++;
      } catch (e) {
        fail(what, `couldn’t be opened: ${String(e.message).split('\n')[0]}`);
      }
    }
    await ctx.close();
    return looked;
  };
  for (const { name, ...screen } of SCREENS) {
    let looked = await look(name, screen, views);
    // the agent on: its conversation, and a request working
    looked += await look(name, screen, (page, layout, finger) => agentViews(page, layout, finger, false), {
      running: false,
    });
    looked += await look(name, screen, (page, layout, finger) => agentViews(page, layout, finger, true), {
      running: true,
    });
    // Settings › Agent for a song with its own choice
    looked += await look(name, screen, (page, _layout, finger) => songChoiceViews(page, finger), {
      running: false,
      own: true,
    });
    // and a reply of each kind of NEWEST, on its own
    for (const newest of Object.keys(NEWEST))
      looked += await look(name, screen, (page, layout, finger) => replyViews(page, layout, finger, newest), {
        running: false,
        newest,
      });
    console.log(`${name} (${screen.viewport.width}×${screen.viewport.height}): ${looked} views looked at`);
  }
  // the control bar at every width a desktop window or a tablet has, by 10 px, with a mouse and with a
  // finger (BAR_FITS). Its parts give way at set widths (styles/app.css), so a button added to it moves
  // where they should, and the screens above look at only a few widths. (Tablets narrower than 740 px,
  // held upright, are left out: there the bar holds more than fits.)
  if (!only || 'control bar widths'.includes(only)) {
    for (const touch of [false, true]) {
      const ctx = await browser.newContext({
        viewport: { width: 1400, height: 900 },
        ...(touch ? { hasTouch: true, isMobile: true } : {}),
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(`${base}/?project=${id}`);
      const start = page.getByRole('button', { name: 'Start the studio' });
      await start.waitFor();
      await (touch ? start.tap() : start.click());
      await page.locator('.track-row').first().waitFor();
      const bad = [];
      for (let w = 740; w <= 1950; w += 10) {
        await page.setViewportSize({ width: w, height: touch ? 768 : 900 });
        await page.waitForTimeout(60);
        const wrong = await page.evaluate(BAR_FITS);
        if (wrong) bad.push(`${w} px: ${wrong}`);
      }
      if (bad.length)
        failures.push(
          `control bar (${touch ? 'touch' : 'mouse'}): ${bad.slice(0, 6).join('; ')}${bad.length > 6 ? `; and ${bad.length - 6} more widths` : ''}`,
        );
      await ctx.close();
    }
    console.log('control bar: every width from 740 to 1950 px looked at, with a mouse and with a finger');
  }
} catch (e) {
  failures.push(String(e?.message ?? e));
} finally {
  await browser?.close();
  tidy();
}

if (failures.length) {
  console.error(`\n${failures.length} thing${failures.length === 1 ? '' : 's'} wrong:\n`);
  for (const f of failures) console.error(`  ${f}`);
  process.exit(1);
}
console.log('\nNothing wrong.');
