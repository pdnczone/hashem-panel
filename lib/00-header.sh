#!/bin/bash

# ==============================================================================
#   Hashem — GRE + FRP Reverse Tunnel Automated Setup Script (hashem.sh)
#   Architecture: GRE Layer 3 Tunnel + FRP Reverse TLS Tunnel
#   Features: Auto Arch Detect, Systemd Auto-start on boot, MTU Clamping, TCP/UDP
#   One file: interactive menu (`bash hashem.sh`) + non-interactive CLI
#   (`hashem setup-iran ...`) — the old gre.sh name still works as symlink.
# ==============================================================================
# ---- installed names (single source of truth for this script) ----
HASHEM_BIN="/usr/local/bin/hashem"       # this script, after install
HASHEM_SCRIPT="/usr/local/bin/hashem.sh" # versioned copy (gre.sh = legacy alias)
HASHEM_URL_BASE="https://raw.githubusercontent.com/pdnczone/hashem-panel/main"
# The author's own mirror of GitHub, for servers that cannot reach it:
# pdnczone.com/dl/<GitHub URL without https://> passes the request on to
# GitHub and caches the answer, so a new release is there without anyone
# uploading it. First-party like GitHub itself, so it may also serve
# checksums.txt; third-party mirrors (ghproxy...) never do.
HASHEM_DL_MIRROR="${HASHEM_DL_MIRROR:-https://pdnczone.com/dl}"
# gh_mirror_url URL: the same GitHub URL through the author's mirror.
gh_mirror_url() { printf '%s/%s\n' "${HASHEM_DL_MIRROR%/}" "${1#https://}"; }
# gh_fetch URL [MAX_TIME]: print the body of a GitHub URL, from GitHub, else
# from the author's mirror. Nothing is printed by an attempt that fails.
gh_fetch() {
    local out
    out=$(curl -fsSL --connect-timeout 4 --max-time "${2:-15}" "$1" 2>/dev/null) && [[ -n "$out" ]] && { printf '%s\n' "$out"; return 0; }
    out=$(curl -fsSL --connect-timeout 6 --max-time "${2:-15}" "$(gh_mirror_url "$1")" 2>/dev/null) && [[ -n "$out" ]] && { printf '%s\n' "$out"; return 0; }
    return 1
}

# Times show in Tehran's zone; the server's own zone is left as it is (a
# server set to Asia/Tehran is easier to tell apart). Only this script reads it:
# journalctl lines, dates in its messages. The panel sets it the same way for
# what it runs (panel/display_tz.go). HASHEM_DISPLAY_TZ=<zone> picks another
# zone, HASHEM_DISPLAY_TZ=server keeps the server's.
display_tz_env() {
    local want="${HASHEM_DISPLAY_TZ:-Asia/Tehran}" zi="${HASHEM_ZONEINFO:-/usr/share/zoneinfo}"
    [[ -n "${TZ:-}" || "$want" == server ]] && return 0
    [[ "$want" =~ ^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)*$ ]] || return 0
    if [[ -f "$zi/$want" ]]; then export TZ="$want"
    elif [[ "$want" == Asia/Tehran ]]; then export TZ='<+0330>-03:30' # no tzdata: Tehran has no DST
    fi
}
display_tz_env

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color
BOLD='\033[1m'
DIM='\033[2m'

INSTALL_DIR="/usr/local/bin"
CONFIG_DIR="/etc/frp"
DEFAULT_FRP_VERSION="0.71.0"

