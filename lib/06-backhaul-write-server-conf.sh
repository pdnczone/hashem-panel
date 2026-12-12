backhaul_write_server_conf_v2() {
    local CONF_FILE="$1" BIND_ADDR="$2" TRANSPORT="$3" TOKEN="$4" PORTS_LIST="$5"
    mkdir -p "$(dirname "$CONF_FILE")"
    if [[ "$TRANSPORT" == "wss" || "$TRANSPORT" == "wssmux" ]]; then
        backhaul_ensure_tls
    fi
    {
        printf '[listener]\nbind_addr = "%s"\n\n' "$BIND_ADDR"
        printf '[transport]\ntype = "%s"\nnodelay = true\nkeepalive_period = 75\n' "$TRANSPORT"
        backhaul_udp_wanted "$TRANSPORT" && printf 'accept_udp = true\n'
        printf '\n[security]\ntoken = "%s"\n\n' "$TOKEN"
        if [[ "$TRANSPORT" == *mux ]]; then
            printf '[mux]\nmux_version = 1\n\n'
        fi
        if [[ "$TRANSPORT" == "wss" || "$TRANSPORT" == "wssmux" ]]; then
            printf '[tls]\ntls_cert = "%s/server.crt"\ntls_key = "%s/server.key"\n\n' "$BACKHAUL_CONFIG_DIR" "$BACKHAUL_CONFIG_DIR"
        fi
        printf '[logging]\nlog_level = "info"\n\n[ports]\nmapping = [\n'
        local p
        IFS=', ' read -ra _ADDR <<< "$PORTS_LIST"
        for p in "${_ADDR[@]}"; do
            p="$(echo "$p" | xargs)"
            [[ -z "$p" ]] && continue
            printf '    "%s",\n' "$p"
        done
        printf ']\n'
    } > "$CONF_FILE"
}

backhaul_write_client_conf_v2() {
    local CONF_FILE="$1" REMOTE_ADDR="$2" TRANSPORT="${3:-tcpmux}" TOKEN="$4" POOL
    POOL=$(backhaul_pool_size 2>/dev/null); [[ "$POOL" =~ ^[0-9]+$ ]] || POOL=8
    mkdir -p "$(dirname "$CONF_FILE")"
    {
        printf '[dialer]\nremote_addr = "%s"\ndial_timeout = 10\nretry_interval = 3\n\n' "$REMOTE_ADDR"
        printf '[transport]\ntype = "%s"\nconnection_pool = %s\nnodelay = true\nkeepalive_period = 75\n\n' "$TRANSPORT" "$POOL"
        printf '[security]\ntoken = "%s"\n\n' "$TOKEN"
        if [[ "$TRANSPORT" == *mux ]]; then
            printf '[mux]\nmux_version = 1\n\n'
        fi
        if [[ "$TRANSPORT" == "wss" || "$TRANSPORT" == "wssmux" ]]; then
            printf '[tls]\nsni = "%s"\n\n' "$(hostonly "$REMOTE_ADDR")"
        fi
        printf '[logging]\nlog_level = "info"\n'
    } > "$CONF_FILE"
}

backhaul_write_server_conf() {
    local rc=0 _svc="" _addr
    case "$(basename "$1")" in
        config.toml) _svc=backhaul-server ;;
        server-*.toml) _svc="backhaul-server-$(basename "$1" .toml | sed 's/^server-//')" ;;
    esac
    _addr=$(lb_bound_addr "$_svc")
    [[ -n "$_addr" ]] || _addr="${LB_BIND_ADDR:-}"
    [[ -n "$_addr" ]] && set -- "$1" "$2" "$3" "$4" "$(lb_prefix_ports "$_addr" "$5")"
    if backhaul_is_v2; then backhaul_write_server_conf_v2 "$@" || rc=$?; else backhaul_write_server_conf_v1 "$@" || rc=$?; fi
    chmod 600 "$1" 2>/dev/null || true  # holds the auth token
    return "$rc"
}

backhaul_write_client_conf() {
    local rc=0
    if backhaul_is_v2; then backhaul_write_client_conf_v2 "$@" || rc=$?; else backhaul_write_client_conf_v1 "$@" || rc=$?; fi
    chmod 600 "$1" 2>/dev/null || true  # holds the auth token
    return "$rc"
}

