import { afterEach, describe, expect, it, vi } from 'vitest';

/** An element as movePlayhead uses one: its style, its classes, and the animations made on it. */
class Line {
  writes: string[] = [];
  red = false;
  animations: { keyframes: Keyframe[]; options: KeyframeAnimationOptions; paused: boolean; currentTime: number }[] = [];
  readonly style: { visibility: string; transform: string };
  readonly classList = {
    toggle: (_name: string, on: boolean) => {
      this.red = on;
    },
  };
  constructor() {
    const { writes } = this;
    let moved = '';
    this.style = {
      visibility: '',
      get transform() {
        return moved;
      },
      set transform(v: string) {
        moved = v;
        writes.push(v);
      },
    };
  }
  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const { writes } = this;
    let time = 0;
    const a = {
      keyframes,
      options,
      paused: false,
      pause() {
        a.paused = true;
      },
      get currentTime() {
        return time;
      },
      set currentTime(t: number) {
        time = t;
        writes.push(`at ${t}`);
      },
    };
    this.animations.push(a);
    return a;
  }
  /** Where it stands, in pixels, by whichever moves it: an animation's time is over the style. */
  get x(): number {
    const a = this.animations[0];
    if (!a) return Number.parseFloat(this.style.transform.slice('translateX('.length));
    const [from, to] = a.keyframes.map((k) => Number.parseFloat(String(k.transform).slice('translateX('.length)));
    return (from as number) + (((to as number) - (from as number)) * a.currentTime) / Number(a.options.duration);
  }
}

/** movePlayhead as a browser loads it. */
async function studio(navigator: object) {
  vi.resetModules();
  vi.stubGlobal('navigator', navigator);
  const { movePlayhead } = await import('../src/ui/frame.ts');
  return (el: Line, x: number, width = 900, rec = false) => movePlayhead(el as unknown as HTMLElement, x, width, rec);
}

describe('the playhead', () => {
  afterEach(() => vi.unstubAllGlobals());

  const browsers = [
    ['Chromium', { userAgentData: {} }],
    ['another browser', {}],
  ] as const;

  it.each(browsers)(
    'stands on every whole pixel exactly, a pixel left of its line, in %s',
    async (_name, navigator) => {
      const move = await studio(navigator);
      const el = new Line();
      for (const x of [0, 1, 33, 160, 899, 900, 5, 16383]) {
        move(el, x, 16383);
        expect(el.x).toBe(x - 1);
        expect(el.style.visibility).toBe('visible');
      }
    },
  );

  it.each(browsers)('hides outside its pane and comes back, red while recording, in %s', async (_name, navigator) => {
    const move = await studio(navigator);
    const el = new Line();
    move(el, 900);
    expect([el.style.visibility, el.red]).toEqual(['visible', false]);
    move(el, 901);
    expect(el.style.visibility).toBe('hidden');
    move(el, -1);
    expect(el.style.visibility).toBe('hidden');
    move(el, 40, 900, true);
    expect([el.style.visibility, el.x, el.red]).toEqual(['visible', 39, true]);
    move(el, 41, 900, false);
    expect([el.x, el.red]).toEqual([40, false]);
  });

  it.each(browsers)('writes nothing for a frame that leaves it where it was, in %s', async (_name, navigator) => {
    const move = await studio(navigator);
    const el = new Line();
    for (const x of [10, 10, 11, 11, 950, 960, 11]) move(el, x);
    expect(el.writes).toHaveLength(3);
  });

  it('is moved in Chromium by the time of one paused animation, never by its style', async () => {
    const move = await studio({ userAgentData: {} });
    const [el, other] = [new Line(), new Line()];
    for (let x = 0; x < 50; x++) move(el, x);
    move(other, 7);
    expect(el.style.transform).toBe('');
    expect(el.animations).toHaveLength(1);
    expect(el.animations[0]).toMatchObject({ paused: true, currentTime: 49, options: { fill: 'both' } });
    expect(other.animations).toHaveLength(1);
  });

  it('is moved by its style, as it always was, in every other browser', async () => {
    const move = await studio({});
    const el = new Line();
    move(el, 33);
    move(el, 34);
    expect(el.animations).toHaveLength(0);
    expect(el.writes).toEqual(['translateX(32px)', 'translateX(33px)']);
  });
});
