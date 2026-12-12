cli_dial() {
    local sub="${1:-status}"
    case "$sub" in
        status)
            if ! dial_env_ensure; then echo "available=0"; return 0; fi
            local kind cur port mode gre pub active
            kind=$(dial_env_get DIAL_KIND); gre=$(dial_env_get DIAL_GRE); pub=$(dial_env_get DIAL_PUBLIC)
            mode=$(dial_env_get DIAL_MODE); cur=$(dial_current_addr "$kind"); port=$(dial_current_port "$kind")
            active="other"; [[ "$cur" == "$gre" ]] && active=gre; [[ "$cur" == "$pub" ]] && active=public
            echo "available=1"; echo "mode=${mode:-auto}"; echo "active=$active"; echo "addr=$cur"
            echo "port=$port"; echo "gre=$gre"; echo "public=$pub"; echo "kind=$kind"
            ;;
        auto|gre|public)
            dial_env_ensure || { echo -e "${RED}[!] No foreign client config found (frpc / backhaul client).${NC}"; return 1; }
            sed -i -E "s/^DIAL_MODE=.*/DIAL_MODE=${sub}/" "$(dial_env_file)"
            local r; r=$(dial_reselect "$sub") || { echo -e "${RED}[!] Could not apply dial route.${NC}"; return 1; }
            if [[ "$r" == changed:* ]]; then
                systemctl restart "$(dial_service "$(dial_env_get DIAL_KIND)")" >/dev/null 2>&1 || true
            fi
            echo -e "${GREEN}[OK] Dial route: ${sub} (${r#*:})${NC}"
            ;;
        *) echo "Usage: hashem dial [status|auto|gre|public]"; return 1 ;;
    esac
}

menu_dial_route() {
    if ! dial_env_ensure; then
        echo -e "${YELLOW}[!] No route to choose: this is not a foreign server with GRE (GRE + FRP or Backhaul with GRE).${NC}"
        return 0
    fi
    local kind cur gre pub mode c
    kind=$(dial_env_get DIAL_KIND); gre=$(dial_env_get DIAL_GRE); pub=$(dial_env_get DIAL_PUBLIC)
    mode=$(dial_env_get DIAL_MODE); cur=$(dial_current_addr "$kind")
    ui_menu c "Tunnel / Route to Iran" "Now: ${mode:-auto}, dialling ${cur} (GRE ${gre}, public ${pub})" \
        "1|Auto (recommended)|GRE when it works, the public IP while GRE is blocked." \
        "2|GRE only|Always the GRE address." \
        "3|Public IP only|Always the Iran server's public IP."
    case "$c" in
        1) ui_run "Route to Iran" cli_dial auto ;;
        2) ui_run "Route to Iran" cli_dial gre ;;
        3) ui_run "Route to Iran" cli_dial public ;;
    esac
}
check_root() {
    [[ "${HASHEM_NO_ROOT_CHECK:-0}" == "1" ]] && return 0
    if [[ ${EUID:-$(id -u 2>/dev/null || echo 1)} -ne 0 ]]; then
        echo -e "${RED}[!] This script must be run as root (sudo).${NC}"
        exit 1
    fi
}

detect_arch() {
    ARCH=$(uname -m)
    case "$ARCH" in
        x86_64)
            FRP_ARCH="amd64"
            ;;
        aarch64|arm64)
            FRP_ARCH="arm64"
            ;;
        armv7l|armhf)
            FRP_ARCH="arm"
            ;;
        *)
            echo -e "${RED}[!] Unsupported architecture: $ARCH${NC}"
            exit 1
            ;;
    esac
}