setup_backhaul_server_systemd() {
    local SVC_NAME="${1:-backhaul-server}"
    local CONF_FILE="${2:-${BACKHAUL_CONFIG_DIR}/config.toml}"

    cat <<EOF > "/etc/systemd/system/${SVC_NAME}.service"
[Unit]
Description=Backhaul Server Tunnel (${SVC_NAME})
After=network.target network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
ExecStart=${INSTALL_DIR}/backhaul -c ${CONF_FILE}
Restart=always
RestartSec=3s
LimitNOFILE=1048576
CPUWeight=100

[Install]
WantedBy=multi-user.target
EOF

    systemctl daemon-reload
    systemctl enable "${SVC_NAME}.service" >/dev/null 2>&1 || true
    systemctl restart "${SVC_NAME}.service"
    backhaul_udp_apply "$SVC_NAME" "$CONF_FILE"
}

setup_backhaul_client_systemd() {
    local SVC_NAME="${1:-backhaul-client}"
    local CONF_FILE="${2:-${BACKHAUL_CONFIG_DIR}/client.toml}"

    cat <<EOF > "/etc/systemd/system/${SVC_NAME}.service"
[Unit]
Description=Backhaul Client Tunnel (${SVC_NAME})
After=network.target network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
ExecStart=${INSTALL_DIR}/backhaul -c ${CONF_FILE}
Restart=always
RestartSec=3s
LimitNOFILE=1048576
CPUWeight=100

[Install]
WantedBy=multi-user.target
EOF

    systemctl daemon-reload
    systemctl enable "${SVC_NAME}.service" >/dev/null 2>&1 || true
    systemctl restart "${SVC_NAME}.service"
    backhaul_udp_apply "$SVC_NAME" "$CONF_FILE"
}

# engine_retire_others KEEP [nogre]: a setup replaces this server's main tunnel,
# so the other main relay (frps / frpc / backhaul-server / backhaul-client) must
# not keep running next to the new one: it holds the same ports, the panel goes
# on reporting the old engine, and perf_apply would restart it from its toml.
# Units and configs go (backup_configs saved them first). With "nogre" (Backhaul
# without GRE) the main GRE interface goes too. Extra peers (frps-N,
# backhaul-server-N, gre-tN) are separate tunnels and stay.
engine_retire_others() {
    local keep=$1 nogre=${2:-} u conf d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"
    for u in frps frpc backhaul-server backhaul-client; do
        [[ "$u" == "$keep" ]] && continue
        case "$u" in
            frps) conf="${CONFIG_DIR}/frps.toml" ;;
            frpc) conf="${CONFIG_DIR}/frpc.toml" ;;
            backhaul-server) conf="${BACKHAUL_CONFIG_DIR}/config.toml" ;;
            backhaul-client) conf="${BACKHAUL_CONFIG_DIR}/client.toml" ;;
        esac
        [[ "$u" == backhaul-* ]] && backhaul_udp_remove "$u"
        if [[ -f "$d/$u.service" ]]; then
            systemctl disable --now "$u.service" >/dev/null 2>&1 || true
            rm -f "$d/$u.service"
            echo -e "${CYAN}[*] Stopped the previous ${u}: ${keep} replaces it.${NC}"
        fi
        rm -f "$conf"
        [[ "$u" == frps ]] && { frps_wss_front_remove "" >/dev/null 2>&1 || true; }
    done
    if [[ "$nogre" == "nogre" && -f "$d/${TUNNEL_NAME}.service" ]]; then
        systemctl disable --now "${TUNNEL_NAME}.service" >/dev/null 2>&1 || true
        rm -f "$d/${TUNNEL_NAME}.service" "$PANEL_CONFIG_DIR/gre_mtu"
        ip link del "$TUNNEL_NAME" >/dev/null 2>&1 || true
        echo -e "${CYAN}[*] Removed the previous GRE interface ${TUNNEL_NAME}: Backhaul without GRE does not use it.${NC}"
    fi
    # without GRE there is no route to pick: a dial.env left by an earlier GRE
    # setup would send the watchdog after a dead GRE address
    [[ "$nogre" == "nogre" ]] && rm -f "${CONFIG_DIR}/dial.env" "${CONFIG_DIR}/dial.streak" "${CONFIG_DIR}/dial.hold"
    systemctl daemon-reload >/dev/null 2>&1 || true
    return 0
}

