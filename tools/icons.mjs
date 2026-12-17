// HO[LO]'s two icons, drawn from their sources at every size they're used at:
//
//   tools/icons/desk.svg    HO[LO] Desk: the studio's favicon, Home Screen and app icons, and the installers'
//                           Desk entries (apps/web/public/icons/: favicon, icon-192/512, maskable, apple-touch)
//   tools/icons/engine.svg  HO[LO] Engine and its plugin helper: the Engine's program (holo-engine.ico, in
//                           apps/companion/assets/, also given to the helper on Windows), its Linux menu entry
//                           (apps/web/public/icons/engine-*.png), plugin windows on Linux (plugins/engine_icon.h)
//
//   node tools/icons.mjs    Needs Playwright: its index.mjs in PLAYWRIGHT if it isn't installed here,
//                           PLAYWRIGHT_CHROMIUM for a Chromium already on the machine.
//
// Each size is drawn from the SVG at that size (sharper small icons than a large one scaled down).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const web = join(root, 'apps/web/public/icons');
const companion = join(root, 'apps/companion');
/** An icon's SVG as a data URL; `view`: another viewBox for it. */
const svg = (name, view) => {
  let text = readFileSync(join(root, 'tools/icons', `${name}.svg`), 'utf8');
  if (view) text = text.replace('viewBox="0 0 512 512"', `viewBox="${view}"`);
  return `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
};
// a rounded icon's corners: 112 at 512
const radius = (size) => Math.round((size * 112) / 512);

const where = process.env.PLAYWRIGHT ?? 'playwright';
const { chromium } = await import(where.startsWith('/') ? pathToFileURL(where).href : where);
const browser = await chromium.launch(
  process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {},
);
const page = await browser.newPage({ viewport: { width: 600, height: 600 }, deviceScaleFactor: 1 });

/**
 * The icon `name` at `size` pixels: rounded, `square` (iOS rounds it itself), or `maskable` (Android crops it
 * to a shape of its own, as small as a circle 80% across: drawn zoomed out, with the sky around it).
 */
async function draw(name, size, shape = 'rounded') {
  const r = shape === 'rounded' ? radius(size) : 0;
  const src = shape === 'maskable' ? svg(name, '-112 -112 736 736') : svg(name);
  await page.setContent(
    `<html><body style="margin:0;background:transparent">` +
      `<img id="i" src="${src}" width="${size}" height="${size}" ` +
      `style="display:block;border-radius:${r}px"></body></html>`,
  );
  await page.locator('#i').evaluate((img) => img.decode());
  return page.screenshot({ clip: { x: 0, y: 0, width: size, height: size }, omitBackground: true });
}

/** A PNG's pixels as X11's _NET_WM_ICON wants them: 0xAARRGGBB, row by row. */
async function argb(png) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const out = [];
    for (let i = 0; i < d.length; i += 4)
      out.push(((d[i + 3] << 24) | (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]) >>> 0);
    return out;
  }, png.toString('base64'));
}

/** An .ico made of PNG images (Windows reads those since Vista). */
function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const entries = pngs.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.png)]);
}

const wrote = (file, data) => {
  writeFileSync(file, data);
  console.log(`wrote ${file.slice(root.length + 1)}`);
};

// HO[LO] Desk
wrote(join(web, 'icon-512.png'), await draw('desk', 512));
wrote(join(web, 'icon-192.png'), await draw('desk', 192));
wrote(join(web, 'favicon.png'), await draw('desk', 64));
wrote(join(web, 'maskable-512.png'), await draw('desk', 512, 'maskable'));
wrote(join(web, 'apple-touch-icon.png'), await draw('desk', 180, 'square'));

// HO[LO] Engine and its plugin helper
wrote(join(web, 'engine-512.png'), await draw('engine', 512));
wrote(join(web, 'engine-192.png'), await draw('engine', 192));
const pngs = [];
for (const size of [16, 24, 32, 48, 64, 128, 256]) pngs.push({ size, png: await draw('engine', size) });
wrote(join(companion, 'assets/holo-engine.ico'), ico(pngs));
const wm = [];
for (const { size, png } of pngs.filter((p) => [16, 32, 64].includes(p.size)))
  wm.push(size, size, ...(await argb(png)));
const rows = [];
for (let i = 0; i < wm.length; i += 8) {
  rows.push(
    `  ${wm
      .slice(i, i + 8)
      .map((v) => `0x${v.toString(16).padStart(8, '0')}`)
      .join(', ')},`,
  );
}
wrote(
  join(companion, 'plugins/engine_icon.h'),
  `// HO[LO] Engine's icon for plugin windows on Linux: X11's _NET_WM_ICON (width, height, then 0xAARRGGBB
// pixels row by row; at 16, 32 and 64). Written by tools/icons.mjs from tools/icons/engine.svg.
#pragma once
#include <cstdint>

static const uint32_t ENGINE_ICON[] = {
${rows.join('\n')}
};
`,
);

await browser.close();