get_latest_frp_version() {
    if [[ -n "${FRP_VERSION:-}" && "$FRP_VERSION" != "$DEFAULT_FRP_VERSION" ]]; then
        return 0
    fi
    local MIRROR_REPO="${HASHEM_MIRROR_REPO:-pdnczone/hashem-frp}"
    LATEST_VER=$(gh_fetch "https://api.github.com/repos/${MIRROR_REPO}/releases/latest" 6 | grep '"tag_name":' | sed -E 's/.*"v([^"]+)".*/\1/')
    if [[ -z "$LATEST_VER" ]]; then
        LATEST_VER=$(gh_fetch "https://api.github.com/repos/fatedier/frp/releases/latest" 6 | grep '"tag_name":' | sed -E 's/.*"v([^"]+)".*/\1/')
    fi
    if [[ -z "$LATEST_VER" ]]; then
        FRP_VERSION="$DEFAULT_FRP_VERSION"
    else
        FRP_VERSION="$LATEST_VER"
    fi
}

is_valid_download() {
    local target="$1"
    [[ -s "$target" ]] || return 1
    # Check if file is an HTML error / block page
    if head -c 256 "$target" 2>/dev/null | grep -qiE "<!doctype|<html|<head|<title|404 not found|403 forbidden|access denied|rate limit"; then
        return 1
    fi
    # If it is a gzip archive, ensure it is a valid gzip
    if [[ "$target" == *.tar.gz || "$target" == *.tgz ]]; then
        gzip -t "$target" 2>/dev/null || return 1
    fi
    return 0
}

download_with_fallback() {
    local DEST="$1"
    local URL="$2"
    local TIMEOUT="${3:-45}"

    # If destination already exists and is valid, reuse it
    if is_valid_download "$DEST"; then
        return 0
    fi
    rm -f "$DEST" 2>/dev/null

    # Try direct URL first (use fast connect-timeout for GitHub since it is often blocked in Iran)
    # Blocked hosts fail fast on connect; slow-but-alive links (big binaries over a
    # throttled route) are NOT killed by a short absolute cap — only by a stall
    # (<2KB/s for 10s). ponytail: TIMEOUT is the absolute ceiling per attempt.
    local DIRECT_CONNECT_TO=8
    local STALL=(--speed-limit 2048 --speed-time 10)
    if [[ "$URL" == https://github.com/* || "$URL" == https://raw.githubusercontent.com/* ]]; then
        DIRECT_CONNECT_TO=5
    fi

    if curl -fsSL --connect-timeout "$DIRECT_CONNECT_TO" --max-time "$TIMEOUT" "${STALL[@]}" -o "$DEST" "$URL" 2>/dev/null && is_valid_download "$DEST"; then
        return 0
    fi
    rm -f "$DEST" 2>/dev/null

    # GitHub blocked: the author's mirror (pdnczone.com), then public proxies
    if [[ "$URL" == https://github.com/* || "$URL" == https://raw.githubusercontent.com/* ]]; then
        echo -e "${YELLOW}[*] GitHub did not answer — trying the pdnczone.com mirror...${NC}"
        if curl -fsSL --connect-timeout 6 --max-time "$TIMEOUT" "${STALL[@]}" -o "$DEST" "$(gh_mirror_url "$URL")" 2>/dev/null && is_valid_download "$DEST"; then
            echo -e "${GREEN}[OK] Download succeeded via pdnczone.com${NC}"
            return 0
        fi
        rm -f "$DEST" 2>/dev/null
        echo -e "${YELLOW}[*] Trying public GitHub proxies...${NC}"
        local MIRRORS=(
            "https://mirror.ghproxy.com/${URL}"
            "https://ghproxy.net/${URL}"
            "https://ghproxy.cc/${URL}"
            "https://gh-proxy.com/${URL}"
            "https://gh.ddlc.top/${URL}"
        )
        for M in "${MIRRORS[@]}"; do
            rm -f "$DEST" 2>/dev/null
            if curl -fsSL --connect-timeout 6 --max-time "$TIMEOUT" "${STALL[@]}" -o "$DEST" "$M" 2>/dev/null && is_valid_download "$DEST"; then
                echo -e "${GREEN}[OK] Download succeeded via mirror: ${M%/*}${NC}"
                return 0
            fi
            rm -f "$DEST" 2>/dev/null
        done
    fi
    return 1
}

# verify_pinned_sha256 FILE KIND VERSION ARCH:
# Checks the SHA-256 of downloaded FRP / Backhaul release tarballs against pinned
# digests for the default versions (same hashes as tools/hashem-customer.sh).
# Returns 0 on match (or if GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1 / unpinned version),
# 1 on mismatch.
verify_pinned_sha256() {
    local file="$1" kind="$2" ver="$3" arch="$4" want="" got=""
    [[ "${GRE_PANEL_ALLOW_UNVERIFIED_UPDATE:-0}" == "1" ]] && return 0
    case "${kind}:${ver}:${arch}" in
        frp:0.71.0:amd64)      want="84f27e39f11169f7adcef8e8b70c9329de17747b1f14dad9fb95eef5682ea716" ;;
        frp:0.71.0:arm64)      want="f33c293c275d8fc68c654b6fba8f10b2551d6463d09a9fc9cffb7227eae82266" ;;
        backhaul:v0.7.2:amd64) want="57bf95c2eabeddb1152d2e94ac42f4310883ce0fb909ee2a57bd53503b2dabbc" ;;
        backhaul:v0.7.2:arm64) want="9a424c97ff16fc3f682e8314c418790d2b5bf3136e008edbb6cd402ea00999f6" ;;
        *) return 0 ;;
    esac
    if command -v sha256sum >/dev/null 2>&1; then
        got=$(sha256sum "$file" 2>/dev/null | awk '{print $1}')
    elif command -v shasum >/dev/null 2>&1; then
        got=$(shasum -a 256 "$file" 2>/dev/null | awk '{print $1}')
    fi
    if [[ -z "$got" || "$got" != "$want" ]]; then
        echo -e "${RED}[!] Checksum MISMATCH for ${kind} ${ver} (${arch}): got '${got:-unknown}', want '${want}'.${NC}" >&2
        return 1
    fi
    return 0
}

