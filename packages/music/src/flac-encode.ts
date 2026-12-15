/**
 * FLAC, encoded: the format flac.ts decodes (RFC 9639), written from the same float samples a 24-bit
 * WAV is written from. Each sample is made a 24-bit integer exactly as `encodeWav`'s 'pcm24' makes it
 * (@holo/engine wav.ts: the same clamp, the same scale either side of zero, the same rounding), so the
 * file decodes to the very integers of that WAV. It is written out again here rather than shared, as
 * HO[LO] Engine's code is only what plays; a test keeps the two the same.
 *
 * A fixed block of 4096 samples (the last one shorter). Each channel of a block is stored the smallest
 * way of: one value (all the samples alike, as in silence), a fixed predictor of order 0 to 4 with its
 * residual Rice-coded in partitions, or the samples as they are. Low bits that are zero in every sample
 * are left out. A stereo block is stored as left and right, left and side, side and right, or mid and
 * side, whichever looks smallest. LPC subframes are not written: a few percent more, left for later.
 *
 * Nothing here depends on where it runs: no `node:` module (the stream's MD5 is computed here, RFC
 * 1321) and no floating-point function whose last bit an engine may round its own way. The studio's
 * render worker and the host's bounce process run this very code, and write the same bytes.
 */

/** A FLAC file's tags (its VORBIS_COMMENT block); one left out or empty isn't written. */
export interface FlacTags {
  title?: string;
  artist?: string;
  album?: string;
  /** What made it: "HO[LO] Desk 0.22.1". */
  encoder?: string;
}

export interface FlacOptions {
  tags?: FlacTags;
  /** The tags' vendor string: "HO[LO] Desk" unless said ("": none, naming no tool). */
  vendor?: string;
  /** Counted into, when given: how each block was stored (for tests and measurements). */
  stats?: FlacStats;
}

/** How an encode stored its blocks, counted. */
export interface FlacStats {
  frames: number;
  /** Subframes of one value (all the samples alike). */
  constant: number;
  /** Subframes of the samples as they are. */
  verbatim: number;
  /** Subframes of a fixed predictor, by its order (0 to 4). */
  fixed: [number, number, number, number, number];
  /** Their residuals coded with 4-bit Rice parameters, and with 5-bit ones. */
  methods: [number, number];
  /** Partitions stored raw (the escape code). */
  escaped: number;
  /** Subframes with low bits left out (zero in every sample). */
  wasted: number;
  /** Stereo blocks stored as left and right, left and side, side and right, mid and side. */
  stereo: [number, number, number, number];
}

/** Nothing counted yet. */
export const flacStats = (): FlacStats => ({
  frames: 0,
  constant: 0,
  verbatim: 0,
  fixed: [0, 0, 0, 0, 0],
  methods: [0, 0],
  escaped: 0,
  wasted: 0,
  stereo: [0, 0, 0, 0],
});

/** The vendor string a FLAC is written with unless told otherwise. */
export const FLAC_VENDOR = 'HO[LO] Desk';

/** Samples in a block (each frame's, the last one's fewer). */
export const FLAC_BLOCK = 4096;

/** Bits a sample: the 24 of a WAV's 'pcm24'. */
const DEPTH = 24;

/** Each output page, filled with frames one after another. */
const PAGE = 1 << 20;

/**
 * Powers of two, and their inverses, made by doubling and halving (exact): `**` and Math.pow are
 * only approximated by the standard, and every engine must make the same choices here.
 */
const POW2 = new Float64Array(64);
const INV2 = new Float64Array(64);
POW2[0] = 1;
INV2[0] = 1;
for (let k = 1; k < 64; k++) {
  POW2[k] = (POW2[k - 1] as number) * 2;
  INV2[k] = (INV2[k - 1] as number) * 0.5;
}
const TWO_32 = 4294967296;

// ---- MD5 (RFC 1321): the stream's check, here so that a browser computes it as the host does ----

const MD5_K = new Int32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501, 0x698098d8,
  0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340,
  0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87,
  0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
  0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039,
  0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92,
  0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
  0xeb86d391,
]);
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

/** An MD5 of bytes given a piece at a time. */
export class Md5 {
  private readonly h = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  private readonly rest = new Uint8Array(64);
  private readonly w = new Int32Array(16);
  private held = 0;
  private bytes = 0;

