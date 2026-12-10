/**
 * The built-in synths' windows: which engine a synth's knobs belong to, each engine's look, its
 * backdrop and what it's called on its stage, its knobs in two named groups, and the working parts
 * drawn under its picture (an organ's drawbars and their preset keys, an FM synth's lit display). The
 * pictures themselves are renders (instrument-renders.tsx).
 */
import { ORGAN_REGISTRATIONS, type ParamDef, SYNTH_FAMILIES } from '@holo/session';
import { buildLook, type Design, type PluginLook } from './plugin-look.ts';
import capBlack from './renders/drawbar-black.webp';
import capBrown from './renders/drawbar-brown.webp';
import capWhite from './renders/drawbar-white.webp';

/** A drawbar's cap by its color, rendered (tools/renders/parts.py). */
const CAPS: Record<string, string> = { brown: capBrown, white: capWhite, black: capBlack };

export type SynthKind =
  | 'fat'
  | 'ethereal'
  | 'organ'
  | 'keys'
  | 'fm'
  | 'morph'
  | 'drone'
  | 'machine'
  | 'wind'
  | 'plucked'
  | 'reed'
  | 'choir'
  | 'struck'
  | 'fm6'
  | 'prism'
  | 'other';

/** Which engine a synth's knobs belong to, by what they are. */
export function synthKind(defs: readonly ParamDef[]): SynthKind {
  const ids = new Set(defs.map((d) => d.id));
  if (ids.has('drawbars')) return 'organ';
  if (ids.has('cutoff') && ids.has('emphasis')) return 'fat';
  if (ids.has('bloom')) return 'ethereal';
  if (ids.has('bark')) return 'keys';
  if (ids.has('ratio') && ids.has('feedback')) return 'fm';
  if (ids.has('morph')) return 'morph';
  if (ids.has('density') && ids.has('swell')) return 'drone';
  if (ids.has('snap')) return 'machine';
  if (ids.has('breath') && ids.has('overblow')) return 'wind';
  if (ids.has('buzz')) return 'plucked';
  if (ids.has('swell') && ids.has('detune')) return 'reed';
  if (ids.has('vowel')) return 'choir';
  if (ids.has('hardness')) return 'struck';
  return 'other';
}

const DESIGNS: Record<SynthKind, Design> = {
  fat: { skin: 'analog', plate: '#151515', lamp: '#ff6a3d' },
  ethereal: { skin: 'studio', plate: '#26282c', lamp: '#bcd6f2' },
  organ: { skin: 'organ', plate: '#3b2314', lamp: '#ffd27a' },
  keys: { skin: 'ep', plate: '#1b1b1b', lamp: '#ff4b3a' },
  fm: { skin: 'digital', plate: '#3a332c', lamp: '#9dff8a' },
  morph: { skin: 'studio', plate: '#2a2b2f', lamp: '#e9b062' },
  drone: { skin: 'studio', plate: '#232528', lamp: '#9fc9b8' },
  machine: { skin: 'machine', plate: '#2a2b2e', lamp: '#ff8a1f' },
  wind: { skin: 'wood', plate: '#6b4426', lamp: '#ffcf7a', dark: true },
  plucked: { skin: 'wood', plate: '#7a4a22', lamp: '#ffb347', dark: true },
  reed: { skin: 'wood', plate: '#4d3a2a', lamp: '#b8e0ff', dark: true },
  choir: { skin: 'choir', plate: '#2a0f14', lamp: '#ffcf7a' },
  struck: { skin: 'bronze', plate: '#1a1410', lamp: '#e0a24a' },
  fm6: { skin: 'digital', plate: '#2e2a26', lamp: '#ffb347' },
  prism: { skin: 'studio', plate: '#2a2b2f', lamp: '#ff8a2a' },
  other: { skin: 'studio', plate: '#2c2d30', lamp: '#ff8a2a' },
};

/** A few presets dressed apart from their engine's others. */
const PRESET_DESIGNS: Record<string, Design> = {
  'Reed Piano': { skin: 'ep', plate: '#e4d8c0', lamp: '#d8402c', dark: true },
  'Clav Keys': { skin: 'ep', plate: '#5a2418', lamp: '#ffb347' },
};

