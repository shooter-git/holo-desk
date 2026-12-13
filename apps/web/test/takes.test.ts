import type { AudioFile } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { TakeSender } from '../src/app/take-sender.ts';
import { type KeptTake, type Shelf, type TakePlan, Takes, UploadError } from '../src/audio/takes.ts';

/** The browser's Cache, as far as takes use it (what's asked of it counted). */
function shelf(): Shelf & { size: () => number; asked: { keys: number; match: number; put: number } } {
  const kept = new Map<string, Response>();
  const asked = { keys: 0, match: 0, put: 0 };
  return {
    put: async (key, value) => {
      asked.put++;
      kept.set(key, value);
    },
    match: async (key) => {
      asked.match++;
      return kept.get(key)?.clone();
    },
    keys: async () => {
      asked.keys++;
      return [...kept.keys()].map((url) => ({ url: `https://studio.example${url}` }));
    },
    delete: async (key) => kept.delete(key),
    size: () => kept.size,
    asked,
  };
}

const plan = (name = 'Vocal #01', project = 'prj_a'): TakePlan => ({
  project,
  track: 'trk_vocal',
  name,
  rate: 48000,
  channels: 2,
  seconds: 12.5,
  regions: [{ from: 3840, length: 9600, name, offset: 0.03 }],
});
const wav = () => new Blob([new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])], { type: 'audio/wav' });
const fileOf = (take: TakePlan, id = 'aud_new'): AudioFile => ({
  id,
  name: `${take.name}.wav`,
  seconds: take.seconds,
  rate: take.rate,
  channels: take.channels,
});

/** A sender with a server that answers as told, and a song that is or isn't open. */
function rig(answers: (number | null | 'ok')[], open = true) {
  const store = shelf();
  const listed = shelf();
  const takes = new Takes(
    async () => store,
    undefined,
    async () => listed,
  );
  const log = {
    uploads: 0,
    placed: [] as string[],
    said: [] as string[],
    saved: [] as string[],
    waits: [] as number[],
  };
  const state = { open };
  const sender = new TakeSender({
    takes,
    upload: async (take) => {
      const answer = answers[Math.min(log.uploads++, answers.length - 1)];
      if (answer === 'ok') return fileOf(take, `aud_${log.uploads}`);
      throw new UploadError(answer === null ? 'the server didn’t answer' : 'no', answer ?? null);
    },
    place: (take, file) => {
      if (!state.open) return false;
      log.placed.push(`${take.name}:${file.id}`);
      return true;
    },
    say: (text) => void log.said.push(text),
    save: (name) => void log.saved.push(name),
    wait: async (ms) => void log.waits.push(ms),
  });
  return { sender, takes, store, log, state };
}