# backhaul_wait_link UNIT SINCE [SECS]: waits for the control channel the unit
# opened after SINCE ("YYYY-mm-dd HH:MM:SS"). 0 = linked; 1 = the core reported
# a failure (BH_LINK_ERR says which); 2 = no outcome in time (BH_LINK_ERR set
# when the server kept closing the connection). An active unit alone proves
# nothing: Backhaul restarts itself inside the process on every failure.
backhaul_wait_link() {
    local unit=$1 since=$2 secs=${3:-15} line i eof up mismatch
    BH_LINK_ERR=""
    for ((i = 0; i < secs; i++)); do
        eof=0 up=0 mismatch=0
        while IFS= read -r line; do
            case "${line,,}" in
                *"control channel established successfully"*|*"control channel successfully established"*) up=1 ;;
                *"neither server nor client configuration"*) BH_LINK_ERR="the Backhaul core rejected ${unit}'s config"; return 1 ;;
                # seen in a GRE lab when the transports differ (tcp vs tcpmux)
                *"unexpected response from channel"*|*"failed to resolve remote port: invalid port format"*) mismatch=1 ;;
                *"failed to receive control channel response"*|*"control channel dialer: unexpected eof"*) eof=$((eof + 1)) ;;
            esac
        done < <(journalctl -u "$unit" --since "$since" --no-pager -o cat 2>/dev/null)
        if (( mismatch )); then
            BH_LINK_ERR="the transport differs from the Iran side (e.g. tcp vs tcpmux): set it up again from the Iran bundle"
            return 1
        fi
        if (( eof >= 3 )); then
            BH_LINK_ERR="the Iran server closes the connection: the token or the transport differs from the Iran side"
            return 1
        fi
        (( up )) && return 0
        sleep 1
    done
    return 2
}

setup_gre_systemd() {
    setup_gre_iface "$TUNNEL_NAME" "$1" "$2" "$3" "$4"
}

