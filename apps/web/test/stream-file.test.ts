import { StreamPool, StreamServer, streamMemory, streamPageFrames } from '@holo/engine';
import { describe, expect, it } from 'vitest';
import {
  copyOf,
  decodeHeader,
  encodeHeader,
  fileBytes,
  HEADER_BYTES,
  layoutOf,
  layPages,
  PAGE_BYTES,
  packSound,
  pageAt,
  pagesOf,
  placeOf,
  runsOf,
  SAMPLE_FLOAT32,
  streamFileName,
  streamKey,
  unlayPages,
} from '../src/audio/stream-file.ts';
import { streamShares, streamsClip, streamsOnDevice } from '../src/audio/stream-policy.ts';

// A recording kept in the device's storage: its frames laid out in pages exactly as the engines'
// slots hold them, so a page read from the file into a slot is the frames the engine reads.

const noise = (n: number, seed: number) => {
  const out = new Float32Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = ((x >>> 16) - 32768) / 32768;
  }
  return out;
};

/** The file as the store writes it: the header, then every page, a stretch of pages at a time. */
function fileOf(channels: Float32Array[], stretch = 3): Uint8Array {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const out = new Uint8Array(fileBytes(frames, count));
  out.set(
    encodeHeader({
      key: 'k',
      format: 1,
      frames,
      channels: count,
      rate: 48000,
      sampleType: SAMPLE_FLOAT32,
      complete: true,
    }),
  );
  const pages = pagesOf(frames, count);
  for (let first = 0; first < pages; first += stretch) {
    const chunk = new Float32Array((Math.min(stretch, pages - first) * PAGE_BYTES) / 4);
    const laid = layPages(channels, first, chunk);
    expect(laid).toBe(Math.min(stretch, pages - first));
    out.set(new Uint8Array(chunk.buffer), pageAt(first));
  }
  return out;
}