  update(data: Uint8Array): void {
    const to = data.length;
    this.bytes += to;
    let i = 0;
    if (this.held) {
      const take = Math.min(64 - this.held, to);
      this.rest.set(data.subarray(0, take), this.held);
      this.held += take;
      i = take;
      if (this.held < 64) return;
      this.block(this.rest, 0);
      this.held = 0;
    }
    for (; i + 64 <= to; i += 64) this.block(data, i);
    if (i < to) {
      this.rest.set(data.subarray(i, to));
      this.held = to - i;
    }
  }

  private block(p: Uint8Array, at: number): void {
    const w = this.w;
    for (let j = 0, q = at; j < 16; j++, q += 4)
      w[j] =
        (p[q] as number) | ((p[q + 1] as number) << 8) | ((p[q + 2] as number) << 16) | ((p[q + 3] as number) << 24);
    const h = this.h;
    let a = h[0] as number;
    let b = h[1] as number;
    let c = h[2] as number;
    let d = h[3] as number;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const s = MD5_S[(i >> 4) * 4 + (i & 3)] as number;
      const x = (a + f + (MD5_K[i] as number) + (w[g] as number)) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    h[0] = (h[0] as number) + a;
    h[1] = (h[1] as number) + b;
    h[2] = (h[2] as number) + c;
    h[3] = (h[3] as number) + d;
  }

  /** The digest, 16 bytes (nothing more is to be given after). */
  digest(): Uint8Array {
    const bits = this.bytes * 8;
    const pad = new Uint8Array((this.held < 56 ? 56 : 120) - this.held + 8);
    pad[0] = 0x80;
    const lo = bits % TWO_32;
    const hi = Math.floor(bits / TWO_32);
    for (let j = 0; j < 4; j++) {
      pad[pad.length - 8 + j] = (lo >>> (8 * j)) & 0xff;
      pad[pad.length - 4 + j] = (hi >>> (8 * j)) & 0xff;
    }
    this.update(pad);
    const out = new Uint8Array(16);
    for (let j = 0; j < 16; j++) out[j] = ((this.h[j >> 2] as number) >>> (8 * (j & 3))) & 0xff;
    return out;
  }
}

// ---- the frames' checks: CRC-8 (x^8 + x^2 + x + 1) on the header, CRC-16 (x^16 + x^15 + x^2 + 1) on the whole ----

function crcTable(poly: number, bits: number): Uint16Array {
  const out = new Uint16Array(256);
  const top = 1 << (bits - 1);
  const mask = (1 << bits) - 1;
  for (let i = 0; i < 256; i++) {
    let c = i << (bits - 8);
    for (let k = 0; k < 8; k++) c = c & top ? ((c << 1) ^ poly) & mask : (c << 1) & mask;
    out[i] = c;
  }
  return out;
}
const CRC8 = crcTable(0x07, 8);
const CRC16 = crcTable(0x8005, 16);

function crc8(bytes: Uint8Array, to: number): number {
  let c = 0;
  for (let i = 0; i < to; i++) c = CRC8[c ^ (bytes[i] as number)] as number;
  return c;
}

function crc16(bytes: Uint8Array, to: number): number {
  let c = 0;
  for (let i = 0; i < to; i++) c = (CRC16[(c >> 8) ^ (bytes[i] as number)] as number) ^ ((c << 8) & 0xffff);
  return c;
}

// ---- bits, written from the high end of each byte ----

class BitWriter {
  readonly buf: Uint8Array;
  at = 0;
  /** Bits not yet in a byte (fewer than 8 between writes), and how many. */
  acc = 0;
  n = 0;

  constructor(size: number) {
    this.buf = new Uint8Array(size);
  }

  reset(): void {
    this.at = 0;
    this.acc = 0;
    this.n = 0;
  }

  /** `v` (0 ≤ v < 2^bits) in `bits` bits, at most 24. */
  put(v: number, bits: number): void {
    const acc = (this.acc << bits) | v;
    let n = this.n + bits;
    while (n >= 8) {
      n -= 8;
      this.buf[this.at++] = acc >>> n;
    }
    this.acc = acc & ((1 << n) - 1);
    this.n = n;
  }

  /** `v` (0 ≤ v < 2^bits) in up to 32 bits. */
  long(v: number, bits: number): void {
    if (bits <= 24) this.put(v, bits);
    else {
      this.put(Math.floor(v / 65536), bits - 16);
      this.put(v & 0xffff, 16);
    }
  }

  /** A signed `v` in `bits` bits (two's complement), at most 31. */
  signed(v: number, bits: number): void {
    if (bits === 0) return;
    this.long(bits === 32 ? v >>> 0 : v & ((POW2[bits] as number) - 1), bits);
  }

