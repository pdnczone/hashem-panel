install_panel() {
    echo -e "${CYAN}[*] Installing Hashem web panel...${NC}"
    ensure_doctor_tools

    # a node core stays a core: same path and unit, the build without the web page
    local PANEL_BASE="gre-panel" PANEL_TAGS=""
    if panel_is_core; then
        PANEL_BASE="hashem-node"; PANEL_TAGS="nodecore"
        echo -e "${CYAN}[*] This server is a node core (no web panel): installing hashem-node.${NC}"
    fi
    ARCH=$(uname -m)
    case "$ARCH" in
        x86_64)  PANEL_ASSET="${PANEL_BASE}-linux-amd64" ;;
        aarch64|arm64) PANEL_ASSET="${PANEL_BASE}-linux-arm64" ;;
        *) echo -e "${RED}[!] Unsupported arch for panel: $ARCH${NC}"; return 1 ;;
    esac

    TMP_PANEL="$(mktemp -d)"
    DL_OK=0
    # pick the release of the active update channel (prebuilt, no Go needed)
    UPD_TAG="${UPD_TAG:-$(update_pick_tag)}"
    if [[ -z "$UPD_TAG" && "$(update_get_channel)" == "dev" ]]; then
        echo -e "${RED}[!] No dev build found on the dev channel — nothing changed.${NC}"
        rm -rf "$TMP_PANEL"
        return 1
    fi
    LATEST_JSON=""
    if [[ -z "$UPD_TAG" ]]; then
        LATEST_JSON=$(gh_fetch "https://api.github.com/repos/pdnczone/hashem-panel/releases/latest" 10) || true
        if [[ -z "$LATEST_JSON" ]]; then
            LATEST_JSON=$(curl -fsSL --connect-timeout 4 --max-time 10 "https://mirror.ghproxy.com/https://api.github.com/repos/pdnczone/hashem-panel/releases/latest" 2>/dev/null) || true
        fi
    fi
    DL_URL=""
    GREPANEL_URL=""
    HASHEMSH_URL=""
    HASHEM_URL=""
    if [[ -n "$UPD_TAG" ]]; then
        local REL_BASE="https://github.com/pdnczone/hashem-panel/releases/download/${UPD_TAG}"
        DL_URL="${REL_BASE}/${PANEL_ASSET}"
        GREPANEL_URL="${REL_BASE}/grepanel"
        HASHEMSH_URL="${REL_BASE}/hashem.sh"
        HASHEM_URL="${REL_BASE}/hashem"
    elif [[ -n "$LATEST_JSON" ]]; then
        DL_URL=$(echo "$LATEST_JSON" | grep -o "\"browser_download_url\": *\"[^\"]*${PANEL_ASSET}\"" | head -1 | cut -d'"' -f4)
        GREPANEL_URL=$(echo "$LATEST_JSON" | grep -o "\"browser_download_url\": *\"[^\"]*grepanel\"" | head -1 | cut -d'"' -f4)
        HASHEMSH_URL=$(echo "$LATEST_JSON" | grep -o "\"browser_download_url\": *\"[^\"]*hashem\\.sh\"" | head -1 | cut -d'"' -f4)
        HASHEM_URL=$(echo "$LATEST_JSON" | grep -o "\"browser_download_url\": *\"[^\"]*/hashem\"" | head -1 | cut -d'"' -f4)
    fi
    # Fallback to direct release asset URLs if API was blocked/empty
    [[ -z "$DL_URL" ]] && DL_URL="https://github.com/pdnczone/hashem-panel/releases/latest/download/${PANEL_ASSET}"
    [[ -z "$GREPANEL_URL" ]] && GREPANEL_URL="https://github.com/pdnczone/hashem-panel/releases/latest/download/grepanel"
    [[ -z "$HASHEMSH_URL" ]] && HASHEMSH_URL="https://github.com/pdnczone/hashem-panel/releases/latest/download/hashem.sh"
    [[ -z "$HASHEM_URL" ]] && HASHEM_URL="https://github.com/pdnczone/hashem-panel/releases/latest/download/hashem"

    # Everything downloaded below may come through a third-party mirror, so
    # it is checked against the release's checksums.txt from GitHub itself
    # (or the author's own mirror of it, pdnczone.com).
    # Without a manifest nothing is installed, unless the admin opts out with
    # GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1 (same switch as the panel's updater).
    local MANIFEST="" ALLOW_UNVERIFIED="${GRE_PANEL_ALLOW_UNVERIFIED_UPDATE:-0}" VRC
    MANIFEST=$(release_manifest_fetch "$UPD_TAG") || MANIFEST=""
    if [[ -z "$MANIFEST" && "$ALLOW_UNVERIFIED" != "1" ]]; then
        echo -e "${RED}[!] Cannot fetch the release checksums from github.com or pdnczone.com — refusing to install unverified files.${NC}"
        echo -e "${YELLOW}    Retry when GitHub or pdnczone.com is reachable, or set GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1 to accept the risk.${NC}"
        rm -rf "$TMP_PANEL"
        return 1
    fi
    # verify_asset FILE ASSET: 0 = ok to install, 1 = reject
    verify_asset() {
        [[ -n "$MANIFEST" ]] || return 0   # only reached with the explicit opt-out
        release_verify "$1" "$2" "$MANIFEST"; VRC=$?
        case "$VRC" in
            0) return 0 ;;
            2) [[ "$ALLOW_UNVERIFIED" == "1" ]] && return 0
               echo -e "${RED}[!] No checksum entry for $2 — not installing it.${NC}"; return 1 ;;
            *) echo -e "${RED}[!] Checksum MISMATCH for $2 — the download was altered. Not installing it.${NC}"; return 1 ;;
        esac
    }

    echo -e "${CYAN}[*] Downloading panel binary (may take a while on slow links)...${NC}"
    rm -f "$TMP_PANEL/gre-panel"
    if download_with_fallback "$TMP_PANEL/gre-panel" "$DL_URL" 240 && [[ -s "$TMP_PANEL/gre-panel" ]]; then
        if ! verify_asset "$TMP_PANEL/gre-panel" "$PANEL_ASSET"; then
            rm -rf "$TMP_PANEL"
            return 1
        fi
        if head -c 4 "$TMP_PANEL/gre-panel" 2>/dev/null | grep -q "ELF"; then
            DL_OK=1
            echo -e "${GREEN}[OK] Downloaded and verified prebuilt panel ($(du -h "$TMP_PANEL/gre-panel" | cut -f1)).${NC}"
        else
            echo -e "${YELLOW}[!] Downloaded file is not a binary — falling back to source build.${NC}"
            rm -f "$TMP_PANEL/gre-panel"
        fi
    fi

    if download_with_fallback "$TMP_PANEL/grepanel" "$GREPANEL_URL" 30 && verify_asset "$TMP_PANEL/grepanel" "grepanel"; then
        install -m 0755 "$TMP_PANEL/grepanel" /usr/local/bin/grepanel 2>/dev/null || true
    fi

    local NEW_SCRIPT=0
    if download_with_fallback "$TMP_PANEL/hashem.sh" "$HASHEMSH_URL" 30 && verify_asset "$TMP_PANEL/hashem.sh" "hashem.sh" \
            && bash -n "$TMP_PANEL/hashem.sh" 2>/dev/null; then
        install -m 0755 "$TMP_PANEL/hashem.sh" "$HASHEM_SCRIPT" 2>/dev/null && NEW_SCRIPT=1
        cp "$HASHEM_SCRIPT" "$HASHEM_BIN" 2>/dev/null && chmod +x "$HASHEM_BIN" || true
        ln -sf "$HASHEM_SCRIPT" /usr/local/bin/gre.sh 2>/dev/null || true
    fi

    if [[ "$DL_OK" -ne 1 ]]; then
        # fallback: build from source (needs Go)
        echo -e "${YELLOW}[*] No prebuilt panel found — building from source...${NC}"
        local FREE_RAM
        FREE_RAM=$(free -m 2>/dev/null | awk '/Mem:/ {print $7}')
        local TMP_SWAP=""
        if [[ -n "$FREE_RAM" && "$FREE_RAM" -lt 800 ]]; then
            echo -e "${YELLOW}[*] Low RAM (${FREE_RAM}MB) detected — enabling temporary build swapfile...${NC}"
            TMP_SWAP="${TMP_PANEL}/build.swap"
            fallocate -l 1G "$TMP_SWAP" 2>/dev/null || dd if=/dev/zero of="$TMP_SWAP" bs=1M count=1024 2>/dev/null || true
            chmod 600 "$TMP_SWAP" 2>/dev/null || true
            mkswap "$TMP_SWAP" 2>/dev/null && swapon "$TMP_SWAP" 2>/dev/null || true
        fi

        if ! command -v go >/dev/null 2>&1; then
            echo -e "${CYAN}[*] Installing Go to build the panel...${NC}"
            apt-get update -qq || true
            apt-get install -y -qq golang-go || true
        fi
        # The source archive has no checksum: fetch it from GitHub or the
        # author's own mirror only, never a third-party one.
        local SRC_URL="https://github.com/pdnczone/hashem-panel/archive/refs/heads/main.tar.gz"
        if ! curl -fsSL --connect-timeout 8 --max-time 120 -o "$TMP_PANEL/panel.tgz" "$SRC_URL" &&
            ! curl -fsSL --connect-timeout 8 --max-time 180 -o "$TMP_PANEL/panel.tgz" "$(gh_mirror_url "$SRC_URL")"; then
            echo -e "${RED}[!] Failed to download panel sources.${NC}"
            [[ -n "$TMP_SWAP" && -f "$TMP_SWAP" ]] && { swapoff "$TMP_SWAP" 2>/dev/null || true; rm -f "$TMP_SWAP" 2>/dev/null || true; }
            rm -rf "$TMP_PANEL"
            return 1
        fi
        tar -xzf "$TMP_PANEL/panel.tgz" -C "$TMP_PANEL"
        SRC="$(dirname "$(find "$TMP_PANEL" -name main.go -path '*panel*' | head -1)")"
        if [[ -z "$SRC" || ! -f "$SRC/main.go" ]]; then
            echo -e "${RED}[!] Panel sources not found in archive.${NC}"
            [[ -n "$TMP_SWAP" && -f "$TMP_SWAP" ]] && { swapoff "$TMP_SWAP" 2>/dev/null || true; rm -f "$TMP_SWAP" 2>/dev/null || true; }
            rm -rf "$TMP_PANEL"
            return 1
        fi
        (cd "$SRC" && CGO_ENABLED=0 go build -trimpath -tags "$PANEL_TAGS" -ldflags "-s -w" -o "$TMP_PANEL/gre-panel" .)
        if [[ -f "$SRC/grepanel" ]]; then
            cp "$SRC/grepanel" /usr/local/bin/grepanel
            chmod +x /usr/local/bin/grepanel
        fi
        [[ -n "$TMP_SWAP" && -f "$TMP_SWAP" ]] && { swapoff "$TMP_SWAP" 2>/dev/null || true; rm -f "$TMP_SWAP" 2>/dev/null || true; }
    fi

    # stop the running panel BEFORE overwriting its binary: cp over a live
    # executable fails with ETXTBSY ("Text file busy") and leaves the old
    # version in place. The restart at the end of this function brings it back.
    # Only touch the running panel once a valid new binary exists (M4): the
    # old order stopped it first and left it down when the build had failed.
    if [[ ! -s "$TMP_PANEL/gre-panel" ]] || ! head -c 4 "$TMP_PANEL/gre-panel" 2>/dev/null | grep -q "ELF"; then
        echo -e "${RED}[!] No valid panel binary was produced — keeping the running version.${NC}"
        rm -rf "$TMP_PANEL"
        return 1
    fi
    if systemctl is-active --quiet gre-panel 2>/dev/null; then
        systemctl stop gre-panel 2>/dev/null || true
    fi
    if ! install -m 0755 "$TMP_PANEL/gre-panel" "${PANEL_BIN}.new" || ! mv -f "${PANEL_BIN}.new" "$PANEL_BIN"; then
        rm -f "${PANEL_BIN}.new"
        echo -e "${RED}[!] Failed to install panel binary — restarting the previous version.${NC}"
        systemctl start gre-panel 2>/dev/null || true
        rm -rf "$TMP_PANEL"
        return 1
    fi
    # /usr/local/bin/hashem IS this script now (no shortcut file anymore):
    # install a copy plus a legacy gre.sh symlink so old muscle memory works.
    # Only when no verified release script was installed above: copying "$0"
    # over it put the old (running) script back, and with $0 = hashem it
    # copied ./hashem.sh from whatever the current directory was (M4).
    if [[ "$NEW_SCRIPT" -ne 1 ]]; then
        if [[ -n "${SRC:-}" && -f "$SRC/../hashem.sh" ]]; then
            install -m 0755 "$SRC/../hashem.sh" "${HASHEM_BIN}.new" 2>/dev/null && mv -f "${HASHEM_BIN}.new" "$HASHEM_BIN" 2>/dev/null || true
        elif [[ -f "$0" && "$(readlink -f "$0")" != "$(readlink -f "$HASHEM_BIN")" ]]; then
            install -m 0755 "$0" "${HASHEM_BIN}.new" 2>/dev/null && mv -f "${HASHEM_BIN}.new" "$HASHEM_BIN" 2>/dev/null || true
        fi
    fi
    rm -rf "$TMP_PANEL"
    chmod +x "$HASHEM_BIN" 2>/dev/null || true
    ln -sf "$HASHEM_SCRIPT" /usr/local/bin/gre.sh 2>/dev/null || true

    cat > /etc/systemd/system/gre-panel.service <<EOF
