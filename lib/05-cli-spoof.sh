cli_spoof() {
    local SUB="${1:-status}"
    case "$SUB" in
        install|cores)
            pro_ok spoof "Spoof Tunnel" || return 1
            install_spoof_binary || return 1
            ;;
        status)
            if [[ -x "${INSTALL_DIR}/spoof" ]]; then
                echo -e "${GREEN}[OK] Spoof core installed:${NC} $("${INSTALL_DIR}/spoof" --version 2>/dev/null || echo present)"
            else
                echo -e "${YELLOW}[!] Spoof core not installed. Run: hashem spoof install${NC}"
            fi
            systemctl is-active spoof-core >/dev/null 2>&1 && echo -e "  core:      ${GREEN}active${NC}" || echo -e "  core:      ${YELLOW}inactive${NC}"
            systemctl is-active wg-quick@wg-spoof >/dev/null 2>&1 && echo -e "  wireguard: ${GREEN}active${NC}" || echo -e "  wireguard: ${YELLOW}inactive${NC}"
            command -v wg >/dev/null 2>&1 && wg show wg-spoof 2>/dev/null || true
            ;;
        up|start)
            pro_ok spoof "Spoof Tunnel" || return 1
            install_spoof_binary || return 1
            if systemctl restart spoof-core 2>/dev/null && systemctl restart wg-quick@wg-spoof 2>/dev/null; then
                spoof_mark_enabled true
                echo -e "${GREEN}[OK] Spoof tunnel started.${NC}"
            else
                echo -e "${RED}[!] Could not start; set it up in the panel's Spoof tab first.${NC}"
            fi
            ;;
        down|stop)
            systemctl disable --now wg-quick@wg-spoof 2>/dev/null || true
            systemctl disable --now spoof-core 2>/dev/null || true
            spoof_mark_enabled false
            echo -e "${GREEN}[OK] Spoof tunnel stopped.${NC}"
            ;;
        *)
            echo -e "Usage: hashem spoof {install|status|up|down}"
            return 1
            ;;
    esac
}

# ---- Xray Tunnel: the panel's own Xray-core, apart from any Xray panel ----
# Installed to its own directory: never /usr/local/bin/xray (the official
# installer's) nor a panel's (3x-ui, Marzban, ...), whose xray, units and ports
# stay untouched. Units are hashem-xray-N only; nothing is killed by name.
DEFAULT_XRAY_VERSION="v26.3.27"
XRAY_DIR="${XRAY_DIR:-/usr/local/lib/hashem/xray}"
# sha256 of the official v26.3.27 release archives (verified on download).
XRAY_SHA256_amd64="23cd9af937744d97776ee35ecad4972cf4b2109d1e0fe6be9930467608f7c8ae"
XRAY_SHA256_arm64="4d30283ae614e3057f730f67cd088a42be6fdf91f8639d82cb69e48cde80413c"

# xray_unzip ZIP DIR: unzip, else python3, else install unzip and retry.
xray_unzip() {
    unzip -oq "$1" -d "$2" 2>/dev/null && [[ -f "$2/xray" ]] && return 0
    python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$1" "$2" 2>/dev/null \
        && [[ -f "$2/xray" ]] && return 0
    if command -v apt-get >/dev/null 2>&1; then
        wait_for_package_manager_lock 2>/dev/null || true
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unzip >/dev/null 2>&1 || true
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y -q unzip >/dev/null 2>&1 || true
    elif command -v yum >/dev/null 2>&1; then
        yum install -y -q unzip >/dev/null 2>&1 || true
    fi
    unzip -oq "$1" -d "$2" 2>/dev/null && [[ -f "$2/xray" ]]
}

