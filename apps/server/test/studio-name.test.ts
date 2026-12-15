import { describe, expect, it } from 'vitest';
import { studioName } from '../src/studio-name.ts';

// (every name here is made up)
describe("the studio's name in an experience's music history", () => {
  it("is this computer's name, whatever the studio was reached by", () => {
    expect(studioName('studio-pc', '192.168.1.20:47800')).toBe('studio-pc');
    expect(studioName('Studio-PC.local', 'other.example.ts.net')).toBe('Studio-PC.local');
  });

  it('in a container (its name its id), is the name the studio was reached by, its first part', () => {
    for (const id of ['0123456789ab', 'f'.repeat(64)]) {
      expect(studioName(id, 'studio-pc.example-tailnet.ts.net')).toBe('studio-pc');
      expect(studioName(id, 'mixing-room:47800')).toBe('mixing-room');
      expect(studioName(id, 'Mixing-Room.lan.')).toBe('mixing-room');
    }
  });

  it('in a container reached by an address alone, or by localhost, is HO[LO]', () => {
    for (const host of [
      '127.0.0.1:47800',
      '192.168.1.20',
      '[::1]:47800',
      'localhost:47800',
      'app.localhost',
      '',
      undefined,
    ])
      expect(studioName('0123456789ab', host), String(host)).toBe('HO[LO]');
    // (nothing that isn't a host name's part gets into the commit's message)
    expect(studioName('0123456789ab', 'bad_name"; echo:1')).toBe('HO[LO]');
  });
});
