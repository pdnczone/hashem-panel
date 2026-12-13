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

# nx_check_binary FILE: the archive NX hands over must match the signed SHA256SUMS.
nx_check_binary() {
    [[ -z "$NX_SHA256" ]] && return 0
    local got; got=$(sha256sum "$1" | awk '{print $1}')
    [[ "$got" == "${NX_SHA256,,}" ]] || nx_die "the binary's SHA-256 is $got, not the $NX_SHA256 the release signed"
}

# nx_uninstall: without --purge only the panel stops (tunnels keep running,
# its settings stay); --purge is Hashem's full wipe.
nx_uninstall() {
    local H="${NX_HASHEM:-/usr/local/bin/hashem}" E="${NX_ETC:-/etc/gre-panel}"
    if [[ "$NX_PURGE" == 1 ]]; then
        if [[ -x "$H" ]]; then bash "$H" uninstall --force </dev/null; fi
    else
        systemctl disable --now gre-panel >/dev/null 2>&1 || true
        rm -f "$E/nx.json" "$E/nx-claim"
    fi
    echo "removed hashem"
}

# nx_install: check what NX handed over, install (the full first run, as
# 'hashem' with no arguments does) or update, then apply the operator's
# answers. Nothing reads a terminal: NX runs this over SSH.
nx_install() {
    local H="${NX_HASHEM:-/usr/local/bin/hashem}" E="${NX_ETC:-/etc/gre-panel}"
    local BIN="${NX_PANEL_BIN:-/usr/local/bin/gre-panel}"
    [[ -n "$NX_BIN_FILE" ]] && nx_check_binary "$NX_BIN_FILE"   # before anything changes
    mkdir -p "$E" && chmod 700 "$E"
    if [[ -n "$NX_CLAIM" && ! -s "$E/nx.json" ]]; then
        ( umask 077; printf '%s\n' "$NX_CLAIM" > "$E/nx-claim" )
    fi
    if [[ -x "$BIN" ]]; then
        # shellcheck disable=SC2086  # an empty version means the channel's latest
        bash "$H" update $NX_VERSION </dev/null || nx_die "update failed"
    else
        UPD_TAG="$NX_VERSION" bash "$H" </dev/null || nx_die "install failed"
    fi
    if [[ -n "$NX_BIN_FILE" ]]; then
        install -m 0755 "$NX_BIN_FILE" "$BIN.new" && mv -f "$BIN.new" "$BIN"
    fi
    if [[ -n "$NX_OPT_PORT" ]]; then bash "$H" panel-port "$NX_OPT_PORT" </dev/null || nx_die "could not set the port"; fi
    if [[ -n "$NX_OPT_BASE_PATH" ]]; then bash "$H" panel-path "$NX_OPT_BASE_PATH" </dev/null || nx_die "could not set the base path"; fi
    if [[ -n "$NX_OPT_ADMIN_PASSWORD" ]]; then bash "$H" password "$NX_OPT_ADMIN_PASSWORD" </dev/null >/dev/null || nx_die "could not set the admin password"; fi
    systemctl restart gre-panel 2>/dev/null || true
    echo "hashem installed${NX_PANEL_URL:+ for $NX_PANEL_URL}"
    "$BIN" nx status 2>/dev/null || true
}

case "${1:-}" in
    --method|--version|--binary-file|--sha256|--opt|--panel-url|--claim-code|--uninstall|--purge)
        NX_MODE=1; nx_parse_args "$@"
        if [[ "$NX_UNINSTALL" == 1 ]]; then nx_uninstall; exit 0; fi ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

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
mkdir -p /usr/local/bin
install -m 0755 "$TMP/hashem.sh" /usr/local/bin/hashem.sh.new && mv -f /usr/local/bin/hashem.sh.new /usr/local/bin/hashem.sh
install -m 0755 "$TMP/hashem.sh" /usr/local/bin/hashem.new && mv -f /usr/local/bin/hashem.new /usr/local/bin/hashem
ln -sf /usr/local/bin/hashem.sh /usr/local/bin/gre.sh 2>/dev/null || true

if [[ "$NX_MODE" == 1 ]]; then nx_install; exit 0; fi
bash /usr/local/bin/hashem "$@"

echo -e "\033[1;32mDNC MADE THIS\033[0m"
echo ""

