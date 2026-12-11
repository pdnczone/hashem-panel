# Tests

| kind | where | runs | needs |
|---|---|---|---|
| Go unit tests | `panel/*_test.go`, `panel/internal/*/*_test.go` | `cd panel && go test -race ./...` | Linux for the main package; `internal/*` runs anywhere |
| hermetic shell tests | `tests/test_*.sh` (not `*_lab` / `*e2e`) | `bash tests/test_x.sh` | Linux, no root, touch nothing real |
| lab tests | `tests/test_*_lab.sh`, `panel/*_lab_test.go` | CI `lab` job | root + network namespaces, pinned FRP/Backhaul binaries |
| e2e | `tests/test_backhaul_e2e.sh`, `tests/e2e_*.py` | CI | the same, plus a built panel |

`bash tools/check.sh` runs everything that can run on your machine (generated files, syntax,
gofmt, vet and build for linux, the Go tests, the hermetic shell tests) and says what it skipped.
The CI file `.github/workflows/ci.yml` is the source of truth for what runs on a push.

The generated sources are checked too: `hashem.sh` comes from `lib/`, `panel/app.js` from
`panel/web/src/` (see their READMEs).