[Unit]
Description=Hashem Web Panel
After=network.target

[Service]
Type=simple
User=root
Restart=always
RestartSec=5s
ExecStart=${PANEL_BIN}

[Install]
WantedBy=multi-user.target
EOF
    apply_panel_unit_limits /etc/systemd/system/gre-panel.service
    # older installs: frp units and configs, and a cap on the journal
    frp_units_refresh
    frp_log_level_apply >/dev/null 2>&1 || true
    journald_cap_apply

    ensure_panel_pass
    systemctl daemon-reload
    systemctl enable gre-panel >/dev/null 2>&1
    systemctl restart gre-panel
    sleep 2

    if systemctl is-active --quiet gre-panel && [[ "$PANEL_BASE" == "hashem-node" ]]; then
        echo -e "${GREEN}[OK] Node core installed and running (no web panel on this server).${NC}"
    elif systemctl is-active --quiet gre-panel; then
        echo -e "${GREEN}[OK] Panel installed and running.${NC}"
        # full credentials right here — no need to open another menu
        echo ""
        echo -e "${CYAN}=== Panel credentials ===${NC}"
        show_panel_url
        # auto port: if 7777 was busy the binary picked the next free one
        _APORT=$(grep -o '"port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*')
        if [[ -n "$_APORT" && "$_APORT" != "7777" ]]; then
            echo -e "${YELLOW}[!] Port 7777 was busy — panel auto-switched to ${_APORT} (saved, survives restarts).${NC}"
        fi
    else
        echo -e "${RED}[!] Panel failed to start — see: journalctl -u gre-panel${NC}"
        return 1
    fi
}