/** Each engine's controls in two groups, by what they do. */
const GROUPS: Partial<Record<SynthKind, { title: string; ids: string[] }[]>> = {
  fat: [
    { title: 'Filter', ids: ['cutoff', 'emphasis', 'contour'] },
    { title: 'Loudness', ids: ['decay', 'glide', 'drive'] },
  ],
  ethereal: [
    { title: 'Tone', ids: ['brightness', 'shimmer', 'motion'] },
    { title: 'Shape', ids: ['bloom', 'release', 'space'] },
  ],
  organ: [
    { title: 'Voicing', ids: ['percussion', 'vibrato', 'click'] },
    { title: 'Cabinet', ids: ['rotor', 'drive'] },
  ],
  keys: [
    { title: 'Tone', ids: ['tone', 'bark', 'pickup'] },
    { title: 'Motion', ids: ['tremolo', 'stereo', 'decay'] },
  ],
  fm: [
    { title: 'Operator', ids: ['brightness', 'ratio', 'feedback'] },
    { title: 'Envelope', ids: ['attack', 'decay', 'release'] },
  ],
  morph: [
    { title: 'Morph', ids: ['morph', 'brightness', 'texture'] },
    { title: 'Space', ids: ['motion', 'release', 'space'] },
  ],
  drone: [
    { title: 'Field', ids: ['tone', 'density', 'motion'] },
    { title: 'Swell', ids: ['swell', 'width', 'space'] },
  ],
  machine: [
    { title: 'Voice', ids: ['tune', 'decay', 'snap'] },
    { title: 'Color', ids: ['tone', 'drive', 'width'] },
  ],
  wind: [
    { title: 'Breath', ids: ['breath', 'overblow', 'vibrato'] },
    { title: 'Shape', ids: ['attack', 'release', 'space'] },
  ],
  plucked: [
    { title: 'String', ids: ['tone', 'buzz', 'vibrato'] },
    { title: 'Body', ids: ['decay', 'body', 'space'] },
  ],
  reed: [
    { title: 'Reed', ids: ['tone', 'swell', 'tremolo'] },
    { title: 'Air', ids: ['detune', 'release', 'space'] },
  ],
  choir: [
    { title: 'Voices', ids: ['vowel', 'breath', 'vibrato'] },
    { title: 'Hall', ids: ['ensemble', 'release', 'space'] },
  ],
  struck: [
    { title: 'Strike', ids: ['tune', 'hardness', 'tone'] },
    { title: 'Ring', ids: ['decay', 'ensemble', 'space'] },
  ],
};

/** The instruments' page: a quiet light page, its knobs drawn in a fine line. */
export const STAGE_PANEL = { skin: 'stage', knob: 'line' as const };

interface Scene {
  /** What it is, over its name; the color behind its picture; a case's colors (an electric piano's). */
  category: string;
  backdrop: string;
  body?: string;
  top?: string;
}

const SCENES: Partial<Record<SynthKind, Scene>> = {
  keys: { category: 'Electric keys', backdrop: '#c97b4e', body: '#1d1d1d', top: '#3c3c3c' },
  organ: { category: 'Tonewheel organ', backdrop: '#7a3b2e' },
  fat: { category: 'Analog synth', backdrop: '#2d6a8a' },
  fm: { category: 'FM synth', backdrop: '#b39a72' },
  machine: { category: 'Drum machine', backdrop: '#d9d2c3' },
  plucked: { category: 'World strings', backdrop: '#6f8f5e' },
  wind: { category: 'World winds', backdrop: '#7a9686' },
  reed: { category: 'Reeds', backdrop: '#8a7a9a' },
  choir: { category: 'Choir', backdrop: '#3a2440' },
  struck: { category: 'Percussion', backdrop: '#2f2c28' },
  morph: { category: 'Morphing synth', backdrop: '#56606a' },
  drone: { category: 'Drones', backdrop: '#34403c' },
  ethereal: { category: 'Pads', backdrop: '#2c3a4e' },
};

const PRESET_SCENES: Record<string, Partial<Scene>> = {
  'Reed Piano': { backdrop: '#3f9aa0', body: '#a8a045', top: '#d6cf7a' },
  'Clav Keys': { backdrop: '#d8b98a', body: '#5a3a20', top: '#8a5a34' },
};

/** A synth's picture: what it is, its backdrop, its case. */
export function instrumentScene(preset: string, kind: SynthKind): Scene {
  return { category: 'Instrument', backdrop: '#2a2d33', ...SCENES[kind], ...PRESET_SCENES[preset] };
}

const looks = new Map<string, PluginLook>();

/** A synth's look: its engine's design (or its own), its family's name. */
export function instrumentLook(preset: string, kind: SynthKind): PluginLook {
  const cached = looks.get(preset);
  if (cached) return cached;
  const family = SYNTH_FAMILIES.find((f) => f.presets.includes(preset))?.name ?? 'Synth';
  const look = buildLook(`inst-${kind}`, PRESET_DESIGNS[preset] ?? DESIGNS[kind], family);
  looks.set(preset, look);
  return look;
}

