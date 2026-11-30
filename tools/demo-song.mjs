// `node tools/demo-song.mjs`: "Night Window", HO[LO] Desk's own demo song (apps/server/src/demo-song.ts),
// into the studio (or updated there). It's what the README's pictures and the app's icons show; an
// installed copy has it from its first start.
//
//   node tools/demo-song.mjs [--url http://127.0.0.1:47800]
import { demoSong, DEMO_ID as ID } from '../apps/server/src/demo-song.ts';

const args = process.argv.slice(2);
const at = args.indexOf('--url');
const base = (at >= 0 ? args[at + 1] : (process.env.HOLO_URL ?? 'http://127.0.0.1:47800')).replace(/\/$/, '');

const song = demoSong();

async function call(path, init) {
  const res = await fetch(`${base}${path}`, { headers: { 'content-type': 'application/json' }, ...init });
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const there = await fetch(`${base}/api/projects/${ID}`);
if (there.ok) {
  const current = await there.json();
  const doc = { ...song, revision: current.revision, created: current.created };
  const saved = await call(`/api/projects/${ID}`, {
    method: 'PUT',
    body: JSON.stringify({ doc, baseRevision: current.revision, author: 'demo-song' }),
  });
  console.log(`Updated "${song.title}" (${ID}, revision ${saved.revision})`);
} else {
  const saved = await call('/api/projects', { method: 'POST', body: JSON.stringify({ doc: song }) });
  console.log(`Added "${song.title}" (${saved.id})`);
}
