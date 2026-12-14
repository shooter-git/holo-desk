// `node tools/shipped-check.mjs <bundle folder>`: the engine a release's bundle ships for experiences
// (packages/music/shipped, tools/bundle.mjs) is the one this checkout pins at the same commit. A project
// set up by the bundle's own `holo init`, run as an installed copy runs it (this Node and the bundle's
// loader: no git, no pnpm, no rolldown), and one set up by this checkout's are compared file for file,
// byte for byte: one with no songs yet, and one whose song plays a pack (its map fetched from HO[LO] Packs,
// as `holo init` fetches it); those are set up --public, whose files are all the project's. A private one
// (the default) has its engine compared, in .holo/engine (its own repository's commits and its id differ
// from one setup to the next). And from the bundle: `holo update-engine` finds the project on its engine,
// and --ref is refused (it needs a checkout).
//
// The release workflow runs it before a release's files are attached; CI on each pull request. Run it from
// the checkout the bundle was built from, with its dependencies installed. Exits 1 if any check fails.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject, newRegion, newTrack, PPQ } from '../packages/session/src/index.ts';

const bundle = resolve(process.argv[2] ?? '');
const loader = join(bundle, 'packages', 'host', 'src', 'loader.cjs');
if (!process.argv[2] || !existsSync(loader)) {
  console.error('Usage: node tools/shipped-check.mjs <bundle folder> (one with packages/host/src/loader.cjs)');
  process.exit(2);
}
const root = resolve(import.meta.dirname, '..');
const release = JSON.parse(readFileSync(join(bundle, 'release.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'holo-shipped-check-'));
let failed = 0;

const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) {
    failed++;
    if (detail) console.log(detail.trim().replace(/^/gm, '     | '));
  }
  return ok;
};

/** `holo …` from the bundle (as an installed copy runs it) or from this checkout, each with a data folder of its own. */
function holo(from, ...args) {
  const cli =
    from === 'bundle'
      ? ['--require', loader, join(bundle, 'packages', 'cli', 'src', 'main.ts')]
      : [join(root, 'packages', 'cli', 'src', 'main.ts')];
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...cli, ...args], {
    cwd: work,
    env: { ...process.env, HOLO_DATA_DIR: join(work, `data-${from}`), HOLO_CREATIONS_DIR: '' },
    encoding: 'utf8',
  });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** Every file under a folder, relative to it, sorted. */
function files(dir, rel = '') {
  const out = [];
  for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...files(dir, path));
    else out.push(path);
  }
  return out.sort();
}

/** What differs between two folders: files only one has, and files whose bytes differ. */
function differences(a, b) {
  const fa = files(a);
  const fb = files(b);
  const out = [];
  for (const f of fa) if (!fb.includes(f)) out.push(`only from the checkout: ${f}`);
  for (const f of fb) if (!fa.includes(f)) out.push(`only from the bundle: ${f}`);
  for (const f of fa.filter((x) => fb.includes(x)))
    if (!readFileSync(join(a, f)).equals(readFileSync(join(b, f)))) out.push(`differs: ${f}`);
  return { count: fa.length, out };
}

/** A project set up by the checkout and by the bundle (with `songs` in it first), compared. */
function same(name, what, songs = {}) {
  const dirs = {};
  for (const from of ['checkout', 'bundle']) {
    const dir = join(work, from, name);
    mkdirSync(join(dir, 'music', 'sessions'), { recursive: true });
    for (const [piece, song] of Object.entries(songs))
      writeFileSync(join(dir, 'music', 'sessions', `${piece}.holo.json`), JSON.stringify(song));
    const r = holo(from, 'init', dir, '--public', '--title', 'Shipped Check');
    if (!check(r.code === 0, `holo init --public from the ${from}: ${what}`, r.out)) return null;
    dirs[from] = dir;
  }
  const { count, out } = differences(dirs.checkout, dirs.bundle);
  check(out.length === 0, `the same ${count} files, byte for byte: ${what}`, out.join('\n'));
  return dirs.bundle;
}

try {
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!check(release.commit === head, `the bundle is this checkout's commit (${head.slice(0, 12)})`)) {
    throw new Error(`the bundle is ${release.commit}: check it from that commit's checkout`);
  }
  const shipped = JSON.parse(readFileSync(join(bundle, 'packages', 'music', 'shipped', 'engine.json'), 'utf8'));
  check(
    shipped.commit === head,
    `it ships the engine pinned at that commit (${shipped.engine.version}+${shipped.engine.commit?.slice(0, 7)})`,
  );

  // a project with no songs yet
  const empty = same('quiet-game', 'a project with no songs yet');
  // a project whose song plays a pack: its map fetched and pinned, as the checkout pins it
  const lock = JSON.parse(readFileSync(join(root, 'packs.lock.json'), 'utf8'));
  const pack = Object.keys(lock.packs).sort()[0];
  const song = newProject('One bar');
  const track = newTrack('Keys', { type: 'sampler', pack, name: 'any' }, '#fff');
  track.regions = [{ ...newRegion(0, PPQ * 4, ''), notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
  song.tracks = [track];
  const played = same('loud-game', `a project whose song plays a pack (${pack})`, { 'one-bar': song });
  if (played) {
    const engine = JSON.parse(readFileSync(join(played, 'holo.creation.json'), 'utf8')).engine;
    check(engine.pinned?.includes(pack), `${pack} is pinned (${engine.pinned?.join(', ') || 'nothing'})`);
  }

  // a private project, as `holo init` sets one up by default: the engine pinned in its .holo/
  const engines = {};
  for (const from of ['checkout', 'bundle']) {
    const dir = join(work, from, 'hidden-game');
    const r = holo(
      from,
      'init',
      dir,
      '--title',
      'Shipped Check',
      '--author',
      'Shipped Check <check@example.com>',
      '--no-lfs',
    );
    if (check(r.code === 0, `holo init from the ${from}: a private project (the default)`, r.out))
      engines[from] = join(dir, '.holo', 'engine');
  }
  if (engines.checkout && engines.bundle) {
    const { count, out } = differences(engines.checkout, engines.bundle);
    check(
      out.length === 0,
      `the same ${count} files in .holo/engine, byte for byte: a private project`,
      out.join('\n'),
    );
  }

  // from the bundle: the project is on its engine already, and --ref needs a checkout
  if (empty) {
    const r = holo('bundle', 'update-engine', empty);
    check(
      r.code === 0 && /nothing to do/.test(r.out),
      'holo update-engine from the bundle: on this engine already',
      r.out,
    );
  }
  const elsewhere = join(work, 'bundle', 'ref-game');
  const r = holo('bundle', 'init', elsewhere, '--ref', 'HEAD');
  check(
    r.code !== 0 && /--ref needs a checkout/.test(r.out) && !existsSync(elsewhere),
    'holo init --ref from the bundle is refused, and makes nothing',
    r.out,
  );
} catch (err) {
  check(false, `stopped: ${err instanceof Error ? err.message : err}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