install_frp_binaries() {
    local ROLE="${1:-all}"
    if [[ "$ROLE" == "server" && -x "${INSTALL_DIR}/frps" ]]; then
        return 0
    fi
    if [[ "$ROLE" == "client" && -x "${INSTALL_DIR}/frpc" ]]; then
        return 0
    fi
    if [[ -x "${INSTALL_DIR}/frps" && -x "${INSTALL_DIR}/frpc" ]]; then
        return 0
    fi
    detect_arch
    get_latest_frp_version
    echo -e "${CYAN}[*] Downloading FRP v${FRP_VERSION} (${FRP_ARCH})...${NC}"

    mkdir -p "$CONFIG_DIR"
    TMP_DIR=$(mktemp -d)
    TAR_FILE="frp_${FRP_VERSION}_linux_${FRP_ARCH}.tar.gz"
    local DOWNLOADED_VER="$FRP_VERSION"

    local MIRROR_REPO="${HASHEM_MIRROR_REPO:-pdnczone/hashem-frp}"
    local DOWNLOAD_URL="https://github.com/${MIRROR_REPO}/releases/download/v${FRP_VERSION}/${TAR_FILE}"
    if ! download_with_fallback "${TMP_DIR}/${TAR_FILE}" "$DOWNLOAD_URL" 45; then
        local FALLBACK_VER="0.61.1"
        local FALLBACK_TAR="frp_${FALLBACK_VER}_linux_${FRP_ARCH}.tar.gz"
        local FALLBACK_MIRROR_URL="https://github.com/${MIRROR_REPO}/releases/download/v${FALLBACK_VER}/${FALLBACK_TAR}"
        local FALLBACK_UPSTREAM_URL="https://github.com/fatedier/frp/releases/download/v${FALLBACK_VER}/${FALLBACK_TAR}"
        echo -e "${YELLOW}[*] Retrying with stable FRP v${FALLBACK_VER} from mirror...${NC}"
        if ! download_with_fallback "${TMP_DIR}/${TAR_FILE}" "$FALLBACK_MIRROR_URL" 45; then
            echo -e "${YELLOW}[*] Retrying with upstream FRP...${NC}"
            if ! download_with_fallback "${TMP_DIR}/${TAR_FILE}" "$FALLBACK_UPSTREAM_URL" 45; then
                echo -e "${RED}[!] Failed to download FRP from mirror, upstream, or proxies.${NC}"
                rm -rf "$TMP_DIR"
                return 1
            fi
        fi
        DOWNLOADED_VER="$FALLBACK_VER"
    fi

    if ! verify_pinned_sha256 "${TMP_DIR}/${TAR_FILE}" "frp" "$DOWNLOADED_VER" "$FRP_ARCH"; then
        rm -rf "$TMP_DIR"
        return 1
    fi

    if ! tar -xzf "${TMP_DIR}/${TAR_FILE}" -C "$TMP_DIR" 2>/dev/null; then
        echo -e "${RED}[!] Corrupted FRP archive downloaded.${NC}"
        rm -rf "$TMP_DIR"
        return 1
    fi
    local FOUND_FRPS FOUND_FRPC
    FOUND_FRPS=$(find "$TMP_DIR" -type f -name "frps" 2>/dev/null | head -1)
    FOUND_FRPC=$(find "$TMP_DIR" -type f -name "frpc" 2>/dev/null | head -1)
    if [[ -n "$FOUND_FRPS" ]]; then cp -f "$FOUND_FRPS" "$INSTALL_DIR/" 2>/dev/null; fi
    if [[ -n "$FOUND_FRPC" ]]; then cp -f "$FOUND_FRPC" "$INSTALL_DIR/" 2>/dev/null; fi
    chmod +x "${INSTALL_DIR}/frps" "${INSTALL_DIR}/frpc" 2>/dev/null || true

    rm -rf "$TMP_DIR"
    if [[ "$ROLE" == "server" && ! -x "${INSTALL_DIR}/frps" ]]; then
        echo -e "${RED}[!] frps binary not found or not executable after installation.${NC}"
        return 1
    elif [[ "$ROLE" == "client" && ! -x "${INSTALL_DIR}/frpc" ]]; then
        echo -e "${RED}[!] frpc binary not found or not executable after installation.${NC}"
        return 1
    elif [[ "$ROLE" == "all" && ! -x "${INSTALL_DIR}/frps" && ! -x "${INSTALL_DIR}/frpc" ]]; then
        echo -e "${RED}[!] FRP binaries not found or not executable after installation.${NC}"
        return 1
    fi
    echo -e "${GREEN}[OK] FRP installed to ${INSTALL_DIR}.${NC}"
}