  /** Zero bits up to the next byte. */
  align(): void {
    if (this.n) this.put(0, 8 - this.n);
  }

  /** Zig-zagged residuals `u[from…to)`, Rice-coded with parameter `k`: zeros for u >> k, a one, k low bits. */
  rice(u: Int32Array, from: number, to: number, k: number): void {
    const buf = this.buf;
    const mask = (1 << k) - 1;
    const one = 1 << k;
    let acc = this.acc;
    let n = this.n;
    let at = this.at;
    for (let i = from; i < to; i++) {
      const v = u[i] as number;
      let q = v >>> k;
      const all = q + 1 + k;
      if (all <= 24) {
        acc = (acc << all) | one | (v & mask);
        n += all;
      } else {
        // a long run of zeros, then the one and the low bits
        while (q > 0) {
          const t = q > 24 ? 24 : q;
          acc <<= t;
          n += t;
          q -= t;
          while (n >= 8) {
            n -= 8;
            buf[at++] = acc >>> n;
          }
          acc &= (1 << n) - 1;
        }
        if (k < 24) {
          acc = (acc << (k + 1)) | one | (v & mask);
          n += k + 1;
        } else {
          acc = (acc << 1) | 1;
          n += 1;
          while (n >= 8) {
            n -= 8;
            buf[at++] = acc >>> n;
          }
          acc &= (1 << n) - 1;
          acc = (acc << (k - 16)) | ((v & mask) >>> 16);
          n += k - 16;
          while (n >= 8) {
            n -= 8;
            buf[at++] = acc >>> n;
          }
          acc &= (1 << n) - 1;
          acc = (acc << 16) | (v & 0xffff);
          n += 16;
        }
      }
      while (n >= 8) {
        n -= 8;
        buf[at++] = acc >>> n;
      }
      acc &= (1 << n) - 1;
    }
    this.acc = acc;
    this.n = n;
    this.at = at;
  }

  /** Samples `x[from…to)` as they are, each signed in `bits` bits. */
  verbatim(x: Int32Array, from: number, to: number, bits: number): void {
    if (bits > 24) {
      for (let i = from; i < to; i++) this.signed(x[i] as number, bits);
      return;
    }
    const buf = this.buf;
    const mask = (1 << bits) - 1;
    let acc = this.acc;
    let n = this.n;
    let at = this.at;
    for (let i = from; i < to; i++) {
      acc = (acc << bits) | ((x[i] as number) & mask);
      n += bits;
      while (n >= 8) {
        n -= 8;
        buf[at++] = acc >>> n;
      }
      acc &= (1 << n) - 1;
    }
    this.acc = acc;
    this.n = n;
    this.at = at;
  }
}

// ---- choosing how each channel of a block is stored ----

/** The finest partitioning tried: 2^8 partitions. */
const MOST_PARTITION_ORDER = 8;

/** A fixed predictor's residual, Rice-coded: how it's partitioned and each partition's parameter (-1: escaped). */
interface Residual {
  bits: number;
  method: 0 | 1;
  order: number;
  /** 2^this partitions. */
  partitionOrder: number;
  params: Int32Array;
  /** Each escaped partition's raw bits. */
  raw: Int32Array;
}

/** What each fixed order (0 to 4) leaves of a block, summed as sizes. */
type Totals = [number, number, number, number, number];

/** A stereo block's two channels: each one's samples, bits and totals. */
type Pair = [Int32Array, number, Totals | null, Int32Array, number, Totals | null];

/** Bits a non-negative integer takes (0 for 0). */
const bitLength = (v: number) => 32 - Math.clz32(v);

/**
 * The best Rice parameters for `count` values summing to `sum`: up to 30 (5-bit parameters) in
 * `riceK1`, up to 14 (4-bit) in `riceK0`, each with its bits (an upper bound: every value's one and
 * parameter bits, and at most sum >> k zeros all told) in `riceBits1` and `riceBits0`.
 */
let riceK0 = 0;
let riceK1 = 0;
let riceBits0 = 0;
let riceBits1 = 0;
function rice(count: number, sum: number): void {
  if (count === 0) {
    riceK0 = riceK1 = riceBits0 = riceBits1 = 0;
    return;
  }
  const mean = Math.floor(sum / count);
  const near = mean > 0 ? bitLength(mean) - 1 : 0;
  let best = Number.POSITIVE_INFINITY;
  let bestK = 0;
  for (let k = near > 0 ? near - 1 : 0, last = near + 1 > 30 ? 30 : near + 1; k <= last; k++) {
    const bits = count * (k + 1) + Math.floor(sum * (INV2[k] as number));
    if (bits < best) {
      best = bits;
      bestK = k;
    }
  }
  riceK1 = bestK;
  riceBits1 = best;
  // (the bits only grow on the way down from the best: 4-bit parameters stop at 14)
  if (bestK <= 14) {
    riceK0 = bestK;
    riceBits0 = best;
  } else {
    riceK0 = 14;
    riceBits0 = count * 15 + Math.floor(sum * (INV2[14] as number));
  }
}

