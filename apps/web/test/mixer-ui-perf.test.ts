import { paramValue } from '@holo/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeVisible } from '../src/ui/controls.tsx';
import { EQ_FREQS, eqResponse } from '../src/ui/Mixer.tsx';
import { stripRows } from '../src/ui/strips.ts';

/** Reference direct formula (without precomputed trig tables) for bit-for-bit parity verification. */
function directEqResponse(params: Record<string, number>, freqs: Float64Array, sr = 48000): Float64Array {
  const v = (id: string) => paramValue('eq', params, id);
  const out = new Float64Array(freqs.length);
  const bands: { kind: string; f: number; q: number; g: number; order?: number }[] = [];
  if (v('hpOn') >= 0.5) bands.push({ kind: 'hp', f: v('hpFreq'), q: Math.SQRT1_2, g: 0, order: 2 });
  bands.push({ kind: 'ls', f: v('lsFreq'), q: Math.SQRT1_2, g: v('lsGain') });
  bands.push({ kind: 'pk', f: v('b1Freq'), q: v('b1Q'), g: v('b1Gain') });
  bands.push({ kind: 'pk', f: v('b2Freq'), q: v('b2Q'), g: v('b2Gain') });
  bands.push({ kind: 'pk', f: v('b3Freq'), q: v('b3Q'), g: v('b3Gain') });
  bands.push({ kind: 'hs', f: v('hsFreq'), q: Math.SQRT1_2, g: v('hsGain') });
  if (v('lpOn') >= 0.5) bands.push({ kind: 'lp', f: v('lpFreq'), q: Math.SQRT1_2, g: 0, order: 2 });
  for (const b of bands) {
    const w0 = (2 * Math.PI * b.f) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * b.q);
    const A = 10 ** (b.g / 40);
    let b0 = 1;
    let b1 = 0;
    let b2 = 0;
    let a0 = 1;
    let a1 = 0;
    let a2 = 0;
    if (b.kind === 'pk') {
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else if (b.kind === 'ls' || b.kind === 'hs') {
      const s = 2 * Math.sqrt(A) * alpha;
      const sign = b.kind === 'ls' ? 1 : -1;
      b0 = A * (A + 1 - sign * (A - 1) * cos + s);
      b1 = sign * 2 * A * (A - 1 - sign * (A + 1) * cos);
      b2 = A * (A + 1 - sign * (A - 1) * cos - s);
      a0 = A + 1 + sign * (A - 1) * cos + s;
      a1 = -sign * 2 * (A - 1 + sign * (A + 1) * cos);
      a2 = A + 1 + sign * (A - 1) * cos - s;
    } else if (b.kind === 'hp') {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    }
    freqs.forEach((f, i) => {
      const w = (2 * Math.PI * f) / sr;
      const nr = b0 + b1 * Math.cos(-w) + b2 * Math.cos(-2 * w);
      const ni = b1 * Math.sin(-w) + b2 * Math.sin(-2 * w);
      const dr = a0 + a1 * Math.cos(-w) + a2 * Math.cos(-2 * w);
      const di = a1 * Math.sin(-w) + a2 * Math.sin(-2 * w);
      const mag = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
      out[i] = (out[i] as number) + 20 * Math.log10(mag) * (b.order ?? 1);
    });
  }
  out.forEach((v2, i) => {
    out[i] = v2 + v('output');
  });
  return out;
}

describe('eqResponse precomputed trig table parity', () => {
  it('matches the direct formula bit-for-bit across all 7 bands and sample rates', () => {
    const scenarios: [string, Record<string, number>, number][] = [
      ['flat defaults @ 48k', {}, 48000],
      [
        'all 7 bands active with boosts, cuts and output gain @ 48k',
        {
          hpOn: 1,
          hpFreq: 85,
          lsFreq: 140,
          lsGain: 4.5,
          b1Freq: 420,
          b1Q: 2.4,
          b1Gain: -5.2,
          b2Freq: 1850,
          b2Q: 0.9,
          b2Gain: 3.1,
          b3Freq: 6400,
          b3Q: 4.0,
          b3Gain: -2.8,
          hsFreq: 10500,
          hsGain: 6.0,
          lpOn: 1,
          lpFreq: 15500,
          output: -1.5,
        },
        48000,
      ],
      [
        'all 7 bands active @ 44.1k',
        {
          hpOn: 1,
          hpFreq: 60,
          lsFreq: 120,
          lsGain: -3.0,
          b1Freq: 300,
          b1Q: 1.5,
          b1Gain: 2.5,
          b2Freq: 1000,
          b2Q: 3.2,
          b2Gain: -6.0,
          b3Freq: 4500,
          b3Q: 0.7,
          b3Gain: 4.0,
          hsFreq: 8000,
          hsGain: -2.0,
          lpOn: 1,
          lpFreq: 18000,
          output: 2.25,
        },
        44100,
      ],
      ['high sample rate @ 96k', { hpOn: 1, hpFreq: 100, b2Freq: 2500, b2Gain: 7.5, b2Q: 1.8, output: 0.5 }, 96000],
    ];

    for (const [label, params, sr] of scenarios) {
      const expected = directEqResponse(params, EQ_FREQS, sr);
      const first = eqResponse(params, EQ_FREQS, sr);
      const cached = eqResponse(params, EQ_FREQS, sr);
      expect(first.length, label).toBe(expected.length);
      for (let i = 0; i < expected.length; i++) {
        expect(Object.is(first[i], expected[i]), `${label} first[${i}]`).toBe(true);
        expect(Object.is(cached[i], expected[i]), `${label} cached[${i}]`).toBe(true);
      }
    }
  });

  it('works with custom frequency arrays and matches bit-for-bit', () => {
    const customFreqs = new Float64Array([25, 100, 440, 1000, 5000, 16000]);
    const params = { hpOn: 1, hpFreq: 70, b1Freq: 440, b1Gain: 6, b1Q: 2, output: -0.5 };
    const expected = directEqResponse(params, customFreqs, 48000);
    const actual = eqResponse(params, customFreqs, 48000);
    for (let i = 0; i < expected.length; i++) {
      expect(Object.is(actual[i], expected[i]), `bin ${i}`).toBe(true);
    }
  });
});

