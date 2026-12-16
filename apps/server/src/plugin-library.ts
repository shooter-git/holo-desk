/**
 * What HO[LO] keeps of installed plugins beyond a song: named sounds, and profiles.
 *
 * - **Sounds** (`data/plugin-sounds/<plugin>/<snd_id>.hpst`, with `index.json`): a plugin's state kept
 *   under a name, from a song (the state the song keeps now), to use in any song: it's copied into that
 *   song as a state file of its own, which the song then points at.
 * - **Profiles** (`data/plugin-profiles/<plugin>.json`): what's known of one plugin, written by you or
 *   the agent, never shipped: its macros' names (parameters by their place), its outputs' names,
 *   whether it must render in real time, and notes. HO[LO]'s window for it and the agent use them.
 *
 * A plugin is named by its format and id, the folder by their sha256 (an id may have any characters).
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { decodeState, newId, STATE_ID } from '@holo/session';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { noteRender } from './host-renders.ts';
import { statePath } from './plugin-states.ts';

const SOUND_ID = /^snd_[a-z0-9]+$/;
const FORMAT = /^[a-z0-9-]{1,16}$/;

export interface PluginSound {
  id: string;
  name: string;
  format: string;
  uid: string;
  plugin: string;
  saved: string;
  bytes: number;
}

export interface PluginProfile {
  format: string;
  uid: string;
  name?: string;
  /** Macros: a parameter's place in the plugin's list, and the name to know it by. */
  macros?: Record<string, string>;
  /** Its outputs after the first: a pair's number (1: the second pair) and its name. */
  outputs?: Record<string, string>;
  /** It must render in real time (it says so, or behaves so). */
  realtime?: boolean;
  notes?: string;
}

export interface PluginLibraryDeps {
  dataDir: string;
  audioDir: (project: string) => string;
  exists: (project: string) => boolean;
  sendFile: (reply: FastifyReply, path: string, type: string, cacheControl: string) => unknown;
}

const folderOf = (format: string, uid: string) =>
  createHash('sha256').update(`${format}\n${uid}`).digest('hex').slice(0, 24);

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = Array.from(v, (c) => (c < ' ' ? ' ' : c))
    .join('')
    .trim();
  return t && t.length <= max ? t : null;
}

