/**
 * The instruments' pictures on their windows' stage, rendered in Blender from the scripts in
 * tools/renders (render-all.sh makes them all again): a built-in synth's by its engine (and a few by
 * their preset), a sampled instrument's by what its words name (a flute, a tabla, a saron) or else
 * by its family. Each is a transparent picture the window sets on its backdrop; it's fetched the first
 * time a window shows it (the service worker keeps it lazily).
 */
import type { TrackFamily } from '@holo/session';
import type { SynthKind } from './instrument-front.tsx';
import type { PictureKey } from './instrument-pictures.ts';
import { pictureFor } from './instrument-pictures.ts';
import accordion from './renders/accordion.webp';
import angklung from './renders/angklung.webp';
import bass from './renders/bass.webp';
import bassDrum from './renders/bass-drum.webp';
import bassoon from './renders/bassoon.webp';
import bonang from './renders/bonang.webp';
import cello from './renders/cello.webp';
import choir from './renders/choir.webp';
import clarinet from './renders/clarinet.webp';
import congas from './renders/congas.webp';
import doubleBass from './renders/double-bass.webp';
import drumKit from './renders/drum-kit.webp';
import drumMachine from './renders/drum-machine.webp';
import electricGuitar from './renders/electric-guitar.webp';
import epClav from './renders/ep-clav.webp';
import epGrand from './renders/ep-grand.webp';
import epReed from './renders/ep-reed.webp';
import epTine from './renders/ep-tine.webp';
import erhu from './renders/erhu.webp';
import flute from './renders/flute.webp';
import fmSynth from './renders/fm-synth.webp';
import frenchHorn from './renders/french-horn.webp';
import gamelan from './renders/gamelan.webp';
import glockenspiel from './renders/glockenspiel.webp';
import gong from './renders/gong.webp';
import grandPiano from './renders/grand-piano.webp';
import guitar from './renders/guitar.webp';
import handPercussion from './renders/hand-percussion.webp';
import harmonium from './renders/harmonium.webp';
import harp from './renders/harp.webp';
import khaen from './renders/khaen.webp';
import koto from './renders/koto.webp';
import marimba from './renders/marimba.webp';
import mic from './renders/mic.webp';
import monoSynth from './renders/mono-synth.webp';
import oboe from './renders/oboe.webp';
import ocarina from './renders/ocarina.webp';
import organ from './renders/organ.webp';
import pipes from './renders/pipes.webp';
import polyBlack from './renders/poly-black.webp';
import polyDark from './renders/poly-dark.webp';
import polyLight from './renders/poly-light.webp';
import polySilver from './renders/poly-silver.webp';
import sax from './renders/sax.webp';
import singingBowl from './renders/singing-bowl.webp';
import snareDrum from './renders/snare-drum.webp';
import steelPan from './renders/steel-pan.webp';
import tabla from './renders/tabla.webp';
import timpani from './renders/timpani.webp';
import trombone from './renders/trombone.webp';
import trumpet from './renders/trumpet.webp';
import tuba from './renders/tuba.webp';
import uprightPiano from './renders/upright-piano.webp';
import vibraphone from './renders/vibraphone.webp';
import violin from './renders/violin.webp';

/** A render, and what it shows (for a reader of the page). */
interface Picture {
  src: string;
  label: string;
}

const P = (src: string, label: string): Picture => ({ src, label });

/** A built-in synth's picture by its engine. */
const BY_KIND: Partial<Record<SynthKind, Picture>> = {
  keys: P(epTine, 'An electric piano on its legs'),
  organ: P(organ, 'A console organ'),
  fat: P(monoSynth, 'An analog mono synth'),
  fm: P(fmSynth, 'A digital keyboard on its stand'),
  machine: P(drumMachine, 'A drum machine'),
  plucked: P(koto, 'A koto'),
  wind: P(pipes, 'A wooden flute and a whistle'),
  reed: P(harmonium, 'A harmonium'),
  choir: P(choir, 'A church window and its candles'),
  struck: P(gong, 'A gong on its frame'),
  morph: P(polyLight, 'A polysynth'),
  drone: P(polyBlack, 'A polysynth'),
  ethereal: P(polySilver, 'A polysynth'),
};

/** The presets dressed apart from their engine's others. */
const BY_PRESET: Record<string, Picture> = {
  'Reed Piano': P(epReed, 'An electric piano in its cream shell'),
  'Clav Keys': P(epClav, 'A keyboard in its wooden case'),
};

/** A sampled instrument's picture by its family. */
const BY_FAMILY: Record<TrackFamily, Picture> = {
  drums: P(drumKit, 'A drum kit on its rug'),
  piano: P(grandPiano, 'A grand piano, its lid up'),
  keys: P(epTine, 'An electric piano'),
  strings: P(cello, 'A cello'),
  guitar: P(guitar, 'An acoustic guitar on its stand'),
  bass: P(bass, 'An electric bass on its stand'),
  brass: P(trumpet, 'A trumpet'),
  woodwinds: P(sax, 'A saxophone'),
  bells: P(glockenspiel, 'A glockenspiel'),
  voice: P(mic, 'A studio microphone'),
  synth: P(polyDark, 'A polysynth'),
  pad: P(polySilver, 'A polysynth'),
};

