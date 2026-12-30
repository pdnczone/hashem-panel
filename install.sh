#!/usr/bin/env bash
# Hashem one-line installer — resilient multi-mirror download & auto-setup.
# Usage: bash <(curl -fsSL https://raw.githubusercontent.com/pdnczone/hashem-panel/main/install.sh)
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
    echo "Error: Please run as root (sudo)." >&2
    exit 1
fi

# ---- NX Panel addon mode (docs/NX_ADDON.md) ----
# An NX panel runs this file with the flags below. Without them nothing in
# this section runs and the installer behaves exactly as before.
NX_MODE=0
nx_die() { echo "Error: $*" >&2; exit 2; }
# nx_parse_args "$@": sets NX_METHOD NX_VERSION NX_BIN_FILE NX_SHA256
# NX_PANEL_URL NX_CLAIM NX_UNINSTALL NX_PURGE and NX_OPT_<KEY> variables.
nx_parse_args() {
    NX_METHOD=script NX_VERSION="" NX_BIN_FILE="" NX_SHA256="" NX_PANEL_URL="" NX_CLAIM=""
    NX_UNINSTALL=0 NX_PURGE=0 NX_OPT_PORT="" NX_OPT_BASE_PATH="" NX_OPT_ADMIN_PASSWORD=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --method) NX_METHOD="${2:-}"; shift 2 ;;
            --version) NX_VERSION="${2:-}"; shift 2 ;;
            --binary-file) NX_BIN_FILE="${2:-}"; shift 2 ;;
            --sha256) NX_SHA256="${2:-}"; shift 2 ;;
            --panel-url) NX_PANEL_URL="${2:-}"; shift 2 ;;
            --claim-code) NX_CLAIM="${2:-}"; shift 2 ;;
            --uninstall) NX_UNINSTALL=1; shift ;;
            --purge) NX_PURGE=1; shift ;;
            --opt)
                [[ "${2:-}" == *=* ]] || nx_die "--opt takes KEY=VALUE"
                case "${2%%=*}" in
                    port) NX_OPT_PORT="${2#*=}" ;;
                    base_path) NX_OPT_BASE_PATH="${2#*=}" ;;
                    admin_password) NX_OPT_ADMIN_PASSWORD="${2#*=}" ;;
                    *) nx_die "unknown option ${2%%=*}" ;;
                esac
                shift 2 ;;
            *) nx_die "unknown argument $1" ;;
        esac
    done
    [[ "$NX_METHOD" == "script" ]] || nx_die "Hashem installs with --method script only (it manages tunnels, firewall rules and systemd units on the host)"
    [[ -z "$NX_VERSION" || "$NX_VERSION" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || nx_die "--version wants vX.Y.Z"
    [[ -z "$NX_VERSION" || "$NX_VERSION" == v* ]] || NX_VERSION="v$NX_VERSION"
    [[ -z "$NX_SHA256" || "${NX_SHA256,,}" =~ ^[0-9a-f]{64}$ ]] || nx_die "--sha256 wants 64 hex characters"
    [[ -z "$NX_BIN_FILE" || -f "$NX_BIN_FILE" ]] || nx_die "--binary-file $NX_BIN_FILE does not exist"
    [[ -z "$NX_CLAIM" || "$NX_CLAIM" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || nx_die "bad --claim-code"
    [[ -z "$NX_OPT_PORT" || ( "$NX_OPT_PORT" =~ ^[0-9]+$ && "$NX_OPT_PORT" -ge 1 && "$NX_OPT_PORT" -le 65535 && "$NX_OPT_PORT" != 80 && "$NX_OPT_PORT" != 443 ) ]] \
        || nx_die "port must be 1-65535, not 80 or 443"
    NX_OPT_BASE_PATH="${NX_OPT_BASE_PATH#/}"; NX_OPT_BASE_PATH="${NX_OPT_BASE_PATH%/}"
    [[ -z "$NX_OPT_BASE_PATH" || "$NX_OPT_BASE_PATH" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{2,62}[A-Za-z0-9]$ ]] \
        || nx_die "base_path must be 4-64 letters, digits, _ or - (not starting or ending with -)"
    [[ -z "$NX_OPT_ADMIN_PASSWORD" || ${#NX_OPT_ADMIN_PASSWORD} -ge 8 ]] || nx_die "admin_password must be at least 8 characters"
    return 0
}

# ---- release pins ----
# Empty in the repository. tools/release_files.py fills these in the copy that a
# release carries: the release's version and the sha256 of its files. NX checks
# that copy against the signed SHA256SUMS, so these lines are as good as signed.
NX_PIN_VERSION="v3.9.0"
NX_PINS="a8383cb1b5e4ec1eadd4048057bf973bb655362a3f5262bee14ae965d5217319  gre-panel-free-linux-amd64
8b391325f51cfed2b0298eb5c56f8ee7719febc90f265fc11ddf2f7015b491a1  gre-panel-free-linux-arm64
c7ed430484267fd28e4bbc1acf304c2e5d0579a125ab90a3cea42835bcdc9233  grepanel
7cbd6beb9ae40919870efaa0b0dd87c5eade60ad22d8c639ca027e18b7f0a973  hashem-customer.sh
707532cf1a3eed1f4c0f9e9f8ee4006acec5647f366f2c750c69f0c5fd58e566  hashem-node-linux-amd64
513ffe6d7c01a42a24c1d089e1772a1b4cf043a3e0000c73172c850dd097e8ea  hashem-node-linux-arm64
07ae47e2f2d7b2eb46bdcd8d25c8a6d741153ce10d635903c1ae412f5ea292fa  hashem.sh"
# ---- end of release pins ----

# nx_pin ASSET: the sha256 this install.sh carries for that file of its release.
nx_pin() { awk -v a="$1" '$2 == a {print $1; exit}' <<< "$NX_PINS"; }

nx_sha256() { sha256sum "$1" | awk '{print $1}'; }

# nx_fetch ASSET: that file of this release into $NX_STAGE. GitHub first, then
# the mirrors: with the hash pinned, it does not matter who serves the file. A
# file that GitHub itself serves with another hash means the release was changed.
nx_fetch() {
    local want got url i=0 out="$NX_STAGE/$1"
    local rel="https://github.com/pdnczone/hashem-panel/releases/download/$NX_VERSION"
    local -a bases=("$rel" "https://pdnczone.com/dl/${rel#https://}" "https://ghproxy.net/$rel" "https://gh-proxy.com/$rel")
    [[ -n "${HASHEM_NX_BASES:-}" ]] && read -r -a bases <<< "$HASHEM_NX_BASES"   # test hook
    want=$(nx_pin "$1")
    [[ -n "$want" ]] || nx_die "this install.sh has no checksum for $1; nothing was changed"
    for url in "${bases[@]}"; do
        i=$((i + 1))
        curl -fsSL --connect-timeout 8 --max-time 600 --speed-limit 2048 --speed-time 20 -o "$out" "$url/$1" 2>/dev/null || continue
        got=$(nx_sha256 "$out")
        [[ "$got" == "$want" ]] && return 0
        rm -f "$out"
        [[ "$i" -gt 1 ]] || nx_die "$1 of release $NX_VERSION has SHA-256 $got, not the $want this install.sh carries; nothing was changed"
    done
    nx_die "could not download $1 of release $NX_VERSION; nothing was changed"
}

# nx_edition: "free" or "pro", the build this server is to get. A release may
# carry only the Free one; a server that runs Pro, or holds a license key, is
# never moved to it (the same rules as install_panel in hashem.sh).
nx_edition() {
    local BIN="${NX_PANEL_BIN:-/usr/local/bin/gre-panel}" E="${NX_ETC:-/etc/gre-panel}" v
    nx_licensed && { echo pro; return 0; }
    if [[ ! -x "$BIN" ]]; then
        if [[ -s "$E/panel.json" ]]; then echo pro; else echo free; fi
        return 0
    fi
    # builds before v3.8.0 do not know --build-info and would start a second panel
    v=$(timeout 5 "$BIN" --version </dev/null 2>/dev/null) || v=""
    if [[ "$v" =~ ^v([0-9]+)\.([0-9]+)\.[0-9]+$ ]] && (( 10#${BASH_REMATCH[1]} > 3 || (10#${BASH_REMATCH[1]} == 3 && 10#${BASH_REMATCH[2]} >= 8) )) \
            && timeout 5 "$BIN" --build-info </dev/null 2>/dev/null | grep -qE '"edition"[[:space:]]*:[[:space:]]*"free"'; then
        echo free
    else
        echo pro
    fi
}

# nx_licensed: a license key is saved here (hashem.sh and the service check it).
nx_licensed() {
    local E="${NX_ETC:-/etc/gre-panel}" R="${NX_ROOT:-}"
    [[ -s "$E/license.key" || -s "$R/etc/hashem/license.key" || -s "$R/root/.hashem/license.key" || -s "$R/root/.hashem-license/license.key" ]] \
        || grep -q '"license_key"[[:space:]]*:[[:space:]]*"[^"]' "$E/panel.json" 2>/dev/null
}

# nx_stage: every file of the release this install needs, checked against the
# pins and kept in $NX_STAGE (made by the caller). Changes nothing on the host.
nx_stage() {
    local BIN="${NX_PANEL_BIN:-/usr/local/bin/gre-panel}" arch base=gre-panel
    [[ -n "$NX_PIN_VERSION" && -n "$NX_PINS" ]] \
        || nx_die "this install.sh is not from a release and has no checksums; use https://github.com/pdnczone/hashem-panel/releases/latest/download/install.sh"
    [[ -n "$NX_VERSION" ]] || NX_VERSION="$NX_PIN_VERSION"
    [[ "$NX_VERSION" == "$NX_PIN_VERSION" ]] \
        || nx_die "this install.sh installs $NX_PIN_VERSION; for $NX_VERSION use https://github.com/pdnczone/hashem-panel/releases/download/$NX_VERSION/install.sh"
    case "$(uname -m)" in
        x86_64) arch=amd64 ;;
        aarch64|arm64) arch=arm64 ;;
        *) nx_die "Hashem's panel runs on amd64 and arm64, not $(uname -m)" ;;
    esac
    # what NX says the release signed must be what this file carries
    [[ -z "$NX_SHA256" || "${NX_SHA256,,}" == "$(nx_pin "gre-panel-free-linux-$arch")" || "${NX_SHA256,,}" == "$(nx_pin "gre-panel-linux-$arch")" ]] \
        || nx_die "--sha256 is not the checksum of a panel build for $arch in $NX_PIN_VERSION"
    # a node core (no web page) stays one, unless NX hands over the panel
    if [[ -z "$NX_BIN_FILE" && -x "$BIN" ]] && grep -q '^Usage: hashem-node ' <<< "$("$BIN" --help 2>/dev/null)"; then base=hashem-node; fi
    NX_ASSET="$base-linux-$arch" NX_PRO_SERVICE=0
    if [[ "$base" == gre-panel ]]; then
        if [[ "$(nx_edition)" == free ]]; then
            [[ -z "$(nx_pin "gre-panel-free-linux-$arch")" ]] || NX_ASSET="gre-panel-free-linux-$arch"
        elif [[ -z "$(nx_pin "$NX_ASSET")" && -n "$(nx_pin "gre-panel-free-linux-$arch")" ]]; then
            nx_licensed || nx_die "this server runs the Pro build without a license, and $NX_PIN_VERSION has only the Free one here; nothing was changed. Activate a license (hashem license activate KEY), or move this server to the Free version (HASHEM_EDITION=free hashem update), then try again"
            NX_PRO_SERVICE=1   # hashem.sh gets it from the Pro download service
        fi
    fi
    if [[ -n "$NX_BIN_FILE" ]]; then
        NX_SHA256=$(nx_sha256 "$NX_BIN_FILE")
        if [[ "$NX_SHA256" == "$(nx_pin "$NX_ASSET")" ]]; then
            cp "$NX_BIN_FILE" "$NX_STAGE/$NX_ASSET"
        elif [[ "$NX_SHA256" != "$(nx_pin "gre-panel-free-linux-$arch")" && "$NX_SHA256" != "$(nx_pin "gre-panel-linux-$arch")" ]]; then
            nx_die "$NX_BIN_FILE is not a panel build of $NX_PIN_VERSION (its SHA-256 differs); nothing was changed"
        fi   # the release's other edition: this server keeps its own
    fi
    if [[ "$NX_PRO_SERVICE" == 1 ]]; then
        echo "this server has a Hashem Pro license: it gets the Pro build from the license service"
    elif [[ ! -s "$NX_STAGE/$NX_ASSET" ]]; then
        nx_fetch "$NX_ASSET"
    fi
    nx_fetch hashem.sh
    nx_fetch grepanel
    printf '%s\n' "$NX_PINS" > "$NX_STAGE/pins"
}

# nx_uninstall: without --purge only the panel stops (cutting live tunnels is
# not what removing an addon should do), and it says what stays; --purge is
# Hashem's full wipe.
nx_uninstall() {
    local H="${NX_HASHEM:-/usr/local/bin/hashem}" E="${NX_ETC:-/etc/gre-panel}"
    if [[ "$NX_PURGE" == 1 ]]; then
        if [[ ! -x "$H" ]]; then echo "hashem is not installed here ($H is missing): nothing was removed"; return 0; fi
        bash "$H" uninstall --force </dev/null
        echo "removed hashem: the panel, every tunnel, the cores, scripts and settings"
    else
        systemctl disable --now gre-panel >/dev/null 2>&1 || true
        rm -f "$E/nx.json" "$E/nx-claim"
        echo "hashem: the web panel is stopped and stays off after a reboot; its link to NX is dropped."
        echo "Kept on this server:"
        echo "  - the tunnels: they keep running, and start again after a reboot"
        echo "  - the tunnel cores (FRP, Backhaul, Xray...) and the scripts in /usr/local/bin"
        echo "  - the settings in $E"
        echo "To remove everything, tunnels included: install.sh --uninstall --purge (or: hashem uninstall --force)"
    fi
}

# nx_install: install (the full first run, as 'hashem' with no arguments does)
# or update from the checked files in $NX_STAGE, then apply the operator's
# answers. Nothing reads a terminal: NX runs this over SSH.
nx_install() {
    local H="${NX_HASHEM:-/usr/local/bin/hashem}" E="${NX_ETC:-/etc/gre-panel}"
    local BIN="${NX_PANEL_BIN:-/usr/local/bin/gre-panel}" i
    unset GRE_PANEL_ALLOW_UNVERIFIED_UPDATE   # no way around the checksums here
    export HASHEM_PINNED_DIR="$NX_STAGE"
    HASHEM_NODE_CORE=0; [[ "$NX_ASSET" == hashem-node-* ]] && HASHEM_NODE_CORE=1
    export HASHEM_NODE_CORE
    mkdir -p "$E" && chmod 700 "$E"
    if [[ -n "$NX_CLAIM" && ! -s "$E/nx.json" ]]; then
        ( umask 077; printf '%s\n' "$NX_CLAIM" > "$E/nx-claim" )
    fi
    if [[ -x "$BIN" ]]; then
        bash "$H" update "$NX_VERSION" </dev/null || nx_die "update failed"
    else
        UPD_TAG="$NX_VERSION" bash "$H" </dev/null || nx_die "install failed"
    fi
    # the first run reports success even when the panel could not be installed
    # (a Pro build from the service has its buyer's mark: hashem.sh checked it)
    if [[ "${NX_PRO_SERVICE:-0}" == 1 ]]; then
        [[ -x "$BIN" && "$(timeout 5 "$BIN" --version </dev/null 2>/dev/null)" == "$NX_VERSION" ]]
    else
        [[ -x "$BIN" && "$(nx_sha256 "$BIN")" == "$(nx_pin "$NX_ASSET")" ]]
    fi || nx_die "the panel was not installed; see /var/log/hashem/install.log"
    if [[ -n "$NX_OPT_PORT" ]]; then bash "$H" panel-port "$NX_OPT_PORT" </dev/null || nx_die "could not set the port"; fi
    if [[ -n "$NX_OPT_BASE_PATH" ]]; then bash "$H" panel-path "$NX_OPT_BASE_PATH" </dev/null || nx_die "could not set the base path"; fi
    if [[ -n "$NX_OPT_ADMIN_PASSWORD" ]]; then bash "$H" password "$NX_OPT_ADMIN_PASSWORD" </dev/null >/dev/null || nx_die "could not set the admin password"; fi
    systemctl restart gre-panel 2>/dev/null || true
    for i in 1 2 3 4 5 6 7 8 9 10; do
        systemctl is-active --quiet gre-panel && break
        [[ "$i" -lt 10 ]] || nx_die "the panel is installed but does not start; see: journalctl -u gre-panel"
        sleep 1
    done
    echo "hashem $NX_VERSION installed${NX_PANEL_URL:+ for $NX_PANEL_URL}"
    "$BIN" nx status 2>/dev/null || true
}

case "${1:-}" in
    --method|--version|--binary-file|--sha256|--opt|--panel-url|--claim-code|--uninstall|--purge)
        NX_MODE=1; nx_parse_args "$@"
        if [[ "$NX_UNINSTALL" == 1 ]]; then nx_uninstall; exit 0; fi ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# put_script FILE: hashem.sh and its names in /usr/local/bin.
put_script() {
    mkdir -p /usr/local/bin
    install -m 0755 "$1" /usr/local/bin/hashem.sh.new && mv -f /usr/local/bin/hashem.sh.new /usr/local/bin/hashem.sh
    install -m 0755 "$1" /usr/local/bin/hashem.new && mv -f /usr/local/bin/hashem.new /usr/local/bin/hashem
    ln -sf /usr/local/bin/hashem.sh /usr/local/bin/gre.sh 2>/dev/null || true
}

# NX: everything is downloaded and checked first, then installed. Nothing below
# (the main branch, mirrors trusted by agreement) is used.
if [[ "$NX_MODE" == 1 ]]; then
    NX_STAGE="$TMP/release"; mkdir -p "$NX_STAGE"
    nx_stage
    put_script "$NX_STAGE/hashem.sh"
    nx_install
    exit 0
fi

# Display HASHEM logo banner
clear 2>/dev/null || true
echo -e "\033[0;36m"
cat << 'EOF'
  _    _           _____ _    _ ______ __  __ 
 | |  | |   /\    / ____| |  | |  ____|  \/  |
 | |__| |  /  \  | (___ | |__| | |__  | \  / |
 |  __  | / /\ \  \___ \|  __  |  __| | |\/| |
 | |  | |/ ____ \ ____) | |  | | |____| |  | |
 |_|  |_/_/    \_|_____/|_|  |_|______|_|  |_|
EOF
echo -e "\033[0m"
echo -e "\033[0;36m==============================================================\033[0m"
echo -e "\033[1;32m     HASHEM REVERSE TUNNEL & WEB PANEL INSTALLER\033[0m"
echo -e "\033[0;36m==============================================================\033[0m"
echo -e "\033[0;33m[*] Downloading core manager script...\033[0m"

# Mirrors are third parties: a script from a mirror is only trusted when the
# canonical GitHub copy was reachable, or when two different mirror hosts
# served byte-identical content. HASHEM_SHA256=<hex> pins the exact script;
# HASHEM_ALLOW_UNVERIFIED=1 is the explicit (unsafe) opt-out.
# The author's own mirror (pdnczone.com/dl/, a pass-through to GitHub) is
# first-party and trusted like GitHub itself.
PRIMARY="https://raw.githubusercontent.com/pdnczone/hashem-panel/main/hashem.sh"
FIRST_PARTY="https://pdnczone.com/dl/raw.githubusercontent.com/pdnczone/hashem-panel/main/hashem.sh"
if [[ -n "${HASHEM_INSTALL_URLS:-}" ]]; then
    read -r -a URLS <<< "$HASHEM_INSTALL_URLS"   # test/override hook
    PRIMARY="${URLS[0]}"
    FIRST_PARTY="${HASHEM_INSTALL_FIRST_PARTY:-}"
else
    URLS=(
        "$PRIMARY"
        "$FIRST_PARTY"
        "https://mirror.ghproxy.com/$PRIMARY"
        "https://ghproxy.net/$PRIMARY"
        "https://fastly.jsdelivr.net/gh/pdnczone/hashem-panel@main/hashem.sh"
    )
fi

url_host() { local h="${1#*://}"; echo "${h%%/*}"; }

# fetch_verified <outfile>: 0 when a trustworthy copy is in <outfile>.
fetch_verified() {
    local out="$1" i=0 U f sum host
    local -A seen_sum=()
    for U in "${URLS[@]}"; do
        i=$((i + 1)); f="$TMP/cand.$i"
        curl -fsSL --connect-timeout 8 --max-time 40 "$U" -o "$f" 2>/dev/null && [[ -s "$f" ]] && bash -n "$f" 2>/dev/null || continue
        sum=$(sha256sum "$f" | awk '{print $1}')
        host=$(url_host "$U")
        if [[ -n "${HASHEM_SHA256:-}" ]]; then
            if [[ "${HASHEM_SHA256,,}" == "$sum" ]]; then cp "$f" "$out"; echo "$sum"; return 0; fi
            echo "[!] $host served a script that does not match HASHEM_SHA256 (got $sum)" >&2
            continue
        fi
        if [[ "$U" == "$PRIMARY" || ( -n "${FIRST_PARTY:-}" && "$U" == "${FIRST_PARTY:-}" ) ]]; then cp "$f" "$out"; echo "$sum"; return 0; fi
        # mirror: need a second, different host with the same hash
        if [[ -n "${seen_sum[$sum]:-}" && "${seen_sum[$sum]}" != "$host" ]]; then
            cp "$f" "$out"; echo "$sum"; return 0
        fi
        seen_sum[$sum]="$host"
        if [[ "${HASHEM_ALLOW_UNVERIFIED:-0}" == "1" ]]; then
            cp "$f" "$out"; echo "$sum"; return 0
        fi
    done
    return 1
}

if ! SCRIPT_SHA=$(fetch_verified "$TMP/hashem.sh"); then
    echo "Error: could not obtain a verified hashem.sh." >&2
    echo "       GitHub and pdnczone.com were unreachable and no two mirrors agreed. Retry later," >&2
    echo "       pin a known hash with HASHEM_SHA256=<sha256>, or (unsafe) set HASHEM_ALLOW_UNVERIFIED=1." >&2
    exit 1
fi
echo -e "\033[0;33m[*] hashem.sh sha256: ${SCRIPT_SHA}\033[0m"

chmod +x "$TMP/hashem.sh"
put_script "$TMP/hashem.sh"

bash /usr/local/bin/hashem "$@"

echo -e "\033[1;32mDNC MADE THIS\033[0m"
echo ""

