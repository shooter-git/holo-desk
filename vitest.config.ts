import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tools/test/**/*.test.ts'],
    // Several engine tests (renders, every preset, a plugin at its extremes) take 1–3 s here and two or three
    // times that on a busy CI runner, past vitest's default 5 s. A test that hangs still fails, after 15 s.
    testTimeout: 15_000,
  },
});
