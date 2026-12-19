// HO[LO]'s icons are a real frame of the studio, not a drawing: the Piano Roll in the dark, its notes lit by
// how hard they're played (a piano part, as HO[LO] draws it).
//
//   HO[LO] Desk     the frame as it is: favicon, icon-192/512, maskable, apple-touch (apps/web/public/icons/)
//   HO[LO] Engine   the same frame, its notes gold (loud) to orange (soft): the Engine's program
//                   (apps/companion/assets/holo-engine.ico, also given to the plugin helper on Windows), its
//                   Linux menu entry (apps/web/public/icons/engine-*.png), plugin windows on Linux
//                   (apps/companion/plugins/engine_icon.h)
//
//   node tools/icons.mjs --capture [--song ID] [--track NAME] [--bar 5]
//     Draws the frame again from the dev servers (pnpm dev; HOLO_WEB_URL, default
//     http://localhost:47810) into tools/icons/frame.png. Needs Playwright: its index.mjs in
//     PLAYWRIGHT if it isn't installed here.
//   node tools/icons.mjs
//     Crops tools/icons/frame.png into every icon. Needs ImageMagick (`convert`).
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const root = resolve(import.meta.dirname, '..');
const frame = join(root, 'tools/icons/frame.png');
const out = join(root, 'apps/web/public/icons');
const companion = join(root, 'apps/companion');
mkdirSync(out, { recursive: true });
mkdirSync(join(root, 'tools/icons'), { recursive: true });

if (args.includes('--capture')) {
  const web = process.env.HOLO_WEB_URL ?? 'http://localhost:47810';
  const where = process.env.PLAYWRIGHT ?? 'playwright';
  const { chromium } = await import(where.startsWith('/') ? pathToFileURL(where).href : where);
  let song = opt('song');
  if (!song) {
    const rows = await (await fetch(`${web}/api/projects`)).json();
    song = (rows.find((r) => r.title === 'Night Window') ?? rows[0])?.id;
  }
  const trackName = opt('track', 'Piano');
  const bar = Number(opt('bar', '5'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 });
  await page.addInitScript(() => {
    localStorage.setItem(
      'holo:view',
      JSON.stringify({
        editor: 'piano',
        editorHeight: 760,
        inspector: false,
        library: false,
        keyHeight: 11,
        pianoZoom: 70,
        follow: false,
        lane: 'velocity',
      }),
    );
  });
  // a link to the bar puts the playhead there; the Piano Roll opens around it, centered on its notes
  await page.goto(`${web}/?project=${song}&at=${bar}`);
  await page.getByText('Start the studio').click();
  await page
    .locator('.track-row')
    .filter({ has: page.locator('.name', { hasText: new RegExp(`^${trackName}$`) }) })
    .first()
    .dispatchEvent('pointerdown');
  const notes = page.locator('.roll .cell').nth(2);
  await notes.waitFor();
  await page.waitForTimeout(1500);
  const box = await notes.boundingBox();
  const side = Math.min(box.width, box.height);
  await page.screenshot({
    path: frame,
    clip: { x: box.x, y: box.y + (box.height - side) / 2, width: side, height: side },
  });
  await browser.close();
  console.log(`frame: ${frame}`);
}

const magick = (...a) => execFileSync('convert', a, { stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 64 << 20 });
// a gentle lift so the dark frame still reads at 16 pixels
const base = [
  '-gravity',
  'center',
  '-crop',
  '64%x64%+0+0',
  '+repage',
  '-modulate',
  '112,118,100',
  '-sigmoidal-contrast',
  '3,40%',
];
// `clear`: corners see-through (HO[LO] Engine's: Windows and Linux show them on anything). HO[LO] Desk's
// have always been the frame's dark, and stay so.
const rounded = (from, size, radius, file, clear = false) =>
  magick(
    from,
    ...base,
    ...(clear ? ['-alpha', 'set'] : []),
    '-resize',
    `${size}x${size}^`,
    '-gravity',
    'center',
    '-extent',
    `${size}x${size}`,
    '(',
    '-size',
    `${size}x${size}`,
    'xc:none',
    '-fill',
    'white',
    '-draw',
    `roundrectangle 0,0,${size - 1},${size - 1},${radius},${radius}`,
    ')',
    '-compose',
    'DstIn',
    '-composite',
    file,
  );