/** A sampled instrument's own picture, where its words name one (instrument-pictures.ts). */
const BY_KEY: Record<PictureKey, Picture> = {
  organ: P(organ, 'A console organ'),
  'drum-machine': P(drumMachine, 'A drum machine'),
  pipes: P(pipes, 'A wooden flute and a whistle'),
  harmonium: P(harmonium, 'A harmonium'),
  accordion: P(accordion, 'An accordion'),
  'electric-grand': P(epGrand, 'An electric grand on its legs'),
  'upright-piano': P(uprightPiano, 'An upright piano'),
  'double-bass': P(doubleBass, 'A double bass and its bow'),
  violin: P(violin, 'A violin and its bow'),
  cello: P(cello, 'A cello'),
  harp: P(harp, 'A harp'),
  erhu: P(erhu, 'An erhu and its bow'),
  koto: P(koto, 'A koto'),
  'electric-guitar': P(electricGuitar, 'An electric guitar on its stand'),
  flute: P(flute, 'A flute'),
  clarinet: P(clarinet, 'A clarinet'),
  oboe: P(oboe, 'An oboe'),
  bassoon: P(bassoon, 'A bassoon'),
  ocarina: P(ocarina, 'An ocarina'),
  sax: P(sax, 'A saxophone'),
  trumpet: P(trumpet, 'A trumpet'),
  'french-horn': P(frenchHorn, 'A French horn'),
  trombone: P(trombone, 'A trombone'),
  tuba: P(tuba, 'A tuba'),
  marimba: P(marimba, 'A marimba'),
  vibraphone: P(vibraphone, 'A vibraphone'),
  glockenspiel: P(glockenspiel, 'A glockenspiel'),
  timpani: P(timpani, 'A pair of timpani'),
  'bass-drum': P(bassDrum, 'A concert bass drum on its stand'),
  'snare-drum': P(snareDrum, 'A snare drum on its stand'),
  congas: P(congas, 'Congas and bongos'),
  tabla: P(tabla, 'A tabla pair'),
  'steel-pan': P(steelPan, 'A steel pan on its stand'),
  'singing-bowl': P(singingBowl, 'A singing bowl on its cushion'),
  angklung: P(angklung, 'An angklung'),
  khaen: P(khaen, 'A khaen'),
  bonang: P(bonang, 'A bonang: two rows of kettle gongs in their frame'),
  gamelan: P(gamelan, 'A saron: bronze bars over a carved base'),
  gong: P(gong, 'A gong on its frame'),
  'hand-percussion': P(handPercussion, 'A tambourine, a triangle, a shaker, claves and a cymbal'),
};

/** The frame every picture is rendered in (its width to its height). */
const ASPECT = 1120 / 630;

function Render({ picture, width }: { picture: Picture; width: number }) {
  return (
    <img
      className="scene render"
      src={picture.src}
      width={width}
      height={Math.round(width / ASPECT)}
      alt={picture.label}
      draggable={false}
    />
  );
}

/** A built-in synth's picture on its stage. */
export function SynthScene({ preset, kind, width }: { preset: string; kind: SynthKind; width: number }) {
  return <Render picture={BY_PRESET[preset] ?? BY_KIND[kind] ?? P(polyDark, 'A synth')} width={width} />;
}

/** A sampled instrument's picture on its stage: its own where its words (its title, its name) name one, else its family's. */
export function FamilyScene({ family, words, width }: { family: TrackFamily | null; words: string; width: number }) {
  const key = pictureFor(words);
  return (
    <Render picture={key ? BY_KEY[key] : family ? BY_FAMILY[family] : P(polyDark, 'An instrument')} width={width} />
  );
}

/** What's called over a sampled instrument's name: its family's word, but a gong or a tabla is percussion, not a drum kit. */
export function stageCategory(family: TrackFamily | null, words: string): string {
  const key = pictureFor(words);
  if (family === 'drums' && key) return key === 'drum-machine' ? 'Samples' : 'Percussion';
  return FAMILY_STAGES[family ?? 'other'].category;
}

/** Each family's backdrop and what it's called over its name. */
export const FAMILY_STAGES: Record<TrackFamily | 'other', { backdrop: string; category: string }> = {
  drums: { backdrop: '#3b4a5a', category: 'Drum kit' },
  piano: { backdrop: '#2b3a4a', category: 'Piano' },
  keys: { backdrop: '#7a5a3a', category: 'Keys' },
  strings: { backdrop: '#4a3a2e', category: 'Strings' },
  guitar: { backdrop: '#5a7a6a', category: 'Guitar' },
  bass: { backdrop: '#8a6a4a', category: 'Bass' },
  brass: { backdrop: '#2e3a4e', category: 'Brass' },
  woodwinds: { backdrop: '#4e5a3a', category: 'Woodwinds' },
  bells: { backdrop: '#6a6458', category: 'Mallets' },
  voice: { backdrop: '#5a4a5e', category: 'Voices' },
  synth: { backdrop: '#33363c', category: 'Synth' },
  pad: { backdrop: '#33363c', category: 'Pads' },
  other: { backdrop: '#3a3d42', category: 'Sampled instrument' },
};