describe('takes kept on the device', () => {
  it('make room when the device’s storage is full, and are kept after all', async () => {
    const store = shelf();
    let room = false;
    let made = 0;
    const full: Shelf = {
      ...store,
      put: async (key, value) => {
        if (!room) throw new DOMException('full', 'QuotaExceededError');
        await store.put(key, value);
      },
    };
    const takes = new Takes(async () => full);
    // (nothing to make room with: not kept, as before)
    expect(await takes.keep(plan(), wav())).toBeNull();
    takes.whenFull(async () => {
      made++;
      room = true;
    });
    expect(await takes.keep(plan(), wav())).not.toBeNull();
    expect(made).toBe(1);
    expect(store.size()).toBe(1);
    // (another refusal isn't the storage being full: nothing to make room for)
    const refusing = new Takes(
      async () => ({
        ...store,
        put: async () => {
          throw new Error('refused');
        },
      }),
      async () => void made++,
    );
    expect(await refusing.keep(plan(), wav())).toBeNull();
    expect(made).toBe(1);
  });

  it('come back as they were kept, oldest first, a song’s when one is named', async () => {
    const takes = new Takes(async () => shelf());
    expect(await takes.list()).toEqual([]);
    const store = shelf();
    const kept = new Takes(async () => store);
    const a = await kept.keep(plan('Vocal #01'), wav(), 1000);
    const b = await kept.keep(plan('Guitar #02', 'prj_b'), wav(), 2000);
    const c = await kept.keep(plan('Vocal #02'), wav(), 3000);
    expect((await kept.list()).map((t) => t.name)).toEqual(['Vocal #01', 'Guitar #02', 'Vocal #02']);
    expect((await kept.list('prj_a')).map((t) => t.id)).toEqual([a?.id, c?.id]);
    expect((await kept.wav(b?.id as string))?.size).toBe(8);
    await kept.forget(a?.id as string);
    expect((await kept.list('prj_a')).map((t) => t.name)).toEqual(['Vocal #02']);
  });

  it('are listed without a sound being read: Safari reads every body to list a cache', async () => {
    const sounds = shelf();
    const list = shelf();
    const takes = new Takes(
      async () => sounds,
      undefined,
      async () => list,
    );
    const a = await takes.keep(plan('Vocal #01'), wav(), 1000);
    await takes.keep(plan('Vocal #02', 'prj_b'), wav(), 2000);
    expect(sounds.size()).toBe(2);
    // (the shelf looked through once, for takes from before the list; never again)
    await takes.list();
    const before = { ...sounds.asked };
    expect((await takes.list()).map((t) => t.name)).toEqual(['Vocal #01', 'Vocal #02']);
    expect((await takes.list('prj_b')).map((t) => t.name)).toEqual(['Vocal #02']);
    expect(sounds.asked.keys).toBe(before.keys);
    expect(sounds.asked.match).toBe(before.match);
    // the one sent: its sound read, by itself
    expect((await takes.wav(a?.id as string))?.size).toBe(8);
    expect(sounds.asked.keys).toBe(before.keys);
    // sent, not placed: the list alone says so, the sound isn't written again
    const puts = sounds.asked.put;
    await takes.sent(a as KeptTake, fileOf(plan('Vocal #01'), 'aud_x'));
    expect(sounds.asked.put).toBe(puts);
    expect((await takes.list('prj_a'))[0]?.file?.id).toBe('aud_x');
    // forgotten: from both
    await takes.forget(a?.id as string);
    expect(sounds.size()).toBe(1);
    expect((await takes.list()).map((t) => t.name)).toEqual(['Vocal #02']);
  });

  it('kept before the list are found on the shelf once, and listed from then on', async () => {
    const sounds = shelf();
    // (kept the old way: the shelf alone)
    const old = new Takes(
      async () => sounds,
      undefined,
      async () => null,
    );
    await old.keep(plan('Vocal #01'), wav(), 1000);
    await old.keep(plan('Vocal #02'), wav(), 2000);
    const list = shelf();
    const takes = new Takes(
      async () => sounds,
      undefined,
      async () => list,
    );
    expect((await takes.list('prj_a')).map((t) => t.name)).toEqual(['Vocal #01', 'Vocal #02']);
    expect(sounds.asked.keys).toBe(1);
    const looked = sounds.asked.match;
    expect((await takes.list('prj_a')).map((t) => t.name)).toEqual(['Vocal #01', 'Vocal #02']);
    await takes.keep(plan('Vocal #03'), wav(), 3000);
    expect((await takes.list('prj_a')).map((t) => t.name)).toEqual(['Vocal #01', 'Vocal #02', 'Vocal #03']);
    expect(sounds.asked.keys).toBe(1);
    expect(sounds.asked.match).toBe(looked);
  });

  it('are never on the shelf unlisted, nor listed without their sound', async () => {
    const sounds = shelf();
    const list = shelf();
    // the sound refused: nothing kept, nothing listed
    const refusing = new Takes(
      async () => ({
        ...sounds,
        put: async () => {
          throw new Error('refused');
        },
      }),
      undefined,
      async () => list,
    );
    expect(await refusing.keep(plan(), wav())).toBeNull();
    expect(list.size()).toBe(0);
    // the list refused, the sound kept: the shelf is looked through again, and the take found
    const takes = new Takes(
      async () => sounds,
      undefined,
      async () => list,
    );
    await takes.list();
    const listFull = new Takes(
      async () => sounds,
      undefined,
      async () => ({
        ...list,
        put: async () => {
          throw new Error('refused');
        },
      }),
    );
    const kept = await listFull.keep(plan('Vocal #09'), wav(), 9000);
    expect(kept).not.toBeNull();
    expect((await takes.list()).map((t) => t.name)).toEqual(['Vocal #09']);
  });

  it('are not kept where the device has nowhere to keep them', async () => {
    const none = new Takes(async () => null);
    expect(await none.keep(plan(), wav())).toBeNull();
    expect(await none.list()).toEqual([]);
  });
});

