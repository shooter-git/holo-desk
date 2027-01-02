# Credits

## Sample packs

HO[LO] Desk installs free sample packs on request. Their audio isn't stored here, and neither are their
maps: both live with the packs in [HO[LO] Packs](https://github.com/shooter-git/holo-packs). Its
[CREDITS.md](https://github.com/shooter-git/holo-packs/blob/main/CREDITS.md) names every library's
authors, license and source, and each pack's page says more about it.

They are:
- VSCO 2 Community Edition and the Versilian Community Sample Library (Versilian Studios);
- Meatbass, Big Rusty Drums and Frankensnare (Karoryfer Samples);
- Virtuosity Drums (Versilian Studios and Karoryfer Samples);
- the FreePats Spanish Classical Guitar;
- the University of Iowa Musical Instrument Samples;
- the bitKlavier Grand (Princeton University, CC BY 4.0).

The studio shows each pack's credit in its Library, and an experience's pinned `packs.json` keeps it.

## Fonts and icons

The studio's fonts are [Inter](https://rsms.me/inter/) and [JetBrains Mono](https://www.jetbrains.com/lp/mono/)
(SIL Open Font License), and its icons are [Lucide](https://lucide.dev) (ISC).

## Code

- HO[LO] Engine's sound devices are [miniaudio](https://miniaud.io) by David Reid (public domain or
  MIT-0), fetched by the build at a pinned release.
- HO[LO] Engine's plugin helper (`apps/companion/plugins`) is built against these, each fetched by the
  build at a pinned release and checked against its SHA-256:
  - the [CLAP](https://github.com/free-audio/clap) headers (MIT, © Alexandre Bique and CLAP's
    contributors);
  - the VST 3 SDK's `pluginterfaces` ([vst3_pluginterfaces](https://github.com/steinbergmedia/vst3_pluginterfaces),
    MIT since VST 3.8, © Steinberg Media Technologies GmbH). VST is a registered trademark of
    Steinberg Media Technologies GmbH; HO[LO] uses the name only to say which plugins it hosts;
  - the [LV2](https://lv2plug.in) headers (ISC, © the LV2 authors). On Linux, LV2 plugins are found and
    loaded through the system's [lilv](https://drobilla.net/software/lilv.html) library (ISC, © David
    Robillard), which the helper opens as it runs and doesn't carry;
  - [stb_image_write](https://github.com/nothings/stb) by Sean Barrett (public domain or MIT), which
    makes the pictures of plugins' windows.
- HO[LO] Engine for Windows is given its own name, version and icon by the build with
  [resedit](https://github.com/jet2jet/resedit-js) (MIT, © jet). The icon is the studio's own.

- The engine draws random numbers as [NumPy](https://numpy.org) does (`packages/engine/src/random.ts`):
  its `SeedSequence` seeding, the PCG64 generator (by Melissa O'Neill) and its uniform, integer and
  normal draws, with NumPy's ziggurat tables (`ziggurat.ts`). NumPy is BSD-3-Clause, © NumPy
  Developers; PCG is MIT or Apache 2.0, © Melissa O'Neill.
- Sample archives are read without other programs: `packages/music/src/lzma.ts` is the LZMA decoder
  of Igor Pavlov's [LZMA SDK](https://7-zip.org/sdk.html) (public domain) written out in TypeScript,
  `sevenzip.ts` reads the 7z container (Deflate through Node's zlib) and `flac.ts` decodes FLAC as
  [RFC 9639](https://www.rfc-editor.org/rfc/rfc9639) specifies it.
- The Performance sampler, Glass, the effects ported for parity (Parametric EQ, Transient Softener,
  Stereo Width, Tape Warmth, Wow & Flutter, Shimmer, the compressor's linear detector), Stage and the
  finish follow [Hallowed Lanterns](https://github.com/shooter-git/hallowed-lanterns)' audio code, by
  the same author. The finish's true-peak interpolator is the one SciPy's `resample_poly` designs
  (BSD-3-Clause, © SciPy Developers).
- Scores are engraved by [Verovio](https://www.verovio.org) (LGPL-3.0, © RISM Digital Center and
  Verovio's contributors), used unmodified as the npm package `verovio` and loaded as its own file
  (the score worker), so it can be swapped for another build of Verovio. HO[LO] writes the score it
  draws as MEI (`packages/score/src/mei.ts`); Verovio's source is at
  [github.com/rism-digital/verovio](https://github.com/rism-digital/verovio).
- Scanned sheet music is read by [Audiveris](https://github.com/Audiveris/audiveris)
  (AGPL-3.0, © Hervé Bitteur and Audiveris's contributors) and [homr](https://github.com/liebharc/homr)
  (AGPL-3.0, © Christian Liebhardt and homr's contributors), in a container of their own
  (`deploy/omr`; `pnpm omr off` turns it off). Both are built from their published sources at the
  versions pinned in `deploy/omr/Dockerfile`, run unmodified as separate programs, and only handed a
  page to read; `deploy/omr/server.py`, which calls them, is part of HO[LO] Desk (MIT). The image CI
  publishes (`ghcr.io/shooter-git/holo-desk:omr-*`) is built from that Dockerfile; their source, at
  those versions, is at the links above.
- Speech to text for the agent's voice requests runs on HO[LO]'s computer when the user sets it up
  (Settings › Agent, or `holo speech install`), downloaded then, never kept here, each file at the
  address and SHA-256 pinned in `packages/agent/src/speech/pins.ts`. Each runs unmodified as a separate
  program:
  - [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0, © Xiaomi Corporation and
    sherpa-onnx's contributors), its `sherpa-onnx-vad-with-offline-asr` program from its PyPI wheels;
  - [ONNX Runtime](https://github.com/microsoft/onnxruntime) (MIT, © Microsoft Corporation), which it
    runs on;
  - NVIDIA's [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) (CC BY 4.0,
    © NVIDIA Corporation), as converted to int8 ONNX by sherpa-onnx's authors;
  - [Silero VAD](https://github.com/snakers4/silero-vad) v5 (MIT, © Silero Team), which finds the speech
    in a recording.

## Company marks

The marks of Claude (Anthropic), OpenAI, Google, xAI and Cursor in the agent's model picker
(`apps/web/src/ui/CompanyMark.tsx`) belong to those companies. They only show whose model is in use,
aren't under HO[LO] Desk's license, and don't mean that any of them endorses it. The drawings of
Claude's and Cursor's come from [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0),
OpenAI's and xAI's from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT, © LobeHub).

## Thanks

- [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools (MIT), a desktop home for coding
  agents, inspired how HO[LO]'s agent keeps going: a conversation carried from one harness to
  another, a request tried again or carried on after a failure or a restart, a stand-in harness for
  the checks, and updates that take a copy first. The ideas are theirs; the code here was written
  for HO[LO]. Thank you. If you work with coding agents, give it a try.
