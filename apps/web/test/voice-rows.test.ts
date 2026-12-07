/**
 * Settings › Agent › Voice's lines through HO[LO]'s own engine's life (not set up → Set up → downloading →
 * stopped part way → Carry on → ready; can't run there) and a service's (no key → Add a key → its key, it
 * can be picked → the one in use); and the runner gone or too old to have speech to text.
 */
import { describe, expect, it } from 'vitest';
import type { SpeechView } from '../src/app/speech.ts';
import { voiceProblem, voiceRows } from '../src/ui/voice-rows.ts';

const VIEW: SpeechView = {
  engine: 'host',
  runner: 'here',
  state: { state: 'absent', bytes: 0 },
  engineInfo: { name: 'sherpa-onnx', version: '2.0.3' },
  model: { id: 'parakeet-tdt-0.6b-v3-int8', name: 'Parakeet TDT 0.6B v3' },
  sizes: { download: 702_000_000, disk: 900_000_000 },
  memory: 16 * 1024 ** 3,
  keys: {},
  keysWelcome: true,
};
const rows = (v: Partial<SpeechView> = {}) => voiceRows({ ...VIEW, ...v });

describe('HO[LO]’s own engine’s line', () => {
  it('offers Set up, saying what it downloads, and what it is when opened', () => {
    const [host] = rows();
    expect(host).toMatchObject({ id: 'host', name: 'On this computer', chosen: true, pickable: true });
    expect(host?.end).toEqual({ kind: 'action', action: 'install', label: 'Set up' });
    expect(host?.about).toEqual([
      'Parakeet TDT 0.6B v3 on sherpa-onnx 2.0.3: 25 European languages. What’s said is written out on HO[LO]’s computer, and goes nowhere else.',
      'Set up downloads about 702 MB to HO[LO]’s computer, once.',
    ]);
  });

  it('says how far it has got while it downloads, and what it is fetching', () => {
    const [host] = rows({
      state: { state: 'installing', done: 351_000_000, total: 702_000_000, line: 'Downloading the speech model' },
    });
    expect(host?.end).toEqual({ kind: 'progress', fraction: 0.5, text: '50%' });
    expect(host?.note).toEqual({ text: 'Downloading the speech model' });
    // (nothing known of its size yet: nothing done)
    const [starting] = rows({ state: { state: 'installing', done: 0, total: 0, line: 'Starting' } });
    expect(starting?.end).toEqual({ kind: 'progress', fraction: 0, text: '0%' });
  });

  it('offers to carry on a download stopped part way, and says why the last one failed', () => {
    const [host] = rows({
      state: { state: 'absent', bytes: 210_000_000 },
      error: 'The install was stopped: it carries on from there next time',
    });
    expect(host?.end).toEqual({ kind: 'action', action: 'install', label: 'Carry on' });
    expect(host?.about[1]).toBe('210 MB of 702 MB downloaded so far: Carry on fetches the rest.');
    expect(host?.note).toEqual({ text: 'The install was stopped: it carries on from there next time', error: true });
  });

  it('says Ready, and how much room it takes, once set up', () => {
    const [host] = rows({ state: { state: 'ready', bytes: 912_000_000 } });
    expect(host?.end).toEqual({ kind: 'text', text: 'Ready' });
    expect(host?.about[1]).toBe('912 MB on HO[LO]’s computer.');
    expect(host?.note).toBeUndefined();
  });

  it('can’t be picked where it can’t run, and says why', () => {
    const [host] = rows({
      engine: 'openai',
      keys: { openai: { ends: 'T7mQ' } },
      state: { state: 'unsupported', why: 'There is no speech engine for this computer’s system (linux-riscv64)' },
    });
    expect(host).toMatchObject({ pickable: false, why: 'It can’t run on HO[LO]’s computer' });
    expect(host?.end).toEqual({ kind: 'text', text: 'Can’t run here' });
    expect(host?.note?.text).toBe('There is no speech engine for this computer’s system (linux-riscv64).');
  });

  it('says how much memory it holds on a computer with little', () => {
    const [host] = rows({ memory: 2 * 1024 ** 3 });
    expect(host?.about.at(-1)).toBe(
      'HO[LO]’s computer has 2.0 GB of memory: the engine holds about 1 GB while it writes out words.',
    );
    expect(rows()[0]?.about.join(' ')).not.toMatch(/memory/);
  });
});

describe('a service’s line', () => {
  it('offers to add a key, and can’t be picked without one', () => {
    const [, openai, elevenlabs] = rows();
    expect(openai).toMatchObject({
      id: 'openai',
      name: 'OpenAI',
      chosen: false,
      pickable: false,
      why: 'Add a key first',
    });
    expect(openai?.end).toEqual({ kind: 'action', action: 'add-key', label: 'Add a key' });
    expect(elevenlabs?.end).toEqual({ kind: 'action', action: 'add-key', label: 'Add a key' });
    // opened: what it is and does, and what's sent to it
    expect(openai?.about[1]).toBe(
      'Sent to OpenAI: the spoken parts of a voice request, and each melody, a stretch at a time.',
    );
    expect(elevenlabs?.about).toEqual([
      'Scribe v3. Writes out each word with its time, and marks humming as such.',
      'Sent to ElevenLabs: the whole of a voice request’s take.',
    ]);
  });

  it('says its key by its last four characters, and can be picked, or is the one in use', () => {
    const [host, openai, elevenlabs] = rows({ engine: 'elevenlabs', keys: { elevenlabs: { ends: 'b3c9' } } });
    expect(host?.chosen).toBe(false);
    expect(openai?.chosen).toBe(false);
    expect(elevenlabs).toMatchObject({ chosen: true, pickable: true, key: 'b3c9' });
    expect(elevenlabs?.why).toBeUndefined();
    expect(elevenlabs?.end).toEqual({ kind: 'text', text: 'API key …b3c9' });
  });
});

describe('the runner', () => {
  it('can’t pick anything without it, and says to start it, or restart one too old', () => {
    const away = rows({ runner: 'none', state: null, keys: { openai: { ends: 'T7mQ' } } });
    expect(away.map((r) => r.pickable)).toEqual([false, false, false]);
    expect(away[0]).toMatchObject({ why: 'The runner isn’t connected', end: null });
    expect(voiceProblem({ ...VIEW, runner: 'none' })).toBe(
      'The runner on HO[LO]’s computer isn’t connected: start it (holo runner).',
    );
    expect(voiceProblem({ ...VIEW, runner: 'old' })).toBe(
      'The runner on HO[LO]’s computer is older than voice requests: restart it.',
    );
    expect(voiceProblem(VIEW)).toBeNull();
  });

  it('says it is looking while the runner hasn’t said where the engine stands', () => {
    expect(rows({ state: null })[0]?.end).toEqual({ kind: 'text', text: 'Looking…' });
  });
});
