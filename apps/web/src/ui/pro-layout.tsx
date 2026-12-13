/**
 * Every plugin's face, laid out by hand as its hardware or its channel strip would be: its settings in
 * named sections (each a title bar over its rows, each row a run of controls at a size), sections side by
 * side or in a grid of so many columns, a row of them along the foot. One renderer draws them all in the
 * window's own skin; the plugin's display (its graph, its meters) goes over them.
 *
 * A row is written as its controls: "threshold:L ratio:L" (a size, XL, L, M, S or XS; a label after a
 * second colon, underscores for spaces); "|" starts a new row.
 */
import type { CSSProperties, ReactNode } from 'react';

export interface Section {
  /** Its name in its title bar (none: no bar). */
  t?: string;
  /** Its rows of controls. */
  r: string;
  /** How much of the width it takes against the others (1). */
  f?: number;
  /** Shown only as the settings stand (a circuit's own settings, under that circuit). */
  when?: (v: (id: string) => number) => boolean;
}

export interface Layout {
  /** Sections left to right (in a grid of `cols` columns, where it has them). */
  s: Section[];
  cols?: number;
  /** Sections in a row under the others. */
  foot?: Section[];
  /** An LED ladder of the strip's level at its side. */
  ladder?: boolean;
}

const SIZES: Record<string, number> = { XL: 74, L: 58, M: 46, S: 38, XS: 30 };

/** A band's section: its switch and kind, its frequency, gain and Q, its threshold and range. */
const dynBand = (b: number, t: string): Section => ({
  t,
  r: `on${b}:S t${b}:S | f${b}:M g${b}:M q${b}:S | th${b}:S rg${b}:S`,
});
const mbBand = (b: number, t: string): Section => ({ t, r: `on${b}:S t${b}:M r${b}:M | a${b}:S l${b}:S g${b}:S` });