# panel_address [http]: the address to open the panel at. With a certificate
# the panel serves HTTPS on tls_port, named after the domain it was issued for
# (Settings → HTTPS, `hashem tls issue`), so that is shown instead of the IP;
# "http" asks for the plain-HTTP address, which stays on "port".
panel_address() {
    local cfg="${PANEL_CONFIG_DIR}/panel.json" tls="${PANEL_CONFIG_DIR}/tls"
    [[ ! -f "$cfg" && -f "${PANEL_CONFIG_DIR}/config.json" ]] && cfg="${PANEL_CONFIG_DIR}/config.json"
    local port base tport ip name
    port=$(grep -o '"port": *[0-9]*' "$cfg" 2>/dev/null | grep -o '[0-9]*' | head -n1)
    base=$(grep -o '"base_path": *"[^"]*"' "$cfg" 2>/dev/null | cut -d'"' -f4)
    ip=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    if [[ "${1:-}" != "http" && -s "${tls}/server.crt" && -s "${tls}/server.key" ]]; then
        tport=$(grep -o '"tls_port": *[0-9]*' "$cfg" 2>/dev/null | grep -o '[0-9]*$' | head -n1)
        name=$(grep -o '"domain": *"[^"]*"' "${tls}/meta.json" 2>/dev/null | cut -d'"' -f4)
        name=${name:-${ip:-<this-server-ip>}}
        [[ "$name" == *:* ]] && name="[${name}]"
        echo "https://${name}:${tport:-7443}/${base}${base:+/}"
        return
    fi
    echo "http://${ip:-<this-server-ip>}:${port:-7777}/${base}${base:+/}"
}