const square = (from, size, file) =>
  magick(from, ...base, '-resize', `${size}x${size}^`, '-gravity', 'center', '-extent', `${size}x${size}`, file);

// HO[LO] Desk
rounded(frame, 512, 112, join(out, 'icon-512.png'));
rounded(frame, 192, 42, join(out, 'icon-192.png'));
rounded(frame, 64, 14, join(out, 'favicon.png'));
square(frame, 512, join(out, 'maskable-512.png'));
square(frame, 180, join(out, 'apple-touch-icon.png'));
console.log(`icons: ${out}`);

// HO[LO] Engine: the frame's notes moved into gold and orange, each by how loud it was (the frame's yellow
// is loud, its teal soft); the dark grid as it is
const size = Number(String(magick(frame, '-format', '%w', 'info:')));
const px = magick(frame, '-depth', '8', 'rgb:-');
for (let i = 0; i < px.length; i += 3) {
  const r = px[i] / 255;
  const g = px[i + 1] / 255;
  const b = px[i + 2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const s = max > 0 ? (max - min) / max : 0;
  if (s <= 0.25 || max <= 0.18) continue;
  const d = max - min;
  const h = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  const loud = Math.min(1, Math.max(0, (185 - h) / 125));
  const hue = 46 * loud + 24 * (1 - loud);
  const c = max * Math.min(1, s * 1.05);
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = max - c;
  const [rr, gg, bb] = hue < 60 ? [c, x, 0] : [x, c, 0];
  px[i] = Math.round((rr + m) * 255);
  px[i + 1] = Math.round((gg + m) * 255);
  px[i + 2] = Math.round((bb + m) * 255);
}
const engineFrame = join(tmpdir(), `holo-engine-frame-${process.pid}.png`);
execFileSync('convert', ['-size', `${size}x${size}`, '-depth', '8', 'rgb:-', engineFrame], { input: px });
const corner = (s) => Math.round((s * 112) / 512);
rounded(engineFrame, 512, 112, `PNG32:${join(out, 'engine-512.png')}`, true);
rounded(engineFrame, 192, 42, `PNG32:${join(out, 'engine-192.png')}`, true);
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => {
  const file = join(tmpdir(), `holo-engine-${s}-${process.pid}.png`);
  rounded(engineFrame, s, corner(s), `PNG32:${file}`, true);
  return { size: s, file };
});

/** An .ico made of PNG images (Windows reads those since Vista). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size: s, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(s >= 256 ? 0 : s, 0);
    e.writeUInt8(s >= 256 ? 0 : s, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}
const read = (file) => magick(file, 'png:-');
writeFileSync(join(companion, 'assets/holo-engine.ico'), ico(pngs.map((p) => ({ size: p.size, png: read(p.file) }))));

// plugin windows on Linux: X11's _NET_WM_ICON (width, height, then 0xAARRGGBB pixels row by row)
const wm = [];
for (const { size: s, file } of pngs.filter((p) => [16, 32, 64].includes(p.size))) {
  const rgba = magick(file, '-depth', '8', 'rgba:-');
  wm.push(s, s);
  for (let i = 0; i < rgba.length; i += 4) {
    wm.push(((rgba[i + 3] << 24) | (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]) >>> 0);
  }
}
const rows = [];
for (let i = 0; i < wm.length; i += 8) {
  rows.push(
    `  ${wm
      .slice(i, i + 8)
      .map((v) => `0x${v.toString(16).padStart(8, '0')}`)
      .join(', ')},`,
  );
}
writeFileSync(
  join(companion, 'plugins/engine_icon.h'),
  `// HO[LO] Engine's icon for plugin windows on Linux: X11's _NET_WM_ICON (width, height, then 0xAARRGGBB
// pixels row by row; at 16, 32 and 64). Written by tools/icons.mjs from tools/icons/frame.png.
#pragma once
#include <cstdint>

static const uint32_t ENGINE_ICON[] = {
${rows.join('\n')}
};
`,
);
for (const f of [engineFrame, ...pngs.map((p) => p.file)]) rmSync(f, { force: true });
console.log(
  'engine icons: apps/web/public/icons/engine-*.png, apps/companion/assets/holo-engine.ico, apps/companion/plugins/engine_icon.h',
);