class Encoder {
  readonly count: number;
  readonly rate: number;
  readonly stats: FlacStats | null;
  readonly w: BitWriter;
  readonly md5 = new Md5();
  /** Each channel's samples for the block, as integers. */
  readonly x: Int32Array[];
  readonly mid = new Int32Array(FLAC_BLOCK);
  readonly side = new Int32Array(FLAC_BLOCK);
  /** A channel with its wasted low bits shifted out. */
  readonly shifted = new Int32Array(FLAC_BLOCK);
  /** A residual, zig-zagged (0, -1, 1, -2… as 0, 1, 2, 3…). */
  readonly u = new Int32Array(FLAC_BLOCK);
  readonly pcm: Uint8Array;
  /** Partition sums, bit masks and the chosen parameters (2^8 of each at most). */
  readonly sums = new Float64Array(1 << MOST_PARTITION_ORDER);
  readonly masks = new Int32Array(1 << MOST_PARTITION_ORDER);
  readonly finest = new Float64Array(1 << MOST_PARTITION_ORDER);
  readonly finestMasks = new Int32Array(1 << MOST_PARTITION_ORDER);
  readonly chosen: Residual = {
    bits: 0,
    method: 0,
    order: 0,
    partitionOrder: 0,
    params: new Int32Array(1 << MOST_PARTITION_ORDER),
    raw: new Int32Array(1 << MOST_PARTITION_ORDER),
  };

  constructor(count: number, rate: number, stats: FlacStats | null = null) {
    this.count = count;
    this.rate = rate;
    this.stats = stats;
    this.x = Array.from({ length: count }, () => new Int32Array(FLAC_BLOCK));
    this.pcm = new Uint8Array(FLAC_BLOCK * count * 3);
    // the frame header, then each channel's subframe at most as big as its samples written as they are
    // (a side channel's 25 bits each) with its header, then the CRC
    this.w = new BitWriter(32 + count * (8 + Math.ceil((FLAC_BLOCK * (DEPTH + 1)) / 8)));
  }

