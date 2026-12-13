/** Which picture a sampled instrument's window shows, by the words of its title and name. */
import { describe, expect, it } from 'vitest';
import { pictureFor } from '../src/ui/instrument-pictures.ts';

describe('pictureFor', () => {
  it('names each instrument its own picture', () => {
    const cases: [string, string, string][] = [
      ['Solo Violin (Pizzicato)', 'violin_pizz', 'violin'],
      ['Violas Tremolo', 'violas_trem', 'violin'],
      ['Contrabass Spiccato', 'basses_spic', 'double-bass'],
      ['Jazz Double Bass', 'upright', 'double-bass'],
      ['Celtic Harp', 'harp', 'harp'],
      ['Flute (No Vibrato)', 'flute_nonvib', 'flute'],
      ['Oboes (Layered)', 'oboes', 'oboe'],
      ['French Horns Muted', 'horns_mute', 'french-horn'],
      ['Tubas (Layered)', 'tubas', 'tuba'],
      ['Marimba (Rubber Mallets)', 'marimba_rubber', 'marimba'],
      ['Vibraphone (Bowed)', 'vibes_bowed', 'vibraphone'],
      ['Honky-tonk Upright', 'honky-tonk', 'upright-piano'],
      ['Yamaha CP80 Electric Grand', 'cp80', 'electric-grand'],
      ['Stage Piano Layer (CP80 and Upright)', 'stage-layer', 'electric-grand'],
      ['Electric Guitar (Distorted)', 'distorted', 'electric-guitar'],
      ['Gendèr Barung (Pelog)', 'gender-barung-pelog', 'gamelan'],
      ['Kenong (Slendro, Damped)', 'kenong-slendro-damped', 'bonang'],
      ['Gong Ageng and Suwukan', 'gong-ageng', 'gong'],
      ['Tabla, Strokes', 'tabla_strokes', 'tabla'],
      ['Hi-Hat (Pedal)', 'hihat_pedal', 'hand-percussion'],
      ['Snare Cross-stick', 'drum_xstick', 'snare-drum'],
      ['Nepalese Hand Bells', 'bells', 'singing-bowl'],
      ['Impacts and Vinyl', 'fx', 'drum-machine'],
    ];
    for (const [title, name, picture] of cases) expect(pictureFor(title, name), title).toBe(picture);
  });

  it('keeps an organ an organ, whatever its stop imitates, and a bass clarinet a clarinet', () => {
    expect(pictureFor('Transistor Organ Trumpet', 'trumpet')).toBe('organ');
    expect(pictureFor('Transistor Organ Violin', 'violin')).toBe('organ');
    expect(pictureFor("Transistor Organ Bass 8'", 'bass')).toBe('organ');
    expect(pictureFor('Bass Clarinet', 'bass-clarinet')).toBe('clarinet');
    expect(pictureFor('Bass Flute', 'bass-flute')).toBe('flute');
    expect(pictureFor('Bass Trombone', 'bass-trombone')).toBe('trombone');
    expect(pictureFor('Concert Bass Drum', 'bass-drum')).toBe('bass-drum');
  });

  it("leaves one its words don't name to its family's picture", () => {
    expect(pictureFor('Finger Bass (5-string)', 'finger')).toBeNull();
    expect(pictureFor('Rock Kit', 'kit')).toBeNull();
    expect(pictureFor('Concert Grand (Close)', 'grand')).toBeNull();
    expect(pictureFor('Classical Guitar', 'nylon')).toBeNull();
    expect(pictureFor(undefined, 'wheezy')).toBeNull();
  });
});