describe('a recording in the device’s storage', () => {
  it.each([
    ['stereo', 2, 8192 * 5 + 1234],
    ['mono', 1, 16384 * 3 + 7],
    ['exactly whole pages', 2, 8192 * 4],
  ])('is laid out in pages as the engines’ slots hold them (%s)', (_name, count, frames) => {
    const channels = Array.from({ length: count }, (_, c) => noise(frames, c + 1));
    const file = fileOf(channels);
    expect(file.length).toBe(HEADER_BYTES + Math.ceil(frames / streamPageFrames(count)) * PAGE_BYTES);
    // read into the engines' slots by a store, page by page, then each frame found where the engine looks
    const pages = pagesOf(frames, count);
    const spec = streamMemory([pages], 0);
    const server = new StreamServer(spec, (_file, page, into) => {
      into.set(new Float32Array(file.buffer.slice(pageAt(page), pageAt(page) + PAGE_BYTES)));
      return 'ok';
    });
    // asked for as an engine asks, read, then each frame found where the engine reads it
    const pool = new StreamPool(spec, -1);
    for (let p = 0; p < pages; p++) expect(pool.fetch(9, p)).toBe(true);
    expect(server.serve()).toBe(pages);
    const pf = streamPageFrames(count);
    const at = (c: number, i: number) => {
      const page = Math.floor(i / pf);
      return pool.data[pool.ready(9, page) + c * pf + (i - page * pf)];
    };
    for (let c = 0; c < count; c++) {
      const want = channels[c] as Float32Array;
      for (let i = 0; i < frames; i += 997) expect(at(c, i)).toBe(want[i]);
      // the last frame too, and silence past it
      expect(at(c, frames - 1)).toBe(want[frames - 1]);
      if (frames % pf) expect(at(c, frames)).toBe(0);
    }
  });

  it('has a header that says what it holds, and whether it was written to the end', () => {
    const h = {
      key: 'v1|p65536|prj_a|aud_b|s1|r48000|Safari',
      frames: 1234567,
      channels: 2,
      rate: 48000,
      sampleType: SAMPLE_FLOAT32,
    };
    expect(decodeHeader(encodeHeader({ ...h, complete: true }))).toEqual({ ...h, complete: true, format: 2 });
    // (a file of the first format is read as such)
    expect(decodeHeader(encodeHeader({ ...h, format: 1, complete: true }))?.format).toBe(1);
    expect(decodeHeader(encodeHeader({ ...h, complete: false }))?.complete).toBe(false);
    // not one: another's bytes, torn, another version's
    expect(decodeHeader(new Uint8Array(HEADER_BYTES))).toBeNull();
    expect(decodeHeader(encodeHeader({ ...h, complete: true }).subarray(0, 30))).toBeNull();
    const other = encodeHeader({ ...h, complete: true });
    new DataView(other.buffer).setUint32(8, 99, true);
    expect(decodeHeader(other)).toBeNull();
    const odd = encodeHeader({ ...h, complete: true });
    new DataView(odd.buffer).setUint32(24, 3, true);
    expect(decodeHeader(odd)).toBeNull();
  });

  it('is named by what its frames depend on: the engine only for a stretched one, never the browser', async () => {
    const base = { project: 'prj_a', file: 'aud_b', stretch: 1, rate: 48000, engine: 'e1' };
    const key = streamKey(base);
    expect(streamKey({ ...base, engine: 'e2' })).toBe(key);
    expect(streamKey({ ...base, rate: 44100 })).not.toBe(key);
    expect(streamKey({ ...base, file: 'aud_c' })).not.toBe(key);
    const stretched = streamKey({ ...base, stretch: 1.25 });
    expect(stretched).not.toBe(key);
    expect(streamKey({ ...base, stretch: 1.25, engine: 'e2' })).not.toBe(stretched);
    // a file name any storage keeps, the same every time
    const name = await streamFileName(key);
    expect(name).toMatch(/^rec-[0-9a-f]{64}\.holostream$/);
    expect(await streamFileName(key)).toBe(name);
    expect(await streamFileName(stretched)).not.toBe(name);
  });

  it('leaves silence out of the file, and reads it back as the zeros it was', () => {
    const count = 2;
    const pf = streamPageFrames(count);
    const frames = pf * 9 + 321;
    // silence for two pages, sound for one, silence for three (one of its frames a negative zero),
    // sound to the end
    const channels = Array.from({ length: count }, (_, c) => noise(frames, c + 3));
    for (const ch of channels) {
      ch.fill(0, 0, pf * 2);
      ch.fill(0, pf * 3, pf * 6);
    }
    (channels[1] as Float32Array)[pf * 4 + 17] = -0;
    // written as the store writes it: a stretch at a time, silent pages left out, the map at the end
    const header = { key: 'k', frames, channels: count, rate: 48000, sampleType: SAMPLE_FLOAT32, complete: true };
    const layout = layoutOf(header);
    const pages = pagesOf(frames, count);
    const map = new Uint32Array(layout.pages);
    const written: Float32Array[] = [];
    for (let first = 0; first < pages; first += 4) {
      const n = Math.min(4, pages - first);
      const chunk = new Float32Array((n * PAGE_BYTES) / 4);
      layPages(channels, first, chunk);
      const sound = packSound(chunk, first, n);
      sound.forEach((page, i) => {
        written.push(chunk.slice((i * PAGE_BYTES) / 4, ((i + 1) * PAGE_BYTES) / 4));
        map[page] = written.length;
      });
    }
    // pages 0, 1, 3 and 5 are silence; page 4 has the negative zero: written
    expect([...map].map((slot, page) => (slot ? -1 : page)).filter((p) => p >= 0)).toEqual([0, 1, 3, 5]);
    const file = new Uint8Array(layout.data + written.length * PAGE_BYTES);
    file.set(encodeHeader(header));
    file.set(new Uint8Array(map.buffer), layout.map ?? 0);
    written.forEach((page, i) => {
      file.set(new Uint8Array(page.buffer), layout.data + i * PAGE_BYTES);
    });
    expect(file.length).toBeLessThan(fileBytes(frames, count));
    // read back through its map into the engines' slots, every frame as it was, the negative zero too
    const back = decodeHeader(file.subarray(0, HEADER_BYTES));
    expect(back?.format).toBe(2);
    const mapBack = new Uint32Array(file.buffer.slice(layout.map ?? 0, (layout.map ?? 0) + layout.pages * 4));
    const out = Array.from({ length: count }, () => new Float32Array(frames));
    for (let page = 0; page < pages; page++) {
      const at = placeOf(page, layout.data, mapBack);
      const into = new Float32Array(PAGE_BYTES / 4).fill(9);
      if (at === null) into.fill(0);
      else into.set(new Float32Array(file.buffer.slice(at, at + PAGE_BYTES)));
      unlayPages(into, page, out);
    }
    for (let c = 0; c < count; c++) expect(out[c]).toEqual(channels[c]);
    expect(Object.is((out[1] as Float32Array)[pf * 4 + 17], -0)).toBe(true);
    // read whole as the store reads it for memory: runs of pages that follow one another (two at most
    // here), silence in none, every frame as it was
    const runs = runsOf(pages, layout.data, mapBack, 2);
    expect(runs.map((r) => [r.first, r.count])).toEqual([
      [2, 1],
      [4, 1],
      [6, 2],
      [8, 2],
    ]);
    const whole = Array.from({ length: count }, () => new Float32Array(frames));
    for (const r of runs)
      unlayPages(new Float32Array(file.buffer.slice(r.at, r.at + r.count * PAGE_BYTES)), r.first, whole);
    for (let c = 0; c < count; c++) expect(whole[c]).toEqual(channels[c]);
    expect(runsOf(3, HEADER_BYTES, null)).toEqual([{ first: 0, count: 3, at: HEADER_BYTES }]);
    // a file of the first format: every page, in order
    expect(placeOf(3, HEADER_BYTES, null)).toBe(pageAt(3));
  });

  it('knows the recording a key names, a key from before (with the browser in it) as well', () => {
    const base = { project: 'prj_a', file: 'aud_b', stretch: 1, rate: 44100, engine: 'e1' };
    const key = streamKey(base);
    const of = copyOf(key);
    expect(of).toEqual({ project: 'prj_a', file: 'aud_b', copy: 'p65536|prj_a|aud_b|s1|r44100' });
    // the first version's keys: the same recording, whatever browser wrote it (one with a | in it too)
    expect(copyOf('v1|p65536|prj_a|aud_b|s1|r44100|Mozilla/5.0 (iPhone) Safari/604.1')?.copy).toBe(of?.copy);
    expect(copyOf('v1|p65536|prj_a|aud_b|s1|r44100|odd|agent')?.copy).toBe(of?.copy);
    // another rate, another stretch, another page size: another copy
    expect(copyOf(streamKey({ ...base, rate: 48000 }))?.copy).not.toBe(of?.copy);
    expect(copyOf(streamKey({ ...base, stretch: 1.5 }))?.copy).toBe('p65536|prj_a|aud_b|s1.5@e1|r44100');
    expect(copyOf('v1|p32768|prj_a|aud_b|s1|r44100|Safari')?.copy).not.toBe(of?.copy);
    // not one of the store's
    expect(copyOf('k')).toBeNull();
    expect(copyOf('v2|p65536|prj_a|aud_b|s1|r44100|Safari')).toBeNull();
    expect(copyOf('k1|p65536|prj_a|aud_b|s1')).toBeNull();
  });

  it.each([
    ['stereo', 2, 8192 * 5 + 1234],
    ['mono', 1, 16384 * 3 + 7],
    ['exactly whole pages', 2, 8192 * 4],
  ])('reads back from its pages exactly as it was laid out (%s)', (_name, count, frames) => {
    const channels = Array.from({ length: count }, (_, c) => noise(frames, c + 7));
    const file = fileOf(channels, 2);
    const out = Array.from({ length: count }, () => new Float32Array(frames));
    const pages = pagesOf(frames, count);
    // read a few pages at a time, as the store does
    for (let first = 0; first < pages; first += 3) {
      const n = Math.min(3, pages - first);
      unlayPages(new Float32Array(file.buffer.slice(pageAt(first), pageAt(first + n))), first, out);
    }
    for (let c = 0; c < count; c++) expect(out[c]).toEqual(channels[c]);
  });
});

