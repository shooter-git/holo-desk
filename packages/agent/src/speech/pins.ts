/**
 * The speech-to-text engine and model the runner downloads (docs/agent.md, "Speech to text"): each file
 * by its exact address, size and SHA-256. Written by tools/speech-pins.mjs: run it to move to another
 * engine version, rather than editing this by hand.
 *
 * - The engine: sherpa-onnx's `sherpa-onnx-vad-with-offline-asr` (Apache-2.0) and ONNX Runtime (MIT), from the
 *   `sherpa-onnx-bin` and `sherpa-onnx-core` wheels on PyPI (a file there can never be replaced). Only
 *   the program and the runtime library are taken out of them.
 * - The model: NVIDIA's Parakeet TDT 0.6B v3 (CC-BY-4.0), 25 European languages, as int8 ONNX for
 *   sherpa-onnx; and Silero VAD v5 (MIT), which finds the speech in a recording. Both from Hugging Face at
 *   a fixed commit.
 */
import type { SpeechPins } from './types.ts';

export const PINS: SpeechPins = {
  engine: {
    name: 'sherpa-onnx',
    version: '2.0.3',
    command: 'sherpa-onnx-vad-with-offline-asr',
    platforms: {
      'linux-x64': [
        {
          url: 'https://files.pythonhosted.org/packages/c1/5b/c9b1cb6bdeb9e57f85082d26f0347a8859d4aa7502e5fb1142b6f8e20059/sherpa_onnx_bin-2.0.3-py3-none-manylinux2014_x86_64.whl',
          size: 20733065,
          sha256: 'bdcf5affe58057adf8bff7a77dccfaa82cc89272156602a8ca87f16957575eca',
          take: [
            {
              from: 'sherpa_onnx_bin-2.0.3.data/data/bin/sherpa-onnx-vad-with-offline-asr',
              to: 'bin/sherpa-onnx-vad-with-offline-asr',
            },
          ],
        },
        {
          url: 'https://files.pythonhosted.org/packages/44/a8/339ae6e5edd700c0e3a5a5dbfa64136d186bf1c1c795295fab0df2b57bf7/sherpa_onnx_core-2.0.3-py3-none-manylinux2014_x86_64.whl',
          size: 10943178,
          sha256: '3c4e54ed9ac03ef8cc9b7340dc18a1203017bdd0e4ecc9923562560006d881e0',
          take: [
            {
              from: 'sherpa_onnx/lib/libonnxruntime.so',
              to: 'lib/libonnxruntime.so',
            },
          ],
        },
      ],
      'linux-arm64': [
        {
          url: 'https://files.pythonhosted.org/packages/0e/f1/e10c2a8fefd91c32c2c61e33f59b05b54c75c51dba2a8985792e6449b905/sherpa_onnx_bin-2.0.3-py3-none-manylinux2014_aarch64.whl',
          size: 19225840,
          sha256: 'd779e2b455d6a01cfb59fe53cc1db431fc63af0c5de989b85c544449b0578b52',
          take: [
            {
              from: 'sherpa_onnx_bin-2.0.3.data/data/bin/sherpa-onnx-vad-with-offline-asr',
              to: 'bin/sherpa-onnx-vad-with-offline-asr',
            },
          ],
        },
        {
          url: 'https://files.pythonhosted.org/packages/c0/20/cff1fd963b27df73e7ebb7c40a5640d6932361b9223df6de72dffa637f44/sherpa_onnx_core-2.0.3-py3-none-manylinux2014_aarch64.whl',
          size: 13629580,
          sha256: '6db4c9e70d49ba38f4cd54c121a05bb63b6085b42867216086144e445ac603c1',
          take: [
            {
              from: 'sherpa_onnx/lib/libonnxruntime.so',
              to: 'lib/libonnxruntime.so',
            },
          ],
        },
      ],
      'darwin-x64': [
        {
          url: 'https://files.pythonhosted.org/packages/00/66/13d18a29a65814a71d89e0225b0d47731986f202f48521b645e14480ae24/sherpa_onnx_bin-2.0.3-py3-none-macosx_10_15_x86_64.whl',
          size: 14942162,
          sha256: '5481031a5fafeb41eb8daa46b9627179fd52158deb58406406d59d02b37228d7',
          take: [
            {
              from: 'sherpa_onnx_bin-2.0.3.data/data/bin/sherpa-onnx-vad-with-offline-asr',
              to: 'bin/sherpa-onnx-vad-with-offline-asr',
            },
          ],
        },
        {
          url: 'https://files.pythonhosted.org/packages/ac/41/adb2da4fc7c89da4e6dd93a6538a3612aa169af27972db0870e711e68e42/sherpa_onnx_core-2.0.3-py3-none-macosx_10_15_x86_64.whl',
          size: 11231624,
          sha256: '6a86b5dc271aca8aa69e8311cb6f1c0726cb6c0f94f1547b14e3eb9f9375c9fb',
          take: [
            {
              from: 'sherpa_onnx/lib/libonnxruntime.dylib',
              to: 'lib/libonnxruntime.dylib',
            },
          ],
        },
      ],
      'darwin-arm64': [
        {
          url: 'https://files.pythonhosted.org/packages/8b/97/00feefa7b0fbad249854f5ceaba2b8c3e913238416f9ab8054d0b746c837/sherpa_onnx_bin-2.0.3-py3-none-macosx_11_0_arm64.whl',
          size: 13625060,
          sha256: '37cbe5dfa8b67ffbf6e592b8fedea419e2f3c809e1f0a32e4414ea120715c008',
          take: [
            {
              from: 'sherpa_onnx_bin-2.0.3.data/data/bin/sherpa-onnx-vad-with-offline-asr',
              to: 'bin/sherpa-onnx-vad-with-offline-asr',
            },
          ],
        },
        {
          url: 'https://files.pythonhosted.org/packages/f1/36/0c887684a033f6de0a5e3c0e7a244330fd1fb1a89a9917da70aff4ff6e59/sherpa_onnx_core-2.0.3-py3-none-macosx_11_0_arm64.whl',
          size: 9871853,
          sha256: 'ca19ab0ae8c78b9a0a987ebd1aa69b73e3b7490733646e831db46260dab85316',
          take: [
            {
              from: 'sherpa_onnx/lib/libonnxruntime.dylib',
              to: 'lib/libonnxruntime.dylib',
            },
          ],
        },
      ],
      'win32-x64': [
        {
          url: 'https://files.pythonhosted.org/packages/6f/2e/9ccd920ab006f9ae7fb6322eda5199033b934b3d6ae0582142af2625bd8d/sherpa_onnx_bin-2.0.3-py3-none-win_amd64.whl',
          size: 21434680,
          sha256: 'c4b04f53c8a75a993ae9c4fd9edca846f9cdd81bcb932299e937d803e344dd38',
          take: [
            {
              from: 'sherpa_onnx_bin-2.0.3.data/data/Scripts/sherpa-onnx-vad-with-offline-asr.exe',
              to: 'bin/sherpa-onnx-vad-with-offline-asr.exe',
            },
          ],
        },
        {
          url: 'https://files.pythonhosted.org/packages/86/60/267823e104a5856b38601784ae6ca388cd00f219b49c8e78de380ceb63b0/sherpa_onnx_core-2.0.3-py3-none-win_amd64.whl',
          size: 17216593,
          sha256: '798ba3803b6461bac9eca5a7f3927f04e7a54173155e3f0479e6abd89bb4bc59',
          take: [
            {
              from: 'sherpa_onnx/lib/onnxruntime.dll',
              to: 'bin/onnxruntime.dll',
            },
          ],
        },
      ],
      'win32-arm64': [
        {
          url: 'https://files.pythonhosted.org/packages/37/3e/69701abb2db106a1909ac3914ae542ab643b583f57f6ad0775d413f7376f/sherpa_onnx_bin-2.0.3-py3-none-win_arm64.whl',
          size: 18764879,
          sha256: '6c205dd981585e9fd8d37f77b4820875c057084fa2bd798dfe851b040ae9ca35',
          take: [
            {
              from: 'sherpa_onnx_bin-2.0.3.data/data/Scripts/sherpa-onnx-vad-with-offline-asr.exe',
              to: 'bin/sherpa-onnx-vad-with-offline-asr.exe',
            },
          ],
        },
        {
          url: 'https://files.pythonhosted.org/packages/65/a1/a9d842aef37d5af90b0b25c8db47f812356a2b25fd7b34fb895a66a8b1aa/sherpa_onnx_core-2.0.3-py3-none-win_arm64.whl',
          size: 16364519,
          sha256: '03efdd29b733c11dadb4764f009e6aecc78a865bdeae16ab2d1d7ecc3e54272f',
          take: [
            {
              from: 'sherpa_onnx/lib/onnxruntime.dll',
              to: 'bin/onnxruntime.dll',
            },
          ],
        },
      ],
    },
  },
  model: {
    id: 'parakeet-tdt-0.6b-v3-int8',
    name: 'Parakeet TDT 0.6B v3',
    files: [
      {
        url: 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx',
        size: 652282294,
        sha256: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479',
        to: 'encoder.int8.onnx',
      },
      {
        url: 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx',
        size: 11845274,
        sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5',
        to: 'decoder.int8.onnx',
      },
      {
        url: 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx',
        size: 6355277,
        sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98',
        to: 'joiner.int8.onnx',
      },
      {
        url: 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt',
        size: 93939,
        sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
        to: 'tokens.txt',
      },
      {
        url: 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad_v5.onnx',
        size: 2313101,
        sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396',
        to: 'silero_vad.onnx',
      },
    ],
  },
};
