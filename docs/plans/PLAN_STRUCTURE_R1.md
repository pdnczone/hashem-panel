# Plan: structure pass R1

Goal: make the code easier to navigate and test **without changing behaviour**.
Nothing a running server can see may change: HTTP routes and JSON, CLI commands,
state files, systemd unit names, `hashem.sh` and `install.sh` URLs.

Source: Matt Pocock's `improve-codebase-architecture` review (2026-12-11).

## Rules for every phase

1. **Behaviour-preserving.** No feature, no fix, no renamed state file or unit.
2. **Licence checks stay working exactly as they are** (AGENTS.md): `panel/license.go`,
   `pro_ok`, `isProLicensed`, the Pro gates, the trusted keys. Phases 1 and 2 cut
   files that *contain* those sections, so they are **copied verbatim** and the
   proof is that the generated `app.js` / `hashem.sh` are byte-identical to today's.
   Phase 3 pilots a family with **zero** gate calls, so no gate is rewired.
3. **One phase = one branch from `dev` = one PR**, merged only when CI is green
   (gofmt, vet, `go test -race`, shell tests, lab jobs, gosec).
4. **Invariant checks** that must be empty/identical after every phase:
   - `python3 tools/gen_docs.py` leaves `docs/API.md` and `docs/ERROR_CODES.md` unchanged
     (proves the route table and error codes did not move);
   - the built `panel` binary serves the same `/api/*` route list as before;
   - `bash -n hashem.sh install.sh`, `node --check panel/app.js`;
   - `go vet -tags nodecore ./...` and the nodecore test subset (they build the
     `hashem-node` binary that ships beside the panel).
5. **Release path is gated.** Pushing to `dev` publishes a `dev-rN` *prerelease*
   that real servers on the "dev" update channel install. Stable servers update
   only from a `vX.Y.Z` tag. CI runs on pushes to `main`/`dev` and on pull
   requests, so each phase goes up as a **feature branch + draft PR against `dev`**
   (CI runs, nothing is published) and `dev` moves only when CI is green.
   **A stable tag is never pushed without a separate explicit yes.**
6. Everything is based on `origin/dev` (current: `dev-r495`, last stable `v3.2.13`).
   The local `dev` branch is 59 commits behind and is not used.

## Phases

### Phase 0 — land the tidy (done on branch `chore/repo-tidy`)
Docs and `.gitignore` only. Merge into `dev`. No build is triggered
(no change under `panel/**` or `hashem.sh`).

### Phase 1 — app.js: split the source, keep one served file
Risk is lowest here, so it goes first.
- Cut `panel/app.js` (14.4k lines) along its existing section comments into
  `panel/web/src/*.js` (core: poller, toast, modal, language; then one file per tab).
- `tools/build_web.py` concatenates them into the **same single `panel/app.js`**
  that is embedded today. Same file name, same `go:embed`, same cache behaviour.
- CI step: rebuild and `git diff --exit-code panel/app.js`, like `gen_docs.py`.
- Check: generated `app.js` is byte-identical to the current one (first commit
  is a pure cut with an empty diff on `app.js`).

### Phase 2 — hashem.sh: split the source, keep one released file
- Cut `hashem.sh` (12.7k lines, 391 functions) into `lib/*.sh` by domain.
- `tools/build_sh.sh` concatenates them into the same single `hashem.sh`
  (installer and updaters keep downloading one file from the same URL).
- CI step: rebuild and diff. First commit is byte-identical output.
- `pro_ok` is copied verbatim into its lib file; the checksum of that function
  is asserted before and after.

### Phase 3 — Go panel: one pilot package
**Pilot = a family with no Pro-gate calls.** Measured on `origin/dev`
(gate calls = `hasPro|proRequired|HasFeature`; deps = distinct names the family
needs from the rest of `main`, from compiling it alone with `-gcflags=-e`):

| family | lines | gate calls | deps on main |
|---|---|---|---|
| wss | 676 | 0 | 5 |
| tls | 1625 | 0 | 31 |
| snapshot | 1003 | 0 | 56 |
| node | 6385 | 0 | 73 |
| cluster | 8489 | 14 | not measured (and Pro) |

Recommended pilot: **`wss`** (smallest, proves the recipe), then **`tls`** if it
goes cleanly. `cluster` is Pro-gated, so it is left until the end, if ever.
`package main` cannot be imported, so:
1. **3a** Move the few leaf helpers that the pilot family and others share (command runner, atomic
   file write, JSON helpers, config paths) into `panel/internal/base`, one small
   commit per helper, thin wrappers left in `main` so callers compile unchanged.
