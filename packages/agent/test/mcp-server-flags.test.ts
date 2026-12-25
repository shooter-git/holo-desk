import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mcpServer } from '../src/harness/workspace.ts';

const target = {
  node: '/opt/node/bin/node',
  repo: '/srv/holo',
  base: 'http://127.0.0.1:47800',
  job: 'j1',
  workspace: '/w',
  middleC: 'C4' as const,
};
const MCP = join('/srv/holo', 'packages', 'agent', 'src', 'mcp.ts');

describe('the MCP server a harness starts', () => {
  it('starts as before without preload flags (a checkout, the Docker image)', () => {
    expect(mcpServer(target).args).toEqual(['--disable-warning=ExperimentalWarning', MCP]);
    expect(mcpServer({ ...target, nodeFlags: [] }).args).toEqual(['--disable-warning=ExperimentalWarning', MCP]);
  });

  it('carries an installed copy’s loader first', () => {
    expect(mcpServer({ ...target, nodeFlags: ['--require', '/h/loader.cjs'] }).args).toEqual([
      '--require',
      '/h/loader.cjs',
      '--disable-warning=ExperimentalWarning',
      MCP,
    ]);
  });

  it('is told where to keep what’s compiled of it, when there’s somewhere', () => {
    const env = {
      HOLO_URL: target.base,
      HOLO_JOB: 'j1',
      HOLO_JOB_TOKEN_FILE: join('/w', '.holo-job'),
      HOLO_MIDDLE_C: 'C4',
    };
    expect(mcpServer(target).env).toEqual(env);
    expect(mcpServer({ ...target, env: {} }).env).toEqual(env);
    expect(mcpServer({ ...target, env: { NODE_COMPILE_CACHE: '/c' } }).env).toEqual({
      ...env,
      NODE_COMPILE_CACHE: '/c',
    });
  });
});
