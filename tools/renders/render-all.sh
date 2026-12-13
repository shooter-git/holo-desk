#!/bin/sh
# Renders every picture the studio uses from these scripts, into apps/web/src/ui/renders (needs Blender 4.5;
# a GPU makes it minutes rather than an hour). `SAMPLES=64 sh render-all.sh` for a quick look.
set -e
cd "$(dirname "$0")"
OUT=../../apps/web/src/ui/renders
S=${SAMPLES:-256}
blender -b --factory-startup -P drum_kit.py -- "$OUT/drum-kit.webp" "$S"
blender -b --factory-startup -P knobs.py -- "$OUT" "$S"
blender -b --factory-startup -P parts.py -- "$OUT" "$S"
# the instruments, a module for each kind (each laid out from a measured photo of a real one)
scenes() {
  module=$1
  shift
  for name in "$@"; do
    blender -b --factory-startup -P "$module.py" -- "$name" "$OUT/$name.webp" "$S"
  done
}
scenes instruments trumpet sax
scenes synths poly-dark poly-silver poly-light poly-black mono-synth fm-synth drum-machine
scenes keys grand-piano upright-piano ep-tine ep-grand ep-reed ep-clav organ accordion marimba vibraphone
scenes strings violin cello double-bass erhu guitar bass electric-guitar harp
scenes winds flute clarinet oboe bassoon ocarina harmonium pipes
scenes brass french-horn trombone tuba mic
scenes percussion timpani snare-drum bass-drum congas tabla hand-percussion glockenspiel
scenes world gamelan bonang singing-bowl angklung khaen steel-pan koto gong choir