  /** The samples of a block as 24-bit integers, exactly as encodeWav's 'pcm24' writes them, and into the MD5. */
  take(channels: Float32Array[], start: number, n: number): void {
    const pcm = this.pcm;
    const count = this.count;
    for (let c = 0; c < count; c++) {
      const from = channels[c] as Float32Array;
      const to = this.x[c] as Int32Array;
      for (let i = 0; i < n; i++) {
        const s = from[start + i] as number;
        // (Math.max(-1, Math.min(1, s)), NaN and -0 kept as they are; then NaN is 0, as a WAV's bytes of it are)
        const x = s > 1 ? 1 : s < -1 ? -1 : s;
        const v = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff) | 0;
        to[i] = v;
        const p = (i * count + c) * 3;
        pcm[p] = v & 0xff;
        pcm[p + 1] = (v >> 8) & 0xff;
        pcm[p + 2] = (v >> 16) & 0xff;
      }
    }
    this.md5.update(pcm.subarray(0, n * count * 3));
  }

  /** The block's frame, written: its bytes (valid until the next). */
  frame(number: number, n: number): Uint8Array {
    const w = this.w;
    w.reset();
    let assignment = this.count - 1;
    let pair: Pair | null = null;
    if (this.count === 2) {
      const [left, right] = this.x as [Int32Array, Int32Array];
      const { mid, side } = this;
      for (let i = 0; i < n; i++) {
        const l = left[i] as number;
        const r = right[i] as number;
        mid[i] = (l + r) >> 1;
        side[i] = l - r;
      }
      // whichever pair looks smallest (each channel's bits guessed from its best fixed predictor, whose
      // totals the chosen two then go by)
      const l = this.guess(left, n, DEPTH);
      const r = this.guess(right, n, DEPTH);
      const m = this.guess(mid, n, DEPTH);
      const s = this.guess(side, n, DEPTH + 1);
      const ways = [l.bits + r.bits, l.bits + s.bits, s.bits + r.bits, m.bits + s.bits];
      let best = 0;
      for (let i = 1; i < 4; i++) if ((ways[i] as number) < (ways[best] as number)) best = i;
      pair = (
        [
          [left, DEPTH, l.totals, right, DEPTH, r.totals],
          [left, DEPTH, l.totals, side, DEPTH + 1, s.totals],
          [side, DEPTH + 1, s.totals, right, DEPTH, r.totals],
          [mid, DEPTH, m.totals, side, DEPTH + 1, s.totals],
        ] as const
      )[best] as Pair;
      assignment = best === 0 ? 1 : 7 + best;
      if (this.stats) this.stats.stereo[best] = (this.stats.stereo[best] as number) + 1;
    }
    if (this.stats) this.stats.frames++;
    this.header(number, n, assignment);
    if (pair) {
      this.subframe(pair[0], n, pair[1], pair[2]);
      this.subframe(pair[3], n, pair[4], pair[5]);
    } else for (const x of this.x) this.subframe(x, n, DEPTH, null);
    w.align();
    const crc = crc16(w.buf, w.at);
    w.put(crc >> 8, 8);
    w.put(crc & 0xff, 8);
    return w.buf.subarray(0, w.at);
  }

  private header(number: number, n: number, assignment: number): void {
    const w = this.w;
    // sync code, a reserved bit, a fixed block size
    w.put(0xfff8, 16);
    let sizeCode: number;
    if (n === 192) sizeCode = 1;
    else if (n === 576 || n === 1152 || n === 2304 || n === 4608) sizeCode = 33 - Math.clz32(n / 576);
    else if (n >= 256 && n <= 32768 && (n & (n - 1)) === 0) sizeCode = 31 - Math.clz32(n);
    else sizeCode = n <= 256 ? 6 : 7;
    const { rate } = this;
    const named = RATE_CODES.indexOf(rate);
    const rateCode =
      named > 0
        ? named
        : rate % 1000 === 0 && rate <= 255000
          ? 12
          : rate <= 65535
            ? 13
            : rate % 10 === 0 && rate <= 655350
              ? 14
              : 0;
    w.put(sizeCode, 4);
    w.put(rateCode, 4);
    w.put(assignment, 4);
    // 24 bits a sample, then a reserved bit
    w.put(6, 3);
    w.put(0, 1);
    // the frame's number, coded as UTF-8 codes a character
    if (number < 0x80) w.put(number, 8);
    else {
      const more = number < 0x800 ? 1 : number < 0x10000 ? 2 : number < 0x200000 ? 3 : 4;
      w.put(((0xff00 >> (more + 1)) & 0xff) | (number >>> (6 * more)), 8);
      for (let i = more - 1; i >= 0; i--) w.put(0x80 | ((number >>> (6 * i)) & 0x3f), 8);
    }
    if (sizeCode === 6) w.put(n - 1, 8);
    else if (sizeCode === 7) w.put(n - 1, 16);
    if (rateCode === 12) w.put(rate / 1000, 8);
    else if (rateCode === 13) w.put(rate, 16);
    else if (rateCode === 14) w.put(rate / 10, 16);
    w.put(crc8(w.buf, w.at), 8);
  }

  /**
   * About how many bits a channel would take: its best fixed predictor's residual (orders 0 to 4) as
   * one Rice-coded partition, or its samples as they are when that's more. Near enough to choose a
   * stereo block's pair by, at a fraction of the cost of coding each.
   */
  private guess(x: Int32Array, n: number, depth: number): { bits: number; totals: Totals | null } {
    if (n < 5) return { bits: n * depth, totals: null };
    const totals = this.totals(x, n);
    let least = totals[0];
    for (let o = 1; o <= 4; o++) if ((totals[o] as number) < least) least = totals[o] as number;
    // (a residual's zig-zagged values are about twice its sizes)
    rice(n, 2 * least);
    return { bits: Math.min(n * depth, riceBits1), totals };
  }

  /** Each fixed order's residual, summed as sizes over the samples after the fourth (as libFLAC guesses). */
  private totals(x: Int32Array, n: number): Totals {
    let e0 = (x[3] as number) | 0;
    let e1 = (e0 - (x[2] as number)) | 0;
    let e2 = (e1 - ((x[2] as number) - (x[1] as number))) | 0;
    let e3 = (e2 - ((x[2] as number) - 2 * (x[1] as number) + (x[0] as number))) | 0;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    let t3 = 0;
    let t4 = 0;
    // (each difference fits 32 bits: at most 16 times a 25-bit sample)
    for (let i = 4; i < n; i++) {
      const a = (x[i] as number) | 0;
      const b = (a - e0) | 0;
      const c = (b - e1) | 0;
      const d = (c - e2) | 0;
      const e = (d - e3) | 0;
      t0 += Math.abs(a);
      t1 += Math.abs(b);
      t2 += Math.abs(c);
      t3 += Math.abs(d);
      t4 += Math.abs(e);
      e0 = a;
      e1 = b;
      e2 = c;
      e3 = d;
    }
    return [t0, t1, t2, t3, t4];
  }

  /** One channel of the block: one value, a fixed predictor and its residual, or its samples as they are. */
  private subframe(x: Int32Array, n: number, depth: number, totals: Totals | null): void {
    const w = this.w;
    const first = x[0] as number;
    let alike = true;
    let ones = 0;
    for (let i = 0; i < n; i++) {
      const v = x[i] as number;
      if (v !== first) alike = false;
      ones |= v;
    }
    const stats = this.stats;
    if (alike) {
      w.put(0, 8);
      w.signed(first, depth);
      if (stats) stats.constant++;
      return;
    }
    // low bits that are zero in every sample aren't stored
    const wasted = 31 - Math.clz32(ones & -ones);
    let src = x;
    const bits = depth - wasted;
    if (wasted) {
      src = this.shifted;
      for (let i = 0; i < n; i++) src[i] = (x[i] as number) >> wasted;
    }
    const verbatim = n * bits;
    // (the totals guessed for the samples as they are, unless they've been shifted)
    const fixed = n >= 5 ? this.fixed(src, n, bits, wasted || !totals ? this.totals(src, n) : totals) : null;
    const typeAndWasted = (type: number) => {
      w.put(type, 7);
      // (a bit says whether there are wasted bits, then how many in unary: k - 1 zeros and a one)
      w.put(wasted ? 1 : 0, 1);
      if (wasted) w.put(1, wasted);
    };
    if (stats && wasted) stats.wasted++;
    if (fixed && fixed.bits < verbatim) {
      const { order, method, params, raw } = fixed;
      if (stats) {
        stats.fixed[order] = (stats.fixed[order] as number) + 1;
        stats.methods[method] = (stats.methods[method] as number) + 1;
      }
      typeAndWasted(8 + order);
      for (let i = 0; i < order; i++) w.signed(src[i] as number, bits);
      const parts = 1 << fixed.partitionOrder;
      w.put(method, 2);
      w.put(fixed.partitionOrder, 4);
      const per = n >> fixed.partitionOrder;
      const escapeCode = method === 0 ? 15 : 31;
      const paramBits = method === 0 ? 4 : 5;
      for (let p = 0; p < parts; p++) {
        const from = p === 0 ? order : p * per;
        const to = (p + 1) * per;
        const k = params[p] as number;
        if (k < 0) {
          const width = raw[p] as number;
          if (stats) stats.escaped++;
          w.put(escapeCode, paramBits);
          w.put(width, 5);
          // (each value as the residual it is, signed)
          if (width)
            for (let i = from; i < to; i++) {
              const v = this.u[i] as number;
              w.signed((v >>> 1) ^ -(v & 1), width);
            }
        } else {
          w.put(k, paramBits);
          w.rice(this.u, from, to, k);
        }
      }
    } else {
      if (stats) stats.verbatim++;
      typeAndWasted(1);
      w.verbatim(src, 0, n, bits);
    }
  }

  /**
   * The best fixed predictor for a channel (n ≥ 5): the order that leaves the least, its residual
   * zig-zagged into `u`, and the partitioning and parameters that code it in the fewest bits. Its bits
   * (warm-up samples and residual) are an upper bound of what is then written.
   */
  private fixed(x: Int32Array, n: number, bits: number, totals: Totals): Residual {
    let order = 0;
    for (let o = 1; o <= 4; o++) if ((totals[o] as number) < (totals[order] as number)) order = o;
    const u = this.u;
    // (in 32 bits: a residual is at most 16 times a 25-bit sample, and zig-zagged twice that)
    const at = (i: number) => (x[i] as number) | 0;
    if (order === 0)
      for (let i = 0; i < n; i++) {
        const e = at(i);
        u[i] = (e << 1) ^ (e >> 31);
      }
    else if (order === 1)
      for (let i = 1; i < n; i++) {
        const e = (at(i) - at(i - 1)) | 0;
        u[i] = (e << 1) ^ (e >> 31);
      }
    else if (order === 2)
      for (let i = 2; i < n; i++) {
        const e = (at(i) - 2 * at(i - 1) + at(i - 2)) | 0;
        u[i] = (e << 1) ^ (e >> 31);
      }
    else if (order === 3)
      for (let i = 3; i < n; i++) {
        const e = (at(i) - 3 * at(i - 1) + 3 * at(i - 2) - at(i - 3)) | 0;
        u[i] = (e << 1) ^ (e >> 31);
      }
    else
      for (let i = 4; i < n; i++) {
        const e = (at(i) - 4 * at(i - 1) + 6 * at(i - 2) - 4 * at(i - 3) + at(i - 4)) | 0;
        u[i] = (e << 1) ^ (e >> 31);
      }
    // the finest partitioning the block allows: each partition's sum and the bits its largest needs
    let most = 0;
    while (most < MOST_PARTITION_ORDER && (n & ((2 << most) - 1)) === 0 && n >> (most + 1) > order) most++;
    let parts = 1 << most;
    const per = n >> most;
    const { sums, masks } = this;
    for (let p = 0; p < parts; p++) {
      let sum = 0;
      let mask = 0;
      for (let i = p === 0 ? order : p * per, to = (p + 1) * per; i < to; i++) {
        const v = u[i] as number;
        sum += v;
        mask |= v;
      }
      sums[p] = sum;
      masks[p] = mask;
    }
    const finest = this.finest;
    const finestMasks = this.finestMasks;
    finest.set(sums.subarray(0, parts));
    finestMasks.set(masks.subarray(0, parts));
    // each partitioning from the finest to one partition, each way of coding: the fewest bits
    let best = Number.POSITIVE_INFINITY;
    let bestOrder = 0;
    let bestMethod: 0 | 1 = 0;
    for (let level = most; ; level--) {
      const size = n >> level;
      // (4-bit parameters, then 5-bit: each partition's parameter field, and its values Rice-coded or raw)
      let total0 = 2 + 4;
      let total1 = 2 + 4;
      for (let p = 0; p < parts; p++) {
        const count = size - (p === 0 ? order : 0);
        const escaped = 5 + count * bitLength(masks[p] as number);
        rice(count, sums[p] as number);
        total0 += 4 + (riceBits0 < escaped ? riceBits0 : escaped);
        total1 += 5 + (riceBits1 < escaped ? riceBits1 : escaped);
      }
      if (total0 < best) {
        best = total0;
        bestOrder = level;
        bestMethod = 0;
      }
      if (total1 < best) {
        best = total1;
        bestOrder = level;
        bestMethod = 1;
      }
      if (level === 0) break;
      // the next coarser partitioning: each pair as one
      parts >>= 1;
      for (let p = 0; p < parts; p++) {
        sums[p] = (sums[2 * p] as number) + (sums[2 * p + 1] as number);
        masks[p] = (masks[2 * p] as number) | (masks[2 * p + 1] as number);
      }
    }
    // the chosen one's sums again, and each partition's parameter
    parts = 1 << most;
    sums.set(finest.subarray(0, parts));
    masks.set(finestMasks.subarray(0, parts));
    for (let level = most; level > bestOrder; level--) {
      parts >>= 1;
      for (let p = 0; p < parts; p++) {
        sums[p] = (sums[2 * p] as number) + (sums[2 * p + 1] as number);
        masks[p] = (masks[2 * p] as number) | (masks[2 * p + 1] as number);
      }
    }
    const chosen = this.chosen;
    const size = n >> bestOrder;
    for (let p = 0; p < parts; p++) {
      const count = size - (p === 0 ? order : 0);
      const width = bitLength(masks[p] as number);
      rice(count, sums[p] as number);
      const coded = bestMethod === 0 ? riceBits0 : riceBits1;
      if (5 + count * width < coded) {
        chosen.params[p] = -1;
        chosen.raw[p] = width;
      } else chosen.params[p] = bestMethod === 0 ? riceK0 : riceK1;
    }
    chosen.partitionOrder = bestOrder;
    chosen.bits = order * bits + best;
    chosen.method = bestMethod;
    chosen.order = order;
    return chosen;
  }
}

