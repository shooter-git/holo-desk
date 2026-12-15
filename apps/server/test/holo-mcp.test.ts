/**
 * `holo mcp` end to end: the program an MCP app starts, over stdio, in an experience's folder (here an
 * app's) that the HO[LO] it talks to has nothing of on its own disk. A scripted client does what a coding
 * agent in the experience's repository would: makes a piece for it (its file written into its folder by
 * holo mcp itself), writes it, loops it, reads it back, sends it, and can't reach a song that isn't its.
 * The history says the app made the changes; nothing is written in the home folder.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const work = mkdtempSync(join(tmpdir(), 'holo-mcp-e2e-'));
/** The studio's own creations folder: the experience isn't in it. */
const creations = join(work, 'creations');
const experience = join(work, 'laptop', 'tide-clock');
const home = join(work, 'home');

type Msg = Record<string, unknown>;
type CallResult = { content: { type: string; text: string }[]; isError?: boolean };

describe('holo mcp, started by an app', () => {
  let close: () => Promise<void> = async () => undefined;
  let base = '';
  let child: ChildProcessWithoutNullStreams;
  const lines: string[] = [];
  const stderr: string[] = [];
  const waiting = new Map<number, (m: Msg) => void>();
  let exited: Promise<number | null>;
  let n = 0;

  const request = (method: string, params?: unknown) =>
    new Promise<Msg>((ok, fail) => {
      const id = ++n;
      const timer = setTimeout(() => fail(new Error(`no answer to ${method}; stderr: ${stderr.join('')}`)), 30_000);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        ok(m);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  const tool = async (name: string, args: Record<string, unknown> = {}) =>
    ((await request('tools/call', { name, arguments: args })).result ?? {}) as CallResult;
  const say = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await tool(name, args);
    expect(r.isError, `${name}: ${r.content[0]?.text}`).toBeUndefined();
    return r.content[0]?.text ?? '';
  };

  beforeAll(async () => {
    // the experience (an app), its music kept with it, set up as holo init does
    mkdirSync(experience, { recursive: true });
    const { init } = await import('../../../packages/cli/src/experience.ts');
    await init(REPO, experience, { public: true, title: 'Tide Clock' }, () => undefined);
    mkdirSync(home, { recursive: true });
    const { app } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: creations,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: REPO,
      networkMidi: null,
    });
    close = () => app.close();
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    // a song of your own, which the experience's tools must not reach
    await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: newProject('Mine') } });

    child = spawn(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        join(REPO, 'packages/cli/src/main.ts'),
        'mcp',
        '--creation',
        experience,
      ],
      {
        env: { PATH: process.env.PATH ?? '', HOME: home, HOLO_URL: base },
        cwd: experience,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        lines.push(line);
        const msg = JSON.parse(line) as Msg;
        waiting.get(msg.id as number)?.(msg);
        waiting.delete(msg.id as number);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c: string) => stderr.push(c));
    exited = new Promise((ok) => child.on('exit', (code) => ok(code)));
  });

  afterAll(async () => {
    child?.kill();
    await close();
    rmSync(work, { recursive: true, force: true });
  });

  it('makes, writes and loops a piece for the experience, as the app that asked', async () => {
    const init = (await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'codex-mcp-client', version: '0.60.0' },
    })) as { result: { serverInfo: { name: string }; capabilities: Record<string, unknown>; instructions: string } };
    expect(init.result.serverInfo.name).toBe('holo');
    expect(init.result.capabilities).toHaveProperty('resources');
    expect(init.result.instructions).toContain('Only the songs of Tide Clock are reachable here');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const listed = ((await request('tools/list')).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(listed).toEqual(
      expect.arrayContaining(['songs_list', 'piece_new', 'piece_send', 'notes_write', 'looping', 'measure']),
    );

    expect(await say('songs_list')).toBe('Tide Clock has no songs yet: piece_new makes one.');
    const made = await say('piece_new', { title: 'Forest Explore', piece: 'forest_explore' });
    expect(made).toMatch(
      /^Made "Forest Explore" \[prj_\w+\] for Tide Clock: music\/sessions\/forest_explore\.holo\.json\. The tools work on it\./,
    );
    const id = /\[(prj_\w+)\]/.exec(made)?.[1] as string;
    const file = join(experience, 'music/sessions/forest_explore.holo.json');
    expect(existsSync(file)).toBe(true);
    const name = (JSON.parse(readFileSync(join(experience, 'holo.creation.json'), 'utf8')) as { name: string }).name;

    expect(await say('track_add', { name: 'Harp', instrument: 'synth:Soft Keys' })).toContain('Harp');
    expect(await say('notes_write', { track: 'Harp', at: '1', notes: 'D4:1 F4:1 A4:2 C5:4' })).toMatch(
      /^Wrote 4 notes on Harp, bar 1\. Saved, revision \d+\.$/,
    );
    expect(await say('looping', { start: '1', end: '3', tail: 2 })).toContain('Saved');
    // into the experience's folder, by holo mcp on its computer
    expect(await say('piece_send')).toContain(
      'Sent "Forest Explore" into Tide Clock: music/sessions/forest_explore.holo.json',
    );
    expect(readFileSync(file, 'utf8')).toContain('"Harp"');
    const shown = await say('song_show');
    expect(shown).toContain('"Forest Explore"');
    expect(shown).toContain('Harp');

    const score = (await request('resources/read', { uri: `holo://song/${id}/score` })).result as {
      contents: { text: string }[];
    };
    expect(score.contents[0]?.text).toContain('bar 1');
    const songs = await say('songs_list');
    expect(songs).toContain(`${id}  "Forest Explore"  (${name}/forest_explore)`);
    expect(songs).not.toContain('Mine');
    const mine = await tool('song_use', { song: 'Mine' });
    expect(mine).toEqual({
      content: [{ type: 'text', text: 'No song "Mine" among Tide Clock\'s songs: songs_list lists them' }],
      isError: true,
    });

    // the history says who changed it
    const history = (await (await fetch(`${base}/api/projects/${id}/history`)).json()) as { author: string }[];
    expect(history.map((h) => h.author)).toContain('Codex');
  }, 60_000);

  it('writes only JSON-RPC on stdout, nothing in the home folder, and ends when the app closes it', async () => {
    child.stdin.end();
    expect(await exited).toBe(0);
    expect(lines.length).toBeGreaterThan(8);
    for (const line of lines) expect((JSON.parse(line) as Msg).jsonrpc).toBe('2.0');
    expect(readdirSync(home)).toEqual([]);
  }, 30_000);
});
