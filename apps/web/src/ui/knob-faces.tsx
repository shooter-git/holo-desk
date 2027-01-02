/**
 * The knobs a plugin's window draws, by its skin (plugin-look.ts): a channel strip's knurled knob with
 * its colored cap, a modern channel's matte one with its lit track, a hardware skirt with its numbers, a
 * faceplate's big black knob, an amp's chicken-head, brushed aluminum, an instrument page's soft white
 * one (all rendered in Blender). Each is drawn in a square `size` wide plus room for its scale; the knob component
 * (controls.tsx) does the turning, the typing and the reading out.
 */
import { createContext, type ReactNode } from 'react';
import aluKnob from './renders/knob-alu.webp';
import chickenKnob from './renders/knob-chicken.webp';
import consoleKnob from './renders/knob-console.webp';
import hardwareKnob from './renders/knob-hardware.webp';
import modernKnob from './renders/knob-modern.webp';
import plateKnob from './renders/knob-plate.webp';
import stageKnob from './renders/knob-stage.webp';

/**
 * The knobs rendered in Blender (tools/renders/knobs.py), each once from above with its shadow, lit from
 * the top left: what part of the picture's width its body (or skirt) and its cap take, for the window
 * to draw its picture to the knob's size and its pointer, tint and scale over it.
 */
const RENDERS = {
  console: { src: consoleKnob, body: 0.4613, cap: 0.3399 },
  modern: { src: modernKnob, body: 0.4613, cap: 0.3993 },
  hardware: { src: hardwareKnob, body: 0.3956, cap: 0.2259 },
  plate: { src: plateKnob, body: 0.412, cap: 0.3412 },
  chicken: { src: chickenKnob, body: 0.3059, cap: 0.3059 },
  alu: { src: aluKnob, body: 0.4493, cap: 0.4279 },
  stage: { src: stageKnob, body: 0.4493, cap: 0.3415 },
};

/** A rendered knob's picture, centered, its body `r` across from the center. */
function Rendered({ c, r, kind, turn }: { c: number; r: number; kind: keyof typeof RENDERS; turn?: number }) {
  const k = RENDERS[kind];
  const w = r / k.body;
  return (
    <image
      href={k.src}
      x={c - w / 2}
      y={c - w / 2}
      width={w}
      height={w}
      className="kf-render"
      {...(turn !== undefined ? { transform: `rotate(${turn} ${c} ${c})` } : {})}
    />
  );
}

/** How far from the center a rendered knob's cap reaches, for a body `r` across. */
const capOf = (r: number, kind: keyof typeof RENDERS) => (r * RENDERS[kind].cap) / RENDERS[kind].body;

export type KnobStyle = 'line' | 'console' | 'xs' | 'skirt' | 'plate' | 'chicken' | 'alu' | 'metal';

/**
 * A plugin window's panel, for the knobs and settings in it: its skin and its knob (none outside a window);
 * `tight` in a narrow column (an EQ's band), where a choice of many is a readout rather than a rotary with
 * its names printed round it.
 */
export const PanelContext = createContext<{ skin: string; knob: KnobStyle; tight?: boolean } | null>(null);

export interface FaceProps {
  /** The knob's diameter; the picture is `size + 18` across, for its scale. */
  size: number;
  /** Where it is (0–1), and where its scale lights from (0, or the middle for one that goes both ways). */
  u: number;
  zero: number;
  /** How many marks its scale has, and their names where it has a few short ones. */
  marks: number;
  labels?: readonly string[];
  /** A unique id for its gradients. */
  id: string;
  /** Its own color (a channel strip's cap). */
  color?: string;
}

const START = -135;
const SWEEP = 270;
const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;

