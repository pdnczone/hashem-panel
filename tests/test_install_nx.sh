#!/usr/bin/env bash
# shellcheck disable=SC1091  # fn.sh is extracted from install.sh at run time
# install.sh in NX addon mode: flags parsed and checked, the handed-over
# binary checked against --sha256. Plain runs (no NX flags) are untouched.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
awk '/^nx_die\(\)/ {print} /^nx_(parse_args|check_binary|install|uninstall)\(\) \{/ {p=1} p {print} p && /^}/ {p=0}' "$ROOT/install.sh" > "$T/fn.sh"
grep -q '^nx_parse_args()' "$T/fn.sh" || { echo "FAIL nx_parse_args not found"; exit 1; }
fail=0
ok()  { if ( source "$T/fn.sh"; "$@" ) >/dev/null 2>&1; then :; else echo "FAIL should pass: $*"; fail=1; fi; }
bad() { if ( source "$T/fn.sh"; "$@" ) >/dev/null 2>&1; then echo "FAIL should fail: $*"; fail=1; fi; }

ok  nx_parse_args --method script --version v3.3.1 --opt port=7777 --opt base_path=my-panel1 --panel-url https://nx --claim-code ABC123ABC123
ok  nx_parse_args --version 3.3.1
ok  nx_parse_args --uninstall --purge
bad nx_parse_args --method docker
bad nx_parse_args --version latest
bad nx_parse_args --opt port=80
bad nx_parse_args --opt port=99999
bad nx_parse_args --opt base_path=ab
bad nx_parse_args --opt base_path='a b c d'
bad nx_parse_args --opt admin_password=short
bad nx_parse_args --opt colour=red
bad nx_parse_args --opt port
bad nx_parse_args --claim-code 'x;rm -rf /'
bad nx_parse_args --sha256 nothex
bad nx_parse_args --binary-file "$T/missing"
bad nx_parse_args --bogus

# values reach the variables, a leading/trailing slash on the base path is dropped
out=$( source "$T/fn.sh"; nx_parse_args --version 3.3.1 --opt base_path=/my-panel1/ --opt port=8080; echo "$NX_VERSION $NX_OPT_BASE_PATH $NX_OPT_PORT" )
[[ "$out" == "v3.3.1 my-panel1 8080" ]] || { echo "FAIL parsed values: $out"; fail=1; }

printf 'binary' > "$T/bin"
SUM=$(sha256sum "$T/bin" | awk '{print $1}')
ok  eval "nx_parse_args --binary-file $T/bin --sha256 $SUM && nx_check_binary $T/bin"
ok  eval "nx_parse_args --binary-file $T/bin --sha256 ${SUM^^} && nx_check_binary $T/bin"
bad eval "nx_parse_args --binary-file $T/bin --sha256 $(printf '0%.0s' {1..64}) && nx_check_binary $T/bin"

# nx_install with a stub 'hashem': the calls it makes, in order
mkdir -p "$T/stub" "$T/etc"
cat > "$T/stub/hashem" <<'STUB'
#!/usr/bin/env bash
echo "hashem $* UPD_TAG=${UPD_TAG:-}" >> "$CALLS"
[[ -t 0 ]] && echo "hashem got a terminal" >> "$CALLS"
exit 0
STUB
printf '#!/bin/sh\nexit 0\n' > "$T/stub/systemctl"; chmod +x "$T/stub/hashem" "$T/stub/systemctl"
export CALLS="$T/calls" NX_HASHEM="$T/stub/hashem" NX_ETC="$T/etc" NX_PANEL_BIN="$T/gre-panel" PATH="$T/stub:$PATH"
inst() { rm -f "$CALLS"; ( source "$T/fn.sh"; nx_parse_args "$@" && nx_install ) >/dev/null 2>&1; }

inst --version 3.3.1 --opt port=8080 --opt base_path=my-panel1 --opt admin_password=Secret-1234 --claim-code ABC123ABC123
want="hashem  UPD_TAG=v3.3.1
hashem panel-port 8080 UPD_TAG=
hashem panel-path my-panel1 UPD_TAG=
hashem password Secret-1234 UPD_TAG="
[[ "$(cat "$CALLS")" == "$want" ]] || { echo "FAIL first install calls:"; cat "$CALLS"; fail=1; }
[[ "$(cat "$T/etc/nx-claim")" == "ABC123ABC123" ]] || { echo "FAIL claim code not written"; fail=1; }
[[ "$(stat -c %a "$T/etc/nx-claim" 2>/dev/null || stat -f %Lp "$T/etc/nx-claim")" == 600 ]] || { echo "FAIL nx-claim not 0600"; fail=1; }

printf '#!/bin/sh\n' > "$T/gre-panel"; chmod +x "$T/gre-panel"
inst --version v3.3.2
[[ "$(cat "$CALLS")" == "hashem update v3.3.2 UPD_TAG=" ]] || { echo "FAIL update call:"; cat "$CALLS"; fail=1; }

# a handed-over binary that does not match: nothing is run, nothing is installed
printf 'evil' > "$T/evil"
if inst --binary-file "$T/evil" --sha256 "$SUM"; then echo "FAIL bad binary accepted"; fail=1; fi
[[ ! -s "$CALLS" ]] || { echo "FAIL hashem ran before the binary was checked"; cat "$CALLS"; fail=1; }
inst --binary-file "$T/bin" --sha256 "$SUM"
[[ "$(cat "$T/gre-panel")" == "binary" ]] || { echo "FAIL the checked binary was not installed"; fail=1; }

# uninstall keeps tunnels (no hashem call) and drops the link; --purge is the full wipe
: > "$T/etc/nx.json"
rm -f "$CALLS"; ( source "$T/fn.sh"; nx_parse_args --uninstall && nx_uninstall ) >/dev/null 2>&1
[[ ! -e "$T/etc/nx.json" && ! -s "$CALLS" ]] || { echo "FAIL plain uninstall"; fail=1; }
rm -f "$CALLS"; ( source "$T/fn.sh"; nx_parse_args --uninstall --purge && nx_uninstall ) >/dev/null 2>&1
[[ "$(cat "$CALLS")" == "hashem uninstall --force UPD_TAG=" ]] || { echo "FAIL purge:"; cat "$CALLS"; fail=1; }

# without NX flags the installer still hands its arguments to hashem
grep -q '^bash /usr/local/bin/hashem "\$@"$' "$ROOT/install.sh" || { echo "FAIL plain path changed"; fail=1; }

[[ $fail == 0 ]] && echo "ok: install.sh NX mode"
exit $fail
