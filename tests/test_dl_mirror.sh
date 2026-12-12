#!/usr/bin/env bash
# The author's mirror (pdnczone.com/dl/): GitHub first, then the mirror, and
# only then the third-party proxies; checksums.txt from GitHub or the mirror,
# never from a third-party proxy. curl is a fake that records each URL.
set -u
cd "$(dirname "$0")/.."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fail=0
check() { if [[ "$2" != "$3" ]]; then echo "FAIL: $1 (want [$2] got [$3])"; fail=1; else echo "ok:   $1"; fi; }
ext() { awk -v n="$1" '$0 ~ "^"n"\\(\\) \\{" {p=1} p {print} p && /^}/ {exit}' hashem.sh; }
RED='' NC='' GREEN='' YELLOW='' CYAN=''
eval "$(grep -E '^HASHEM_DL_MIRROR=|^gh_mirror_url\(\)' hashem.sh)"
for fn in gh_fetch is_valid_download download_with_fallback release_manifest_fetch update_verify_asset; do eval "$(ext "$fn")"; done
LOG="$T/urls"
UP=""   # hosts that answer: "github", "mirror", "proxy"
curl() {
    local u="" o="" a
    while [[ $# -gt 0 ]]; do
        a="$1"; shift
        case "$a" in -o) o="$1"; shift ;; --connect-timeout|--max-time|--speed-limit|--speed-time) shift ;; -*) ;; *) u="$a" ;; esac
    done
    echo "$u" >> "$LOG"
    local who=github
    [[ "$u" == https://pdnczone.com/dl/* ]] && who=mirror
    [[ "$u" == https://mirror.ghproxy.com/* || "$u" == https://ghproxy.net/* || "$u" == https://ghproxy.cc/* || "$u" == https://gh-proxy.com/* || "$u" == https://gh.ddlc.top/* ]] && who=proxy
    [[ " $UP " == *" $who "* ]] || return 22
    local body="abc123  hashem.sh"
    if [[ -n "$o" ]]; then printf '%s\n' "$body" > "$o"; else printf '%s\n' "$body"; fi
}
G="https://github.com/pdnczone/hashem-panel/releases/download/v3.3.0/hashem.sh"

check "mirror URL" "https://pdnczone.com/dl/github.com/pdnczone/hashem-panel/releases/download/v3.3.0/hashem.sh" "$(gh_mirror_url "$G")"

UP="github"; : > "$LOG"
check "gh_fetch: GitHub answers" "abc123  hashem.sh" "$(gh_fetch "$G")"
check "gh_fetch: only GitHub asked" 1 "$(wc -l < "$LOG" | tr -d ' ')"

UP="mirror"; : > "$LOG"
check "gh_fetch: GitHub blocked, mirror answers" "abc123  hashem.sh" "$(gh_fetch "$G")"
check "gh_fetch: mirror second" "https://pdnczone.com/dl/github.com/pdnczone/hashem-panel/releases/download/v3.3.0/hashem.sh" "$(sed -n 2p "$LOG")"

UP="mirror"; : > "$LOG"
download_with_fallback "$T/f" "$G" 10 >/dev/null; rc=$?
check "download: via mirror" 0 "$rc"
check "download: mirror before any proxy" "pdnczone.com" "$(sed -n 2p "$LOG" | cut -d/ -f3)"
check "download: no proxy asked" 2 "$(wc -l < "$LOG" | tr -d ' ')"

UP="proxy"; : > "$LOG"; rm -f "$T/f"
download_with_fallback "$T/f" "$G" 10 >/dev/null; rc=$?
check "download: mirror down too, a proxy works" 0 "$rc"
check "download: order GitHub, mirror, proxy" "github.com pdnczone.com mirror.ghproxy.com" "$(head -3 "$LOG" | cut -d/ -f3 | paste -sd' ' -)"

# checksums: GitHub or the mirror; a third-party proxy is never asked
UP="proxy"; : > "$LOG"
release_manifest_fetch v3.3.0 >/dev/null; rc=$?
check "manifest: only a proxy up -> refused" 1 "$rc"
check "manifest: no proxy asked" 0 "$(grep -c ghproxy "$LOG")"
UP="mirror"; : > "$LOG"
check "manifest: from the mirror" "abc123  hashem.sh" "$(release_manifest_fetch v3.3.0)"
printf '%s\n' "x" > "$T/hashem.sh"
UP="mirror"; update_verify_asset "$T/hashem.sh" v3.3.0 hashem.sh; rc=$?
check "verify: manifest from the mirror is used (mismatch found)" 1 "$rc"

[[ $fail == 0 ]] && echo "PASS test_dl_mirror" || { echo "FAIL test_dl_mirror"; exit 1; }