# Default GRE internal IPs (/30 subnet)
IRAN_GRE_IP="10.10.10.2"
FOREIGN_GRE_IP="10.10.10.1"
TUNNEL_NAME="gre-tunnel"
PANEL_CONFIG_DIR="${GRE_PANEL_DIR:-/etc/gre-panel}"
WATCHDOG_FILE="${PANEL_CONFIG_DIR}/watchdog.json"
PERF_FILE="${PANEL_CONFIG_DIR}/perf.json"
CARRIER_FILE="${PANEL_CONFIG_DIR}/carrier.json"
AUTO_POOL_STATE="${PANEL_CONFIG_DIR}/auto_pool.json"
# Auto Pool tuning (env-overridable): frpc poolCount 20..200, frps maxPoolCount 60..500 (also RAM-capped)
AUTOPOOL_MIN="${AUTOPOOL_MIN:-20}"
AUTOPOOL_MAX="${AUTOPOOL_MAX:-200}"
AUTOPOOL_MAXPOOL_MIN="${AUTOPOOL_MAXPOOL_MIN:-60}"
AUTOPOOL_MAXPOOL_MAX="${AUTOPOOL_MAXPOOL_MAX:-500}"
AUTOPOOL_LOW_CONNS="${AUTOPOOL_LOW_CONNS:-30}"       # restart frpc only below this many active user conns
AUTOPOOL_COOLDOWN="${AUTOPOOL_COOLDOWN:-60}"         # min seconds between automatic frpc restarts
AUTOPOOL_SEVERE_ERRS="${AUTOPOOL_SEVERE_ERRS:-20}"   # pool-full lines per tick that justify a restart under load
AUTOPOOL_DOWN_QUIET="${AUTOPOOL_DOWN_QUIET:-3}"      # consecutive quiet ticks before scaling down
AUTOPOOL_MIN_FREE_MB="${AUTOPOOL_MIN_FREE_MB:-150}"  # below this free RAM, never scale up
BACKUP_DIR="${GRE_BACKUP_DIR:-/var/backups/hashem}"  # same override as the panel

ensure_hashem_bin() {
    [[ ${EUID:-$(id -u 2>/dev/null || echo 1)} -eq 0 ]] || return 0
    mkdir -p /usr/local/bin
    if [[ -f "$0" && "$0" != "$HASHEM_BIN" ]]; then
        install -m 0755 "$0" "${HASHEM_BIN}.new" 2>/dev/null && mv -f "${HASHEM_BIN}.new" "$HASHEM_BIN" 2>/dev/null || true
        install -m 0755 "$0" "${HASHEM_SCRIPT}.new" 2>/dev/null && mv -f "${HASHEM_SCRIPT}.new" "$HASHEM_SCRIPT" 2>/dev/null || true
        ln -sf "$HASHEM_SCRIPT" /usr/local/bin/gre.sh 2>/dev/null || true
    elif [[ ! -x "$HASHEM_BIN" ]]; then
        local cand
        for cand in "$0" ./hashem.sh "$HASHEM_SCRIPT"; do
            if [[ -f "$cand" ]]; then
                install -m 0755 "$cand" "${HASHEM_BIN}.new" 2>/dev/null && mv -f "${HASHEM_BIN}.new" "$HASHEM_BIN" 2>/dev/null || true
                break
            fi
        done
    fi
}
ensure_hashem_bin

LOG_DIR="/var/log/hashem"

# Mask tokens and sensitive credentials in log strings
mask_sensitive() {
    local text="$1"
    echo "$text" | sed -E \
        -e 's/(hsh1_[^_]+_[0-9]+_[^_]+_[^_]+_)[A-Za-z0-9_-]{8,128}/\1[MASKED_TOKEN]/g' \
        -e 's/(auth\.token[[:space:]]*=[[:space:]]*")[^"]+/\1[MASKED_TOKEN]/g' \
        -e 's/(token[[:space:]]*=[[:space:]]*")[^"]+/\1[MASKED_TOKEN]/g' \
        -e 's/(--token[[:space:]]+)[A-Za-z0-9_-]{16,128}/\1[MASKED_TOKEN]/g' \
        -e 's/(Token:[[:space:]]*)[A-Za-z0-9_-]{16,128}/\1[MASKED_TOKEN]/g'
}

log_msg() {
    local category="${1:-installer}"
    local level="${2:-INFO}"
    local msg="$3"
    [[ ${EUID:-$(id -u 2>/dev/null || echo 1)} -eq 0 ]] || return 0
    mkdir -p "$LOG_DIR" 2>/dev/null || return 0
    local logfile="${LOG_DIR}/${category}.log"
    local masked
    masked=$(mask_sensitive "$msg")
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [${level}] ${masked}" >> "$logfile" 2>/dev/null || true
}

backup_configs() {
    local label="${1:-manual}"
    local ts
    ts=$(date '+%Y%m%d_%H%M%S')
    local bdir="${BACKUP_DIR}/${ts}_${label}"
    mkdir -p "$bdir" 2>/dev/null || return 1
    
    # Backup configuration folders
    [[ -d /etc/hashem ]] && cp -rp /etc/hashem "$bdir/" 2>/dev/null || true
    [[ -d /etc/gre-panel ]] && cp -rp /etc/gre-panel "$bdir/" 2>/dev/null || true
    [[ -d /etc/frp ]] && cp -rp /etc/frp "$bdir/" 2>/dev/null || true
    
    # Backup relevant systemd units
    mkdir -p "$bdir/systemd" 2>/dev/null || true
    for u in /etc/systemd/system/gre-*.service /etc/systemd/system/frps*.service /etc/systemd/system/frpc*.service /etc/systemd/system/gre-panel.service; do
        [[ -f "$u" ]] && cp -p "$u" "$bdir/systemd/" 2>/dev/null || true
    done
    
    echo "$bdir" > "${BACKUP_DIR}/latest" 2>/dev/null || true
    log_msg "installer" "INFO" "Created config backup at $bdir"
    echo "$bdir"
}

