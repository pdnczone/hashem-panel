#!/usr/bin/env bash
# The quick checks CI runs, in one command:  bash tools/check.sh
# (CONTRIBUTING.md lists the same steps.) The panel is Linux-only, so on macOS
# the Go tests of the main package are compiled but not run; the packages
# under panel/internal run everywhere. Lab and e2e tests need root and network
# namespaces and run only in CI (see tests/README.md).
set -u
cd "$(dirname "$0")/.."
fail=0
step() { echo "== $*"; }
run() { "$@" || { echo "FAILED: $*"; fail=1; }; }

step "generated files are current"
run python3 tools/build_sh.py --check
run python3 tools/build_web.py --check

step "NX addon manifest: panel/nx-addon.json is the repository's copy"
run cmp -s nx-addon.json panel/nx-addon.json
run python3 -c 'import json,sys; json.load(open("nx-addon.json"))'

step "syntax"
run bash -n hashem.sh
run bash -n install.sh
run node --check panel/app.js
run node --check panel/i18n-fa.js

step "generated docs"
python3 tools/gen_docs.py >/dev/null 2>&1
run git diff --exit-code docs/API.md docs/ERROR_CODES.md

step "gofmt"
bad=$(gofmt -l panel/)
[ -z "$bad" ] || { echo "gofmt: $bad"; fail=1; }

step "go vet + build (linux)"
( cd panel
  GOOS=linux go vet ./... || exit 1
  GOOS=linux go vet -tags nodecore ./... || exit 1
  GOOS=linux go build -o /dev/null . ) || fail=1

step "go tests"
if [ "$(uname -s)" = Linux ]; then
  ( cd panel && go test -race -count=1 ./... ) || fail=1
else
  ( cd panel && GOOS=linux go test -c -o /dev/null . && GOOS=linux go test -tags nodecore -c -o /dev/null . \
      && echo "main package: compiled for linux, not run on $(uname -s)" \
      && go test -race -count=1 ./internal/... ) || fail=1
fi

step "hermetic shell tests"
if [ "$(uname -s)" = Linux ]; then
  for t in tests/test_*.sh; do
    case "$t" in *e2e.sh|*_lab.sh) continue;; esac
    bash "$t" >/dev/null 2>&1 || { echo "FAILED: $t"; fail=1; }
  done
else
  echo "skipped on $(uname -s) (they assume Linux)"
fi

[ "$fail" = 0 ] && echo "ALL OK" || echo "SOME CHECKS FAILED"
exit "$fail"
