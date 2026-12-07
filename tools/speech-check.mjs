// Checks speech to text's pins (packages/agent/src/speech/pins.ts) against the world, for CI
// (.github/workflows/speech.yml):
//
//   node tools/speech-check.mjs --urls    every pinned file is still there, at its size (no download)
//   node tools/speech-check.mjs --smoke   on this computer: installed into a scratch folder as the runner
//                                         installs it (every file checked), then the model's own public
//                                         sample written out, and its words checked
//
// The sample is the model's (a short English recording from its Hugging Face page, fetched at the pinned
// commit), never one of HO[LO]'s own files.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineWav, installSpeech, PINS, transcribe } from '../packages/agent/src/speech/index.ts';

const mode = process.argv[2];
if (mode !== '--urls' && mode !== '--smoke') {
  console.error('node tools/speech-check.mjs --urls | --smoke');
  process.exit(2);
}

if (mode === '--urls') {
  const all = [
    ...Object.entries(PINS.engine.platforms).flatMap(([p, wheels]) => wheels.map((w) => ({ what: p, ...w }))),
    ...PINS.model.files.map((f) => ({ what: PINS.model.id, ...f })),
  ];
  let bad = 0;
  for (const f of all) {
    const res = await fetch(f.url, { method: 'HEAD', redirect: 'follow' });
    // (Hugging Face says a large file's size in its own header, its CDN's in content-length)
    let size = Number(res.headers.get('x-linked-size') ?? res.headers.get('content-length'));
    // (a small file sent compressed says no size: it's fetched and counted)
    if (res.ok && !size) size = (await (await fetch(f.url)).arrayBuffer()).byteLength;
    const ok = res.ok && size === f.size;
    if (!ok) bad++;
    console.log(`${ok ? 'ok ' : 'BAD'} ${f.what} ${f.url.split('/').pop()} ${res.status} ${size} of ${f.size}`);
  }
  if (bad) {
    console.error(`${bad} pinned file${bad === 1 ? ' is' : 's are'} gone or changed: run node tools/speech-pins.mjs`);
    process.exit(1);
  }
  console.log(`All ${all.length} pinned files are there.`);
} else {
  const home = mkdtempSync(join(tmpdir(), 'holo-speech-smoke-'));
  try {
    const started = Date.now();
    let said = '';
    const files = await installSpeech(join(home, 'speech'), {
      onProgress: (_done, _total, line) => {
        if (line === said) return;
        said = line;
        console.log(line);
      },
    });
    console.log(`Installed in ${Math.round((Date.now() - started) / 1000)} s: ${files.program}`);
    const encoder = PINS.model.files.find((f) => f.to === 'encoder.int8.onnx');
    const sample = encoder?.url.replace(/encoder\.int8\.onnx$/, 'test_wavs/en.wav');
    if (!sample) throw new Error('No model address to fetch its sample from');
    const res = await fetch(sample);
    if (!res.ok) throw new Error(`The model's sample couldn't be fetched (${res.status})`);
    const { wav, seconds } = engineWav(new Uint8Array(await res.arrayBuffer()));
    const path = join(home, 'sample.wav');
    writeFileSync(path, wav);
    const heard = await transcribe(files, path, { seconds });
    const text = heard.segments.map((s) => s.text).join(' ');
    console.log(`Heard in ${heard.ms} ms: ${text}`);
    if (!/country/i.test(text)) throw new Error('The sample’s words didn’t come out as they were said');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