# Component States: NOT_INSTALLED, INSTALLED, RUNNING, STOPPED, BROKEN, UNKNOWN
get_component_status() {
    local comp="$1"
    case "$comp" in
        panel)
            local bin="/usr/local/bin/gre-panel"
            local svc="gre-panel"
            if [[ ! -f "$bin" || ! -f "/etc/systemd/system/${svc}.service" ]]; then
                echo "NOT_INSTALLED"; return 0
            fi
            if timeout 5 systemctl is-active --quiet "$svc" 2>/dev/null; then
                echo "RUNNING"; return 0
            elif timeout 5 systemctl is-failed --quiet "$svc" 2>/dev/null; then
                echo "BROKEN"; return 0
            elif [[ -f "$bin" ]]; then
                echo "STOPPED"; return 0
            else
                echo "BROKEN"; return 0
            fi
            ;;
        frps)
            local bin="/usr/local/bin/frps"
            local svc="frps"
            if [[ ! -f "$bin" && ! -f "/etc/systemd/system/${svc}.service" && ! -f "/etc/frp/frps.toml" ]]; then
                echo "NOT_INSTALLED"; return 0
            fi
            if systemctl is-active --quiet "$svc" 2>/dev/null; then
                echo "RUNNING"; return 0
            elif systemctl is-failed --quiet "$svc" 2>/dev/null; then
                echo "BROKEN"; return 0
            elif [[ -f "$bin" ]]; then
                echo "STOPPED"; return 0
            else
                echo "BROKEN"; return 0
            fi
            ;;
        frpc)
            local bin="/usr/local/bin/frpc"
            local svc="frpc"
            if [[ ! -f "$bin" && ! -f "/etc/systemd/system/${svc}.service" && ! -f "/etc/frp/frpc.toml" ]]; then
                echo "NOT_INSTALLED"; return 0
            fi
            if systemctl is-active --quiet "$svc" 2>/dev/null; then
                echo "RUNNING"; return 0
            elif systemctl is-failed --quiet "$svc" 2>/dev/null; then
                echo "BROKEN"; return 0
            elif [[ -f "$bin" ]]; then
                echo "STOPPED"; return 0
            else
                echo "BROKEN"; return 0
            fi
            ;;
        gre)
            local ifname="${2:-$TUNNEL_NAME}"
            local svc="${ifname}.service"
            local link_exists=0
            local addr_exists=0
            if ip link show "$ifname" >/dev/null 2>&1; then
                link_exists=1
            fi
            if ip -4 addr show dev "$ifname" 2>/dev/null | grep -q "inet "; then
                addr_exists=1
            fi
            if [[ "$link_exists" -eq 1 && "$addr_exists" -eq 1 ]]; then
                echo "RUNNING"; return 0
            fi
            if systemctl is-failed --quiet "$svc" 2>/dev/null; then
                echo "BROKEN"; return 0
            elif [[ -f "/etc/systemd/system/${svc}" || "$link_exists" -eq 1 ]]; then
                echo "BROKEN"; return 0
            else
                echo "NOT_INSTALLED"; return 0
            fi
            ;;
        deps)
            local missing=()
            for cmd in ip curl tar iptables systemctl python3 ping; do
                command -v "$cmd" >/dev/null 2>&1 || missing+=("$cmd")
            done
            if [[ ${#missing[@]} -eq 0 ]]; then
                echo "INSTALLED"; return 0
            else
                echo "BROKEN"; return 0
            fi
            ;;
        *)
            echo "UNKNOWN"; return 0
            ;;
    esac
}

wait_for_package_manager_lock() {
    local max_wait=15
    local waited=0
    while [[ $waited -lt $max_wait ]]; do
        if fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 || \
           fuser /var/lib/apt/lists/lock >/dev/null 2>&1 || \
           fuser /var/lib/dpkg/lock >/dev/null 2>&1; then
            sleep 1
            waited=$((waited + 1))
        else
            break
        fi
    done
    if [[ $waited -ge $max_wait ]]; then
        fuser -k /var/lib/dpkg/lock-frontend >/dev/null 2>&1 || true
        fuser -k /var/lib/apt/lists/lock >/dev/null 2>&1 || true
        fuser -k /var/lib/dpkg/lock >/dev/null 2>&1 || true
        dpkg --configure -a >/dev/null 2>&1 || true
    fi
}

ensure_dependencies_smart() {
    local DEPS_MARKER="/etc/gre-panel/.deps_installed"
    if [[ -f "$DEPS_MARKER" ]] && command -v ip >/dev/null 2>&1 && command -v curl >/dev/null 2>&1 && \
       command -v tar >/dev/null 2>&1 && command -v iptables >/dev/null 2>&1 && \
       command -v systemctl >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
        return 0
    fi

    local missing_pkgs=()
    command -v ip >/dev/null 2>&1 || missing_pkgs+=("iproute2")
    command -v curl >/dev/null 2>&1 || missing_pkgs+=("curl")
    command -v tar >/dev/null 2>&1 || missing_pkgs+=("tar")
    command -v iptables >/dev/null 2>&1 || missing_pkgs+=("iptables")
    command -v systemctl >/dev/null 2>&1 || missing_pkgs+=("systemd")
    command -v python3 >/dev/null 2>&1 || missing_pkgs+=("python3")
    command -v ping >/dev/null 2>&1 || missing_pkgs+=("iputils-ping")
    command -v ss >/dev/null 2>&1 || missing_pkgs+=("iproute2")
    
    if [[ ${#missing_pkgs[@]} -eq 0 ]]; then
        mkdir -p /etc/gre-panel
        touch "$DEPS_MARKER" 2>/dev/null || true
        echo -e "${GREEN}[OK] All system dependencies are satisfied.${NC}"
        return 0
    fi
    
    local uniq_pkgs
    uniq_pkgs=$(printf "%s\n" "${missing_pkgs[@]}" | sort -u | tr '\n' ' ')
    echo -e "${CYAN}[*] Installing missing dependencies: ${uniq_pkgs}...${NC}"
    log_msg "installer" "INFO" "Installing missing dependencies: ${uniq_pkgs}"
    
    if command -v apt-get >/dev/null 2>&1; then
        wait_for_package_manager_lock
        export DEBIAN_FRONTEND=noninteractive
        (timeout 25 apt-get update -qq || true)
        apt-get install -y -qq --no-install-recommends $uniq_pkgs 2>/dev/null || {
            dpkg --configure -a 2>/dev/null || true
            apt-get install -y -qq --no-install-recommends $uniq_pkgs 2>/dev/null || true
        }
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y -q $uniq_pkgs 2>/dev/null || true
    elif command -v yum >/dev/null 2>&1; then
        yum install -y -q $uniq_pkgs 2>/dev/null || true
    elif command -v pacman >/dev/null 2>&1; then
        pacman -Sy --noconfirm $uniq_pkgs 2>/dev/null || true
    elif command -v zypper >/dev/null 2>&1; then
        zypper --non-interactive install -y $uniq_pkgs 2>/dev/null || true
    elif command -v apk >/dev/null 2>&1; then
        apk add --no-cache $uniq_pkgs 2>/dev/null || true
    fi
    mkdir -p /etc/gre-panel
    touch "$DEPS_MARKER" 2>/dev/null || true
    echo -e "${GREEN}[OK] System dependencies installed and cached.${NC}"
}

is_port_in_use() {
    local port=$1
    if command -v ss >/dev/null 2>&1; then
        ss -tulpn "sport = :$port" 2>/dev/null | grep -q ":$port " && return 0
    elif command -v netstat >/dev/null 2>&1; then
        netstat -tulpn 2>/dev/null | grep -q ":$port " && return 0
    elif command -v lsof >/dev/null 2>&1; then
        lsof -i :"$port" >/dev/null 2>&1 && return 0
    fi
    return 1
}

diagnose_port_process() {
    local port=$1
    echo -e "${CYAN}=== Diagnosing Process Holding Port :$port ===${NC}"
    if command -v ss >/dev/null 2>&1; then
        ss -tulpn "sport = :$port" 2>/dev/null
    fi
    if command -v lsof >/dev/null 2>&1; then
        lsof -i :"$port" 2>/dev/null
    elif command -v fuser >/dev/null 2>&1; then
        fuser "$port/tcp" 2>/dev/null
    fi
    echo -e "${CYAN}=============================================${NC}"
}

ensure_port_available() {
    local port=$1
    local purpose=${2:-"Required port"}
    local is_bundle=${3:-0}
    # $4: if set to "warn-only", non-interactive mode will warn but not fail.
    # Proxy ports on Foreign are declared in frpc config as localPort —
    # frpc never binds them itself (Marzban/X-UI owns them), so a conflict
    # is informational, not a hard blocker.
    local warn_only=${4:-""}
    
    while is_port_in_use "$port"; do
        echo -e "${YELLOW}[!] WARNING: ${purpose} ${port} is already in use by another process.${NC}"
        log_msg "tunnel" "WARN" "${purpose} ${port} is in use"
        if [[ ! -t 0 ]]; then
            # Non-interactive (panel / piped): just warn and continue.
            # If this is the FRP control port, it's an actual conflict;
            # for proxy ports it is expected (Marzban/X-UI is there).
            echo -e "${CYAN}[*] Non-interactive mode: continuing despite port conflict (frpc will try to start anyway).${NC}"
            echo "$port"
            return 0
        fi
        echo "Options:"
        echo "  1) Retry (after stopping conflicting process)"
        echo "  2) Diagnose process"
        echo "  3) Cancel"
        if [[ "$is_bundle" -ne 1 ]]; then
            echo "  4) Choose another port"
        else
            echo "  4) Explicitly choose another port (override bundle)"
        fi
        read -p "Select option [1-4]: " P_OPT
        case "$P_OPT" in
            1)
                continue
                ;;
            2)
                diagnose_port_process "$port"
                echo ""
                ;;
            3)
                return 1
                ;;
            4)
                prompt_port NEW_PORT "Enter new ${purpose}" "$(gen_random_port)"
                port=$NEW_PORT
                ;;
            *)
                echo -e "${RED}[!] Invalid option.${NC}"
                ;;
        esac
    done
    echo "$port"
    return 0
}