show_panel_url() {
    local cfg="${PANEL_CONFIG_DIR}/panel.json"
    if [[ ! -f "$cfg" && -f "${PANEL_CONFIG_DIR}/config.json" ]]; then
        cfg="${PANEL_CONFIG_DIR}/config.json"
    fi
    if [[ ! -f "$cfg" ]]; then
        echo -e "${YELLOW}Panel is not installed on this server (no ${PANEL_CONFIG_DIR}/panel.json). Run Setup first.${NC}"
        return 1
    fi
    local user url http
    user=$(grep -o '"username": *"[^"]*"' "$cfg" 2>/dev/null | cut -d'"' -f4)
    user=${user:-admin}
    url=$(panel_address)
    http=$(panel_address http)
    echo -e "${GREEN}Panel URL:  ${CYAN}${url}${NC}"
    [[ "$url" != "$http" ]] && echo -e "${GREEN}HTTP:       ${CYAN}${http}${NC}"
    echo -e "${GREEN}Username:   ${CYAN}${user}${NC}"
    if [[ -n "$PANEL_PASS" ]]; then
        echo -e "${GREEN}Password:   ${CYAN}${PANEL_PASS}${NC} ${YELLOW}(Please record this password now!)${NC}"
    else
        echo -e "${GREEN}Password:   ${YELLOW}(unchanged — your existing password is kept. Reset anytime: ${CYAN}hashem pass${YELLOW})${NC}"
    fi
}

