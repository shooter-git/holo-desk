#!/usr/bin/env node
/**
 * Compiles the engine's SIMD kernel (packages/engine/wasm/kernel.ts, AssemblyScript) into
 * packages/engine/src/simd-kernel.ts, which is what the engine carries: run it after changing the
 * kernel, and commit both. The compiler is fetched for the run (pnpm dlx) at the version below, so
 * nothing else here depends on it; a test says when the two have come apart.
 *
 *   node tools/wasm.mjs
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMPILER = 'assemblyscript@0.28.21';
const engine = join(dirname(fileURLToPath(import.meta.url)), '../packages/engine');
const source = join(engine, 'wasm/kernel.ts');
const dir = mkdtempSync(join(tmpdir(), 'holo-wasm-'));
try {
  copyFileSync(source, join(dir, 'kernel.ts'));
  // (never --fast-math or relaxed SIMD: the numbers are the engine's, to the bit)
  const flags = ['-O3', '--noAssert', '--runtime', 'stub', '--enable', 'simd', '-o', 'kernel.wasm'];
  execFileSync('pnpm', [`--package=${COMPILER}`, 'dlx', 'asc', 'kernel.ts', ...flags], { cwd: dir, stdio: 'inherit' });
  const wasm = readFileSync(join(dir, 'kernel.wasm'));
  const hash = createHash('sha256').update(readFileSync(source)).digest('hex');
  const lines = wasm.toString('base64').match(/.{1,100}/g) ?? [];
  writeFileSync(
    join(engine, 'src/simd-kernel.ts'),
    `/**
 * The SIMD kernel, compiled from wasm/kernel.ts by \`node tools/wasm.mjs\` (${COMPILER}).
 * Generated: change the kernel, not this.
 */

/** sha256 of the kernel.ts it was compiled from. */
export const KERNEL_SOURCE = '${hash}';

/** The module, in base64. */
export const KERNEL =
${lines.map((l) => `  '${l}'`).join(' +\n')};
`,
  );
  console.log(`kernel: ${wasm.length} bytes`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