cli_bundle_inspect() {
    local BUNDLE="" SHOW_TOKEN=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --show-token|-s) SHOW_TOKEN=1; shift ;;
            hsh1_*) BUNDLE="$1"; shift ;;
            *) BUNDLE="$1"; shift ;;
        esac
    done
    if [[ -z "$BUNDLE" ]]; then
        read -p "Enter setup bundle (hsh1_...): " BUNDLE
    fi
    if ! bundle_parse "$BUNDLE"; then
        echo -e "${RED}[!] Invalid bundle format. Expected: hsh1_<IRAN_PUB>_<FRP_PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TOKEN>[_<PORTS>][_fou<P1>-<P2>]${NC}"
        return 1
    fi
    
    local DISP_TOKEN="******************************** (Masked, pass --show-token to reveal)"
    if [[ "$SHOW_TOKEN" -eq 1 ]]; then
        DISP_TOKEN="$B_TOKEN"
    fi
    
    echo -e "\n${CYAN}=============================================================="
    echo "                 HASHEM TUNNEL BUNDLE INSPECT"
    echo -e "==============================================================${NC}"
    echo -e "Bundle Version:        ${GREEN}hsh1${NC}"
    echo -e "Iran Public IP:        ${CYAN}${B_IRAN_PUB}${NC}"
    echo -e "FRP Server Port:       ${CYAN}${B_FRP_PORT}${NC} (serverPort / bindPort)"
    echo -e "Iran GRE Internal IP:  ${CYAN}${B_IRAN_GRE}${NC}"
    echo -e "Foreign GRE IP:        ${CYAN}${B_FOREIGN_GRE}${NC}"
    echo -e "Reverse Proxy Ports:   ${CYAN}${B_PORTS:-None (Manual configuration)}${NC}"
    echo -e "Forwards:              ${CYAN}$([[ "$B_ENGINE" == frp || "$B_UDP" == 1 ]] && echo "TCP and UDP" || echo "TCP")${NC}"
    echo -e "FOU UDP Ports:         ${CYAN}${B_FOU_P1}, ${B_FOU_P2}${NC}"
    echo -e "Auth Token:            ${YELLOW}${DISP_TOKEN}${NC}"
    echo -e "Source of Truth:       ${GREEN}Enforced on Foreign Server${NC}"
    echo -e "${CYAN}==============================================================${NC}\n"
    return 0
}