# Generalized GRE interface setup: $1=ifname $2=local_pub $3=remote_pub $4=inner_ip.
# setup_gre_systemd() above is the legacy single-tunnel wrapper; peers call this
# directly with gre-tN names so every tunnel is the same GRE, just N of them.
setup_gre_iface() {
    local IFNAME=$1
    local LOCAL_IP=$2
    local REMOTE_IP=$3
    local GRE_INTERNAL_IP=$4
    local CLEAN_GRE_IP="${GRE_INTERNAL_IP%/*}"
    local PEER_INNER=$5

    echo -e "${CYAN}[*] Configuring persistent GRE tunnel service (${IFNAME})...${NC}"

    ensure_hashem_bin

    local IP_BIN
    IP_BIN=$(command -v ip || echo "/sbin/ip")
    modprobe ip_gre >/dev/null 2>&1 || true
    modprobe fou >/dev/null 2>&1 || true

    # Tear down existing if present
    "$IP_BIN" link del "$IFNAME" >/dev/null 2>&1 || "$IP_BIN" tunnel del "$IFNAME" >/dev/null 2>&1 || true

    # Intelligent NAT / local IP handling:
    # If LOCAL_IP is not bound directly to a local interface (common on cloud/NAT VPS in Iran),
    # binding explicitly causes Linux kernel EADDRNOTAVAIL (Cannot assign requested address).
    # In that case, use the interface IP that routes to REMOTE_IP, or wildcard (omit local).
    local LOCAL_ARG=""
    if [[ -n "$LOCAL_IP" ]] && "$IP_BIN" -o addr show 2>/dev/null | grep -qw "$LOCAL_IP"; then
        LOCAL_ARG="local ${LOCAL_IP}"
    else
        local NIC_IP
        NIC_IP=$("$IP_BIN" route get "$REMOTE_IP" 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
        if [[ -n "$NIC_IP" ]] && "$IP_BIN" -o addr show 2>/dev/null | grep -qw "$NIC_IP"; then
            LOCAL_ARG="local ${NIC_IP}"
        else
            LOCAL_ARG=""
        fi
    fi

    if [[ -z "$PEER_INNER" ]]; then
        if [[ "$CLEAN_GRE_IP" =~ \.2$ ]]; then
            PEER_INNER="${CLEAN_GRE_IP%.*}.1"
        else
            PEER_INNER="${CLEAN_GRE_IP%.*}.2"
        fi
    fi

    # Create systemd service for GRE
    # Robust architecture:
    # 1. Multi-fallback: try netlink `ip link add` (modern), then `ip tunnel add` (ioctl),
    #    and if local address binding failed due to NAT/routing, retry without local arg.
    # 2. Fixed TTL (255) without incompatible nopmtudisc (fixing root cause: ttl != 0 and nopmtudisc are incompatible).
    # 3. Wrap hooks in /bin/sh -c with [ -x ... ] checks so systemd never exits with status 203/EXEC.
    # 4. Use addr replace / add to avoid failure when address is already assigned.
    # 5. Add direct point-to-point /32 route to the peer inner GRE IP.
    cat <<EOF > /etc/systemd/system/${IFNAME}.service
[Unit]
Description=GRE Tunnel Interface
After=network.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStartPre=-/bin/sh -c "modprobe ip_gre 2>/dev/null; modprobe fou 2>/dev/null; if [ -x /usr/local/bin/hashem ]; then /usr/local/bin/hashem carrier-kernel-init 2>/dev/null; fi; true"
ExecStartPre=-/bin/sh -c "${IP_BIN} link del ${IFNAME} 2>/dev/null || ${IP_BIN} tunnel del ${IFNAME} 2>/dev/null; true"
ExecStart=/bin/sh -c '(\
    ${IP_BIN} link add ${IFNAME} type gre ${LOCAL_ARG} remote ${REMOTE_IP} ttl 255 2>/dev/null || \
    ${IP_BIN} tunnel add ${IFNAME} mode gre ${LOCAL_ARG} remote ${REMOTE_IP} ttl 255 2>/dev/null || \
    ${IP_BIN} link add ${IFNAME} type gre remote ${REMOTE_IP} ttl 255 2>/dev/null || \
    ${IP_BIN} tunnel add ${IFNAME} mode gre remote ${REMOTE_IP} ttl 255 2>/dev/null || true); \
    ${IP_BIN} link set dev ${IFNAME} up mtu 1380 && \
    (${IP_BIN} addr replace ${CLEAN_GRE_IP}/30 dev ${IFNAME} 2>/dev/null || ${IP_BIN} addr add ${CLEAN_GRE_IP}/30 dev ${IFNAME} 2>/dev/null || true) && \
    (${IP_BIN} route replace ${PEER_INNER}/32 dev ${IFNAME} 2>/dev/null || true)'
ExecStartPost=-/bin/sh -c "if [ -x /usr/local/bin/hashem ]; then /usr/local/bin/hashem carrier-apply-active ${IFNAME} 2>/dev/null; fi; true"
ExecStop=-/bin/sh -c "${IP_BIN} link del ${IFNAME} 2>/dev/null || ${IP_BIN} tunnel del ${IFNAME} 2>/dev/null; true"

[Install]
WantedBy=multi-user.target
EOF

    systemctl daemon-reload
    systemctl reset-failed "${IFNAME}.service" >/dev/null 2>&1 || true
    systemctl enable "${IFNAME}.service" >/dev/null 2>&1
    local GRE_STARTED=0
    if systemctl restart "${IFNAME}.service" >/dev/null 2>&1; then
        if "$IP_BIN" link show "$IFNAME" >/dev/null 2>&1 && "$IP_BIN" -4 addr show dev "$IFNAME" 2>/dev/null | grep -qF "${CLEAN_GRE_IP}"; then
            GRE_STARTED=1
        fi
    fi

    if [[ "$GRE_STARTED" -ne 1 ]]; then
        # Direct fallback in bash if systemctl restart did not bring up interface
        "$IP_BIN" link del "$IFNAME" >/dev/null 2>&1 || "$IP_BIN" tunnel del "$IFNAME" >/dev/null 2>&1 || true
        ( "$IP_BIN" link add "$IFNAME" type gre ${LOCAL_ARG} remote "$REMOTE_IP" ttl 255 2>/dev/null || \
          "$IP_BIN" tunnel add "$IFNAME" mode gre ${LOCAL_ARG} remote "$REMOTE_IP" ttl 255 2>/dev/null || \
          "$IP_BIN" link add "$IFNAME" type gre remote "$REMOTE_IP" ttl 255 2>/dev/null || \
          "$IP_BIN" tunnel add "$IFNAME" mode gre remote "$REMOTE_IP" ttl 255 2>/dev/null || true )
        "$IP_BIN" link set dev "$IFNAME" up mtu 1380 >/dev/null 2>&1 || true
        ( "$IP_BIN" addr replace "${CLEAN_GRE_IP}/30" dev "$IFNAME" 2>/dev/null || "$IP_BIN" addr add "${CLEAN_GRE_IP}/30" dev "$IFNAME" 2>/dev/null || true )
        ( "$IP_BIN" route replace "${PEER_INNER}/32" dev "$IFNAME" 2>/dev/null || true )

        if "$IP_BIN" link show "$IFNAME" >/dev/null 2>&1 && "$IP_BIN" -4 addr show dev "$IFNAME" 2>/dev/null | grep -qF "${CLEAN_GRE_IP}"; then
            GRE_STARTED=1
        fi
    fi

    if [[ "$GRE_STARTED" -ne 1 ]]; then
        echo -e "${RED}[!] GRE interface ${IFNAME} failed to start — check: ip tunnel show; journalctl -u ${IFNAME}.service${NC}"
        journalctl -u "${IFNAME}.service" -n 5 --no-pager 2>/dev/null || true
        return 1
    fi

    carrier_apply_active "${IFNAME}" >/dev/null 2>&1 || true

    # Safeguard: ensure GRE interface remains UP and has IP assigned after carrier apply
    if ! "$IP_BIN" link show "$IFNAME" >/dev/null 2>&1 || ! "$IP_BIN" -4 addr show dev "$IFNAME" 2>/dev/null | grep -qF "${CLEAN_GRE_IP}"; then
        ( "$IP_BIN" link add "$IFNAME" type gre ${LOCAL_ARG} remote "$REMOTE_IP" ttl 255 2>/dev/null || \
          "$IP_BIN" tunnel add "$IFNAME" mode gre ${LOCAL_ARG} remote "$REMOTE_IP" ttl 255 2>/dev/null || \
          "$IP_BIN" link add "$IFNAME" type gre remote "$REMOTE_IP" ttl 255 2>/dev/null || \
          "$IP_BIN" tunnel add "$IFNAME" mode gre remote "$REMOTE_IP" ttl 255 2>/dev/null || true )
        "$IP_BIN" link set dev "$IFNAME" up mtu 1380 >/dev/null 2>&1 || true
        ( "$IP_BIN" addr replace "${CLEAN_GRE_IP}/30" dev "$IFNAME" 2>/dev/null || "$IP_BIN" addr add "${CLEAN_GRE_IP}/30" dev "$IFNAME" 2>/dev/null || true )
        ( "$IP_BIN" route replace "${PEER_INNER}/32" dev "$IFNAME" 2>/dev/null || true )
    fi

    # Enable packet forwarding & MSS clamping to avoid fragmentation
    sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1
    iptables -t mangle -D POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu >/dev/null 2>&1 || true
    mss_clamp_set POSTROUTING

    echo -e "${GREEN}[OK] GRE Tunnel service active with IP ${CLEAN_GRE_IP} (MTU $(gre_mtu_for 1380), MSS $(gre_mss)).${NC}"
}

# Retire features removed from this release (chaff pinger, DPI shield). Older installs may still
# have their units, script and iptables chain; stop and delete them so nothing keeps running orphaned.
purge_legacy_obfuscation() {
    local u
    for u in /etc/systemd/system/gre-chaff*.service /etc/systemd/system/hashem-chaff*.service /etc/systemd/system/hashem-dpi.service; do
        [[ -f "$u" ]] || continue
        systemctl disable --now "$(basename "$u")" >/dev/null 2>&1 || true
        rm -f "$u"
    done
    pkill -f "hashem-chaff.sh" >/dev/null 2>&1 || true
    rm -f /usr/local/bin/hashem-chaff.sh /usr/local/bin/gre-chaff.sh
    if command -v iptables >/dev/null 2>&1; then
        iptables -D INPUT -j HASHEM-DPI 2>/dev/null || true
        iptables -F HASHEM-DPI 2>/dev/null || true
        iptables -X HASHEM-DPI 2>/dev/null || true
    fi
}

# The panel counts Backhaul/Bagher traffic with two iptables chains (rules
# without a target: they count, never drop). Removed with the tunnels.
acct_chains_drop() {
    local h b
    for b in iptables ip6tables; do
        command -v "$b" >/dev/null 2>&1 || continue
        for h in INPUT:HASHEM_ACCT_IN OUTPUT:HASHEM_ACCT_OUT; do
            "$b" -D "${h%%:*}" -j "${h#*:}" 2>/dev/null || true
            "$b" -F "${h#*:}" 2>/dev/null || true
            "$b" -X "${h#*:}" 2>/dev/null || true
        done
    done
}

# The per-server speed and volume limits (panel/limits.go): the HASHEM_LIMIT
# chain (iptables and ip6tables) and the tc policers (pref 4917, IPv6 4918)
# on every interface.
limits_drop() {
    local h d n b p
    for b in iptables ip6tables; do
        command -v "$b" >/dev/null 2>&1 || continue
        for h in INPUT OUTPUT FORWARD; do
            "$b" -D "$h" -j HASHEM_LIMIT 2>/dev/null || true
        done
        "$b" -F HASHEM_LIMIT 2>/dev/null || true
        "$b" -X HASHEM_LIMIT 2>/dev/null || true
    done
    command -v tc >/dev/null 2>&1 || return 0
    for d in /sys/class/net/*; do
        n=${d##*/}
        for p in 4917 4918; do
            tc filter del dev "$n" egress pref "$p" 2>/dev/null || true
            tc filter del dev "$n" ingress pref "$p" 2>/dev/null || true
        done
    done
}