describe('a recorded take on its way to the song', () => {
  it('is sent, placed and forgotten here when the server answers', async () => {
    const { sender, store, log } = rig(['ok']);
    expect(await sender.record(plan(), wav())).toBe(true);
    expect(log.placed).toEqual(['Vocal #01:aud_1']);
    expect(store.size()).toBe(0);
    expect(log.said).toEqual([]);
  });

  it('is tried a few times, then kept, when the server doesn’t answer; and sent when it does', async () => {
    const { sender, takes, log } = rig([null, null, null, null, 'ok']);
    expect(await sender.record(plan(), wav())).toBe(false);
    expect(log.uploads).toBe(3);
    expect(log.waits).toEqual([700, 2500]);
    expect(log.placed).toEqual([]);
    expect((await takes.list('prj_a')).map((t) => t.name)).toEqual(['Vocal #01']);
    expect(log.said[0]).toContain('kept on this device and will be sent');
    // later, still no answer: it waits, and nothing more is said
    expect(await sender.resume('prj_a')).toBe(1);
    expect(log.said).toHaveLength(1);
    // the server is back
    expect(await sender.resume('prj_a')).toBe(0);
    expect(log.placed).toEqual(['Vocal #01:aud_5']);
    expect(await takes.list()).toEqual([]);
    // and it isn't sent again
    expect(await sender.resume('prj_a')).toBe(0);
    expect(log.uploads).toBe(5);
  });

  it('is kept, with a copy to save, when the server refuses it: once is enough to know', async () => {
    const { sender, takes, log } = rig([413]);
    expect(await sender.record(plan(), wav())).toBe(false);
    expect(log.uploads).toBe(1);
    expect(log.said[0]).toContain('wouldn’t take Vocal #01');
    expect(await takes.list('prj_a')).toHaveLength(1);
  });

  it('is placed without being sent again when its song wasn’t open as it landed', async () => {
    const { sender, takes, log, state } = rig(['ok'], false);
    expect(await sender.record(plan(), wav())).toBe(true);
    const [kept] = await takes.list('prj_a');
    expect(kept?.file?.id).toBe('aud_1');
    expect(log.placed).toEqual([]);
    state.open = true;
    expect(await sender.resume('prj_a')).toBe(0);
    expect(log.uploads).toBe(1);
    expect(log.placed).toEqual(['Vocal #01:aud_1']);
    expect(await takes.list()).toEqual([]);
  });

  it('whose sound is gone (forgotten part way) is forgotten as it’s sent, not sent', async () => {
    const { sender, takes, store, log } = rig([null, null, null, 'ok']);
    expect(await sender.record(plan(), wav())).toBe(false);
    const [kept] = await takes.list('prj_a');
    await store.delete(`/takes/${kept?.id}`);
    expect(await sender.resume('prj_a')).toBe(0);
    expect(log.uploads).toBe(3);
    expect(await takes.list()).toEqual([]);
  });

  it('still goes to the song from a device with nowhere to keep it, and says so plainly when it can’t', async () => {
    const said: string[] = [];
    const placed: string[] = [];
    let answer: 'ok' | null = 'ok';
    const sender = new TakeSender({
      takes: new Takes(async () => null),
      upload: async (take) => {
        if (answer === 'ok') return fileOf(take);
        throw new UploadError('the server didn’t answer', null);
      },
      place: (take) => {
        placed.push(take.name);
        return true;
      },
      say: (text) => void said.push(text),
      save: () => undefined,
      wait: async () => undefined,
    });
    expect(await sender.record(plan(), wav())).toBe(true);
    expect(placed).toEqual(['Vocal #01']);
    answer = null;
    expect(await sender.record(plan('Vocal #02'), wav())).toBe(false);
    expect(said[0]).toContain('nowhere to keep it');
  });
});