/** The sample rates a frame header names by a code of their own (0: the stream's). */
const RATE_CODES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];

/** The metadata: "fLaC", STREAMINFO (filled in when the frames are done), then the tags. */
function head(count: number, rate: number, opts: FlacOptions): Uint8Array {
  const text = new TextEncoder();
  const vendor = text.encode(opts.vendor ?? FLAC_VENDOR);
  const tags = opts.tags ?? {};
  const comments = (
    [
      ['TITLE', tags.title],
      ['ARTIST', tags.artist],
      ['ALBUM', tags.album],
      ['ENCODER', tags.encoder],
    ] as const
  )
    .filter(([, v]) => typeof v === 'string' && v.trim() !== '')
    .map(([k, v]) => text.encode(`${k}=${v}`));
  const size = 4 + vendor.length + 4 + comments.reduce((s, c) => s + 4 + c.length, 0);
  if (size >= 16777216) throw new Error('A FLAC file’s tags are too long');
  const out = new Uint8Array(4 + 4 + 34 + 4 + size);
  const v = new DataView(out.buffer);
  out.set([0x66, 0x4c, 0x61, 0x43], 0);
  // STREAMINFO: not the last block, 34 bytes
  v.setUint32(4, 34);
  v.setUint16(8, FLAC_BLOCK);
  v.setUint16(10, FLAC_BLOCK);
  // (its frame sizes, length and MD5 once they're known: streamInfo)
  out[18] = rate >>> 12;
  out[19] = (rate >>> 4) & 0xff;
  out[20] = ((rate & 0xf) << 4) | ((count - 1) << 1) | ((DEPTH - 1) >> 4);
  out[21] = ((DEPTH - 1) & 0xf) << 4;
  // VORBIS_COMMENT, the last block: lengths little-endian, as Vorbis has them
  let at = 42;
  v.setUint32(at, 0x84000000 + size);
  at += 4;
  v.setUint32(at, vendor.length, true);
  out.set(vendor, at + 4);
  at += 4 + vendor.length;
  v.setUint32(at, comments.length, true);
  at += 4;
  for (const c of comments) {
    v.setUint32(at, c.length, true);
    out.set(c, at + 4);
    at += 4 + c.length;
  }
  return out;
}