# ---- Performance Configuration (/etc/gre-panel/perf.json) ----
init_perf_json() {
    mkdir -p /etc/gre-panel
    if [[ ! -f "$PERF_FILE" ]]; then
        cat << 'EOF' > "$PERF_FILE"
{
  "proxy_encryption": false,
  "proxy_compression": false,
  "tcp_mux": false,
  "auto_pool": true
}
EOF
        chmod 600 "$PERF_FILE" 2>/dev/null || true
    fi
}

# tcp_mux: prints 1 / 0 when explicitly configured (env PERF_TCPMUX or perf.json "tcp_mux"),
# prints an EMPTY string when unset so perf_apply leaves the live toml untouched.
# FRP multiplexes every user stream over ONE TCP connection when tcpMux is on; measured over the
# GRE path that caps a tunnel at roughly half of what per-connection work conns reach.
perf_get_tcpmux() {
    if [[ -n "${PERF_TCPMUX:-}" ]]; then
        [[ "$PERF_TCPMUX" == "1" || "$PERF_TCPMUX" == "true" ]] && echo 1 || echo 0
        return 0
    fi
    if [[ -f "$PERF_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        python3 -c '
import json
try:
    with open("'"$PERF_FILE"'") as f:
        d = json.load(f)
    print(("1" if d["tcp_mux"] else "0") if "tcp_mux" in d else "")
except Exception:
    print("")
' 2>/dev/null && return 0
    fi
    echo ""
}

# value written into NEW frps/frpc tomls: speed-first default is OFF unless explicitly enabled
perf_tcpmux_new() {
    [[ "$(perf_get_tcpmux)" == "1" ]] && echo true || echo false
}

# toml lines for a new config (keepalive only has meaning with mux on)
perf_tcpmux_lines() {
    if [[ "$(perf_tcpmux_new)" == "true" ]]; then
        printf 'transport.tcpMux = true\ntransport.tcpMuxKeepaliveInterval = 30'
    else
        printf 'transport.tcpMux = false'
    fi
}

# frp_log_level: what frps/frpc log. "warn" unless perf.json frp_log_level says
# otherwise: at "info" frps writes a line for every user connection ("get a
# user connection"), which filled the disk of a busy hub.
frp_log_level() {
    local v; v=$(perf_get_str frp_log_level warn)
    case "$v" in trace|debug|info|warn|error) echo "$v" ;; *) echo warn ;; esac
}