describe('stripRows layout caching and read-before-write order', () => {
  const origRO = globalThis.ResizeObserver;
  const origGCS = globalThis.getComputedStyle;

  afterEach(() => {
    globalThis.ResizeObserver = origRO;
    globalThis.getComputedStyle = origGCS;
  });

  it('reads --strips-short before writing --strips-h and skips unchanged heights', () => {
    let triggerResize: (() => void) | null = null;
    const disconnect = vi.fn();
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        triggerResize = () => cb([], this);
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;

    const order: string[] = [];
    let height = 420;
    let shortAttr = false;
    let scrollTop = 0;
    const setProperty = vi.fn((prop: string, val: string) => {
      order.push(`write:${prop}=${val}`);
    });
    const toggleAttribute = vi.fn((name: string, force?: boolean) => {
      if (name === 'data-short') shortAttr = Boolean(force);
      order.push(`attr:${name}=${String(force)}`);
      return shortAttr;
    });
    const el = {
      get clientHeight() {
        return height;
      },
      scrollHeight: 600,
      get scrollTop() {
        return scrollTop;
      },
      set scrollTop(v: number) {
        scrollTop = v;
      },
      style: { setProperty },
      toggleAttribute,
    } as unknown as HTMLElement;

    const getComputedStyleMock = vi.fn(() => {
      order.push('read:--strips-short');
      return {
        getPropertyValue: (prop: string) => (prop === '--strips-short' ? '360px' : ''),
      } as CSSStyleDeclaration;
    });
    globalThis.getComputedStyle = getComputedStyleMock;

    const cleanup = stripRows(el);
    expect(order).toEqual(['read:--strips-short', 'write:--strips-h=420px', 'attr:data-short=false']);
    expect(shortAttr).toBe(false);

    // Horizontal resize (height unchanged): must bail early without reading computed style or writing style
    order.length = 0;
    triggerResize?.();
    expect(order).toEqual([]);
    expect(getComputedStyleMock).toHaveBeenCalledTimes(1);
    expect(setProperty).toHaveBeenCalledTimes(1);

    // Shrink below --strips-short (360px): must read first, write --strips-h, mark data-short, and scroll to faders
    height = 300;
    triggerResize?.();
    expect(order).toEqual(['read:--strips-short', 'write:--strips-h=300px', 'attr:data-short=true']);
    expect(shortAttr).toBe(true);
    expect(scrollTop).toBe(600);

    // Calling again at same short height bails early
    order.length = 0;
    triggerResize?.();
    expect(order).toEqual([]);

    cleanup?.();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('observeVisible shared IntersectionObserver', () => {
  const origIO = globalThis.IntersectionObserver;

  afterEach(() => {
    globalThis.IntersectionObserver = origIO;
  });

  it('reuses a single IntersectionObserver across multiple elements and unobserves on cleanup', () => {
    let created = 0;
    let notify: ((entries: IntersectionObserverEntry[]) => void) | null = null;
    const observed = new Set<Element>();
    globalThis.IntersectionObserver = class MockIO {
      constructor(cb: IntersectionObserverCallback) {
        created++;
        notify = (entries) => cb(entries, this);
      }
      observe(el: Element) {
        observed.add(el);
      }
      unobserve(el: Element) {
        observed.delete(el);
      }
      disconnect() {
        observed.clear();
      }
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = '';
      thresholds = [];
    } as unknown as typeof IntersectionObserver;

    const a = {} as Element;
    const b = {} as Element;
    const cbA = vi.fn();
    const cbB = vi.fn();
    const offA = observeVisible(a, cbA);
    const offB = observeVisible(b, cbB);

    expect(created).toBe(1);
    expect(observed.has(a)).toBe(true);
    expect(observed.has(b)).toBe(true);

    notify?.([
      { target: a, isIntersecting: false } as IntersectionObserverEntry,
      { target: b, isIntersecting: true } as IntersectionObserverEntry,
    ]);
    expect(cbA).toHaveBeenCalledWith(false);
    expect(cbB).toHaveBeenCalledWith(true);

    offA();
    expect(observed.has(a)).toBe(false);
    expect(observed.has(b)).toBe(true);
    offB();
    expect(observed.size).toBe(0);
  });
});