# Sold customer tunnels (panel/customers.go): the hsell-<customer>-<link>
# units, their engine copies (frps, backhaul, xray), configs, the HASHEM_CUST chain and the speed caps
# (tc pref 4919, IPv6 4920, police actions 0x48530000-0x4853ffff). Only a
# full uninstall calls it: removing or rebuilding the seller's own tunnel
# never touches paying customers.
customers_teardown() {
    local f d n p idx
    for f in "${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"/hsell-[0-9]*-[0-9]*.service; do
        [[ -e "$f" ]] || continue
        systemctl disable --now "${f##*/}" >/dev/null 2>&1 || true
        rm -f "$f"
    done
    systemctl daemon-reload >/dev/null 2>&1 || true
    pkill -9 -f "^/usr/local/lib/hashem-sell/" >/dev/null 2>&1 || true
    rm -rf /usr/local/lib/hashem-sell "${PANEL_CONFIG_DIR}/customers"
    if command -v iptables >/dev/null 2>&1; then
        for p in INPUT OUTPUT; do
            iptables -w 5 -D "$p" -j HASHEM_CUST 2>/dev/null || true
        done
        iptables -w 5 -F HASHEM_CUST 2>/dev/null || true
        iptables -w 5 -X HASHEM_CUST 2>/dev/null || true
        # GRE-wrapped links: their fence (raw PREROUTING, FORWARD; INPUT in an early build)
        iptables -w 5 -t raw -D PREROUTING -j HASHEM_CUST_GRE 2>/dev/null || true
        iptables -w 5 -t raw -F HASHEM_CUST_GRE 2>/dev/null || true
        iptables -w 5 -t raw -X HASHEM_CUST_GRE 2>/dev/null || true
        iptables -w 5 -D INPUT -j HASHEM_CUST_GRE 2>/dev/null || true
        iptables -w 5 -D FORWARD -j HASHEM_CUST_GREF 2>/dev/null || true
        for p in HASHEM_CUST_GRE HASHEM_CUST_GREF; do
            iptables -w 5 -F "$p" 2>/dev/null || true
            iptables -w 5 -X "$p" 2>/dev/null || true
        done
    fi
    if command -v ip6tables >/dev/null 2>&1; then
        ip6tables -w 5 -D INPUT -i hcg+ -j DROP 2>/dev/null || true
        ip6tables -w 5 -D FORWARD -i hcg+ -j DROP 2>/dev/null || true
        ip6tables -w 5 -D FORWARD -o hcg+ -j DROP 2>/dev/null || true
    fi
    for d in "${HASHEM_SYSFS_NET:-/sys/class/net}"/hcg[0-9]*x[0-9]*; do
        [[ -e "$d" ]] || continue
        ip link del dev "${d##*/}" 2>/dev/null || true
    done
    command -v tc >/dev/null 2>&1 || return 0
    for d in /sys/class/net/*; do
        n=${d##*/}
        for p in 4919 4920; do
            tc filter del dev "$n" egress pref "$p" 2>/dev/null || true
            tc filter del dev "$n" ingress pref "$p" 2>/dev/null || true
        done
    done
    for idx in $(tc actions ls action police 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "index") print $(i + 1)}'); do
        [[ "$idx" =~ ^[0-9]+$ ]] || continue
        if (( idx >= 0x48530000 && idx <= 0x4853ffff )); then
            tc actions del action police index "$idx" >/dev/null 2>&1 || true
        fi
    done
}

