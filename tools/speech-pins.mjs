// Writes packages/agent/src/speech/pins.ts: the speech-to-text engine and model the runner downloads, each
// file by its exact address, size and SHA-256 (docs/agent.md, "Speech to text").
//
//   node tools/speech-pins.mjs [ENGINE_VERSION]     (default: the version pins.ts has now)
//
// The engine is sherpa-onnx's from PyPI: its `sherpa-onnx-bin` wheel (the programs) and `sherpa-onnx-core`
// wheel (ONNX Runtime) for each platform. A file on PyPI can never be replaced, so a pin never goes stale.
// The model (Parakeet TDT 0.6B v3, int8) and the voice detector (Silero VAD v5) come from Hugging Face at
// a fixed commit, which can't change either. Only metadata is read, and the few small files Hugging Face
// gives no SHA-256 for are hashed here.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(import.meta.dirname, '..', 'packages', 'agent', 'src', 'speech', 'pins.ts');
const MODEL = {
  repo: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
  commit: 'ed5d745623472f97cfc2e6c2916ee248798fc5a8',
};
const VAD = { repo: 'csukuangfj/vad', commit: 'fba88cd2e921609e7675c3aaf51e0b9b295da4bc', file: 'silero_vad_v5.onnx' };
const MODEL_FILES = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'];
const COMMAND = 'sherpa-onnx-vad-with-offline-asr';

/** Each platform HO[LO] runs on: its wheels' tag, and where the program and ONNX Runtime are in them. */
const PLATFORMS = {
  'linux-x64': { tag: 'manylinux2014_x86_64', exe: COMMAND, bin: 'bin', lib: 'libonnxruntime.so', libTo: 'lib' },
  'linux-arm64': { tag: 'manylinux2014_aarch64', exe: COMMAND, bin: 'bin', lib: 'libonnxruntime.so', libTo: 'lib' },
  'darwin-x64': { tag: 'macosx_10_15_x86_64', exe: COMMAND, bin: 'bin', lib: 'libonnxruntime.dylib', libTo: 'lib' },
  'darwin-arm64': { tag: 'macosx_11_0_arm64', exe: COMMAND, bin: 'bin', lib: 'libonnxruntime.dylib', libTo: 'lib' },
  // (Windows finds a program's DLLs beside it)
  'win32-x64': { tag: 'win_amd64', exe: `${COMMAND}.exe`, bin: 'Scripts', lib: 'onnxruntime.dll', libTo: 'bin' },
  'win32-arm64': { tag: 'win_arm64', exe: `${COMMAND}.exe`, bin: 'Scripts', lib: 'onnxruntime.dll', libTo: 'bin' },
};

const json = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
};

const now = (() => {
  try {
    return /version: '([\d.]+)'/.exec(readFileSync(OUT, 'utf8'))?.[1];
  } catch {
    return undefined;
  }
})();
const version = process.argv[2] ?? now;
if (!version) throw new Error('Say the engine version: node tools/speech-pins.mjs 2.0.3');

async function wheel(pkg, tag) {
  const files = (await json(`https://pypi.org/pypi/${pkg}/${version}/json`)).urls;
  const f = files.find((x) => x.filename.endsWith(`-${tag}.whl`));
  if (!f) throw new Error(`${pkg} ${version} has no wheel for ${tag}`);
  return { url: f.url, size: f.size, sha256: f.digests.sha256 };
}

async function hfFiles(repo, commit, names) {
  const tree = await json(`https://huggingface.co/api/models/${repo}/tree/${commit}`);
  const out = [];
  for (const name of names) {
    const entry = tree.find((e) => e.path === name);
    if (!entry) throw new Error(`${repo}@${commit} has no ${name}`);
    const url = `https://huggingface.co/${repo}/resolve/${commit}/${name}`;
    let sha256 = entry.lfs?.oid;
    if (!sha256) {
      // a small file kept in git itself: Hugging Face gives its git hash, not its SHA-256
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      sha256 = createHash('sha256')
        .update(Buffer.from(await res.arrayBuffer()))
        .digest('hex');
    }
    out.push({ url, size: entry.lfs?.size ?? entry.size, sha256, to: name });
  }
  return out;
}

const engine = {};
for (const [key, p] of Object.entries(PLATFORMS)) {
  const bin = await wheel('sherpa-onnx-bin', p.tag);
  const core = await wheel('sherpa-onnx-core', p.tag);
  engine[key] = [
    { ...bin, take: [{ from: `sherpa_onnx_bin-${version}.data/data/${p.bin}/${p.exe}`, to: `bin/${p.exe}` }] },
    { ...core, take: [{ from: `sherpa_onnx/lib/${p.lib}`, to: `${p.libTo}/${p.lib}` }] },
  ];
}
const model = await hfFiles(MODEL.repo, MODEL.commit, MODEL_FILES);
const [vad] = await hfFiles(VAD.repo, VAD.commit, [VAD.file]);

// as TypeScript: bare keys, single quotes (biome formats the rest: pnpm lint --write)
const data = JSON.stringify(
  {
    engine: { name: 'sherpa-onnx', version, command: COMMAND, platforms: engine },
    model: {
      id: 'parakeet-tdt-0.6b-v3-int8',
      name: 'Parakeet TDT 0.6B v3',
      files: [...model, { ...vad, to: 'silero_vad.onnx' }],
    },
  },
  null,
  2,
)
  .replace(/"([a-zA-Z_]\w*)":/g, '$1:')
  .replaceAll('"', "'");
const text = `/**
 * The speech-to-text engine and model the runner downloads (docs/agent.md, "Speech to text"): each file
 * by its exact address, size and SHA-256. Written by tools/speech-pins.mjs: run it to move to another
 * engine version, rather than editing this by hand.
 *
 * - The engine: sherpa-onnx's \`${COMMAND}\` (Apache-2.0) and ONNX Runtime (MIT), from the
 *   \`sherpa-onnx-bin\` and \`sherpa-onnx-core\` wheels on PyPI (a file there can never be replaced). Only
 *   the program and the runtime library are taken out of them.
 * - The model: NVIDIA's Parakeet TDT 0.6B v3 (CC-BY-4.0), 25 European languages, as int8 ONNX for
 *   sherpa-onnx; and Silero VAD v5 (MIT), which finds the speech in a recording. Both from Hugging Face at
 *   a fixed commit.
 */
import type { SpeechPins } from './types.ts';

export const PINS: SpeechPins = ${data};
`;
writeFileSync(OUT, text);
console.log(
  `Wrote ${OUT}: sherpa-onnx ${version}, ${Object.keys(engine).length} platforms, ${model.length + 1} model files`,
);