# reset_panel_password: change web panel password interactively or with auto-generation
reset_panel_password() {
    check_root
    echo -e "\n${CYAN}══════════════════════════════════════════════════════════════${NC}"
    echo -e "${CYAN}             RESET HASHEM WEB PANEL PASSWORD                  ${NC}"
    echo -e "${CYAN}══════════════════════════════════════════════════════════════${NC}"
    echo ""
    echo -e "${YELLOW}Enter new password for user 'admin' (minimum 8 chars).${NC}"
    echo -e "${YELLOW}Or press Enter to auto-generate a secure random password.${NC}"
    echo ""
    read -p "New Password: " USER_NEW_PASS
    if [[ -z "$USER_NEW_PASS" ]]; then
        USER_NEW_PASS=$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16)
    else
        if [[ ${#USER_NEW_PASS} -lt 8 ]]; then
            echo -e "${RED}[!] Password must be at least 8 characters long.${NC}"
            return 1
        fi
    fi

    cli_set_panel_password "$USER_NEW_PASS"
}

cli_set_panel_password() {
    local PASS="$1"
    if [[ ${#PASS} -lt 8 ]]; then
        echo -e "${RED}[!] Password must be at least 8 characters long.${NC}"
        return 1
    fi

    if [[ -x /usr/local/bin/gre-panel ]]; then
        /usr/local/bin/gre-panel password "$PASS"
        PANEL_PASS="$PASS"
        systemctl restart gre-panel 2>/dev/null || true
        return 0
    fi

    local HASH
    HASH=$(echo -n "$PASS" | sha256sum | awk '{print $1}')
    if [[ -z "$HASH" ]] || ! command -v python3 >/dev/null 2>&1; then
        echo -e "${RED}[!] Cannot hash password (requires python3 + sha256sum).${NC}"
        return 1
    fi

    mkdir -p /etc/gre-panel
    python3 - "$HASH" <<'PYEOF'
import json, sys, os
p = '/etc/gre-panel/panel.json'
bak = '/etc/gre-panel/panel.json.bak'
d = {}
try:
    with open(p) as f:
        d = json.load(f)
except Exception:
    try:
        with open(bak) as f:
            d = json.load(f)
    except Exception:
        pass
if not d or not isinstance(d, dict):
    d = {"username": "admin", "port": 7777, "base_path": "panel"}
if "base_path" not in d or not str(d.get("base_path", "")).strip():
    d["base_path"] = "panel"
d['pass_hash'] = sys.argv[1]
with open(p + ".tmp", "w") as f:
    json.dump(d, f, indent=2)
os.replace(p + ".tmp", p)
os.chmod(p, 0o600)
try:
    with open(bak, "w") as f:
        json.dump(d, f, indent=2)
    os.chmod(bak, 0o600)
except Exception:
    pass
PYEOF

    echo ""
    echo -e "${GREEN}[OK] Web panel password successfully updated!${NC}"
    echo -e "${GREEN}Username:     ${CYAN}admin${NC}"
    echo -e "${GREEN}New Password: ${CYAN}${PASS}${NC}"
    echo -e "${YELLOW}Please save this password securely.${NC}"
    echo ""
}


# panel_cfg_set KEY VALUE — atomic JSON edit of /etc/gre-panel/panel.json (python3), 0600.
panel_cfg_set() {
    local KEY="$1" VAL="$2"
    [[ -f /etc/gre-panel/panel.json ]] || { echo -e "${RED}[!] Panel is not installed (no /etc/gre-panel/panel.json).${NC}"; return 1; }
    command -v python3 >/dev/null 2>&1 || { echo -e "${RED}[!] python3 is required.${NC}"; return 1; }
    python3 - "$KEY" "$VAL" <<'PYEOF' || return 1
import json, os, sys
p = '/etc/gre-panel/panel.json'
k, v = sys.argv[1], sys.argv[2]
try:
    d = json.load(open(p))
except Exception as e:
    print("cannot read panel.json: %s" % e, file=sys.stderr); sys.exit(1)
if k == 'port':
    try: v = int(v)
    except ValueError: print("port must be a number", file=sys.stderr); sys.exit(1)
d[k] = v
tmp = p + ".tmp"
json.dump(d, open(tmp, 'w'), indent=2)
os.replace(tmp, p)
os.chmod(p, 0o600)
PYEOF
    chmod 600 /etc/gre-panel/panel.json 2>/dev/null || true
}

# cli_panel_port PORT — change panel HTTP port (1-65535, not 80/443, not a tunnel port), restart only gre-panel.
cli_panel_port() {
    check_root
    local PORT="${1:-}"
    [[ -z "$PORT" ]] && read -p "New panel HTTP port (1-65535, current kept if busy-check fails): " PORT
    [[ "$PORT" =~ ^[0-9]+$ ]] && [[ "$PORT" -ge 1 && "$PORT" -le 65535 ]] || { echo -e "${RED}[!] Port must be 1-65535.${NC}"; return 1; }
    [[ "$PORT" == "80" || "$PORT" == "443" ]] && { echo -e "${RED}[!] Ports 80/443 are reserved — use a reverse proxy or the HTTPS listener instead.${NC}"; return 1; }
    local TPORT; TPORT=$(grep -o '"tls_port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*')
    [[ -n "$TPORT" && "$PORT" == "$TPORT" ]] && { echo -e "${RED}[!] Port $PORT is already the panel HTTPS port.${NC}"; return 1; }
    panel_cfg_set port "$PORT" || return 1
    systemctl restart gre-panel 2>/dev/null || true
    echo -e "${GREEN}[OK] Panel HTTP port set to ${CYAN}${PORT}${GREEN} (gre-panel restarted; tunnels unaffected).${NC}"
    show_panel_url
}

# cli_panel_user USERNAME — change panel login username (3-64 chars), restart only gre-panel.
cli_panel_user() {
    check_root
    local USER="${1:-}"
    [[ -z "$USER" ]] && read -p "New panel username (3-64 chars, letters/digits/._-): " USER
    [[ "$USER" =~ ^[A-Za-z0-9._-]{3,64}$ ]] || { echo -e "${RED}[!] Invalid username (3-64 chars: letters, digits, . _ -).${NC}"; return 1; }
    panel_cfg_set username "$USER" || return 1
    systemctl restart gre-panel 2>/dev/null || true
    echo -e "${GREEN}[OK] Panel username set to ${CYAN}${USER}${GREEN} (gre-panel restarted; tunnels unaffected).${NC}"
    show_panel_url
}

# cli_panel_path PATH — change panel URL base path (4-64 chars), restart only gre-panel.
cli_panel_path() {
    check_root
    local BASE="${1:-}"
    [[ -z "$BASE" ]] && read -p "New panel path (4-64 chars, letters/digits/_/-, e.g. my-panel-1): " BASE
    [[ "$BASE" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{2,62}[A-Za-z0-9]$ ]] || { echo -e "${RED}[!] Invalid path (4-64 chars, letters/digits/_/-, cannot start/end with -).${NC}"; return 1; }
    panel_cfg_set base_path "$BASE" || return 1
    systemctl restart gre-panel 2>/dev/null || true
    echo -e "${GREEN}[OK] Panel path set to ${CYAN}${BASE}${GREEN} (gre-panel restarted; tunnels unaffected).${NC}"
    show_panel_url
}

# panel_tls_custom: install the admin's own cert/key (files or server paths).
# panel-tls-custom <cert> <key> — copies into /etc/gre-panel/tls, keeps .bak, restarts only gre-panel.
panel_tls_custom() {
    local CERT="${1:-}" KEY="${2:-}"
    [[ -z "$CERT" ]] && read -p "Certificate file (PEM, .crt/.pem): " CERT
    [[ -z "$KEY" ]] && read -p "Private key file (PEM, .key/.pem): " KEY
    [[ -f "$CERT" ]] || { echo -e "${RED}[!] Certificate file not found: $CERT${NC}"; return 1; }
    [[ -f "$KEY" ]] || { echo -e "${RED}[!] Key file not found: $KEY${NC}"; return 1; }
    if panel_supports "tls \["; then
        "$PANEL_BIN" tls custom "$CERT" "$KEY" || return 1
        panel_restart_quiet
        return 0
    fi
    command -v python3 >/dev/null 2>&1 || { echo -e "${RED}[!] python3 is required (keypair check).${NC}"; return 1; }
    python3 - "$CERT" "$KEY" <<'PYEOF' || return 1
import ssl, sys
try:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(sys.argv[1], sys.argv[2])
except Exception as e:
    print("cert/key do not match: %s" % e, file=sys.stderr); sys.exit(1)
PYEOF
    mkdir -p /etc/gre-panel/tls
    [[ -f /etc/gre-panel/tls/server.crt ]] && cp -f /etc/gre-panel/tls/server.crt /etc/gre-panel/tls/server.crt.bak
    [[ -f /etc/gre-panel/tls/server.key ]] && cp -f /etc/gre-panel/tls/server.key /etc/gre-panel/tls/server.key.bak
    [[ -f /etc/gre-panel/tls/meta.json ]] && cp -f /etc/gre-panel/tls/meta.json /etc/gre-panel/tls/meta.json.bak
    cp -f "$CERT" /etc/gre-panel/tls/server.crt && cp -f "$KEY" /etc/gre-panel/tls/server.key || {
        echo -e "${RED}[!] Copy failed — previous configuration kept intact.${NC}"
        [[ -f /etc/gre-panel/tls/server.crt.bak ]] && mv -f /etc/gre-panel/tls/server.crt.bak /etc/gre-panel/tls/server.crt
        [[ -f /etc/gre-panel/tls/server.key.bak ]] && mv -f /etc/gre-panel/tls/server.key.bak /etc/gre-panel/tls/server.key
        return 1
    }
    chmod 600 /etc/gre-panel/tls/server.key
    echo "{\"label\":\"custom cert\",\"issued_at\":\"$(date '+%F %T')\"}" > /etc/gre-panel/tls/meta.json
    rm -f /etc/gre-panel/tls/*.bak
    systemctl restart gre-panel 2>/dev/null || true
    sleep 2
    local PORT BASE TPORT
    PORT=$(grep -o '"port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); PORT=${PORT:-7777}
    BASE=$(grep -o '"base_path": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4)
    TPORT=$(grep -o '"tls_port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); TPORT=${TPORT:-7443}
    echo -e "${GREEN}[OK] Custom certificate installed: ${CYAN}https://<this-server-ip>:${TPORT}/${BASE}${NC}"
    echo -e "${GREEN}    HTTP still works: ${CYAN}http://<this-server-ip>:${PORT}/${BASE}${NC}"
    echo -e "${GREEN}    Tunnel infrastructure continues running without interruption.${NC}"
}

# panel_tls_ip: self-signed HTTPS on the server IP via a persistent local CA.
# panel-tls-ip [IP] — CA kept 10y in /etc/gre-panel/tls, server cert 825d, restarts only gre-panel.
panel_tls_ip() {
    local IP="${1:-}"
    if panel_supports "tls \["; then
        "$PANEL_BIN" tls ip ${IP:+"$IP"} || return 1
        panel_restart_quiet
        return 0
    fi
    if [[ -z "$IP" ]]; then
        IP=$(ip route get 1.1.1.1 2>/dev/null | awk "/src/ {for (i=1; i<=NF; i++) if (\$i==\"src\") {print \$(i+1); exit}}")
        [[ -z "$IP" ]] && read -p "Server IP for the certificate: " IP
    fi
    [[ "$IP" =~ ^[0-9a-fA-F.:]+$ ]] || { echo -e "${RED}[!] Not a valid IP: $IP${NC}"; return 1; }
    command -v openssl >/dev/null 2>&1 || { echo -e "${RED}[!] openssl is required.${NC}"; return 1; }
    mkdir -p /etc/gre-panel/tls
    if [[ ! -f /etc/gre-panel/tls/hashem-ca.crt ]]; then
        echo -e "${CYAN}[*] Creating local CA (10 years, install once in your browser/OS)...${NC}"
        openssl req -x509 -newkey rsa:3072 -keyout /etc/gre-panel/tls/hashem-ca.key -out /etc/gre-panel/tls/hashem-ca.crt -days 3650 -nodes -subj "/O=Hashem Panel Local CA/CN=Hashem Panel Local CA" 2>/dev/null || return 1
        chmod 600 /etc/gre-panel/tls/hashem-ca.key
    fi
    [[ -f /etc/gre-panel/tls/server.crt ]] && cp -f /etc/gre-panel/tls/server.crt /etc/gre-panel/tls/server.crt.bak
    [[ -f /etc/gre-panel/tls/server.key ]] && cp -f /etc/gre-panel/tls/server.key /etc/gre-panel/tls/server.key.bak
    [[ -f /etc/gre-panel/tls/meta.json ]] && cp -f /etc/gre-panel/tls/meta.json /etc/gre-panel/tls/meta.json.bak
    local TMP; TMP=$(mktemp -d)
    openssl req -newkey rsa:2048 -nodes -keyout "$TMP/server.key" -out "$TMP/server.csr" -subj "/O=Hashem Panel/CN=$IP" 2>/dev/null || { rm -rf "$TMP"; return 1; }
    printf "subjectAltName=IP:%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n" "$IP" > "$TMP/ext.cnf"
    openssl x509 -req -in "$TMP/server.csr" -CA /etc/gre-panel/tls/hashem-ca.crt -CAkey /etc/gre-panel/tls/hashem-ca.key -CAcreateserial -out "$TMP/server.crt" -days 825 -extfile "$TMP/ext.cnf" 2>/dev/null || {
        echo -e "${RED}[!] Signing failed — previous configuration kept intact.${NC}"
        rm -rf "$TMP"; return 1
    }
    cp -f "$TMP/server.crt" /etc/gre-panel/tls/server.crt && cp -f "$TMP/server.key" /etc/gre-panel/tls/server.key || {
        echo -e "${RED}[!] Install failed — previous configuration kept intact.${NC}"
        rm -rf "$TMP"; return 1
    }
    rm -rf "$TMP"
    chmod 600 /etc/gre-panel/tls/server.key
    echo "{\"domain\":\"$IP\",\"issuer\":\"Hashem Panel Local CA (self-signed)\",\"issued_at\":\"$(date '+%F %T')\"}" > /etc/gre-panel/tls/meta.json
    rm -f /etc/gre-panel/tls/*.bak
    systemctl restart gre-panel 2>/dev/null || true
    sleep 2
    local BASE TPORT
    BASE=$(grep -o '"base_path": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4)
    TPORT=$(grep -o '"tls_port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); TPORT=${TPORT:-7443}
    echo -e "${GREEN}[OK] Self-signed HTTPS ready: ${CYAN}https://${IP}:${TPORT}/${BASE}${NC}"
    echo -e "${GREEN}    Install once to remove the browser warning: ${CYAN}/etc/gre-panel/tls/hashem-ca.crt${NC}"
    echo -e "${GREEN}    Tunnel infrastructure continues running without interruption.${NC}"
}

# Dedicated backup key for encrypted backups (CWE-256: decouples backup key from login password)
ensure_backup_key() {
    mkdir -p /etc/gre-panel
    if [[ ! -f /etc/gre-panel/backup.key ]]; then
        if [[ -f /etc/gre-panel/panel.pass ]]; then
            mv /etc/gre-panel/panel.pass /etc/gre-panel/backup.key
            chmod 600 /etc/gre-panel/backup.key
        else
            tr -dc 'a-zA-Z0-9' </dev/urandom | head -c 32 > /etc/gre-panel/backup.key
            chmod 600 /etc/gre-panel/backup.key
        fi
    fi
    # Security Migration (CWE-256): Delete legacy plaintext panel.pass
    rm -f /etc/gre-panel/panel.pass
}

# make sure panel config exists. Passwords are never stored as plaintext on disk (CWE-256).
ensure_panel_pass() {
    ensure_backup_key
    # Migrate legacy config.json to panel.json if needed
    if [[ ! -f /etc/gre-panel/panel.json && -f /etc/gre-panel/config.json ]]; then
        cp -a /etc/gre-panel/config.json /etc/gre-panel/panel.json 2>/dev/null || true
    fi
    if [[ -f /etc/gre-panel/panel.json ]]; then
        if grep -Eq '"(pass_hash|password)" *: *"[^"]+"' /etc/gre-panel/panel.json 2>/dev/null; then
            return 0
        fi
    fi
    echo -e "${YELLOW}[*] No panel config found — generating initial credentials...${NC}"
    local NEWPASS HASH
    # Ask for password if running interactively
    if [[ -t 0 && "${DEBIAN_FRONTEND:-}" != "noninteractive" ]]; then
        echo ""
        echo -e "${CYAN}=== Web Panel Password Setup ===${NC}"
        echo -e "${YELLOW}Enter custom panel password (minimum 8 characters), or press Enter for auto-generated:${NC}"
        read -r USER_PASS
        if [[ -n "$USER_PASS" ]]; then
            while [[ ${#USER_PASS} -lt 8 ]]; do
                echo -e "${RED}[!] Password must be at least 8 characters long.${NC}"
                read -r -p "Password (min 8 chars): " USER_PASS
                [[ -z "$USER_PASS" ]] && break
            done
        fi
        if [[ -n "$USER_PASS" ]]; then
            NEWPASS="$USER_PASS"
        else
            NEWPASS=$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16)
        fi
    else
        NEWPASS=$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16)
    fi
    # Use panel binary to hash and save password with argon2id if available
    if [[ -x /usr/local/bin/gre-panel ]]; then
        /usr/local/bin/gre-panel password "$NEWPASS" >/dev/null 2>&1 || true
        PANEL_PASS="$NEWPASS"
        systemctl restart gre-panel 2>/dev/null || true
        echo -e "${GREEN}[OK] Initial password configured: ${CYAN}${NEWPASS}${NC}"
        echo -e "${YELLOW}[!] NOTE: Passwords are not saved in plaintext on disk (CWE-256). Record it now!${NC}"
        return 0
    fi
    HASH=$(echo -n "$NEWPASS" | sha256sum | awk '{print $1}')
    if [[ -z "$HASH" ]] || ! command -v python3 >/dev/null 2>&1; then
        echo -e "${RED}[!] Cannot initialize panel config (need sha256sum + python3).${NC}"
        return 1
    fi
    python3 - "$HASH" <<'PYEOF'
import json, sys, os
p = '/etc/gre-panel/panel.json'
bak = '/etc/gre-panel/panel.json.bak'
d = {}
try:
    with open(p) as f:
        d = json.load(f)
except Exception:
    try:
        with open(bak) as f:
            d = json.load(f)
    except Exception:
        pass
if not d or not isinstance(d, dict):
    d = {"username": "admin", "port": 7777, "base_path": "panel"}
if "base_path" not in d or not str(d.get("base_path", "")).strip():
    d["base_path"] = "panel"
d['pass_hash'] = sys.argv[1]
with open(p + ".tmp", "w") as f:
    json.dump(d, f, indent=2)
os.replace(p + ".tmp", p)
os.chmod(p, 0o600)
try:
    with open(bak, "w") as f:
        json.dump(d, f, indent=2)
    os.chmod(bak, 0o600)
except Exception:
    pass
PYEOF
    chmod 600 /etc/gre-panel/panel.json
    systemctl restart gre-panel 2>/dev/null || true
    PANEL_PASS="$NEWPASS"
    echo -e "${GREEN}[OK] Initial password generated: ${CYAN}${NEWPASS}${NC}"
    echo -e "${YELLOW}[!] NOTE: Passwords are not saved in plaintext on disk (CWE-256). Record it now!${NC}"
    return 0
}

# save_panel_pass: deprecated for CWE-256 compliance
save_panel_pass() {
    ensure_backup_key
}