describe('which recordings are played from the device’s storage', () => {
  const device = { choice: 'storage' as const, touch: true, shared: true, workers: 1, probed: true, remote: false };

  it('takes the choice (Automatic: on a phone or a tablet), shared memory, a worker, the browser’s storage and the browser’s own audio', () => {
    expect(streamsOnDevice(device)).toBe(true);
    expect(streamsOnDevice({ ...device, choice: 'memory' })).toBe(false);
    // Automatic: a phone's or a tablet's storage, a computer's memory
    expect(streamsOnDevice({ ...device, choice: 'auto' })).toBe(true);
    expect(streamsOnDevice({ ...device, choice: 'auto', touch: false })).toBe(false);
    expect(streamsOnDevice({ ...device, choice: 'storage', touch: false })).toBe(true);
    // (and on Automatic, a phone without what it takes holds them)
    expect(streamsOnDevice({ ...device, choice: 'auto', probed: false })).toBe(false);
    expect(streamsOnDevice({ ...device, shared: false })).toBe(false);
    expect(streamsOnDevice({ ...device, workers: 0 })).toBe(false);
    expect(streamsOnDevice({ ...device, probed: false })).toBe(false);
    expect(streamsOnDevice({ ...device, remote: true })).toBe(false);
  });

  it('is a plain recording on tracks a worker plays', () => {
    const clip = { device: true, pluginData: false, patchBase: false, tracks: [3, 5], owners: [-1, 0, 0, 0, 0, 1] };
    expect(streamsClip(clip)).toBe(true);
    expect(streamsClip({ ...clip, device: false })).toBe(false);
    expect(streamsClip({ ...clip, pluginData: true })).toBe(false);
    expect(streamsClip({ ...clip, patchBase: true })).toBe(false);
    expect(streamsClip({ ...clip, tracks: [] })).toBe(false);
    // one of its tracks the audio thread's: held
    expect(streamsClip({ ...clip, owners: [-1, 0, 0, 0, 0, -1] })).toBe(false);
    // numbered past the workers' room (the audio thread plays it)
    expect(streamsClip({ ...clip, tracks: [600] })).toBe(false);
    // not laid out yet: a worker's, as the layout puts every track it has room for
    expect(streamsClip({ ...clip, owners: [] })).toBe(true);
  });

  it('gives every engine slots, a worker no fewer than 8 MB of them, and two seconds ahead', () => {
    const one = streamShares(1, 48000);
    expect(one.worker * PAGE_BYTES).toBeGreaterThanOrEqual(8 * 2 ** 20);
    expect(one.ahead).toBe(96000);
    const six = streamShares(6, 44100);
    expect(six.worker).toBeGreaterThanOrEqual(128);
    expect((six.audio + six.worker * 6) * PAGE_BYTES).toBeLessThanOrEqual(64 * 2 ** 20);
  });
});