// biome-ignore format: a plugin to a line, its sections as they read across its face
export const LAYOUTS: Record<string, Layout> = {
  // ---- EQ: the bands have their own columns under the curve; the rest here ----
  eq: { ladder: true, s: [{ t: 'Output', r: 'output:M' }] },
  peq: { ladder: true, s: [{ t: 'Output', r: 'output:M' }] },
  studioeq: { ladder: true, s: [{ t: 'Output', r: 'propQ:S:Proportional_Q output:M' }] },
  dyneq: { cols: 2, s: [dynBand(1, 'Band 1'), dynBand(2, 'Band 2'), dynBand(3, 'Band 3'), dynBand(4, 'Band 4')], foot: [{ t: 'Timing', r: 'attack:M release:M' }, { t: 'Output', r: 'output:M', f: 0.6 }] },
  precisioneq: { s: [{ t: 'Processing', r: 'mode:M resolution:M' }, { t: 'Dynamics', r: 'attack:S release:S gainScale:S' }, { t: 'Output', r: 'autoGain:S invert:S pan:S output:M', f: 1.3 }] },
  // ---- dynamics ----
  compressor: { ladder: true, s: [{ t: 'Compressor', r: 'threshold:L ratio:L | attack:M release:M knee:M' }, { t: 'Output', r: 'makeup:L | mix:M detector:S', f: 0.7 }] },
  charcomp: { ladder: true, s: [{ t: 'Circuit', r: 'circuit:M | threshold:L ratio:L' }, { t: 'Timing', r: 'attack:L release:L | knee:M detector:S' }, { t: 'Output', r: 'makeup:L mix:M | autoGain:S saturation:S | limiter:S limit:S' }], foot: [
    { t: 'Table', r: 'detTime:S release2:S curveTop:S', when: (v) => Math.round(v('circuit')) === 4 },
    { t: 'Feedback', r: 'release2:S cell:S cellPower:S cellFloor:S', when: (v) => Math.round(v('circuit')) === 5 },
  ] },
  gate: { ladder: true, s: [{ t: 'Gate', r: 'threshold:L range:L' }, { t: 'Envelope', r: 'attack:M hold:M release:M' }] },
  expander: { ladder: true, s: [{ t: 'Expander', r: 'style:M | threshold:L ratio:M range:M' }, { t: 'Envelope', r: 'attack:M release:M | hold:S knee:S lookahead:S' }], foot: [{ t: 'Side chain', r: 'scLow:S scHigh:S audition:S channels:S' }, { t: 'Mix', r: 'wet:M dry:M delta:S', f: 0.8 }] },
  softener: { s: [{ t: 'Softener', r: 'amount:XL' }, { t: 'Detector', r: 'fast:M slow:M release:M', f: 1.5 }] },
  tamer: { s: [{ t: 'Detection', r: 'mode:S | amount:L focus:L maxCut:M' }, { t: 'Speed', r: 'attack:M | release:M', f: 0.5 }, { t: 'Output', r: 'mix:M output:M | delta:S', f: 0.8 }], foot: [{ t: 'Where it listens', r: 'from:S to:S' }, { t: 'Emphasis 1', r: 'e1Freq:S e1Gain:S e1Width:S' }, { t: 'Emphasis 2', r: 'e2Freq:S e2Gain:S e2Width:S' }, { t: 'Stereo', r: 'stereo:S link:S balance:S' }] },
  clipper: { ladder: true, s: [{ t: 'Clipper', r: 'drive:L ceiling:L' }, { t: 'Curve', r: 'softness:M | oversample:S' }, { t: 'Output', r: 'output:M', f: 0.5 }] },
  limiter: { ladder: true, s: [{ t: 'Limiter', r: 'gain:XL ceiling:L' }, { t: 'Response', r: 'mode:S knee:S | release:M lookahead:M | attack:S fall:S', f: 1.2 }] },
  multiband: { cols: 2, s: [mbBand(1, 'Low'), mbBand(2, 'Low mid'), mbBand(3, 'High mid'), mbBand(4, 'High')], foot: [{ t: 'Crossovers', r: 'xLow:S xMid:S xHigh:S' }, { t: 'Output', r: 'knee:S output:M mix:M' }] },
  deesser: { ladder: true, s: [{ t: 'Detection', r: 'freq:L threshold:L' }, { t: 'Reduction', r: 'range:M release:M' }, { t: 'Mode', r: 'mode:S | listen:S', f: 0.6 }] },
  transient: { ladder: true, s: [{ t: 'Shape', r: 'attack:XL sustain:XL' }, { t: 'Timing', r: 'time:M', f: 0.5 }, { t: 'Output', r: 'output:M mix:M | clip:S', f: 0.9 }] },
  // ---- color ----
  tape: { ladder: true, s: [{ t: 'Input', r: 'input:M | drive:XL' }, { t: 'Character', r: 'even:M body:M top:M | dcBlock:S' }, { t: 'Output', r: 'mix:M', f: 0.5 }] },
  tapecolor: { s: [{ t: 'Type', r: 'character:M | tone:S' }, { t: 'Process', r: 'drive:L amount:XL' }, { t: 'Output', r: 'output:M', f: 0.5 }] },
  vinylcolor: { s: [{ t: 'Color', r: 'color:M' }, { t: 'Groove', r: 'harmonics:L motion:L' }, { t: 'Output', r: 'output:M', f: 0.5 }] },
  shaper: { s: [{ t: 'Drive', r: 'drive:L', f: 0.6 }, { t: 'Curve', r: 'detail:M peaks:M hardness:M' }, { t: 'Halves', r: 'top:M bottom:M', f: 0.8 }, { t: 'Output', r: 'output:M', f: 0.5 }] },
  saturator: { ladder: true, s: [{ t: 'Tone', r: 'tone:M', f: 0.6 }, { t: 'Drive', r: 'drive:XL' }, { t: 'Output', r: 'mix:M output:M' }] },
  lofi: { s: [{ t: 'Crush', r: 'bits:L rate:L' }, { t: 'Wear', r: 'wow:M noise:M tone:M' }, { t: 'Mix', r: 'mix:M', f: 0.5 }] },
  amp: { s: [{ t: 'Amp', r: 'model:M gain:L' }, { t: 'Tone stack', r: 'bass:M mid:M treble:M presence:M', f: 1.6 }], foot: [{ t: 'Cabinet', r: 'cabinet:M mic:M' }, { t: 'Output', r: 'gate:S output:M' }] },
  colorbox: { s: [{ t: 'Saturation', r: 'saturation:L | headroom:S satMix:S' }, { t: 'Compression', r: 'compression:L style:M | compHp:S link:S compMix:S', f: 1.4 }, { t: 'Density', r: 'density:L | focus:S', f: 0.7 }, { t: 'Output', r: 'autoGain:S | output:M mix:S', f: 0.9 }] },
  // ---- spaces ----
  reverb: { s: [{ t: 'Room', r: 'predelay:M size:L decay:L', f: 1.4 }, { t: 'Tone', r: 'damping:M lowcut:M' }, { t: 'Output', r: 'width:M mix:L' }] },
  roomreverb: { s: [{ t: 'Room', r: 'predelay:S size:M walls:S | density:S diffusion:S spread:S' }, { t: 'Decay', r: 'decay:L | lowDecay:S crossover:S highDecay:S' }, { t: 'Tone', r: 'highcut:M | lowLevel:M', f: 0.5 }, { t: 'Mix', r: 'balance:S | dry:M wet:M', f: 0.8 }] },
  smoothhall: { s: [{ t: 'Hall', r: 'predelay:S size:M | decay:L density:S' }, { t: 'Tone', r: 'highcut:M | lowcut:M', f: 0.5 }, { t: 'Motion', r: 'modRate:S modDepth:S | spread:S' }, { t: 'Mix', r: 'dry:M | wet:M', f: 0.5 }] },
  envreverb: { s: [{ t: 'Envelope', r: 'predelay:S attack:S decay:S | sustain:M hold:S release:M' }, { t: 'Tone', r: 'density:S spread:S | highcut:S crossover:S lowLevel:S' }, { t: 'Mix', r: 'dryDelay:S | dry:M wet:M', f: 0.7 }] },
  space: { s: [{ t: 'Space', r: 'seed:M decay:L | predelay:S cross:S' }, { t: 'Tone', r: 'lowcut:M | highcut:M', f: 0.6 }, { t: 'Mix', r: 'dry:M wet:L', f: 0.9 }] },
  shimmer: { s: [{ t: 'Space', r: 'seed:S decay:M | cross:S lowcut:S' }, { t: 'Shimmer', r: 'generations:L feedback:L | lookahead:S' }, { t: 'Mix', r: 'dry:M wet:L', f: 0.9 }] },
  resonance: { s: [{ t: 'Strings', r: 'amount:XL', f: 0.7 }, { t: 'Tone', r: 'damping:M brightness:M bass:M' }] },
  // ---- time ----
  delay: { s: [{ t: 'Time', r: 'sync:S division:M | time:XL' }, { t: 'Repeats', r: 'feedback:L | pingpong:S', f: 0.7 }, { t: 'Tone', r: 'lowcut:M | highcut:M', f: 0.6 }, { t: 'Mix', r: 'mix:L', f: 0.6 }] },
  dualdelay: { s: [{ t: 'Left', r: 'noteL:S grooveL:S timeL:S | fbL:M crossLR:S invL:S' }, { t: 'Both', r: 'sync:S invX:S | lowcut:S highcut:S | mix:M', f: 0.9 }, { t: 'Right', r: 'noteR:S grooveR:S timeR:S | fbR:M crossRL:S invR:S' }] },
  // ---- motion ----
  chorus: { s: [{ t: 'Modulation', r: 'rate:L depth:L', f: 1.2 }, { t: 'Voice', r: 'delay:M mix:M' }] },
  wow: { s: [{ t: 'Wow', r: 'wow:L wowRate:M' }, { t: 'Flutter', r: 'flutter:L flutterRate:M' }, { t: 'Drift', r: 'seed:M', f: 0.5 }] },
  rotary: { s: [{ t: 'Speed', r: 'speed:M | hornSlow:S hornFast:S | drumSlow:S drumFast:S' }, { t: 'Rotors', r: 'hornRamp:M drumRamp:M | balance:M' }, { t: 'Preamp and mics', r: 'drive:L | distance:M mix:M' }] },
  phaser: { s: [{ t: 'Sweep', r: 'rate:L depth:L | low:M high:M' }, { t: 'Resonance', r: 'feedback:L | stages:M spread:M', f: 0.9 }, { t: 'Mix', r: 'mix:M', f: 0.45 }] },
  tremolo: { s: [{ t: 'Speed', r: 'mode:S sync:S | rate:L division:M' }, { t: 'Intensity', r: 'depth:L | shape:M', f: 0.7 }] },
  flanger: { s: [{ t: 'Sweep', r: 'rate:L depth:L | delay:M' }, { t: 'Regeneration', r: 'feedback:L | mode:S', f: 0.7 }, { t: 'Output', r: 'stereo:M | mix:M', f: 0.5 }] },
  // ---- filters ----
  autofilter: { s: [{ t: 'Filter', r: 'type:S slope:S | cutoff:XL resonance:L | drive:S mix:S', f: 1.3 }, { t: 'LFO', r: 'lfoDepth:M rate:M | sync:S division:S | shape:S stereo:S' }, { t: 'Envelope', r: 'envDepth:M | attack:S release:S', f: 0.8 }] },
  vocoder: { s: [{ t: 'Voice and carrier', r: 'voice:S carrier:S | note:M' }, { t: 'Bands', r: 'bands:S | low:M high:M | formant:S resonance:S' }, { t: 'Response', r: 'attack:M | release:M | sibilance:S', f: 0.6 }, { t: 'Output', r: 'dry:M | output:M', f: 0.5 }] },
  // ---- image ----
  width: { s: [{ t: 'Image', r: 'width:XL position:L', f: 1.4 }, { t: 'Low end', r: 'mono:S | monoFreq:M' }] },
  imager: { s: [{ t: 'Width by band', r: 'w1:M w2:M w3:M w4:M', f: 1.6 }, { t: 'Crossovers', r: 'xLow:S xMid:S xHigh:S' }] },
  bandspread: { s: [{ t: 'Bands', r: 'low:M high:M bands:M', f: 1.2 }, { t: 'Amount', r: 'lowAmount:L highAmount:L' }] },
  // ---- the rest ----
  replacer: { s: [{ t: 'Trigger', r: 'threshold:L sensitivity:M | hold:S lookahead:S' }, { t: 'Detect', r: 'lowcut:M | highcut:M', f: 0.6 }, { t: 'Response', r: 'dynamics:M | curve:M', f: 0.6 }, { t: 'Output', r: 'mix:M | level:M', f: 0.6 }] },
  pitch: { s: [{ t: 'Scale', r: 'key:M scale:M | range:S' }, { t: 'Correction', r: 'response:XL amount:L', f: 1.2 }, { t: 'Reference', r: 'tune:M', f: 0.5 }] },
  pitchshift: { s: [{ t: 'Pitch', r: 'semitones:L cents:M | spread:M grain:S', f: 1.2 }, { t: 'Echo', r: 'delay:M | feedback:M', f: 0.6 }, { t: 'Mix', r: 'mix:M', f: 0.5 }] },
  gain: { ladder: true, s: [{ t: 'Gain', r: 'gain:XL', f: 0.8 }, { t: 'Channels', r: 'mode:M | invL:S invR:S dc:S' }] },
  tuner: { s: [{ t: 'Reference', r: 'ref:M mute:S' }] },
  analyzer: { s: [{ t: 'Display', r: 'speed:S tilt:S hold:S' }, { t: 'Target', r: 'target:M', f: 0.5 }] },
  // ---- MIDI effects ----
  arpeggiator: { s: [{ t: 'Pattern', r: 'mode:M rate:M octaves:M' }, { t: 'Feel', r: 'gate:L swing:M | latch:S', f: 0.9 }] },
  harmonizer: { s: [{ t: 'Key', r: 'key:M | scale:M', f: 0.6 }, { t: 'Voices', r: 'voice1:L voice2:L voice3:L', f: 1.5 }, { t: 'Output', r: 'velocity:M | original:S', f: 0.6 }] },
  scale: { s: [{ t: 'Key', r: 'key:M scale:M' }, { t: 'Notes', r: 'transpose:L | quantize:S', f: 0.7 }] },
  velocity: { s: [{ t: 'Shape', r: 'scale:L offset:L random:M', f: 1.4 }, { t: 'Limits', r: 'min:M max:M' }] },
  drummer: { s: [{ t: 'Style', r: 'genre:M | complexity:L loudness:L', f: 1.3 }, { t: 'Feel', r: 'fills:M | swing:M', f: 0.6 }, { t: 'Kit', r: 'kick:S | cymbal:S perc:S', f: 0.9 }] },
  chord: { s: [{ t: 'Chord', r: 'mode:S | chord:M key:S scale:S | size:S', f: 1.4 }, { t: 'Voicing', r: 'inversion:M | voicing:S | bass:S' }, { t: 'Strum', r: 'strum:M velocity:M | direction:S' }] },
  repeat: { s: [{ t: 'Repeats', r: 'rate:M count:L' }, { t: 'Shape', r: 'gate:M ramp:M | pitch:M swing:M' }] },
};