# ---- Performance & Obfuscation Controls (CLI + Menu 22) ----

perf_apply() {
    init_perf_json
    local EFF_ENC=$(perf_get_enc)
    local EFF_COMP=$(perf_get_comp)
    local EFF_MUX=$(perf_get_tcpmux)
    local EFF_POOL EFF_MAXPOOL
    read -r EFF_POOL EFF_MAXPOOL <<< "$(pool_effective_values)"
    # PROXY protocol: empty = never set here, leave the setup's lines alone
    local EFF_PP EFF_BW EFF_HC=0
    EFF_PP=$(perf_get_str proxy_protocol "")
    EFF_BW=$(perf_get_int bandwidth_limit_mb 0)
    [[ -f "$PERF_FILE" ]] && grep -q '"health_check"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" && EFF_HC=1

    local IS_FOREIGN=0
    local IS_IRAN=0
    [[ -f "${CONFIG_DIR}/frpc.toml" ]] && IS_FOREIGN=1
    [[ -f "${CONFIG_DIR}/frps.toml" ]] && IS_IRAN=1
    for f in "${CONFIG_DIR}"/frps*.toml; do
        [[ -f "$f" ]] && IS_IRAN=1
    done

    if [[ "$IS_FOREIGN" -eq 0 && "$IS_IRAN" -eq 0 ]]; then
        echo -e "${YELLOW}[!] No frps.toml or frpc.toml found in ${CONFIG_DIR}.${NC}"
        echo -e "${YELLOW}[*] Set up a tunnel first before applying performance settings.${NC}"
        return 1
    fi

    echo -e "${CYAN}[*] Applying performance settings (enc=${EFF_ENC} comp=${EFF_COMP} tcpmux=${EFF_MUX:-unchanged} pool=${EFF_POOL}/${EFF_MAXPOOL})...${NC}"

    # Restart only what actually changed (M5): update_all calls this on every
    # update, and an unconditional restart dropped every user connection.
    local SUM_BEFORE SUM_AFTER
    if [[ "$IS_FOREIGN" -eq 1 ]]; then
        local TOML_FILE="${CONFIG_DIR}/frpc.toml"
        SUM_BEFORE=$(sha256sum "$TOML_FILE" 2>/dev/null | cut -d' ' -f1)
        if command -v python3 >/dev/null 2>&1; then
            python3 -c '
path = "'"$TOML_FILE"'"
enc = ("'"$EFF_ENC"'".strip() in ("1", "true", "True"))
comp = ("'"$EFF_COMP"'".strip() in ("1", "true", "True"))
mux_raw = "'"$EFF_MUX"'".strip()
pool_cnt = "'"$EFF_POOL"'".strip()
pp = "'"$EFF_PP"'".strip()
try:
    bw = int("'"$EFF_BW"'".strip() or 0)
except ValueError:
    bw = 0
hc = "'"$EFF_HC"'".strip() == "1"

with open(path, "r") as f:
    lines = f.read().splitlines()

sections = []
current = []
for line in lines:
    if line.strip().startswith("[[proxies]]"):
        if current:
            sections.append(current)
        current = [line]
    else:
        current.append(line)
if current:
    sections.append(current)

out_sections = []
for i, sec in enumerate(sections):
    if i == 0 and not sec[0].strip().startswith("[[proxies]]"):
        final_hdr = []
        for l in sec:
            s = l.strip()
            if s.startswith("transport.tls.disableCustomTLSFirstByte") or s.startswith("transport.poolCount"):
                continue
            if mux_raw in ("0", "1") and (s.startswith("transport.tcpMux ") or s.startswith("transport.tcpMux=") or s.startswith("transport.tcpMuxKeepaliveInterval")):
                continue
            final_hdr.append(l)
        if mux_raw in ("0", "1"):
            final_hdr.append("transport.tcpMux = true" if mux_raw == "1" else "transport.tcpMux = false")
            if mux_raw == "1":
                final_hdr.append("transport.tcpMuxKeepaliveInterval = 30")
        final_hdr.append("transport.poolCount = " + pool_cnt)
        out_sections.append(final_hdr)
    else:
        new_sec = []
        is_tcp = any("type = \"tcp\"" in l or "type=\"tcp\"" in l for l in sec)
        for l in sec:
            s = l.strip()
            if s.startswith("transport.useEncryption") or s.startswith("transport.useCompression"):
                continue
            if s.startswith("transport.bandwidthLimit") or s.startswith("healthCheck."):
                continue
            if pp in ("off", "v1", "v2") and s.startswith("transport.proxyProtocolVersion"):
                continue
            new_sec.append(l)
        while new_sec and new_sec[-1].strip() == "":
            new_sec.pop()
        if enc and is_tcp:
            new_sec.append("transport.useEncryption = true")
        if comp and is_tcp:
            new_sec.append("transport.useCompression = true")
        if pp in ("v1", "v2") and is_tcp:
            new_sec.append("transport.proxyProtocolVersion = \"" + pp + "\"")
        if 0 < bw <= 10000:
            new_sec.append("transport.bandwidthLimit = \"%dMB\"" % bw)
            new_sec.append("transport.bandwidthLimitMode = \"client\"")
        if hc and is_tcp:
            new_sec += ["healthCheck.type = \"tcp\"", "healthCheck.timeoutSeconds = 3", "healthCheck.maxFailed = 3", "healthCheck.intervalSeconds = 10"]
        new_sec.append("")
        out_sections.append(new_sec)

result = "\n".join("\n".join(s) for s in out_sections).strip() + "\n"
with open(path, "w") as f:
    f.write(result)
'
        fi
        SUM_AFTER=$(sha256sum "$TOML_FILE" 2>/dev/null | cut -d' ' -f1)
        if [[ "$SUM_BEFORE" != "$SUM_AFTER" ]]; then
            systemctl daemon-reload >/dev/null 2>&1 || true
            systemctl restart frpc
            autopool_state_set applied_pool="$EFF_POOL" last_restart="$(date +%s)"
            echo -e "${GREEN}[OK] frpc.toml updated & frpc service restarted.${NC}"
        else
            echo -e "${GREEN}[OK] frpc.toml already up to date — frpc not restarted.${NC}"
        fi
    fi

    if [[ "$IS_IRAN" -eq 1 ]]; then
        local CHANGED_SVCS=()
        for TOML_FILE in "${CONFIG_DIR}"/frps*.toml; do
            [[ -f "$TOML_FILE" ]] || continue
            SUM_BEFORE=$(sha256sum "$TOML_FILE" 2>/dev/null | cut -d' ' -f1)
            if command -v python3 >/dev/null 2>&1; then
                python3 -c '
path = "'"$TOML_FILE"'"
mux_raw = "'"$EFF_MUX"'".strip()
max_pool = "'"$EFF_MAXPOOL"'".strip()

with open(path, "r") as f:
    lines = f.read().splitlines()

new_lines = []
for l in lines:
    s = l.strip()
    if s.startswith("transport.tls.force"):
        continue
    if mux_raw in ("0", "1") and (s.startswith("transport.tcpMux ") or s.startswith("transport.tcpMux=") or s.startswith("transport.tcpMuxKeepaliveInterval")):
        continue
    new_lines.append(l)

final_lines = new_lines

if mux_raw in ("0", "1"):
    mux_lines = ["transport.tcpMux = true" if mux_raw == "1" else "transport.tcpMux = false"]
    if mux_raw == "1":
        mux_lines.append("transport.tcpMuxKeepaliveInterval = 30")
    final_lines = final_lines + mux_lines

# Update maxPoolCount
out_lines = []
has_pool = False
for l in final_lines:
    if l.strip().startswith("transport.maxPoolCount"):
        out_lines.append("transport.maxPoolCount = " + max_pool)
        has_pool = True
    else:
        out_lines.append(l)
if not has_pool:
    out_lines.append("transport.maxPoolCount = " + max_pool)

result = "\n".join(out_lines).strip() + "\n"
with open(path, "w") as f:
    f.write(result)
'
            fi
            SUM_AFTER=$(sha256sum "$TOML_FILE" 2>/dev/null | cut -d' ' -f1)
            # frps.toml -> frps, frps-N.toml -> frps-N
            [[ "$SUM_BEFORE" != "$SUM_AFTER" ]] && CHANGED_SVCS+=("$(basename "$TOML_FILE" .toml)")
        done
        if [[ ${#CHANGED_SVCS[@]} -gt 0 ]]; then
            systemctl daemon-reload >/dev/null 2>&1 || true
            local sname
            for sname in "${CHANGED_SVCS[@]}"; do
                systemctl restart "$sname" >/dev/null 2>&1 || true
            done
            autopool_state_set frps_restart_needed=false
            echo -e "${GREEN}[OK] Updated & restarted: ${CHANGED_SVCS[*]}.${NC}"
        else
            echo -e "${GREEN}[OK] frps toml(s) already up to date — nothing restarted.${NC}"
        fi
    fi

    echo -e "${GREEN}[OK] Performance settings successfully applied.${NC}"
    return 0
}

