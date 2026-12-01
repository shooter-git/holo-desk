import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORT_ACCEPT } from '../src/app/actions.ts';
import { api } from '../src/app/api.ts';

afterEach(() => vi.unstubAllGlobals());

describe('a song file in the Songs dialog', () => {
  it('is one of the files its import takes, with MIDI and MusicXML', () => {
    const kinds = IMPORT_ACCEPT.split(',');
    for (const k of ['.holo', '.mid', '.midi', '.musicxml', '.mxl']) expect(kinds).toContain(k);
  });

  it('is sent whole, as a ZIP, to be made a new song', async () => {
    const asked: { path: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      asked.push({ path, init });
      return new Response(JSON.stringify({ id: 'prj_new', title: 'Night Window' }), { status: 201 });
    });
    const file = new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'Night Window.holo');
    const got = await api.importSong(file);
    expect(got).toEqual({ project: { id: 'prj_new', title: 'Night Window' }, ownPacks: 0 });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.path).toBe('/api/import/song');
    expect(asked[0]?.init.method).toBe('POST');
    expect(asked[0]?.init.body).toBe(file);
    expect(asked[0]?.init.headers).toEqual({ 'content-type': 'application/zip' });
  });

  it('says how many packs of your own it brought, as the host says', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(JSON.stringify({ id: 'prj_new', title: 'Own' }), {
          status: 201,
          headers: { 'holo-own-packs': '2' },
        }),
    );
    const got = await api.importSong(new File(['PK'], 'Own.holo'));
    expect(got.ownPacks).toBe(2);
  });

  it('says why when the host refuses it', async () => {
    vi.stubGlobal(
      'fetch',
      async () => new Response(JSON.stringify({ error: 'This isn’t a HO[LO] song file (.holo)' }), { status: 400 }),
    );
    await expect(api.importSong(new File(['nope'], 'x.holo'))).rejects.toThrow(/isn’t a HO\[LO\] song file/);
  });

  it('is refused before it’s sent when it’s bigger than the host takes (not cut off part-way)', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (path: string) => {
      asked.push(path);
      return new Response('{}', { status: 201 });
    });
    // (a file's size, as the browser says it: no 4 GB made here)
    const big = { name: 'Big.holo', size: 4 * 1024 ** 3 + 1 } as File;
    await expect(api.importSong(big)).rejects.toThrow(/bigger than HO\[LO\] takes \(4 GB\)/);
    expect(asked).toEqual([]);
  });

  it('asks whether a song can be written as one before it’s downloaded, the host’s reason said', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          JSON.stringify({ error: 'This song’s recordings come to 5.1 GB: more than a song file carries' }),
          {
            status: 413,
          },
        ),
    );
    await expect(api.songFileCheck('prj_x')).rejects.toThrow(/more than a song file carries/);
  });
});