# install_xray_core [--force]: the pinned Xray-core, sha256 checked, into
# XRAY_DIR. A running tunnel keeps its binary until the new one is in place.
install_xray_core() {
    local want="${DEFAULT_XRAY_VERSION#v}"
    if [[ "${1:-}" != "--force" && -x "${XRAY_DIR}/xray" ]] \
        && "${XRAY_DIR}/xray" version 2>/dev/null | head -1 | grep -q " ${want} "; then
        return 0
    fi
    detect_arch
    local ZIP_ARCH
    case "$FRP_ARCH" in
        amd64) ZIP_ARCH="64" ;;
        arm64) ZIP_ARCH="arm64-v8a" ;;
        *) echo -e "${RED}[!] The Xray tunnel supports amd64 and arm64 only (this is ${FRP_ARCH}).${NC}"; return 1 ;;
    esac
    local WANT_SHA GOT_SHA TMP_DIR
    eval "WANT_SHA=\${XRAY_SHA256_${FRP_ARCH}}"
    TMP_DIR=$(mktemp -d)
    local URL="https://github.com/XTLS/Xray-core/releases/download/${DEFAULT_XRAY_VERSION}/Xray-linux-${ZIP_ARCH}.zip"
    echo -e "${CYAN}[*] Downloading Xray-core ${DEFAULT_XRAY_VERSION} (${FRP_ARCH})...${NC}"
    if ! download_with_fallback "${TMP_DIR}/xray.zip" "$URL" 180; then
        echo -e "${RED}[!] Failed to download Xray-core from GitHub or mirrors.${NC}"
        rm -rf "$TMP_DIR"; return 1
    fi
    GOT_SHA=$(sha256sum "${TMP_DIR}/xray.zip" 2>/dev/null | awk '{print $1}')
    if [[ "$GOT_SHA" != "$WANT_SHA" ]]; then
        echo -e "${RED}[!] Xray-core checksum mismatch — refusing to install.${NC}"
        echo -e "    want ${WANT_SHA}\n    got  ${GOT_SHA}"
        rm -rf "$TMP_DIR"; return 1
    fi
    mkdir -p "${TMP_DIR}/x"
    if ! xray_unzip "${TMP_DIR}/xray.zip" "${TMP_DIR}/x"; then
        echo -e "${RED}[!] Could not unpack Xray-core (install unzip or python3).${NC}"
        rm -rf "$TMP_DIR"; return 1
    fi
    mkdir -p "$XRAY_DIR"
    local f
    for f in geoip.dat geosite.dat; do
        [[ -f "${TMP_DIR}/x/$f" ]] && install -m 0644 "${TMP_DIR}/x/$f" "${XRAY_DIR}/$f"
    done
    # replace by rename: a running hashem-xray keeps the old file open
    install -m 0755 "${TMP_DIR}/x/xray" "${XRAY_DIR}/xray.new" && mv -f "${XRAY_DIR}/xray.new" "${XRAY_DIR}/xray"
    rm -rf "$TMP_DIR"
    if "${XRAY_DIR}/xray" version >/dev/null 2>&1; then
        echo -e "${GREEN}[OK] Xray-core ${DEFAULT_XRAY_VERSION} installed to ${XRAY_DIR}.${NC}"
        return 0
    fi
    echo -e "${RED}[!] Xray-core was installed but does not run on this server.${NC}"
    return 1
}

# xray_link_units: the Xray tunnel's units on this server (hashem-xray-N).
xray_link_units() {
    local f
    for f in /etc/systemd/system/hashem-xray-[0-9]*.service; do
        [[ -f $f ]] && basename "$f"
    done
}

# xray_enabled_units: the links that should run (a link stopped in the panel
# is disabled and stays stopped on `hashem xray start`).
xray_enabled_units() {
    local u
    for u in $(xray_link_units); do
        systemctl is-enabled --quiet "$u" 2>/dev/null && echo "$u"
    done
}

# xray_remove_all: stop and remove the tunnel's units and its Xray-core.
# The panel's link settings stay, so installing again brings them back.
xray_remove_all() {
    xray_link_units | xargs -r systemctl disable --now >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/hashem-xray-[0-9]*.service
    systemctl daemon-reload >/dev/null 2>&1 || true
    rm -rf "$XRAY_DIR"
}

# cli_xray: terminal entry for the Xray tunnel. Installing the core is a new
# setup and needs Pro; status, logs, start, stop and restart of links that
# exist never ask (see pro_ok).
cli_xray() {
    local SUB="${1:-status}" u
    case "$SUB" in
        install|core)
            pro_ok xray "Xray Tunnel" || return 1
            install_xray_core "${2:-}" ;;
        status)
            if [[ -x "${XRAY_DIR}/xray" ]]; then
                echo -e "${GREEN}[OK] Xray-core:${NC} $("${XRAY_DIR}/xray" version 2>/dev/null | head -1)"
            else
                echo -e "${YELLOW}[!] Xray-core not installed. Run: hashem xray install${NC}"
            fi
            local n=0
            for u in $(xray_link_units); do
                n=$((n + 1))
                if systemctl is-active --quiet "$u"; then
                    echo -e "  ${u%.service}: ${GREEN}active${NC}"
                else
                    echo -e "  ${u%.service}: ${YELLOW}$(systemctl is-active "$u" 2>/dev/null)${NC}"
                fi
            done
            (( n )) || echo "  No Xray tunnel links yet: set one up in the panel's Xray tab."
            ;;
        start|up)
            xray_enabled_units | xargs -r systemctl start && echo -e "${GREEN}[OK] Xray tunnel links started.${NC}" ;;
        stop|down)
            xray_link_units | xargs -r systemctl stop; echo -e "${GREEN}[OK] Xray tunnel links stopped.${NC}" ;;
        restart)
            xray_enabled_units | xargs -r systemctl restart && echo -e "${GREEN}[OK] Xray tunnel links restarted.${NC}" ;;
        logs)
            journalctl -u 'hashem-xray-*' -n "${2:-100}" --no-pager ;;
        uninstall|remove)
            xray_remove_all
            echo -e "${GREEN}[OK] Xray tunnel removed (its links stay in the panel; install again to bring them back).${NC}" ;;
        *)
            echo -e "Usage: hashem xray {install|status|start|stop|restart|logs [N]|uninstall}"
            return 1 ;;
    esac
}

