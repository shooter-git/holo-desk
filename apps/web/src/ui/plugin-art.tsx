/**
 * The pictures some windows carry, rendered in Blender (tools/renders/parts.py): tape reels on their
 * deck that turn while the song plays (the tape colors and echoes), a turntable whose record spins and
 * whose tonearm sets down further as Harmonics rises (Vinyl Color), and a valve whose filament glows as
 * hard as Console Warmth drives. The parts that move are pictures of their own; where each sits is
 * where parts.py placed it (its PLACES), as fractions of the picture they sit on.
 */
import record from './renders/record.webp';
import reelFull from './renders/reel-full.webp';
import reelLow from './renders/reel-low.webp';
import tapeDeck from './renders/tape-deck.webp';
import tonearm from './renders/tonearm.webp';
import turntable from './renders/turntable.webp';
import valveCold from './renders/valve.webp';
import valveLit from './renders/valve-lit.webp';

/** The deck: 0.96 m by 0.24 m; the reels' centers 0.3 m either side, 0.02 m above the middle; a reel 0.267 m (pictured 1.12 times). */
const DECK = {
  aspect: 0.96 / 0.24,
  x: [0.5 - 0.3 / 0.96, 0.5 + 0.3 / 0.96],
  y: 0.5 - 0.02 / 0.24,
  reel: (0.267 * 1.12) / 0.96,
};

export function TapeReels({ width, playing }: { width: number; playing: boolean }) {
  const w = Math.min(width, 520);
  const h = w / DECK.aspect;
  const r = w * DECK.reel;
  // (the reels stand above the deck's top: room for them)
  const over = Math.max(0, r / 2 - h * DECK.y);
  const reel = (src: string, x: number, slow: boolean) => (
    <img
      src={src}
      alt=""
      draggable={false}
      className={`reel${playing ? ' spin' : ''}${slow ? ' slow' : ''}`}
      style={{ left: w * x - r / 2, top: over + h * DECK.y - r / 2, width: r, height: r }}
    />
  );
  return (
    <div className="tape-reels" role="img" aria-label="Tape reels" style={{ width: w, height: h + over }}>
      <img src={tapeDeck} alt="" draggable={false} className="deck" style={{ top: over, width: w, height: h }} />
      {reel(reelFull, DECK.x[0] as number, false)}
      {reel(reelLow, DECK.x[1] as number, true)}
    </div>
  );
}

/** The turntable: 0.66 m by 0.34 m; the platter 0.08 m left of the middle; the arm's pivot 0.165 m right, 0.115 m up; the arm 0.235 m (its picture 2.3 times, the pivot at its middle). */
const TT = {
  aspect: 0.66 / 0.34,
  record: { x: 0.5 - 0.08 / 0.66, y: 0.5, size: (0.3 * 1.06) / 0.66 },
  arm: { x: 0.5 + 0.165 / 0.66, y: 0.5 - 0.115 / 0.34, size: (0.235 * 2.3) / 0.66 },
};

/** A turntable's record, spinning while the song plays; the tonearm set down a little further the more it adds. */
export function Turntable({ width, playing, depth }: { width: number; playing: boolean; depth: number }) {
  const w = Math.min(width, 440);
  const h = w / TT.aspect;
  const s = w * TT.record.size;
  const a = w * TT.arm.size;
  // (the arm swings in from straight down toward the record, further as Harmonics rises)
  const angle = 18 + Math.max(0, Math.min(1, depth)) * 16;
  return (
    <div className="turntable" role="img" aria-label="A record turning" style={{ width: w, height: h }}>
      <img src={turntable} alt="" draggable={false} className="plinth" />
      <img
        src={record}
        alt=""
        draggable={false}
        className={`record${playing ? ' spin' : ''}`}
        style={{ left: w * TT.record.x - s / 2, top: h * TT.record.y - s / 2, width: s, height: s }}
      />
      <img
        src={tonearm}
        alt=""
        draggable={false}
        className="tonearm"
        style={{
          left: w * TT.arm.x - a / 2,
          top: h * TT.arm.y - a / 2,
          width: a,
          height: a,
          transform: `rotate(${angle}deg)`,
        }}
      />
    </div>
  );
}

/** A valve, its filament glowing as hard as Console Warmth drives (0 to 5 steps): the lit picture over the cold one. */
export function Valve({ drive, on }: { drive: number; on: boolean }) {
  const glow = on ? Math.min(1, Math.abs(drive) / 5) : 0;
  return (
    <div className="valve" role="img" aria-label="A valve, glowing with the drive">
      <img src={valveCold} alt="" draggable={false} />
      <img src={valveLit} alt="" draggable={false} className="lit" style={{ opacity: glow }} />
    </div>
  );
}
