/**
 * POST …/new-song: a request that starts a new song ("start a new song called Rain with piano and drums,
 * the tempo of this melody [melody 1]") hands the rest of itself on to it (`song_set` with `new`,
 * docs/agent.md "Starting a new song"). The song is made (an empty one, under its title, in the user's
 * own songs), the request's attachments are copied to it (a melody's `take` follows its copy), the
 * requester's studio opens it, and the rest of the request starts there as a request of its own, from the
 * same device: its conversation the new song's, its one step to undo there. The job that asked carries on
 * where it was, and ends saying so.
 *
 *   {title, request, attachments?}  → {project, title, job, opened}
 *
 * `attachments`: which of the request's to carry (all of them when left out). `opened`: the requester's
 * studio has the new song open (false when it's away: the request runs all the same, its changes saved
 * here, as a request whose song was left does).
 */
import { readFileSync } from 'node:fs';
import { bad, body, isObj, text } from '../check.ts';
import { Refusal } from '../jobs.ts';
import type { JobRoutes } from './index.ts';

const ATTACHMENT = /^att_[a-f0-9]{12}$/;

const newSong: JobRoutes = ({ app, J, forJob, own, attachments, live, jobs }) => {
  app.post(
    `${J}/new-song`,
    forJob(async (_req, _reply, job) => {
      const b = body(_req);
      const title = text(b.title, 'title', 200).trim();
      if (!title) throw bad('title is the new song’s name');
      const request = text(b.request, 'request', 4000).trim();
      if (!request) throw bad('request is what the new song’s request asks, in the user’s words');
      let carry = job.attachments;
      if (b.attachments !== undefined) {
        if (!Array.isArray(b.attachments) || b.attachments.some((a) => typeof a !== 'string' || !ATTACHMENT.test(a)))
          throw bad('attachments are the request’s attachment ids (att_…)');
        const unknown = (b.attachments as string[]).filter((a) => !job.attachments.includes(a));
        if (unknown.length) throw bad(`${unknown.join(', ')} isn’t one of this request’s attachments`);
        carry = b.attachments as string[];
      }
      const device = job.view.device;

      // the song: empty, under its title
      const made = await own('POST', '/api/projects', { title });
      if (made.statusCode !== 201) throw new Refusal(500, 'The new song couldn’t be made');
      const song = made.json() as { id: string; title: string };

      // the attachments, each a copy of its own on the new song; a melody's take follows its copy
      const copies = new Map<string, string>();
      for (const id of carry) {
        const a = attachments.get(id);
        const file = attachments.file(id);
        if (!a || !file || a.device !== device) continue;
        const copy = attachments.add(device, song.id, a.name, a.type, readFileSync(file));
        copies.set(id, copy.id);
      }
      for (const [from, to] of copies) {
        const meta = attachments.get(from)?.meta;
        if (meta === undefined || meta === null) continue;
        const melody = isObj(meta) && isObj(meta.melody) ? meta.melody : null;
        const take = melody && typeof melody.take === 'string' ? copies.get(melody.take) : undefined;
        attachments.setMeta(to, melody && take ? { ...meta, melody: { ...melody, take } } : meta);
      }

      // the requester's studio opens it (its most recently active one)
      let opened = false;
      const studio = live.studiosOf(device).sort((x, y) => (y.state?.updated ?? 0) - (x.state?.updated ?? 0))[0];
      if (studio) opened = (await live.request(studio, { type: 'open', project: song.id }, 15_000, true)).ok;

      // the rest of the request, its own, on the new song
      const started = await jobs.request(
        device,
        { project: song.id, text: request, attachments: [...copies.values()], preset: null },
        true,
      );
      return { project: song.id, title: song.title, job: started, opened };
    }),
  );
};

export default newSong;