export function instrumentGroups(kind: SynthKind): { title: string; ids: string[] }[] | undefined {
  return GROUPS[kind];
}

// ---- the pictures ----

const FOOTAGES = ['16′', '5⅓′', '8′', '4′', '2⅔′', '2′', '1⅗′', '1⅓′', '1′'];
const BAR_COLORS = ['brown', 'brown', 'white', 'white', 'black', 'white', 'black', 'black', 'white'];
/** A preset key's color, reversed as an organ's are: an octave's naturals black, its sharps white. */
const PRESET_SHARP = [false, true, false, true, false, false, true, false, true, false, true];

/** The organ's drawbars pulled out as a registration has them, and the reverse-colored preset keys that pick one. */
export function Drawbars({ at, pick }: { at: number; pick: (i: number) => void }) {
  const reg = (ORGAN_REGISTRATIONS[at] ?? ORGAN_REGISTRATIONS[0] ?? '').replace(/ /g, '');
  const bars = [...reg].map((c) => Number(c));
  return (
    <div className="drawbars">
      <div className="drawbar-presets" role="radiogroup" aria-label="Registration">
        {ORGAN_REGISTRATIONS.map((r, i) => (
          // biome-ignore lint/a11y/useSemanticElements: an organ's preset keys, as a radio group
          <button
            key={r}
            type="button"
            role="radio"
            aria-checked={i === at}
            aria-label={`Registration ${r}`}
            title={r}
            className={`preset-key${PRESET_SHARP[i] ? ' sharp' : ''}${i === at ? ' on' : ''}`}
            onClick={() => pick(i)}
          />
        ))}
      </div>
      <div className="drawbar-row" role="img" aria-label={`Drawbars ${ORGAN_REGISTRATIONS[at] ?? ''}`}>
        {bars.map((v, i) => (
          <div key={FOOTAGES[i]} className="drawbar-slot">
            <span className="footage">{FOOTAGES[i]}</span>
            <span className={`drawbar ${BAR_COLORS[i]}`} style={{ height: `${16 + v * 9}px` }}>
              <img src={CAPS[BAR_COLORS[i] ?? 'white']} alt="" draggable={false} />
            </span>
            <span className="drawbar-value">{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** An FM synth's lit display: the sound's name, its ratio and feedback, and its envelope drawn out. */
export function FmLcd({
  width,
  name,
  attack,
  decay,
  release,
  ratio,
  feedback,
}: {
  width: number;
  name: string;
  attack: number;
  decay: number;
  release: number;
  ratio: number;
  feedback: number;
}) {
  const h = 92;
  const gx = width * 0.46;
  const gw = width - gx - 14;
  // the envelope: time on a log scale, each part its own share
  const span = (s: number) => Math.log10(1 + s * 40) / Math.log10(1 + 12 * 40);
  const a = span(attack) * gw * 0.9;
  const d = span(decay) * gw * 0.9;
  const r = span(release) * gw * 0.9;
  const scale = Math.min(1, (gw - 16) / (a + d + r + 24));
  const x0 = gx;
  const x1 = x0 + a * scale + 2;
  const x2 = x1 + d * scale + 4;
  const x3 = x2 + 24;
  const x4 = x3 + r * scale + 2;
  const top = 22;
  const bottom = h - 14;
  const sus = top + (bottom - top) * 0.45;
  return (
    <svg width={width} height={h} className="fm-lcd" role="img" aria-label={`${name}: its envelope`}>
      <rect x={0} y={0} width={width} height={h} rx={6} className="lcd-glass" />
      <text x={14} y={30} className="lcd-big">
        {name.toUpperCase()}
      </text>
      <text x={14} y={52} className="lcd-small">
        RATIO {ratio.toFixed(2)}
      </text>
      <text x={14} y={68} className="lcd-small">
        FDBK {Math.round(feedback * 100)}%
      </text>
      <text x={14} y={84} className="lcd-small dim">
        ALG 1 · OP 2
      </text>
      <path
        d={`M ${x0} ${bottom} L ${x1} ${top} L ${x2} ${sus} L ${x3} ${sus} L ${x4} ${bottom}`}
        className="lcd-env"
      />
      {[x1, x2, x3].map((x) => (
        <circle key={x} cx={x} cy={x === x1 ? top : sus} r={2.6} className="lcd-dot" />
      ))}
      <text x={gx} y={14} className="lcd-small dim">
        EG
      </text>
    </svg>
  );
}