backhaul_ensure_tls() {
    mkdir -p "$BACKHAUL_CONFIG_DIR"
    if [[ ! -f "${BACKHAUL_CONFIG_DIR}/server.crt" || ! -f "${BACKHAUL_CONFIG_DIR}/server.key" ]]; then
        echo -e "${CYAN}[*] Generating self-signed TLS certificate for Backhaul WSS...${NC}"
        openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
            -keyout "${BACKHAUL_CONFIG_DIR}/server.key" \
            -out "${BACKHAUL_CONFIG_DIR}/server.crt" \
            -subj "/CN=backhaul" >/dev/null 2>&1 || true
        chmod 600 "${BACKHAUL_CONFIG_DIR}/server.key" 2>/dev/null || true
    fi
}

backhaul_write_server_conf_v1() {
    local CONF_FILE="$1"
    local BIND_ADDR="$2"
    local TRANSPORT="${3:-tcpmux}"
    local TOKEN="$4"
    local PORTS_LIST="$5"

    mkdir -p "$(dirname "$CONF_FILE")"
    if [[ "$TRANSPORT" == "wss" || "$TRANSPORT" == "wssmux" ]]; then
        backhaul_ensure_tls
    fi

    cat <<EOF > "$CONF_FILE"
[server]
bind_addr = "${BIND_ADDR}"
transport = "${TRANSPORT}"
token = "${TOKEN}"
keepalive_period = 75
nodelay = true
heartbeat = 40
channel_size = 2048
sniffer = false
web_port = 0
sniffer_log = ""
log_level = "info"
EOF
    if backhaul_udp_wanted "$TRANSPORT"; then
        echo "accept_udp = true" >> "$CONF_FILE"
    fi

    if [[ "$TRANSPORT" == "wss" || "$TRANSPORT" == "wssmux" ]]; then
        cat <<EOF >> "$CONF_FILE"
tls_cert = "${BACKHAUL_CONFIG_DIR}/server.crt"
tls_key = "${BACKHAUL_CONFIG_DIR}/server.key"
EOF
    fi

    echo "ports = [" >> "$CONF_FILE"
    local FIRST=1
    IFS=', ' read -ra ADDR <<< "$PORTS_LIST"
    for p in "${ADDR[@]}"; do
        p=$(echo "$p" | xargs)
        [[ -z "$p" ]] && continue
        if [[ $FIRST -eq 1 ]]; then
            echo "  \"$p\"" >> "$CONF_FILE"
            FIRST=0
        else
            echo "  ,\"$p\"" >> "$CONF_FILE"
        fi
    done
    echo "]" >> "$CONF_FILE"
}

# connection_pool for a Backhaul client: perf.json backhaul_pool (Performance
# tab), 8 when unset. Every writer of a client config uses it.
backhaul_pool_size() {
    pool_clamp "$(perf_get_int backhaul_pool 8)" 1 64
}

