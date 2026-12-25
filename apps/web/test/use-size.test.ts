import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Just enough of React to run one hook as it does in development: the effects, then (StrictMode) their
// cleanups and the effects once more, with the same refs.
const react = vi.hoisted(() => {
  const cells: unknown[] = [];
  let effects: (() => unknown)[] = [];
  let at = 0;
  const kept = <T>(make: () => T): T => {
    if (!(at in cells)) cells[at] = make();
    return cells[at++] as T;
  };
  const effect = (fn: () => unknown) => {
    effects.push(fn);
  };
  return {
    hooks: {
      useRef: <T>(current: T) => kept(() => ({ current })),
      useState: <T>(first: T) => {
        const cell = kept(() => ({ value: first }));
        const set = (next: T | ((was: T) => T)) => {
          cell.value = typeof next === 'function' ? (next as (was: T) => T)(cell.value) : next;
        };
        return [cell.value, set];
      },
      useEffect: effect,
      useLayoutEffect: effect,
    },
    render<T>(hook: () => T): { value: T; effects: (() => unknown)[] } {
      at = 0;
      effects = [];
      return { value: hook(), effects };
    },
    forget: () => {
      cells.length = 0;
    },
  };
});
vi.mock('react', async (real) => ({ ...(await real<object>()), ...react.hooks }));

const { useSize } = await import('../src/ui/frame.ts');

describe('the size of a part of the page', () => {
  /** The observers still watching, by what each tells when it changes. */
  let watching: Set<() => void>;

  beforeEach(() => {
    react.forget();
    watching = new Set();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly tell: () => void;
        constructor(tell: () => void) {
          this.tell = tell;
        }
        observe() {
          watching.add(this.tell);
        }
        disconnect() {
          watching.delete(this.tell);
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const box = { w: 300, h: 100 };
  const ref = { current: { getBoundingClientRect: () => ({ width: box.w, height: box.h }) } as HTMLElement };
  const mount = (effects: (() => unknown)[]) =>
    effects.map((e) => e()).filter((c): c is () => void => typeof c === 'function');

  it('is still followed after React has unmounted and mounted it once more, as it does in development', () => {
    const { effects } = react.render(() => useSize(ref));
    for (const cleanup of mount(effects)) cleanup();
    expect(watching.size).toBe(0);
    const cleanups = mount(effects);
    expect(watching.size).toBe(1);
    box.w = 500;
    for (const tell of watching) tell();
    expect(react.render(() => useSize(ref)).value).toEqual({ w: 500, h: 100 });
    // and is let go for good when the part goes
    for (const cleanup of cleanups) cleanup();
    expect(watching.size).toBe(0);
  });

  it('is watched once, however often the part is drawn', () => {
    mount(react.render(() => useSize(ref)).effects);
    const [first] = watching;
    for (let i = 0; i < 3; i++) for (const e of react.render(() => useSize(ref)).effects.slice(0, 1)) e();
    expect([...watching]).toEqual([first]);
  });
});