/** A control written in a row: its setting's id, its size, its label. */
function parse(c: string): { id: string; size: number; label?: string } {
  const [id = '', size = 'M', label] = c.split(':');
  return { id, size: SIZES[size] ?? 46, ...(label ? { label: label.replace(/_/g, ' ') } : {}) };
}

/** The settings a layout places, by id. */
export function placed(layout: Layout): string[] {
  return [...layout.s, ...(layout.foot ?? [])].flatMap((s) =>
    s.r
      .split(/[|\s]+/)
      .filter(Boolean)
      .map((c) => parse(c).id),
  );
}

/** How wide a run of sections wants to be. */
function runWidth(secs: Section[], cols?: number): number {
  const widths = secs.map(
    (s) =>
      Math.max(
        ...s.r.split('|').map((row) => {
          const cells = row.trim().split(/\s+/).filter(Boolean).map(parse);
          return cells.reduce((w, c) => w + Math.max(c.size + 30, 70), 0) + 8 * (cells.length - 1);
        }),
      ) + 24,
  );
  const across = (list: number[]) => list.reduce((a, b) => a + b, 0) + 10 * (list.length - 1);
  if (!cols) return across(widths);
  const rows = Array.from({ length: Math.ceil(widths.length / cols) }, (_, r) =>
    widths.slice(r * cols, r * cols + cols),
  );
  return Math.max(...rows.map((r) => Math.max(...r) * cols + 10 * (cols - 1)));
}

