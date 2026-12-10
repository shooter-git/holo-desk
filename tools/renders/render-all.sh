#!/bin/sh
# Renders every picture the studio uses from these scripts, into apps/web/src/ui/renders (needs Blender 4.5;
# a GPU makes it minutes rather than an hour). `SAMPLES=64 sh render-all.sh` for a quick look.
set -e
cd "$(dirname "$0")"
OUT=../../apps/web/src/ui/renders
S=${SAMPLES:-256}
blender -b --factory-startup -P drum_kit.py -- "$OUT/drum-kit.webp" "$S"
blender -b --factory-startup -P grand_piano.py -- "$OUT/grand-piano.webp" "$S"
blender -b --factory-startup -P knobs.py -- "$OUT" "$S"
blender -b --factory-startup -P parts.py -- "$OUT" "$S"
for name in ep-tine ep-reed ep-clav organ mono-synth fm-synth poly-dark poly-silver poly-light poly-black \
  harmonium drum-machine guitar bass koto pipes trumpet sax glockenspiel mic gong choir; do
  blender -b --factory-startup -P instruments.py -- "$name" "$OUT/$name.webp" "$S"
done
# the sampled instruments' own pictures, a module for each kind (each laid out from a measured photo of a real one)
scenes() {
  module=$1
  shift
  for name in "$@"; do
    blender -b --factory-startup -P "$module.py" -- "$name" "$OUT/$name.webp" "$S"
  done
}
scenes strings violin cello double-bass erhu electric-guitar harp
scenes winds flute clarinet oboe bassoon ocarina
scenes brass french-horn trombone tuba
scenes keys upright-piano accordion marimba vibraphone
scenes percussion timpani snare-drum bass-drum congas tabla hand-percussion
scenes world gamelan bonang singing-bowl angklung khaen steel-pan
