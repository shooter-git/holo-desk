import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentRoot } from '../src/harness/workspace.ts';

describe('where the agent’s workspaces are', () => {
  it('is an installed copy’s own folder when it names one (HOLO_AGENT_DIR), else the user’s cache', () => {
    const own = join('/', 'srv', 'holo', 'agent');
    expect(agentRoot({ HOLO_AGENT_DIR: own, HOME: '/u/jane' })).toBe(own);
    expect(agentRoot({ HOME: join('/', 'u', 'jane') })).toBe(join('/', 'u', 'jane', '.cache', 'holo', 'agent'));
    expect(agentRoot({ XDG_CACHE_HOME: join('/', 'c'), HOME: '/u/jane' })).toBe(join('/', 'c', 'holo', 'agent'));
    // a folder that isn't absolute (or is empty) isn't one: the cache, as before
    expect(agentRoot({ HOLO_AGENT_DIR: 'agent', HOME: join('/', 'u', 'jane') })).toBe(
      join('/', 'u', 'jane', '.cache', 'holo', 'agent'),
    );
    expect(agentRoot({ HOLO_AGENT_DIR: ' ', HOME: join('/', 'u', 'jane') })).toBe(
      join('/', 'u', 'jane', '.cache', 'holo', 'agent'),
    );
  });
});
