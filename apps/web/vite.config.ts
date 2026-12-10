import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { liveSource } from '../../packages/music/src/identity.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const server = `http://127.0.0.1:${process.env.HOLO_PORT ?? 47800}`;

/**
 * Cross-origin isolation: without it the browser won't share memory between the page and the
 * audio thread, and live MIDI would have to queue behind everything else on the page.
 */
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** Files cached when first used rather than when a version installs. */
const LAZY =
  /score\.worker|Score-|verovio|pdf|Scan|Print-|qrcode|render\.worker|pitch\.worker|prep\.worker|Dialogs-|Bar-|AudioEditor-/;

/** Keep only Latin and Latin-ext subsets from Fontsource variable CSS so Cyrillic/Greek/Vietnamese aren't bundled. */
function latinFonts(): Plugin {
  return {
    name: 'holo-latin-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!/@fontsource-variable\/(inter|jetbrains-mono)\/(index|wght)\.css(?:\?|$)/.test(id)) return null;
      const blocks = code.match(/(?:\/\*[^*]*\*\/\s*)?@font-face\s*\{[^}]*\}/g);
      if (!blocks) return null;
      const kept = blocks.filter((b) => /-latin(?:-ext)?-/.test(b));
      if (!kept.length) return null;
      return { code: `${kept.join('\n\n')}\n`, map: null };
    },
  };
}

/** Preload the primary Inter Latin variable woff2 so UI text paints without a font-discovery waterfall. */
function fontPreload(): Plugin {
  return {
    name: 'holo-font-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const inter = Object.keys(ctx.bundle ?? {}).find((f) =>
          /^assets\/inter-latin-wght-normal-[^/]+\.woff2$/.test(f),
        );
        if (!inter) return;
        return [
          {
            tag: 'link',
            attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: `/${inter}` },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}

/** Writes sw.js with this build's files, so the installed app opens offline. */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'holo-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    writeBundle(_options, bundle) {
      const shell = [
        './',
        'manifest.webmanifest',
        'remote.webmanifest',
        'icons/icon-192.png',
        'icons/icon-512.png',
        ...Object.keys(bundle),
      ]
        // the fonts aren't in the shell: the page loads the two it uses, and the browser keeps them
        // for a year by their hashed names, so a fresh version needn't fetch the other eleven
        .filter((f) => !f.endsWith('.map') && !f.endsWith('.woff2') && f !== 'sw.js')
        .sort();
      // the score's engraver and the PDF reader are megabytes: kept the first time they're used, not
      // fetched by every device (a phone's Remote) when a version installs
      const lazy = shell.filter((f) => LAZY.test(f));
      const eager = shell.filter((f) => !LAZY.test(f));
      const version = createHash('sha256').update(shell.join('\n')).digest('hex').slice(0, 12);
      const template = readFileSync(resolve(here, 'src/sw-template.js'), 'utf8');
      writeFileSync(
        resolve(outDir, 'sw.js'),
        template.replace('/* BUILD */ null', JSON.stringify({ version, shell: eager, lazy })),
      );
    },
  };
}

/**
 * Writes a .br and a .gz beside every text file of the build (scripts, styles, the page, the
 * manifests), compressed as well as they can be, for the server to send as they are: nothing
 * between it and another device compresses, and a fresh gzip on every request would be worse.
 */
function precompress(): Plugin {
  let outDir = 'dist';
  return {
    name: 'holo-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    // after every plugin has written (the service worker among them)
    closeBundle() {
      for (const file of readdirSync(outDir, { recursive: true, encoding: 'utf8' })) {
        if (!/\.(js|mjs|css|svg|json|webmanifest|html|wasm)$/.test(file)) continue;
        const path = resolve(outDir, file);
        const data = readFileSync(path);
        // under a kilobyte, the headers outweigh the saving
        if (data.length < 1024) continue;
        const params = { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length };
        writeFileSync(`${path}.br`, brotliCompressSync(data, { params }));
        writeFileSync(`${path}.gz`, gzipSync(data, { level: 9 }));
      }
    },
  };
}

// the engine this studio plays (and sends to HO[LO] Engine), as import.meta.env.VITE_HOLO_ENGINE in the dev
// server and the build alike: an Engine built from another is told apart
process.env.VITE_HOLO_ENGINE = liveSource(resolve(here, '../..'));

export default defineConfig({
  plugins: [latinFonts(), react(), fontPreload(), serviceWorker(), precompress()],
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 900 },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.HOLO_WEB_PORT ?? 47810),
    strictPort: true,
    allowedHosts: ['.ts.net', 'localhost'],
    headers: isolation,
    proxy: {
      '/api': { target: server, ws: true },
      '/packs': server,
    },
  },
  preview: { headers: isolation },
});