/** STREAMINFO's frame sizes, length and MD5, written into the head. */
function streamInfo(out: Uint8Array, least: number, most: number, total: number, md5: Uint8Array): void {
  out[12] = least >>> 16;
  out[13] = (least >>> 8) & 0xff;
  out[14] = least & 0xff;
  out[15] = most >>> 16;
  out[16] = (most >>> 8) & 0xff;
  out[17] = most & 0xff;
  out[21] = (out[21] as number) | (Math.floor(total / TWO_32) & 0xf);
  const low = total % TWO_32;
  out[22] = low >>> 24;
  out[23] = (low >>> 16) & 0xff;
  out[24] = (low >>> 8) & 0xff;
  out[25] = low & 0xff;
  out.set(md5, 26);
}

/**
 * The FLAC of these samples (each channel's floats, as encodeWav takes them), in parts: written one
 * after another they are the file. Encoded a block at a time into pages of a megabyte, so only the
 * floats and what's written so far are held (never a WAV of them besides).
 */
export function encodeFlacParts(channels: Float32Array[], rate: number, opts: FlacOptions = {}): Uint8Array[] {
  const count = channels.length;
  if (count < 1 || count > 8) throw new Error('A FLAC file holds 1 to 8 channels');
  if (!Number.isInteger(rate) || rate < 1 || rate >= 1048576) throw new Error(`A FLAC file can't be at ${rate} Hz`);
  const total = channels[0]?.length ?? 0;
  if (channels.some((c) => c.length !== total)) throw new Error('Channels of different lengths');
  if (total >= 68719476736) throw new Error('Too long for one FLAC file');
  const top = head(count, rate, opts);
  const enc = new Encoder(count, rate, opts.stats ?? null);
  const parts: Uint8Array[] = [top];
  let page = new Uint8Array(PAGE);
  let at = 0;
  let least = 0;
  let most = 0;
  for (let start = 0, number = 0; start < total; start += FLAC_BLOCK, number++) {
    const n = Math.min(FLAC_BLOCK, total - start);
    enc.take(channels, start, n);
    const frame = enc.frame(number, n);
    if (at + frame.length > page.length) {
      parts.push(page.subarray(0, at));
      page = new Uint8Array(PAGE);
      at = 0;
    }
    page.set(frame, at);
    at += frame.length;
    least = least === 0 ? frame.length : Math.min(least, frame.length);
    most = Math.max(most, frame.length);
  }
  if (at) parts.push(page.slice(0, at));
  streamInfo(top, least, most, total, enc.md5.digest());
  return parts;
}

/** The FLAC of these samples, as one file's bytes. */
export function encodeFlac(channels: Float32Array[], rate: number, opts: FlacOptions = {}): Uint8Array {
  const parts = encodeFlacParts(channels, rate, opts);
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