function geometry(size: number) {
  const box = size + 18;
  const c = box / 2;
  const at = (r: number, deg: number) => [c + r * Math.cos(rad(deg)), c + r * Math.sin(rad(deg))] as const;
  const arc = (r: number, a: number, b: number) => {
    if (Math.abs(b - a) < 0.2) return '';
    const [x0, y0] = at(r, a);
    const [x1, y1] = at(r, b);
    return `M ${x0} ${y0} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  return { box, c, at, arc };
}

/** The printed scale: its marks (lit between `zero` and `u`, where `lit` is a class), and any names. */
function scale(
  p: FaceProps,
  r0: number,
  r1: number,
  long: number,
  lit: boolean,
  cls = 'face-tick',
  shape: 'line' | 'dot' = 'line',
): ReactNode[] {
  const { at } = geometry(p.size);
  const lo = Math.min(p.zero, p.u);
  const hi = Math.max(p.zero, p.u);
  const out: ReactNode[] = [];
  for (let i = 0; i < p.marks; i++) {
    const t = p.marks > 1 ? i / (p.marks - 1) : 0;
    const d = START + t * SWEEP;
    const on = lit && hi - lo > 0.004 && t >= lo - 1e-6 && t <= hi + 1e-6;
    const big = p.marks === 11 ? i % 5 === 0 : true;
    if (shape === 'dot') {
      const [x, y] = at(r0, d);
      out.push(<circle key={i} cx={x} cy={y} r={big ? 1.6 : 1.2} className={`${cls}${on ? ' lit' : ''}`} />);
    } else {
      const [x0, y0] = at(r0, d);
      const [x1, y1] = at(big ? long : r1, d);
      out.push(<line key={i} x1={x0} y1={y0} x2={x1} y2={y1} className={`${cls}${on ? ' lit' : ''}`} />);
    }
  }
  if (p.labels && p.labels.length === p.marks) {
    p.labels.forEach((name, i) => {
      const t = p.marks > 1 ? i / (p.marks - 1) : 0;
      const [x, y] = at(long + 6.5, START + t * SWEEP);
      const on = Math.round(p.u * (p.marks - 1)) === i;
      // (many names: every other one printed, and the one it's on)
      if (p.marks > 8 && i % 2 === 1 && !on) return;
      out.push(
        <text key={`t${i}`} x={x} y={y + 3} textAnchor="middle" className={`face-name${on ? ' on' : ''}`}>
          {name}
        </text>,
      );
    });
  }
  return out;
}

function pointer(p: FaceProps, from: number, to: number, cls: string, width?: number): ReactNode {
  const { at } = geometry(p.size);
  const a = START + p.u * SWEEP;
  const [x0, y0] = at(from, a);
  const [x1, y1] = at(to, a);
  return <line x1={x0} y1={y0} x2={x1} y2={y1} className={cls} style={width ? { strokeWidth: width } : undefined} />;
}

/** A machined cap: a knurled ring, a dark top, a cream pointer; the scale lit to the value. */
function Plate(p: FaceProps) {
  const { c } = geometry(p.size);
  const R = p.size / 2;
  const cap = capOf(R, 'plate');
  return (
    <>
      {scale(p, R + 2.5, R + 5.5, R + 7.5, false)}
      <Rendered c={c} r={R} kind="plate" />
      {pointer(p, cap * 0.12, cap * 0.96, 'face-pointer')}
    </>
  );
}

/** An amp's knob: a black skirt with a cream chicken-head pointer, numbered 0 to 10 around it. */
function Chicken(p: FaceProps) {
  const { c, at } = geometry(p.size);
  const R = p.size / 2;
  const numbers: ReactNode[] = [];
  if (!p.labels) {
    for (let i = 0; i <= 10; i += 2) {
      const [x, y] = at(R + 7, START + (i / 10) * SWEEP);
      numbers.push(
        <text key={i} x={x} y={y + 3} textAnchor="middle" className="face-name">
          {i}
        </text>,
      );
    }
  }
  return (
    <>
      {p.labels ? scale(p, R + 3, R + 3, R + 3, false, 'face-none') : numbers}
      {/* (a chicken-head is its own pointer: the whole picture turns) */}
      <Rendered c={c} r={R * 0.82} kind="chicken" turn={START + p.u * SWEEP} />
    </>
  );
}

/** Brushed aluminum on a dark ring: a turntable's knob. */
function Alu(p: FaceProps) {
  const { c } = geometry(p.size);
  const R = p.size / 2;
  return (
    <>
      {scale(p, R + 2.5, R + 5, R + 7.5, false)}
      <Rendered c={c} r={R} kind="alu" />
      {pointer(p, R * 0.2, capOf(R, 'alu') * 0.92, 'face-pointer dark', 2.2)}
    </>
  );
}

/**
 * A machined knob on a numbered skirt: a fluted rim, the skirt's face engraved 0 to 10 (or its steps'
 * names), and a domed metal cap whose line turns to the value.
 */
function Skirt(p: FaceProps) {
  const { c, at } = geometry(p.size);
  const R = p.size / 2 + 7;
  const a = START + p.u * SWEEP;
  // (numbers on a big skirt; a small one has its marks alone)
  // (a stepped knob's names, where they're few enough to read on its skirt)
  const names =
    p.labels && p.labels.length <= 8 && p.size >= 40
      ? p.labels
      : p.labels
        ? []
        : p.size >= 48
          ? Array.from({ length: 11 }, (_, i) => String(i))
          : [];
  const marks: ReactNode[] = [];
  for (let i = 0; i <= 20; i++) {
    const d = START + (i / 20) * SWEEP;
    const [x0, y0] = at(R - 4, d);
    const [x1, y1] = at(R - (i % 2 ? 6 : 8), d);
    marks.push(<line key={`m${i}`} x1={x0} y1={y0} x2={x1} y2={y1} className="skirt-tick" />);
  }
  const numbers = names.map((n, i) => {
    const d = START + (names.length > 1 ? i / (names.length - 1) : 0) * SWEEP;
    const [x, y] = at(R * 0.7, d);
    const on = p.labels && names.length ? Math.round(p.u * (names.length - 1)) === i : false;
    return (
      <text
        key={`n${n}${i}`}
        x={x}
        y={y}
        textAnchor="middle"
        dominantBaseline="central"
        transform={`rotate(${d} ${x} ${y})`}
        className={`skirt-num${on ? ' on' : ''}`}
        style={{ fontSize: `${Math.max(6.5, R * (p.labels ? 0.16 : 0.2))}px` }}
      >
        {n}
      </text>
    );
  });
  const cap = capOf(R, 'hardware');
  const [px0, py0] = at(cap * 0.1, a);
  const [px1, py1] = at(cap * 0.95, a);
  return (
    <>
      <Rendered c={c} r={R} kind="hardware" />
      {marks}
      {numbers}
      <line x1={px0} y1={py0} x2={px1} y2={py1} className="skirt-pointer" />
    </>
  );
}

/** An instrument page's knob: soft white, rendered, its value an ink arc round it and an ink line on it. */
function Line(p: FaceProps) {
  const { c, arc } = geometry(p.size);
  const R = p.size / 2 - 1;
  const a = START + p.u * SWEEP;
  const z = START + p.zero * SWEEP;
  const lit = a >= z ? arc(R + 4, z, a) : arc(R + 4, a, z);
  return (
    <>
      {lit && <path d={lit} className="line-arc" />}
      <Rendered c={c} r={R} kind="stage" />
      {pointer(p, R * 0.18, capOf(R, 'stage') * 1.05, 'line-pointer')}
    </>
  );
}

/** How light a color is, 0 to 1. */
function lightness(hex: string): number {
  const v = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16) / 255;
  return 0.299 * v(1) + 0.587 * v(3) + 0.114 * v(5);
}

/**
 * A channel strip's knob: a knurled dark body, a colored cap set into its top, a white line across both;
 * its scale printed round it on the panel, its names where it has a few.
 */
function ConsoleKnob(p: FaceProps) {
  const { c } = geometry(p.size);
  const R = p.size / 2;
  const cap = capOf(R, 'console');
  // (a white or grey cap has a black line, as such caps do)
  const light = p.color?.startsWith('#') && lightness(p.color) > 0.55;
  return (
    <>
      {scale(p, R + 3, R + 5.5, R + 7, false, 'console-tick')}
      <Rendered c={c} r={R} kind="console" />
      {/* the cap's color, laid over its white so its shading shows through */}
      <circle
        cx={c}
        cy={c}
        r={cap}
        className="console-cap"
        style={p.color?.startsWith('#') ? { fill: p.color } : undefined}
      />
      {pointer(p, R * 0.1, cap * 0.96, `console-pointer${light ? ' dark' : ''}`)}
    </>
  );
}

/**
 * A modern channel's knob: matte black, a light line on it, and outside it a thin track lit in the
 * panel's color from its zero to its value.
 */
function Xs(p: FaceProps) {
  const { c, at, arc } = geometry(p.size);
  const R = p.size / 2 - 1;
  const a = START + p.u * SWEEP;
  const z = START + p.zero * SWEEP;
  const lit = a >= z ? arc(R + 4.5, z, a) : arc(R + 4.5, a, z);
  const [ex, ey] = at(R + 4.5, a);
  return (
    <>
      <path d={arc(R + 4.5, START, START + SWEEP)} className="xs-track" />
      {lit && <path d={lit} className="xs-arc" />}
      <circle cx={ex} cy={ey} r={1.6} className="xs-end" />
      {p.labels ? scale(p, R + 9, R + 9, R + 9, false, 'face-none') : null}
      <Rendered c={c} r={R} kind="modern" />
      {pointer(p, R * 0.42, capOf(R, 'modern') * 0.95, 'xs-pointer')}
    </>
  );
}

/** Brushed metal with a dark line, and round it a track lit in the lamp's color: small, to sit beside its words. */
function Metal(p: FaceProps) {
  const { c, arc } = geometry(p.size);
  const R = p.size / 2;
  const a = START + p.u * SWEEP;
  const z = START + p.zero * SWEEP;
  const lit = a >= z ? arc(R + 4, z, a) : arc(R + 4, a, z);
  return (
    <>
      <path d={arc(R + 4, START, START + SWEEP)} className="metal-track" />
      {lit && <path d={lit} className="metal-glow" />}
      {lit && <path d={lit} className="metal-arc" />}
      <Rendered c={c} r={R} kind="alu" />
      {pointer(p, R * 0.15, capOf(R, 'alu') * 0.92, 'metal-pointer')}
    </>
  );
}

const FACES: Record<KnobStyle, (p: FaceProps) => ReactNode> = {
  line: Line,
  console: ConsoleKnob,
  xs: Xs,
  skirt: Skirt,
  plate: Plate,
  chicken: Chicken,
  alu: Alu,
  metal: Metal,
};

/** A knob's picture in a style. */
export function KnobFace({ style, ...p }: FaceProps & { style: KnobStyle }) {
  const box = p.size + 18;
  const Face = FACES[style];
  return (
    <svg width={box} height={box} aria-hidden="true" className={`knob-face kf-${style}`} overflow="visible">
      <Face {...p} />
    </svg>
  );
}