BACKHAUL_CONFIG_DIR="/etc/backhaul"
DEFAULT_BACKHAUL_VERSION="v0.7.2"

install_backhaul_binaries() {
    if [[ -x "${INSTALL_DIR}/backhaul" ]]; then
        return 0
    fi
    detect_arch
    local BH_ARCH="$FRP_ARCH"
    local BH_VER="$DEFAULT_BACKHAUL_VERSION"
    echo -e "${CYAN}[*] Downloading Backhaul ${BH_VER} (${BH_ARCH})...${NC}"

    mkdir -p "$BACKHAUL_CONFIG_DIR"
    local TMP_DIR
    TMP_DIR=$(mktemp -d)
    local TAR_FILE="backhaul_linux_${BH_ARCH}.tar.gz"

    local DOWNLOAD_URL="https://github.com/Musixal/Backhaul/releases/download/${BH_VER}/${TAR_FILE}"
    if ! download_with_fallback "${TMP_DIR}/${TAR_FILE}" "$DOWNLOAD_URL" 45; then
        echo -e "${RED}[!] Failed to download Backhaul from GitHub or mirrors.${NC}"
        rm -rf "$TMP_DIR"
        return 1
    fi

    if ! verify_pinned_sha256 "${TMP_DIR}/${TAR_FILE}" "backhaul" "$BH_VER" "$BH_ARCH"; then
        rm -rf "$TMP_DIR"
        return 1
    fi

    if ! tar -xzf "${TMP_DIR}/${TAR_FILE}" -C "$TMP_DIR" 2>/dev/null; then
        echo -e "${RED}[!] Corrupted Backhaul archive downloaded.${NC}"
        rm -rf "$TMP_DIR"
        return 1
    fi
    if [[ -f "${TMP_DIR}/backhaul" ]]; then
        cp "${TMP_DIR}/backhaul" "$INSTALL_DIR/" 2>/dev/null
    else
        local FOUND
        FOUND=$(find "$TMP_DIR" -type f -name "backhaul" 2>/dev/null | head -n 1)
        if [[ -n "$FOUND" ]]; then
            cp "$FOUND" "$INSTALL_DIR/" 2>/dev/null
        fi
    fi
    chmod +x "${INSTALL_DIR}/backhaul" 2>/dev/null

    rm -rf "$TMP_DIR"
    if [[ -x "${INSTALL_DIR}/backhaul" ]]; then
        echo -e "${GREEN}[OK] Backhaul ${BH_VER} installed to ${INSTALL_DIR}/backhaul.${NC}"
        return 0
    else
        echo -e "${RED}[!] Backhaul binary extraction failed.${NC}"
        return 1
    fi
}