# backhaul_pool_apply N: write connection_pool into the running client config
# and restart backhaul-client, only when it changed (same as the panel).
backhaul_pool_apply() {
    local N="$1" F CHANGED=0 FOUND=0
    for F in "${BACKHAUL_CONF_DIR:-/etc/backhaul}/client.toml" "${PANEL_CONFIG_DIR}/client.toml"; do
        [[ -f "$F" ]] || continue
        FOUND=1
        grep -Eq '^[[:space:]]*connection_pool[[:space:]]*=' "$F" || { echo -e "${YELLOW}[!] $F has no connection_pool line: set the tunnel up again.${NC}"; continue; }
        grep -Eq "^[[:space:]]*connection_pool[[:space:]]*=[[:space:]]*${N}[[:space:]]*$" "$F" && continue
        sed -i -E "s/^([[:space:]]*connection_pool[[:space:]]*=[[:space:]]*)[0-9]+/\1${N}/" "$F"
        CHANGED=1
    done
    if (( ! FOUND )); then
        echo -e "${GREEN}[OK] Backhaul pool saved: ${N}. New Backhaul client setups use it (this server has none).${NC}"
    elif (( CHANGED )); then
        systemctl restart backhaul-client 2>/dev/null || true
        echo -e "${GREEN}[OK] Backhaul pool set to ${N}; backhaul-client restarted.${NC}"
    else
        echo -e "${GREEN}[OK] Backhaul pool already ${N}.${NC}"
    fi
}

backhaul_write_client_conf_v1() {
    local CONF_FILE="$1"
    local REMOTE_ADDR="$2"
    local TRANSPORT="${3:-tcpmux}"
    local TOKEN="$4"
    local POOL
    POOL=$(backhaul_pool_size 2>/dev/null); [[ "$POOL" =~ ^[0-9]+$ ]] || POOL=8

    mkdir -p "$(dirname "$CONF_FILE")"
    cat <<EOF > "$CONF_FILE"
[client]
remote_addr = "${REMOTE_ADDR}"
transport = "${TRANSPORT}"
token = "${TOKEN}"
connection_pool = ${POOL}
nodelay = true
retry_interval = 3
keepalive_period = 75
sniffer = false
web_port = 0
sniffer_log = ""
log_level = "info"
EOF
}

# B-03: hashem installs upstream Backhaul (DEFAULT_BACKHAUL_VERSION), which reads
# the flat [server]/[client] schema. A v2.x core placed at INSTALL_DIR/backhaul
# by the operator reads the sectioned one ([listener]/[dialer]/[transport]/
# [security]/[ports]) and exits with "neither server nor client configuration
# is properly set" on the other. Pick the schema from the installed core.
backhaul_is_v2() {
    local bin="${INSTALL_DIR:-/usr/local/bin}/backhaul" v
    [[ -x "$bin" ]] || bin="$(command -v backhaul 2>/dev/null)"
    [[ -n "$bin" ]] || return 1
    v="$("$bin" -v 2>/dev/null | head -n1)"
    [[ "$v" =~ ^v?2\. ]]
}

# Transports the installed core accepts. Checked against the real v0.7.2 core:
# every one carries TCP except udp, which carries UDP only.
BACKHAUL_TRANSPORTS="tcp tcpmux ws wss wsmux wssmux udp"
backhaul_transport_ok() { [[ -n "$1" && " $BACKHAUL_TRANSPORTS " == *" $1 "* ]]; }

# UDP forwarding (BH_ACCEPT_UDP=1, set by --udp, the menu or a bundle). The tcp
# transport carries it inside the tunnel (accept_udp); the core ignores
# accept_udp on tcpmux and the ws family, so those get a UDP companion below.
backhaul_udp_wanted() { [[ "${BH_ACCEPT_UDP:-0}" == "1" && "$1" == "tcp" ]]; }

# The UDP companion: a second Backhaul with the udp transport next to a
# TCP-only tunnel, same token and same ports. The v0.7.2 core opens the udp
# transport's control channel on TCP, so the companion has its own control
# port (BH_UDP_PORT: the first free one after the tunnel's port on the Iran
# side; the bundle carries it to the foreign side). Its unit
# backhaul-udp-<name> is PartOf the main unit, so every start, stop and restart
# of the tunnel takes it along, and it rebuilds its config from the main one on
# each start (ExecCondition), so any change of the main config reaches it.
backhaul_udp_companion_wanted() { [[ "${BH_ACCEPT_UDP:-0}" == "1" && "$1" != "tcp" && "$1" != "udp" ]]; }
backhaul_udp_unit() { echo "backhaul-udp-${1#backhaul-}"; }

# backhaul_conf_transport CONF: the transport of a Backhaul config (v1 or v2).
backhaul_conf_transport() {
    sed -n -E 's/^[[:space:]]*(transport|type)[[:space:]]*=[[:space:]]*"([a-z]+)".*/\2/p' "$1" 2>/dev/null | head -n1
}