2. **3b** Move the family into `panel/internal/<family>`. It receives what it
   needs from main through one small `Deps` struct (size = the measured deps).
3. **3c** `main.go` and other callers use the exported surface.
- Also: no change to any file under `/etc/gre-panel` or any unit name.
- Check: route table and `docs/API.md` identical; the family's tests move with it.
- Stop after the pilot(s). Other families follow the same recipe in a later round.

### Phase 4 — tests
- One entry point `make test` (and `tests/README.md`) that names which tests are
  unit, which are lab (need netns/root), which are e2e, matching what CI runs.
- No test is deleted or weakened.

### Phase 5 — update-safety verification (before any release)
- Build the previous release (`v3.2.13`) and the new build; on a Linux runner, run
  the existing hermetic upgrade tests (`test_install_verify.sh`,
  `test_legacy_units.sh`, `test_panel_history_persist.sh`, `test_panel_address.sh`,
  `test_pro_gate.sh`) against both.
- Add a golden check: state/config JSON written by the old build is read by
  the new build unchanged.
- Confirm Pro features still refuse without a licence (`test_pro_gate.sh`).

### Phase 6 — release
1. Merge each phase into `dev`; each push yields a `dev-rN` prerelease.
2. Soak on the "dev" update channel on a test server: update from the stable
   build to `dev-rN`, check panel opens, tunnels stay up, history persists.
3. Add a CHANGELOG entry ("internal restructure, no behaviour change").
4. **Only after your explicit yes:** promote `dev → main` and tag `v3.2.14`
   (this is the one step stable users receive).

## What I can and cannot verify myself
- Here (macOS): shell syntax, `node --check`, `go vet` and build for linux,
  `gen_docs.py`, byte-identity of generated files, route-table comparison.
- Not here: running `go test` and the lab tests (Linux-only, no Docker). They run
  in GitHub CI after a push. I will not call a phase done until CI is green.
- A real upgrade soak needs a Linux test server of yours (Phase 6, step 2).

## Outcome (2026-12-11)
- Phase 1, 2: done, generated files byte-identical to `origin/dev` (`tools/upgrade_check.sh`).
- Phase 3: `wss` moved to `panel/internal/wss` (Deps = 5 functions). `tls` was measured at
  31 dependencies on `main`, too many for a small `Deps`, so it stays until its helpers move to a
  shared base package; nothing else was started.
- Phase 4: `tools/check.sh`, `tests/README.md`.
- Phase 5: `tools/upgrade_check.sh <ref>` (what updaters fetch, licence code, routes, JSON names,
  paths, builds). The upgrade soak on a Linux server is still to do (Phase 6, step 2).

## Outcome, round 2 (2026-12-12)
- `tls` measured again: 30 names from `main`, most of them for its HTTP handlers and the global
  config (`cfg`, `writeJSON`, `writeAPIError`, `recordError`). Moving the whole family needs those
  handlers split from the certificate code first, so it is done piece by piece.
- Moved: the local CA and IP-certificate signing to `panel/internal/certs` (no dependency on
  `main` at all; its tests run on macOS too). `tls_ip.go` keeps installing the files, the metadata
  and the HTTPS reload, with the same error messages. Routes, JSON and the licence files unchanged
  (`tools/upgrade_check.sh`).
- Next candidates, same recipe: the certbot/ACME runner in `tls_acme.go` (needs only
  `runCmdTimeout`), then `snapshot`.
- `docs/dev/DEVELOPMENT.md` now says `hashem.sh` / `app.js` are generated (CONTRIBUTING already did).

## Source of truth (needs your OK)
CONTRIBUTING says "`hashem.sh` is the single source of truth". After Phase 2 the
source is `lib/*.sh` and `hashem.sh` is **generated and still committed** at the
same path, so installers and updaters fetching it from `main` are unaffected.
CONTRIBUTING and `docs/dev/DEVELOPMENT.md` would be updated to say so. Same for
`panel/app.js` (generated from `panel/web/src/`).

## Open worktrees
All 9 `.claude/worktrees` branches have 0 commits ahead of `origin/dev`, so no
unmerged work conflicts with the splits.

## Rollback
Each phase is one PR: revert the merge. Stable users are untouched until the
`v3.2.14` tag, which is the last step and needs your approval.