# ---- FRP upgrade on servers set up by an older release ----
# install_frp_binaries keeps any frps/frpc it finds, so a server set up by an
# older release kept that release's FRP (0.61.1 was seen) through every update.
# frp_upgrade moves an older FRP to DEFAULT_FRP_VERSION: never a downgrade,
# every FRP config of a unit is checked with the new binary first, the old
# binaries are kept as .bak, and the running FRP services are restarted onto
# it (and put back on the old one when one of them does not come back).
# Backhaul is not touched: its pin has not changed (v0.7.2), and a v2 core an
# operator put in place reads another config schema.

# frp_installed_version prints the version of the installed frps (or frpc).
frp_installed_version() {
    local b v
    for b in frps frpc; do
        [[ -x "${INSTALL_DIR}/$b" ]] || continue
        v=$("${INSTALL_DIR}/$b" --version 2>/dev/null | head -n1 | tr -d 'v[:space:]')
        [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$v"; return 0; }
    done
    return 1
}

# ver_lt A B: A is an older version than B.
ver_lt() { [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n1)" == "$1" ]]; }

# frp_units prints "unit binary config" for each unit that runs frps or frpc
# from INSTALL_DIR (main tunnel, extra peers, hubs, Bagher); config is "-"
# when the unit has no -c.
frp_units() {
    local f line bin conf
    for f in "${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"/*.service; do
        [[ -f "$f" ]] || continue
        line=$(grep -m1 -E "^ExecStart=${INSTALL_DIR}/frp[sc]([[:space:]]|$)" "$f" 2>/dev/null) || continue
        bin=$(sed -E "s#^ExecStart=${INSTALL_DIR}/(frp[sc]).*#\1#" <<<"$line")
        conf=$(sed -nE 's#.*[[:space:]]-c[[:space:]]+([^[:space:]]+).*#\1#p' <<<"$line")
        echo "$(basename "$f" .service) $bin ${conf:--}"
    done
}

frp_upgrade() {
    local WANT="$DEFAULT_FRP_VERSION" CUR
    if [[ ! -x "${INSTALL_DIR}/frps" && ! -x "${INSTALL_DIR}/frpc" ]]; then
        echo -e "${CYAN}[i] FRP is not installed here; nothing to upgrade.${NC}"
        return 0
    fi
    if ! CUR=$(frp_installed_version); then
        echo -e "${YELLOW}[!] Could not read the installed FRP version; it is left as it is.${NC}"
        return 0
    fi
    if ! ver_lt "$CUR" "$WANT"; then
        echo -e "${GREEN}[OK] FRP ${CUR} is up to date.${NC}"
        return 0
    fi
    { exec 209>/run/hashem-frp-upgrade.lock; } 2>/dev/null || exec 209>/tmp/hashem-frp-upgrade.lock
    if ! flock -n 209; then
        echo -e "${YELLOW}[!] An FRP upgrade is already running.${NC}"
        return 0
    fi
    echo -e "${CYAN}[*] FRP ${CUR} is older than ${WANT}; upgrading it.${NC}"
    detect_arch
    local TMP TAR MIRROR_REPO="${HASHEM_MIRROR_REPO:-pdnczone/hashem-frp}"
    TMP=$(mktemp -d)
    TAR="frp_${WANT}_linux_${FRP_ARCH}.tar.gz"
    if ! download_with_fallback "$TMP/$TAR" "https://github.com/${MIRROR_REPO}/releases/download/v${WANT}/${TAR}" 90 &&
        ! download_with_fallback "$TMP/$TAR" "https://github.com/fatedier/frp/releases/download/v${WANT}/${TAR}" 90; then
        rm -rf "$TMP"
        echo -e "${RED}[!] Could not download FRP ${WANT}; FRP ${CUR} stays.${NC}"
        return 1
    fi
    if ! verify_pinned_sha256 "$TMP/$TAR" "frp" "$WANT" "$FRP_ARCH"; then
        rm -rf "$TMP"
        echo -e "${RED}[!] FRP ${WANT} archive failed checksum verification; FRP ${CUR} stays.${NC}"
        return 1
    fi
    if ! tar -xzf "$TMP/$TAR" -C "$TMP" 2>/dev/null; then
        rm -rf "$TMP"
        echo -e "${RED}[!] The FRP ${WANT} archive is damaged; FRP ${CUR} stays.${NC}"
        return 1
    fi
    # Only the binaries this server has are replaced, and only by ones that
    # run here and say they are WANT.
    local b src BINS=()
    for b in frps frpc; do
        [[ -x "${INSTALL_DIR}/$b" ]] || continue
        src=$(find "$TMP" -type f -name "$b" 2>/dev/null | head -n1)
        if [[ -z "$src" ]] || ! chmod +x "$src" || [[ "$("$src" --version 2>/dev/null | head -n1 | tr -d 'v[:space:]')" != "$WANT" ]]; then
            rm -rf "$TMP"
            echo -e "${RED}[!] The downloaded ${b} does not run as FRP ${WANT} here; FRP ${CUR} stays.${NC}"
            return 1
        fi
        mv -f "$src" "$TMP/new-$b"
        BINS+=("$b")
    done
    # Every config the new FRP will read must pass its own check first.
    local unit bin conf out bad=0 ACTIVE=()
    while read -r unit bin conf; do
        [[ -n "$unit" ]] || continue
        if [[ "$conf" != "-" && -f "$conf" && -x "$TMP/new-$bin" ]]; then
            if ! out=$("$TMP/new-$bin" verify -c "$conf" 2>&1); then
                echo -e "${RED}[!] ${conf} does not pass FRP ${WANT}'s check:${NC} $(tail -n1 <<<"$out")"
                bad=1
            fi
        fi
        systemctl is-active --quiet "$unit" 2>/dev/null && ACTIVE+=("$unit")
    done < <(frp_units)
    if (( bad )); then
        rm -rf "$TMP"
        echo -e "${YELLOW}[!] FRP ${CUR} stays until the config above is fixed (then run: hashem cores-upgrade).${NC}"
        return 1
    fi
    # Swap: a rename, so a running binary is never written over.
    for b in "${BINS[@]}"; do
        cp -f "${INSTALL_DIR}/$b" "${INSTALL_DIR}/$b.bak" 2>/dev/null || true
        if ! install -m 0755 "$TMP/new-$b" "${INSTALL_DIR}/.$b.new" || ! mv -f "${INSTALL_DIR}/.$b.new" "${INSTALL_DIR}/$b"; then
            rm -f "${INSTALL_DIR}/.$b.new"
            for src in "${BINS[@]}"; do
                [[ -f "${INSTALL_DIR}/$src.bak" ]] && mv -f "${INSTALL_DIR}/$src.bak" "${INSTALL_DIR}/$src"
            done
            rm -rf "$TMP"
            echo -e "${RED}[!] Could not put FRP ${WANT} in ${INSTALL_DIR}; FRP ${CUR} stays.${NC}"
            return 1
        fi
    done
    rm -rf "$TMP"
    (( ${#ACTIVE[@]} )) || { echo -e "${GREEN}[OK] FRP ${CUR} -> ${WANT} (no FRP service was running).${NC}"; return 0; }
    echo -e "${CYAN}[*] Restarting ${#ACTIVE[@]} FRP service(s) on ${WANT}: ${ACTIVE[*]}${NC}"
    for unit in "${ACTIVE[@]}"; do systemctl restart "$unit" >/dev/null 2>&1 || true; done
    sleep 4
    local DOWN=()
    for unit in "${ACTIVE[@]}"; do systemctl is-active --quiet "$unit" 2>/dev/null || DOWN+=("$unit"); done
    if (( ${#DOWN[@]} )); then
        echo -e "${RED}[!] ${DOWN[*]} did not stay up on FRP ${WANT}; going back to ${CUR}.${NC}"
        for b in "${BINS[@]}"; do
            [[ -f "${INSTALL_DIR}/$b.bak" ]] && mv -f "${INSTALL_DIR}/$b.bak" "${INSTALL_DIR}/$b"
        done
        for unit in "${ACTIVE[@]}"; do systemctl restart "$unit" >/dev/null 2>&1 || true; done
        return 1
    fi
    echo -e "${GREEN}[OK] FRP ${CUR} -> ${WANT}; ${#ACTIVE[@]} service(s) back up. Update the server(s) at the other end too.${NC}"
}

# ---- Spoof Tunnel (ParsaKSH/spoof-tunnel): IP-spoofing UDP pipe + WireGuard ----
DEFAULT_SPOOF_VERSION="v3.0.2"
SPOOF_REPO="ParsaKSH/spoof-tunnel"
# sha256 of the official v3.0.2 release binaries (verified on download).
SPOOF_SHA256_amd64="a8dfe9e838ad5655b467765eae6f374e5f63af31bf2dded9aab295815fbcabf8"
SPOOF_SHA256_arm64="caf08b3960d4eea72910fb0613a8893560a41f5b2f2e18f9a6c595c9ad7ea16c"

# install_spoof_binary: download the pinned spoof core, verify its sha256, and
# install it to INSTALL_DIR/spoof. WireGuard tools are pulled in too, since the
# panel wraps the pipe with WireGuard.
# An installed core is kept only while it is the pinned build (same sha256), so
# a new DEFAULT_SPOOF_VERSION reaches servers that already have one; a running
# core is restarted onto the new build.
install_spoof_binary() {
    install_wireguard_tools
    detect_arch
    if [[ "$FRP_ARCH" != "amd64" && "$FRP_ARCH" != "arm64" ]]; then
        [[ -x "${INSTALL_DIR}/spoof" ]] && return 0
        echo -e "${RED}[!] Spoof Tunnel has no release for ${FRP_ARCH} (amd64/arm64 only).${NC}"
        return 1
    fi
    local SPOOF_VER="$DEFAULT_SPOOF_VERSION"
    local WANT_SHA
    eval "WANT_SHA=\${SPOOF_SHA256_${FRP_ARCH}}"
    local WAS_RUNNING=0
    if [[ -x "${INSTALL_DIR}/spoof" ]]; then
        if [[ -z "$WANT_SHA" || "$(sha256sum "${INSTALL_DIR}/spoof" 2>/dev/null | awk '{print $1}')" == "$WANT_SHA" ]]; then
            return 0
        fi
        echo -e "${CYAN}[*] The installed Spoof core is not ${SPOOF_VER}; replacing it.${NC}"
        systemctl is-active --quiet spoof-core 2>/dev/null && WAS_RUNNING=1
    fi
    echo -e "${CYAN}[*] Downloading Spoof Tunnel ${SPOOF_VER} (${FRP_ARCH})...${NC}"

    local TMP_DIR
    TMP_DIR=$(mktemp -d)
    local BIN_FILE="spoof-linux-${FRP_ARCH}"
    local URL="https://github.com/${SPOOF_REPO}/releases/download/${SPOOF_VER}/${BIN_FILE}"
    if ! download_with_fallback "${TMP_DIR}/spoof" "$URL" 90; then
        echo -e "${RED}[!] Failed to download Spoof Tunnel from GitHub or mirrors.${NC}"
        rm -rf "$TMP_DIR"
        return 1
    fi
    local GOT_SHA
    GOT_SHA=$(sha256sum "${TMP_DIR}/spoof" 2>/dev/null | awk '{print $1}')
    if [[ -n "$WANT_SHA" && "$GOT_SHA" != "$WANT_SHA" ]]; then
        echo -e "${RED}[!] Spoof binary checksum mismatch — refusing to install.${NC}"
        echo -e "    want ${WANT_SHA}\n    got  ${GOT_SHA}"
        rm -rf "$TMP_DIR"
        return 1
    fi
    install -m 0755 "${TMP_DIR}/spoof" "${INSTALL_DIR}/spoof" 2>/dev/null || {
        cp -f "${TMP_DIR}/spoof" "${INSTALL_DIR}/spoof" && chmod +x "${INSTALL_DIR}/spoof"; }
    rm -rf "$TMP_DIR"
    if [[ -x "${INSTALL_DIR}/spoof" ]]; then
        echo -e "${GREEN}[OK] Spoof Tunnel ${SPOOF_VER} installed to ${INSTALL_DIR}/spoof.${NC}"
        [[ $WAS_RUNNING -eq 1 ]] && systemctl restart spoof-core 2>/dev/null || true
        return 0
    fi
    echo -e "${RED}[!] Spoof binary install failed.${NC}"
    return 1
}

# install_wireguard_tools: wg / wg-quick, used by the Spoof tunnel overlay.
install_wireguard_tools() {
    if command -v wg >/dev/null 2>&1 && command -v wg-quick >/dev/null 2>&1; then
        return 0
    fi
    echo -e "${CYAN}[*] Installing WireGuard tools...${NC}"
    if command -v apt-get >/dev/null 2>&1; then
        wait_for_package_manager_lock 2>/dev/null || true
        export DEBIAN_FRONTEND=noninteractive
        (timeout 25 apt-get update -qq || true)
        apt-get install -y -qq --no-install-recommends wireguard-tools 2>/dev/null || true
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y -q wireguard-tools 2>/dev/null || true
    elif command -v yum >/dev/null 2>&1; then
        yum install -y -q wireguard-tools 2>/dev/null || true
    elif command -v pacman >/dev/null 2>&1; then
        pacman -Sy --noconfirm wireguard-tools 2>/dev/null || true
    fi
    command -v wg >/dev/null 2>&1 || echo -e "${YELLOW}[!] WireGuard tools not found; install 'wireguard-tools' manually.${NC}"
}

# spoof_mark_enabled true|false: record a start/stop from the terminal in the
# panel's spoof.json, so the Spoof tab shows the real state. A start clears the
# last error the panel recorded.
spoof_mark_enabled() {
    local F="${PANEL_CONFIG_DIR}/spoof.json"
    [[ -f "$F" ]] || return 0
    sed -i -E "s/(\"enabled\":[[:space:]]*)(true|false)/\1$1/" "$F" 2>/dev/null || true
    [[ "$1" == "true" ]] && sed -i -E '/^[[:space:]]*"last_error":/d' "$F" 2>/dev/null || true
}

# cli_spoof: terminal entry for the Spoof Tunnel. Mutating actions need Pro,
# checked through the panel binary (same key/rules as the panel).
# cli_g6fwd: IPv6 GRE Forward links (the panel binary does the work; new
# links are made in the panel's Setup, engine IPv6 GRE, on the Iran server).
cli_g6fwd() {
    if [[ ! -x "$PANEL_BIN" ]]; then
        echo -e "${RED}[!] The panel is not installed on this server; IPv6 GRE Forward needs it.${NC}"
        return 1
    fi
    "$PANEL_BIN" g6fwd "$@"
}

# g6fwd_watch: "G6 id=N tunnel=T role=R unit=active ping=ok peer=IP" per
# running link, for watchdog_check.
g6fwd_watch() {
    [[ -x "$PANEL_BIN" && -s /etc/gre-panel/g6fwd.json ]] || return 0
    timeout 30 "$PANEL_BIN" g6fwd check 2>/dev/null
}