/** A profile as it may be kept: what's said of it checked, the rest left out. */
export function parseProfile(format: string, uid: string, v: unknown): PluginProfile {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const names = (x: unknown, max: number): Record<string, string> | undefined => {
    if (!x || typeof x !== 'object') return undefined;
    const out: Record<string, string> = {};
    for (const [k, n] of Object.entries(x as Record<string, unknown>).slice(0, max)) {
      const name = text(n, 60);
      if (/^\d{1,5}$/.test(k) && name) out[k] = name;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const macros = names(o.macros, 64);
  const outputs = names(o.outputs, 32);
  const name = text(o.name, 120);
  const notes = text(o.notes, 2000);
  return {
    format,
    uid,
    ...(name ? { name } : {}),
    ...(macros ? { macros } : {}),
    ...(outputs ? { outputs } : {}),
    ...(o.realtime === true ? { realtime: true } : {}),
    ...(notes ? { notes } : {}),
  };
}

export class PluginLibrary {
  private readonly deps: PluginLibraryDeps;
  constructor(deps: PluginLibraryDeps) {
    this.deps = deps;
  }

  private soundsDir(format: string, uid: string): string {
    return join(this.deps.dataDir, 'plugin-sounds', folderOf(format, uid));
  }

  private index(dir: string): PluginSound[] {
    try {
      return JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as PluginSound[];
    } catch {
      return [];
    }
  }

  private saveIndex(dir: string, list: PluginSound[]): void {
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.index.${process.pid}.tmp`);
    writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`);
    renameSync(tmp, join(dir, 'index.json'));
  }

  sounds(format: string, uid: string): PluginSound[] {
    return this.index(this.soundsDir(format, uid));
  }

  /** A sound by its id, wherever it is (the plugin it's of said by the caller, as its folder is). */
  sound(format: string, uid: string, id: string): { sound: PluginSound; path: string } | null {
    if (!SOUND_ID.test(id)) return null;
    const dir = this.soundsDir(format, uid);
    const sound = this.index(dir).find((s) => s.id === id);
    const path = join(dir, `${id}.hpst`);
    return sound && existsSync(path) ? { sound, path } : null;
  }

  /**
   * A song's state kept as a sound, under a name (a name used already: the sound is that one, kept
   * anew). Throws, saying why, when the state isn't the song's or can't be read.
   */
  keep(project: string, file: string, name: string): PluginSound {
    const from = statePath(this.deps.audioDir(project), file);
    if (!from) throw Object.assign(new Error('No such state in that song'), { statusCode: 404 });
    const got = decodeState(readFileSync(from) as unknown as Uint8Array);
    if (!got) throw Object.assign(new Error('That isn’t a plugin’s state'), { statusCode: 400 });
    const { format, uid } = got.header;
    if (!FORMAT.test(format) || typeof uid !== 'string' || !uid)
      throw Object.assign(new Error('That state doesn’t say its plugin'), { statusCode: 400 });
    const dir = this.soundsDir(format, uid);
    mkdirSync(dir, { recursive: true });
    const list = this.index(dir);
    const same = list.find((s) => s.name.toLowerCase() === name.toLowerCase());
    const id = same?.id ?? newId('snd');
    copyFileSync(from, join(dir, `.${id}.part`));
    renameSync(join(dir, `.${id}.part`), join(dir, `${id}.hpst`));
    const sound: PluginSound = {
      id,
      name,
      format,
      uid,
      plugin: got.header.name,
      saved: new Date().toISOString(),
      bytes: statSync(join(dir, `${id}.hpst`)).size,
    };
    this.saveIndex(dir, [...list.filter((s) => s.id !== id), sound]);
    return sound;
  }

  /** A sound copied into a song as a state file of its own: what the song then points at. */
  use(format: string, uid: string, id: string, project: string): { file: string; sha256: string; bytes: number } {
    const found = this.sound(format, uid, id);
    if (!found) throw Object.assign(new Error('No such sound'), { statusCode: 404 });
    if (!this.deps.exists(project)) throw Object.assign(new Error('No such project'), { statusCode: 404 });
    const bytes = readFileSync(found.path);
    const got = decodeState(bytes as unknown as Uint8Array);
    if (!got) throw Object.assign(new Error('That sound can’t be read'), { statusCode: 500 });
    const dir = this.deps.audioDir(project);
    mkdirSync(dir, { recursive: true });
    const file = newId('pst');
    writeFileSync(join(dir, `.${file}.part`), bytes);
    renameSync(join(dir, `.${file}.part`), join(dir, `${file}.hpst`));
    noteRender(this.deps.dataDir, project, file);
    // (the plugin's own bytes, as a song's state's sha256 is of them)
    return { file, sha256: createHash('sha256').update(got.state).digest('hex'), bytes: got.state.length };
  }

  forget(format: string, uid: string, id: string): boolean {
    const found = this.sound(format, uid, id);
    if (!found) return false;
    const dir = this.soundsDir(format, uid);
    rmSync(found.path, { force: true });
    this.saveIndex(
      dir,
      this.index(dir).filter((s) => s.id !== id),
    );
    return true;
  }

  private profilePath(format: string, uid: string): string {
    return join(this.deps.dataDir, 'plugin-profiles', `${folderOf(format, uid)}.json`);
  }

  profile(format: string, uid: string): PluginProfile | null {
    try {
      return parseProfile(format, uid, JSON.parse(readFileSync(this.profilePath(format, uid), 'utf8')));
    } catch {
      return null;
    }
  }

  setProfile(format: string, uid: string, v: unknown): PluginProfile {
    const p = parseProfile(format, uid, v);
    const path = this.profilePath(format, uid);
    mkdirSync(join(this.deps.dataDir, 'plugin-profiles'), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(p, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
    return p;
  }
}

/** The routes: a plugin is said by its format and id in the query (`?format=&uid=`). */
export function pluginLibraryRoutes(app: FastifyInstance, lib: PluginLibrary): void {
  const plugin = (q: Record<string, unknown>) => {
    const format = typeof q.format === 'string' && FORMAT.test(q.format) ? q.format : null;
    const uid = typeof q.uid === 'string' && q.uid.length > 0 && q.uid.length <= 300 ? q.uid : null;
    if (!format || !uid) throw Object.assign(new Error('Which plugin: format and uid'), { statusCode: 400 });
    return { format, uid };
  };
  const fail = (reply: FastifyReply, err: unknown) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
  };

  app.get('/api/plugin-sounds', async (req, reply) => {
    try {
      const { format, uid } = plugin(req.query as Record<string, unknown>);
      return { sounds: lib.sounds(format, uid) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // a song's state kept as a sound: { project, file, name }
  app.post('/api/plugin-sounds', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = text(b.name, 80);
    const project = typeof b.project === 'string' ? b.project : '';
    const file = typeof b.file === 'string' && STATE_ID.test(b.file) ? b.file : '';
    if (!name || !project || !file) return reply.code(400).send({ error: 'A song, its state file and a name' });
    try {
      return reply.code(201).send(lib.keep(project, file, name));
    } catch (err) {
      return fail(reply, err);
    }
  });

  // a sound into a song: { project } → the state file it is there
  app.post<{ Params: { id: string } }>('/api/plugin-sounds/:id/use', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const { format, uid } = plugin(req.query as Record<string, unknown>);
      return lib.use(format, uid, req.params.id, typeof b.project === 'string' ? b.project : '');
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/plugin-sounds/:id', async (req, reply) => {
    try {
      const { format, uid } = plugin(req.query as Record<string, unknown>);
      return lib.forget(format, uid, req.params.id) ? { ok: true } : reply.code(404).send({ error: 'No such sound' });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/plugin-profiles', async (req, reply) => {
    try {
      const { format, uid } = plugin(req.query as Record<string, unknown>);
      return { profile: lib.profile(format, uid) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/plugin-profiles', async (req, reply) => {
    try {
      const { format, uid } = plugin(req.query as Record<string, unknown>);
      return { profile: lib.setProfile(format, uid, req.body) };
    } catch (err) {
      return fail(reply, err);
    }
  });
}