# backhaul_conf_port CONF: the port of bind_addr (server) or remote_addr (client).
backhaul_conf_port() {
    sed -n -E 's/^[[:space:]]*(bind_addr|remote_addr)[[:space:]]*=[[:space:]]*".*:([0-9]+)".*/\2/p' "$1" 2>/dev/null | head -n1
}

# backhaul_udp_conf MAIN OUT PORT: writes the companion config from the main
# one, on control port PORT. Exit 1 (systemd skips the unit, no failure) when
# the main config is gone or carries UDP itself (transport tcp or udp).
backhaul_udp_conf() {
    local main=$1 out=$2 port=$3 tr
    [[ -f "$main" && -n "$out" && "$port" =~ ^[0-9]+$ ]] || return 1
    tr=$(backhaul_conf_transport "$main")
    [[ -n "$tr" && "$tr" != tcp && "$tr" != udp ]] || return 1
    mkdir -p "$(dirname "$out")"
    sed -E -e 's/^([[:space:]]*(transport|type)[[:space:]]*=[[:space:]]*)"[a-z]+"/\1"udp"/' \
        -e "s/^([[:space:]]*(bind_addr|remote_addr)[[:space:]]*=[[:space:]]*\".*:)[0-9]+\"/\1${port}\"/" \
        -e '/^[[:space:]]*accept_udp[[:space:]]*=/d' \
        -e 's/^([[:space:]]*web_port[[:space:]]*=).*/\1 0/' \
        -e 's/^([[:space:]]*sniffer[[:space:]]*=).*/\1 false/' "$main" > "$out.tmp" || { rm -f "$out.tmp"; return 1; }
    chmod 600 "$out.tmp" 2>/dev/null || true  # holds the auth token
    mv -f "$out.tmp" "$out"
}

# backhaul_udp_port UNIT: the control port of UNIT's companion ("" when none).
backhaul_udp_port() {
    local d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"
    sed -n -E 's/^ExecCondition=.* ([0-9]+)$/\1/p' "$d/$(backhaul_udp_unit "$1").service" 2>/dev/null | head -n1
}

