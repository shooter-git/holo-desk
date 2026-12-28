# Contributing

Thank you for helping make HO[LO] Desk better. Issues and pull requests are welcome.

## Getting set up

```bash
pnpm install
cp .env.example .env
git config core.hooksPath .githooks   # the secrets check before each commit
pnpm dev
```

## Before you open a pull request

```bash
pnpm lint && pnpm typecheck && pnpm test
```

- Keep each pull request to one change, and say what it changes for someone using the studio.
- The audio thread (`apps/web/src/audio/worklet`) must never allocate or wait while audio runs.
  Prefer preallocated buffers; measure before and after any change to it.
- New plugin parameters go in `packages/session/src/plugins.ts`, so the engine, the plugin windows,
  the command line and the AI read the same ranges.
- A new stock plugin or built-in synth is tried by `pnpm test` as an agent would use it
  (`apps/server/test/agents-use-everything.test.ts`): the agent's tools and the `holo` program put it
  on a track, set it from its lowest to its highest, give it each preset and a side chain, and the
  engine's render of that song is checked. It reads the tables, so it needs nothing added for a new
  plugin, unless the plugin takes a side chain (a line saying what to give it) or only shows readings.
- Changes to the session format need a version bump and a migration in `validate.ts`: creations keep
  session files in their own repositories.
- UI changes should work with a mouse, a pen and a finger, on desktop, tablet and phone (portrait and
  landscape). `pnpm build && pnpm ui:check` opens the studio at each of those sizes in a browser and
  says what's cut off, covered or out of line (it needs Playwright: see the top of
  `tools/ui-check.mjs`); CI runs it too.
- Changes to the agent (the bar's requests, the runner, an adapter, the job's routes) should pass
  `pnpm build && pnpm agent:check`: a request typed in a real browser, carried out by the real runner
  and tools with a stand-in for the harnesses, so it needs no sign-in (`docs/agent-harnesses.md`, "The
  stand-in harness"); CI runs it too. A behaviour it doesn't cover yet gets a scenario there.
- [HO[LO] Packs](https://github.com/shooter-git/holo-packs) checks every pack with this repository's own
  modules, by their paths, and CI runs that check here (`node ../holo-packs/tools/check.mjs`, with the two
  checkouts side by side). If you move or rename something it uses, change its check first, to find it in
  either place, then move it here.

## Releases

A release is a tag `vX.Y.Z` on a commit of `main` whose version (in every `package.json` and the server's
`app.ts`) is `X.Y.Z`. Publish it as not the latest; the release workflow makes it the latest:

```sh
gh release create vX.Y.Z --target <commit> --title "HO[LO] Desk vX.Y.Z" --notes-file notes.md --latest=false
```

Publishing builds the Docker image (`image.yml`) and HO[LO] Engine's downloads (`engine.yml`), as before.
`release.yml` attaches what installed copies install and update from (the bundle, `holo-release.json`, the
one-line installers `install.ps1` and `install.sh`, HO[LO] Engine's own `install-engine.ps1` and
`install-engine.sh`, `SHA256SUMS`), installs and runs them on Linux, Windows
and macOS (by the one-liners themselves on Windows and Linux), and only then marks the release as the latest.
Installed copies look at `releases/latest/download/`, so they never see a release before its files are
there and checked. If that workflow fails, fix it and run it again for the tag (Actions → Release files →
Run workflow).

## Commits

Commits are signed off with GitHub's private noreply address, never a personal one; the pre-commit
hook checks. Don't commit secrets, `.env`, sample audio or anything from `data/`.

New sample packs, and changes to one, go to [HO[LO] Packs](https://github.com/shooter-git/holo-packs)
(its README says how to add one). Then `pnpm packs lock` here pins its new commit, in a change of its own.

By contributing you agree that your contributions are licensed under the MIT license.
