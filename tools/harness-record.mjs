// Adds what harness-check.mjs found (its --result files) to the public record HO[LO] reads before it offers a
// harness's update (packages/agent/src/harness/checks.ts). .github/workflows/harness-check.yml keeps the record on
// the harness-checks pre-release.
//
//   node --require ./packages/host/src/loader.cjs tools/harness-record.mjs <record.json> <HO[LO]'s version> <result.json>…
//
// A record that isn't there yet starts empty; one that can't be read stops this, so it's never started over.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { formatChecks, parseChecks } from '../packages/agent/src/harness/checks.ts';

/** The newest versions of each harness kept, and the newest of HO[LO]'s for each. */
const VERSIONS_MOST = 40;
const HOLOS_MOST = 12;

/** The last `most` of an object's entries, in the order they were added. */
const last = (entries, most) => Object.fromEntries(Object.entries(entries).slice(-most));

/** `checks` with `results` in it, found with HO[LO] `holo`: a version checked again moves to the end. */
export function addResults(checks, holo, results) {
  const next = structuredClone(checks);
  for (const { harness, version, works } of results) {
    const { [version]: known = {}, ...others } = next[harness] ?? {};
    const { [holo]: _before, ...earlier } = known;
    next[harness] = last({ ...others, [version]: last({ ...earlier, [holo]: works }, HOLOS_MOST) }, VERSIONS_MOST);
  }
  return next;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [file, holo, ...found] = process.argv.slice(2);
  if (!file || !/^\d+\.\d+\.\d+$/.test(holo ?? '') || !found.length) {
    console.error('Usage: node tools/harness-record.mjs <record.json> <HO[LO] version> <result.json>…');
    process.exit(2);
  }
  const before = existsSync(file) ? parseChecks(readFileSync(file, 'utf8')) : {};
  if (!before) throw new Error(`${file} can't be read as a record`);
  const results = found.map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const text = formatChecks(addResults(before, holo, results), new Date());
  // (read back as HO[LO] reads it: what it would leave out must not be published as if it were there)
  const read = parseChecks(text);
  for (const r of results)
    if (read?.[r.harness]?.[r.version]?.[holo] !== r.works) throw new Error(`Not kept: ${JSON.stringify(r)}`);
  writeFileSync(file, text);
  console.log(text);
}