# backhaul_udp_pick_port MAIN_PORT: the first port after MAIN_PORT that nothing
# listens on and no other Backhaul config or companion uses.
backhaul_udp_pick_port() {
    local p=$(( $1 + 1 )) i d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"
    for ((i = 0; i < 200; i++, p++)); do
        (( p > 65535 )) && p=20000
        ss -Hltn "sport = :$p" 2>/dev/null | grep -q . && continue
        ss -Hlun "sport = :$p" 2>/dev/null | grep -q . && continue
        grep -Eqs ":${p}\"" "${BACKHAUL_CONFIG_DIR}"/*.toml && continue
        grep -Eqs "^ExecCondition=.* ${p}\$" "$d"/backhaul-udp-*.service && continue
        echo "$p"; return 0
    done
    echo $(( $1 + 1 ))
}

# backhaul_udp_remove UNIT: stops and deletes the UDP companion of UNIT.
backhaul_udp_remove() {
    local d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" u
    u=$(backhaul_udp_unit "$1")
    [[ -f "$d/$u.service" ]] || { rm -f "${BACKHAUL_CONFIG_DIR}/udp/$1.toml"; return 0; }
    systemctl disable --now "$u.service" >/dev/null 2>&1 || true
    rm -f "$d/$u.service" "${BACKHAUL_CONFIG_DIR}/udp/$1.toml"
    systemctl daemon-reload >/dev/null 2>&1 || true
}

# backhaul_udp_on UNIT: the tunnel of UNIT forwards UDP (companion or accept_udp).
backhaul_udp_on() {
    local d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" conf
    [[ -f "$d/$(backhaul_udp_unit "$1").service" ]] && return 0
    conf=$(sed -n -E 's/^ExecStart=.* -c (.*)$/\1/p' "$d/$1.service" 2>/dev/null | head -n1)
    [[ -n "$conf" ]] && grep -Eq '^[[:space:]]*accept_udp[[:space:]]*=[[:space:]]*true' "$conf" 2>/dev/null
}

# backhaul_udp_apply UNIT CONF: after the main unit is written, adds the UDP
# companion when it is wanted (BH_ACCEPT_UDP and a TCP-only transport) and
# removes it otherwise. The control port is BH_UDP_PORT (from the bundle), the
# one the companion already has, or the first free one after the tunnel's;
# BH_UDP_PORT holds it afterwards for the bundle.
backhaul_udp_apply() {
    local unit=$1 conf=$2 d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" u out tr port
    tr=$(backhaul_conf_transport "$conf")
    if ! backhaul_udp_companion_wanted "$tr"; then
        backhaul_udp_remove "$unit"
        return 0
    fi
    u=$(backhaul_udp_unit "$unit")
    out="${BACKHAUL_CONFIG_DIR}/udp/${unit}.toml"
    port=${BH_UDP_PORT:-}
    [[ "$port" =~ ^[0-9]+$ ]] || port=$(backhaul_udp_port "$unit")
    if [[ ! "$port" =~ ^[0-9]+$ ]]; then
        if [[ "$unit" == backhaul-server* ]]; then
            port=$(backhaul_udp_pick_port "$(backhaul_conf_port "$conf")")
        else
            port=$(( $(backhaul_conf_port "$conf") + 1 ))  # a bundle without the port: the Iran default
        fi
    fi
    BH_UDP_PORT=$port
    backhaul_udp_conf "$conf" "$out" "$port" || return 1
    cat > "$d/$u.service" <<UNIT
[Unit]
Description=Backhaul UDP for ${unit} (udp transport, control port ${port})
PartOf=${unit}.service
After=${unit}.service

[Service]
Type=simple
User=root
ExecCondition=${HASHEM_BIN} backhaul-udp-conf ${conf} ${out} ${port}
ExecStart=${INSTALL_DIR}/backhaul -c ${out}
Restart=always
RestartSec=3s
LimitNOFILE=1048576

[Install]
WantedBy=${unit}.service
UNIT
    systemctl daemon-reload
    systemctl enable "$u.service" >/dev/null 2>&1 || true
    systemctl restart "$u.service" >/dev/null 2>&1 || true
    if [[ "$unit" == backhaul-server* ]]; then
        hashem_ufw_allow "${port}/tcp" "${port}/udp"
    fi
    echo -e "${CYAN}[*] UDP: ${u} carries the UDP of the same ports on control port ${port}.${NC}"
}

# backhaul_bundle_transport TRANSPORT: the transport field of a bundle;
# "+udp<PORT>" tells the foreign side to forward UDP too, on that control port.
backhaul_bundle_transport() {
    if [[ "${BH_ACCEPT_UDP:-0}" == "1" && "$1" != "udp" ]]; then echo "${1}+udp${BH_UDP_PORT:-}"; else echo "$1"; fi
}

# backhaul_ports_normalize "443 2083, 10000-10050:443" prints the entries the
# core accepts, comma-separated: PORT, A-B, P=Q, A-B=Q, with an optional IP:
# on either side. "A-B:Q" (in Backhaul's README, rejected by the core) becomes
# "A-B=Q". Returns 1 and prints the first bad entry on stderr.
backhaul_ports_normalize() {
    local out="" e ip='([0-9]{1,3}[.]){3}[0-9]{1,3}:' p='[0-9]{1,5}'
    local re="^(${ip})?${p}(-${p})?(=(${ip})?${p})?$" rng="^(${p}-${p}):(${p})$"
    for e in $(echo "$1" | tr ',' ' '); do
        [[ "$e" =~ $rng ]] && e="${BASH_REMATCH[1]}=${BASH_REMATCH[2]}"
        if [[ ! "$e" =~ $re ]]; then
            echo "$e" >&2
            return 1
        fi
        out="${out:+$out,}$e"
    done
    [[ -n "$out" ]] || return 1
    echo "$out"
}

# backhaul_setup_guard TRANSPORT [PORTS]: refuses a setup the core would reject
# and leaves the normalized port list in BH_PORTS_NORM ("" when none given).
backhaul_setup_guard() {
    local bad
    BH_PORTS_NORM=""
    if ! backhaul_transport_ok "$1"; then
        echo -e "${RED}[!] Backhaul transport '$1' is not supported. Use one of: ${BACKHAUL_TRANSPORTS}${NC}"
        return 1
    fi
    if [[ "${BH_ACCEPT_UDP:-0}" == "1" && "$1" == "udp" ]]; then
        echo -e "${YELLOW}[!] The udp transport carries UDP only; pick another transport for TCP and UDP.${NC}"
    fi
    if [[ -n "$(echo "${2:-}" | tr -d ' ,')" ]]; then
        BH_PORTS_NORM=$(backhaul_ports_normalize "$2" 2>/dev/null) || {
            bad=$(backhaul_ports_normalize "$2" 2>&1 >/dev/null)
            echo -e "${RED}[!] Invalid Backhaul port entry '${bad}'. Use 443, 10000-10050, 2083=8443 or 10000-10050=443.${NC}"
            return 1
        }
    fi
}

