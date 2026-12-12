#!/usr/bin/env bash
# Is this tree safe to ship over the release in <base>?   bash tools/upgrade_check.sh [base-ref]
# For a refactor that must not change behaviour, a server that updates sees nothing
# different when all of these hold. Default base: origin/dev.
set -u
cd "$(dirname "$0")/.."
base="${1:-origin/dev}"
git rev-parse --verify -q "$base^{commit}" >/dev/null || { echo "unknown ref $base"; exit 2; }
fail=0
ok()  { echo "  ok    $*"; }
bad() { echo "  DIFF  $*"; fail=1; }
sha256_hash() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@" | awk '{print $1}'
  else
    shasum -a 256 "$@" | awk '{print $1}'
  fi
}
same_file() { # path
  if [ "$(git show "$base:$1" | sha256_hash)" = "$(git show "HEAD:$1" | sha256_hash)" ]; then ok "$1 byte-identical"; else bad "$1 differs"; fi
}
# the text of a bash function / js function, from its first line to the closing brace at column 0
fn_text() { awk -v pat="$1" '$0 ~ pat {p=1} p {print} p && /^}/ {exit}'; }
same_fn() { # file pattern label
  a=$(git show "$base:$1" | fn_text "$2" | sha256_hash); b=$(git show "HEAD:$1" | fn_text "$2" | sha256_hash)
  [ "$a" = "$b" ] && ok "$3 identical" || bad "$3 differs"
}
multiset() { # ref pattern -> sorted matches over non-test Go files
  git grep -h -o -E "$2" "$1" -- 'panel/*.go' 'panel/**/*.go' ':!*_test.go' | sort
}
cmp_set() { # label pattern
  if [ "$(multiset "$base" "$2" | sha256_hash)" = "$(multiset HEAD "$2" | sha256_hash)" ]; then ok "$1 unchanged ($(multiset HEAD "$2" | wc -l | tr -d ' '))"; else bad "$1 changed"; fi
}

echo "base: $base ($(git rev-parse --short "$base"))   head: $(git rev-parse --short HEAD)  (committed state; uncommitted edits are not checked)"
[ -z "$(git status --porcelain -- panel hashem.sh install.sh lib tools | grep -v '^??')" ] || echo "  note: uncommitted changes exist"
echo "what updaters fetch"
same_file hashem.sh
same_file install.sh
same_file panel/app.js
same_file panel/i18n-fa.js
same_file panel/grepanel
same_file panel/sentinel_bundle.tar.gz
echo "licence checks (AGENTS.md)"
same_file panel/license.go
same_fn hashem.sh '^pro_ok\(\)' "pro_ok in hashem.sh"
same_fn panel/app.js '^function isProLicensed' "isProLicensed in app.js"
echo "what a running server can see"
python3 tools/gen_docs.py >/dev/null 2>&1
if git diff --quiet "$base" -- docs/API.md docs/ERROR_CODES.md; then ok "docs/API.md + ERROR_CODES.md (routes, errors) identical"; else bad "API docs differ"; fi
cmp_set "HTTP routes"            'HandleFunc\("[^"]*"'
cmp_set "JSON field names"       'json:"[^"]*"'
cmp_set "paths, units, configs"  '"[^" ]*(/etc/|/usr/|/var/|/run/)[^" ]*"|"[^" ]*\.(service|timer|json|conf|toml|yaml)"'
echo "builds"
( cd panel && GOOS=linux GOARCH=amd64 go build -o /dev/null . && GOOS=linux GOARCH=arm64 go build -o /dev/null . \
  && GOOS=linux GOARCH=amd64 go build -tags nodecore -o /dev/null . ) && ok "panel + node core build (amd64, arm64)" || bad "build failed"

[ "$fail" = 0 ] && echo "SAFE: nothing an updater or a running server can see has changed" || echo "NOT IDENTICAL: read the DIFF lines"
exit "$fail"