/** The width a plugin's window wants for its layout (its ladder too). */
export function layoutWidth(layout: Layout): number {
  const body = Math.max(runWidth(layout.s, layout.cols), layout.foot ? runWidth(layout.foot) : 0);
  return body + 36 + (layout.ladder ? 64 : 0);
}

/**
 * How wide a face's sections want to be as they're drawn now, measured: each control as wide as its words
 * and keys are, none squeezed, the rows and the sections side by side as laid out (data-measuring, a
 * moment never drawn, styles/app.css). `layoutWidth` is a first guess from the controls' sizes alone; a
 * row of keys or a long label can want more.
 */
export function measureLayout(face: HTMLElement): number {
  face.setAttribute('data-measuring', '');
  const width = face.getBoundingClientRect().width;
  face.removeAttribute('data-measuring');
  return width;
}

/** A plugin's face from its layout: its sections' title bars and rows, as the settings stand. */
export function ProLayout({
  layout,
  setting,
  value,
  dim,
}: {
  layout: Layout;
  /** A setting's control at a size (none: not shown as things stand). */
  setting: (id: string, size: number, label?: string) => ReactNode;
  value: (id: string) => number;
  dim: (id: string) => boolean;
}) {
  const section = (s: Section, i: number) => {
    if (s.when && !s.when(value)) return null;
    const rows = s.r
      .split('|')
      .map((row) =>
        row
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map(parse)
          .map((p) => ({ p, node: setting(p.id, p.size, p.label) }))
          .filter((c) => c.node),
      )
      .filter((cells) => cells.length);
    if (!rows.length) return null;
    return (
      <section key={`${s.t ?? ''}${i}`} className="pl-sec" style={{ flexGrow: s.f ?? 1 }}>
        {s.t && <h4 className="pl-title">{s.t}</h4>}
        <div className="pl-rows">
          {rows.map((cells) => (
            <div key={cells.map((c) => c.p.id).join()} className="pl-row">
              {cells.map(({ p, node }) => (
                <div key={p.id} className={`pl-cell${dim(p.id) ? ' dim' : ''}`}>
                  {node}
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>
    );
  };
  return (
    <div className="pl-layout">
      <div
        className={`pl-secs${layout.cols ? ' pl-grid' : ''}`}
        style={layout.cols ? ({ '--cols': layout.cols } as CSSProperties) : undefined}
      >
        {layout.s.map(section)}
      </div>
      {layout.foot && <div className="pl-secs pl-foot">{layout.foot.map(section)}</div>}
    </div>
  );
}