# toml lines for a new frps/frpc config
frp_log_lines() {
    printf 'log.to = "console"\nlog.level = "%s"' "$(frp_log_level)"
}

# frp_log_level_apply: gives every frps/frpc toml without a log.level line one
# and prints how many it changed. A level that is already written (the
# operator's choice) stays. No service is restarted: a running frps keeps its
# level until its next restart.
frp_log_level_apply() {
    local f lvl tmp n=0; lvl=$(frp_log_level)
    for f in "${CONFIG_DIR}"/frps*.toml "${CONFIG_DIR}"/frpc*.toml; do
        [[ -f "$f" ]] || continue
        grep -Eq '^[[:space:]]*log\.level[[:space:]]*=' "$f" && continue
        tmp=$(mktemp) || continue
        # in the top-level part: before the first [[proxies]] table, else at the end
        awk -v line="log.level = \"${lvl}\"" '
            /^\[/ && !done { print line; done = 1 }
            { print }
            END { if (!done) print line }
        ' "$f" > "$tmp" && cat "$tmp" > "$f" && n=$((n + 1))
        rm -f "$tmp"
    done
    echo "$n"
}

# read-only: frpc logging "connect to server error: EOF" is the signature of a tcpMux mismatch
# (hub tcpMux=true, spoke false or vice versa). Prints the hint, never changes config.
tcpmux_eof_hint() {
    [[ -f "${CONFIG_DIR}/frpc.toml" ]] || return 1
    command -v journalctl >/dev/null 2>&1 || return 1
    # only the NEWEST login outcome counts: an old EOF followed by "login to server success" is a recovered tunnel.
    # At log.level warn the success line is not written, so only the last 5 minutes are read:
    # a mismatch repeats the EOF every few seconds, a recovered tunnel goes quiet.
    journalctl -u frpc --since "-5min" -n 200 --no-pager 2>/dev/null \
        | grep -E 'connect to server error: EOF|login to server success' | tail -n 1 \
        | grep -q 'connect to server error: EOF' || return 1
    echo "tcpMux mismatch: hub is likely tcpMux=true, run \`hashem perf tcpmux on|off\` (must match on hub and spoke)"
}

