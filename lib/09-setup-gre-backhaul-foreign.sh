setup_gre_backhaul_foreign_server_noninteractive() {
    pro_ok backhaul Backhaul || return 1
    local IP_FOREIGN=$1 IP_IRAN=$2 SERVER_PORT=$3 TOKEN=$4
    local LOCAL_GRE=${5:-$FOREIGN_GRE_IP} PEER_GRE=${6:-$IRAN_GRE_IP}
    local TRANSPORT=${7:-tcpmux}
    backhaul_setup_guard "$TRANSPORT" || return 1

    log_msg "tunnel" "INFO" "Starting GRE+Backhaul FOREIGN setup: GRE ${IP_FOREIGN} <-> ${IP_IRAN}, port: ${SERVER_PORT}, transport: ${TRANSPORT}"
    backup_configs "pre_setup_gre_backhaul_foreign"
    engine_retire_others backhaul-client
    ensure_dependencies_smart

    local STATUS_GRE="OK"
    local STATUS_PING="OK"
    local STATUS_BH="OK"
    local STATUS_LINK="OK"
    local STATUS_PANEL="OK"
    local GRE_ERR="" PING_ERR="" BH_ERR="" PANEL_ERR="" BH_DIAL="$PEER_GRE" _bh_since=""

    carrier_init_kernel 2>/dev/null || true
    if ! setup_gre_systemd "$IP_FOREIGN" "$IP_IRAN" "$LOCAL_GRE" "$PEER_GRE"; then
        STATUS_GRE="FAILED"
        GRE_ERR="GRE interface failed to configure or initialize"
        log_msg "tunnel" "ERROR" "GRE setup failed on FOREIGN server"
    fi
    carrier_apply_active "$TUNNEL_NAME" >/dev/null 2>&1 || true

    echo -e "${CYAN}[*] Testing GRE internal ping to Iran (${PEER_GRE})...${NC}"
    if ping -c 3 -W 2 "$PEER_GRE" >/dev/null 2>&1; then
        echo -e "${GREEN}[OK] GRE Tunnel link is UP and reachable!${NC}"
    else
        STATUS_PING="WARN"
        PING_ERR="Ping to peer GRE IP ${PEER_GRE} timed out (may need Iran side up)"
        echo -e "${YELLOW}[!] Warning: Ping to ${PEER_GRE} did not respond yet.${NC}"
    fi

    install_backhaul_binaries || { STATUS_BH="FAILED"; BH_ERR="Failed to install backhaul binary"; }
    backhaul_ensure_tls "$TRANSPORT"

    if [[ "$STATUS_BH" == "OK" ]]; then
        mkdir -p "${BACKHAUL_CONFIG_DIR}"
        # In GRE+Backhaul, foreign client dials Iran via the GRE internal IP (PEER_GRE)
        BH_DIAL=$(dial_pick "${FRP_DIAL:-auto}" "$PEER_GRE" "$IP_IRAN" "$SERVER_PORT")
        dial_env_write "${FRP_DIAL:-auto}" backhaul "$PEER_GRE" "$IP_IRAN"
        backhaul_write_client_conf "${BACKHAUL_CONFIG_DIR}/client.toml" "$(hostport "$BH_DIAL" "$SERVER_PORT")" "$TRANSPORT" "$TOKEN"
        _bh_since=$(date '+%Y-%m-%d %H:%M:%S')
        setup_backhaul_client_systemd "backhaul-client" "${BACKHAUL_CONFIG_DIR}/client.toml"
        sed -i "s/After=network.target/After=network.target ${TUNNEL_NAME}.service/" /etc/systemd/system/backhaul-client.service 2>/dev/null || true
        systemctl daemon-reload
        systemctl restart backhaul-client

        local _bh_ok=0
        for _i in {1..5}; do
            sleep 2
            if systemctl is-active --quiet backhaul-client 2>/dev/null; then
                _bh_ok=1
                break
            fi
        done

        if [[ "$_bh_ok" -ne 1 ]]; then
            STATUS_BH="FAILED"
            BH_ERR="backhaul-client service failed to start — check: journalctl -u backhaul-client"
            log_msg "tunnel" "ERROR" "backhaul-client service failed to start"
        else
            echo -e "${CYAN}[*] Waiting for the Backhaul link to Iran (${BH_DIAL}:${SERVER_PORT})...${NC}"
            backhaul_wait_link backhaul-client "$_bh_since" 15
            case $? in
                0) ;;
                1) STATUS_LINK="FAILED"; log_msg "tunnel" "ERROR" "backhaul-client link failed: ${BH_LINK_ERR}" ;;
                *) STATUS_LINK="WARN"; BH_LINK_ERR="no answer from ${BH_DIAL}:${SERVER_PORT} yet: check that the Iran server is set up and the port is open" ;;
            esac
        fi
    fi

    tune_apply >/dev/null 2>&1 || true
    watchdog_timer_ensure >/dev/null 2>&1 || true  # drives Auto-Pool + schedules, not just alerts
    init_watchdog_json >/dev/null 2>&1 || true

    if [[ "${GRE_SKIP_PANEL:-0}" == "1" ]]; then
        echo -e "${CYAN}[*] Skipping panel install (called from panel or flag).${NC}"
    else
        if ! install_panel_smart; then
            STATUS_PANEL="FAILED"
            PANEL_ERR="Panel installation or start failed"
        fi
    fi

    echo -e "\n=============================================================="
    echo "                   INSTALLATION SUMMARY"
    echo "=============================================================="
    if [[ "$STATUS_GRE" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     GRE Tunnel Interface (${TUNNEL_NAME}: ${IP_FOREIGN} <-> ${IP_IRAN}, IP: ${LOCAL_GRE})"
    else
        echo -e "[${RED}FAILED${NC}] GRE Tunnel Interface (${GRE_ERR})"
    fi

    if [[ "$STATUS_PING" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     GRE Ping Connectivity (Peer ${PEER_GRE} reachable)"
    else
        echo -e "[${YELLOW}WARN${NC}]   GRE Ping Connectivity (${PING_ERR})"
    fi

    local _via="GRE"
    [[ "$BH_DIAL" != "$PEER_GRE" ]] && _via="the public IP, GRE did not answer"
    if [[ "$STATUS_BH" != "OK" ]]; then
        echo -e "[${RED}FAILED${NC}] Backhaul Client Service (${BH_ERR})"
    elif [[ "$STATUS_LINK" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     Backhaul Link (${BH_DIAL}:${SERVER_PORT} via ${_via}, transport: ${TRANSPORT})"
    elif [[ "$STATUS_LINK" == "WARN" ]]; then
        echo -e "[${YELLOW}WARN${NC}]   Backhaul Link (${BH_LINK_ERR})"
    else
        echo -e "[${RED}FAILED${NC}] Backhaul Link (${BH_LINK_ERR})"
    fi

    if [[ "${GRE_SKIP_PANEL:-0}" != "1" ]]; then
        if [[ "$STATUS_PANEL" == "OK" ]]; then
            echo -e "[${GREEN}OK${NC}]     Web Panel (healthy and accessible)"
        else
            echo -e "[${RED}FAILED${NC}] Web Panel (${PANEL_ERR})"
        fi
    fi
    echo "=============================================================="

    local _ping_blocking=0
    if [[ "$STATUS_PING" != "OK" && "$STATUS_BH" != "OK" ]]; then
        _ping_blocking=1
    fi

    if [[ "$STATUS_GRE" == "OK" && "$STATUS_BH" == "OK" && "$STATUS_LINK" != "FAILED" && "$_ping_blocking" -eq 0 ]]; then
        echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC}\n"
        log_msg "tunnel" "INFO" "FOREIGN GRE+Backhaul setup completed successfully"
        return 0
    else
        echo -e "Overall Installation Status: ${RED}PARTIALLY FAILED${NC}"
        log_msg "tunnel" "ERROR" "FOREIGN GRE+Backhaul setup partially failed: GRE=${STATUS_GRE}, BH=${STATUS_BH}, LINK=${STATUS_LINK}"
        return 1
    fi
}

# ---- Multi-peer tunnels: up to MAX_PEERS foreign servers on one Iran ----
# Peer 1 reuses the legacy names (gre-tunnel, frps.toml, frps.service) so
# existing installs keep working. Peers 2..MAX_PEERS get gre-tN + frps-N.toml +
# frps-N.service, each with its own token and control port (one frps
# understands only one token). Registry: /etc/gre-panel/peers.json.
PEERS_FILE="${PANEL_CONFIG_DIR}/peers.json"
# Must match maxPeers() in the panel (peers_edit.go).
MAX_PEERS="${GRE_MAX_PEERS:-10}"
[[ "$MAX_PEERS" =~ ^[1-9][0-9]*$ ]] || MAX_PEERS=10

peer_init() {
    mkdir -p "$(dirname "$PEERS_FILE")" "$CONFIG_DIR"
    [[ -f "$PEERS_FILE" ]] || echo '{"peers":[]}' > "$PEERS_FILE"
}

peer_require_py() {
    command -v python3 >/dev/null 2>&1 || { echo -e "${RED}[!] python3 is required for peer management.${NC}"; return 1; }
}

# print registry as-is (JSON)
peer_list() { peer_init; cat "$PEERS_FILE"; }

# smallest free peer id (1..MAX_PEERS), or 0 when full
peer_next_id() {
    peer_require_py || return 1
    PEERS_F="$PEERS_FILE" MAX_PEERS="$MAX_PEERS" python3 -c \
'import json,os; d=json.load(open(os.environ["PEERS_F"])); used={int(str(p.get("id","0")).strip() or 0) for p in d.get("peers",[]) if str(p.get("id","")).strip().isdigit()}; ids=[i for i in range(1,int(os.environ["MAX_PEERS"])+1) if i not in used]; print(ids[0] if ids else 0)'
}

# space-separated "port:peername" of all claimed reverse ports
peer_ports_used() {
    peer_init; peer_require_py || return 1
    PEERS_F="$PEERS_FILE" python3 -c \
'import json,os; d=json.load(open(os.environ["PEERS_F"])); print(" ".join(str(p) + ":" + str(r.get("name","")) for r in d.get("peers",[]) for p in r.get("ports",[])))'
}

# $1=id -> compact JSON record or empty
peer_get() {
    # the id may have been written as a string ("3"): it must still be found,
    # or the tunnel can never be removed
    PEERS_F="$PEERS_FILE" PEER_ID="$1" python3 -c \
'import json,os; d=json.load(open(os.environ["PEERS_F"])); m=[p for p in d.get("peers",[]) if str(p.get("id","")).strip()==os.environ["PEER_ID"]]; print(json.dumps(m[0]) if m else "")'
}

peer_token() {
    peer_init; peer_require_py || return 1
    local ID=$1 rec
    rec=$(peer_get "$ID")
    [[ -n "$rec" ]] || { echo -e "${RED}[!] No peer with id $ID.${NC}"; return 1; }
    echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])'
    # second line: full foreign-setup bundle (token + addresses + ports).
    # First-line token output stays unchanged for scripts.
    local B_TOK LIP RIP FP LGRE PGRE PTS
    B_TOK=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
    LIP=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("local_pub",""))')
    RIP=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("remote_pub",""))')
    FP=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("frp_port",""))')
    LGRE=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("local_gre",""))')
    PGRE=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("peer_gre",""))')
    PTS=$(echo "$rec" | python3 -c 'import json,sys; print(" ".join(str(x) for x in json.load(sys.stdin).get("ports",[])))')
    if is_valid_ip "$LIP" && is_valid_port "$FP" && is_valid_ip "$LGRE" && is_valid_ip "$PGRE"; then
        echo "BUNDLE:$(bundle_make "$LIP" "$FP" "$LGRE" "$PGRE" "$B_TOK" "$PTS")"
    fi
}

# write one frps instance: $1=suffix("" for legacy, "-N" for peers) $2=bind_port $3=token
# release_frps_port PORT: free PORT only from a stray frps (M18). "fuser -k"
# killed whatever held it, e.g. the user's xray on a port picked by mistake.
# Any other owner is reported and left running; frps then fails to start and
# the caller reports that.
release_frps_port() {
    local port=$1 pid comm exe busy=0
    command -v fuser >/dev/null 2>&1 || return 0
    for pid in $(fuser "${port}/tcp" 2>/dev/null); do
        comm=$(cat "/proc/${pid}/comm" 2>/dev/null)
        exe=$(readlink "/proc/${pid}/exe" 2>/dev/null)
        # a sold customer tunnel's frps (panel Customers tab) or an encrypted
        # IPv6 GRE Forward link's (its own copy) is never a stray
        if [[ "$comm" == frps* && "$exe" != /usr/local/lib/hashem-sell/* && "$exe" != /usr/local/lib/hashem-g6/* ]]; then
            kill "$pid" 2>/dev/null || true
        else
            echo -e "${RED}[!] Port ${port} is held by '${comm:-unknown}' (pid ${pid}); not killing it. Pick another control port or stop that service.${NC}" >&2
            busy=1
        fi
    done
    return "$busy"
}

# hashem_gre_names: the GRE interfaces of the tunnels that are not the first one.
hashem_gre_names() {
    ip -o link show 2>/dev/null | awk -F': ' '{sub(/@.*/, "", $2); print $2}' | grep -E '^gre-[th][0-9]+$'
}

# remove_hashem_tunnel_ifaces deletes only the tunnels hashem made (M19):
# gre-tunnel, gre-tN and the gre_if names in peers.json, plus FOU ports that
# carry GRE (ipproto 47) and the WSS bridge port. It used to delete every
# tunnel in "ip tunnel show" (the admin's own sit/ipip/gre too) and every FOU.
remove_hashem_tunnel_ifaces() {
    command -v ip >/dev/null 2>&1 || return 0
    local gif names
    names="$TUNNEL_NAME $(hashem_gre_names)"
    if [[ -f "$PEERS_FILE" ]]; then
        names="$names $(grep -o '"gre_if": *"[^"]*"' "$PEERS_FILE" 2>/dev/null | cut -d'"' -f4)"
    fi
    for gif in $names; do
        [[ -n "$gif" && "$gif" != gre0 && "$gif" != gretap0 ]] || continue
        ip link del "$gif" >/dev/null 2>&1 || ip tunnel del "$gif" >/dev/null 2>&1 || true
        ip link del "$(gre6_sit_name "$gif")" >/dev/null 2>&1 || true
    done
    ip fou show 2>/dev/null | awk '$0 ~ /ipproto 47/ {for (i = 1; i < NF; i++) if ($i == "port") print $(i + 1)}' | while read -r fp; do
        [[ -n "$fp" ]] && ip fou del port "$fp" 2>/dev/null || true
    done
    ip fou del port 19998 >/dev/null 2>&1 || true
}

peer_write_frps() {
    local SUF=$1 BIND_PORT=$2 TOKEN=$3
    local _POOL MAX_POOL
    read -r _POOL MAX_POOL <<< "$(pool_effective_values)"
    # same kcp/quic listeners as setup-iran, so kcp/quic peers can connect
    local QUIC_PORT=$((BIND_PORT + 1))
    (( QUIC_PORT > 65535 )) && QUIC_PORT=$((BIND_PORT - 1))
    cat <<EOF > "${CONFIG_DIR}/frps${SUF}.toml"
bindAddr = "0.0.0.0"
bindPort = ${BIND_PORT}
kcpBindPort = ${BIND_PORT}
quicBindPort = ${QUIC_PORT}
auth.method = "token"
auth.token = "${TOKEN}"
$(frp_log_lines)
$(perf_tcpmux_lines)
transport.tcpKeepalive = 15
transport.heartbeatTimeout = 45
transport.maxPoolCount = ${MAX_POOL}
EOF
    chmod 600 "${CONFIG_DIR}/frps${SUF}.toml" 2>/dev/null || true  # holds the auth token
    lb_frps_bind "${CONFIG_DIR}/frps${SUF}.toml" "frps${SUF}"
    local SVC="frps${SUF}"
    cat <<EOF > /etc/systemd/system/${SVC}.service
[Unit]
Description=FRP Server Service${SUF:+ (peer${SUF#-})}
After=network.target network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=root
Restart=always
RestartSec=10s
LimitNOFILE=1048576
LimitNPROC=512000
TasksMax=infinity
CPUWeight=100
$(frp_unit_env_lines)
ExecStart=${INSTALL_DIR}/frps -c ${CONFIG_DIR}/frps${SUF}.toml

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable "$SVC" >/dev/null 2>&1
    release_frps_port "$BIND_PORT" || true
    reserve_service_ports
    systemctl restart "$SVC"
    frps_ufw_open "$BIND_PORT"
}

# add a peer tunnel on the Iran side.
# Flags: --name --local-pub --remote-pub --frp-port --token --local-gre --peer-gre --ports "443, 2083" [--bundle hsh1_...] [--force]
# --bundle pastes a foreign-setup string: empty flags are filled from it,
# explicit flags always win.
cli_add_peer() {
    local NAME="" LOCAL_PUB="" REMOTE_PUB="" FRP_PORT="" TOKEN="" LOCAL_GRE="" PEER_GRE="" PORTS="" FORCE=0 BUNDLE=""
    local PEER_FRP_TRANSPORT="" POOLED=0 LB_BIND_ADDR=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --name) NAME="$2"; shift 2 ;;
            --frp-transport) PEER_FRP_TRANSPORT="$2"; shift 2 ;;
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --frp-port) FRP_PORT="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --local-gre) LOCAL_GRE="$2"; shift 2 ;;
            --peer-gre) PEER_GRE="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --bundle) BUNDLE="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            -h|--help) echo 'Usage: hashem.sh add-peer --local-pub IP --remote-pub IP [--frp-port N] --token T --local-gre IP --peer-gre IP --ports "443, 2083" [--name LABEL] [--frp-transport tcp|kcp|quic|websocket|wss] [--bundle hsh1_...] [--force]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    case "${FRP_DIAL:-auto}" in auto|gre|public) ;; *) echo -e "${YELLOW}[!] Unknown --dial '${FRP_DIAL}', using auto.${NC}"; FRP_DIAL=auto ;; esac
    if [[ -n "$BUNDLE" ]]; then
        bundle_parse "$BUNDLE" || { echo -e "${RED}[!] Bad --bundle (want hsh1_<IRAN_PUB>_<PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TOKEN>[_<PORTS>]).${NC}"; return 1; }
        # add-peer runs on Iran: bundle Iran pub/GRE are OURS, foreign GRE is THEIRS
        [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$B_IRAN_PUB
        [[ -z "$FRP_PORT" ]] && FRP_PORT=$B_FRP_PORT
        [[ -z "$LOCAL_GRE" ]] && LOCAL_GRE=$B_IRAN_GRE
        [[ -z "$PEER_GRE" ]] && PEER_GRE=$B_FOREIGN_GRE
        [[ -z "$TOKEN" ]] && TOKEN=$B_TOKEN
        [[ -z "$PORTS" ]] && PORTS=$B_PORTS
        [[ -z "$PEER_FRP_TRANSPORT" ]] && PEER_FRP_TRANSPORT="${B_TRANSPORT:-tcp}"
    fi
    PEER_FRP_TRANSPORT="${PEER_FRP_TRANSPORT:-tcp}"
    case "$PEER_FRP_TRANSPORT" in
        tcp|kcp|quic|websocket|wss) ;;
        *) echo -e "${RED}[!] Unknown --frp-transport '${PEER_FRP_TRANSPORT}' (want tcp, kcp, quic, websocket or wss).${NC}"; return 1 ;;
    esac
    FRP_PORT=${FRP_PORT:-$(gen_random_port)}
    validate_setup_common "$LOCAL_PUB" "$REMOTE_PUB" "$FRP_PORT" "$LOCAL_GRE" || return 1
    is_valid_ip "$PEER_GRE" || { echo -e "${RED}[!] Invalid peer GRE IP: '$PEER_GRE'${NC}"; return 1; }
    [[ "$LOCAL_GRE" != "$PEER_GRE" ]] || { echo -e "${RED}[!] Local and peer GRE IPs must differ.${NC}"; return 1; }
    if grep -q "\"remote_pub\": *\"${REMOTE_PUB}\"" "$PEERS_FILE" 2>/dev/null; then
        echo -e "${RED}[!] Foreign IP ${REMOTE_PUB} is already used by another tunnel. You cannot add multiple tunnels to the exact same server.${NC}"; return 1
    fi
    [[ -n "$TOKEN" ]] || { echo -e "${RED}[!] --token is required (generate one per peer).${NC}"; return 1; }
    local CLEANED
    CLEANED=$(expand_ports "$PORTS")
    [[ -n "$CLEANED" ]] || { echo -e "${RED}[!] --ports needs at least one valid port.${NC}"; return 1; }
    peer_init; peer_require_py || return 1
    peer_sweep_orphans
    local ID
    ID=$(peer_next_id)
    [[ "$ID" -ge 1 ]] || { echo -e "${RED}[!] Peer table full (max ${MAX_PEERS} foreign servers). Remove one first.${NC}"; return 1; }
    # port conflict: a remotePort can be served by only one frpc
    local USED entry CONFLICT=""
    USED=$(peer_ports_used)
    for p in $CLEANED; do
        # a cluster pool serves this port from several peers
        lb_port_pooled "$p" && { POOLED=1; continue; }
        for entry in $USED; do
            if [[ "${entry%%:*}" == "$p" ]]; then CONFLICT="$CONFLICT $p (used by peer '${entry#*:}')"; fi
        done
    done
    if [[ -n "$CONFLICT" ]]; then
        echo -e "${RED}[!] Port conflict — already claimed by another tunnel:${CONFLICT}${NC}"
        echo -e "${YELLOW}    Pick a different port for this peer (e.g. 8443 instead of 443).${NC}"
        return 1
    fi
    # control port must be free on this machine
    if ss -tln 2>/dev/null | grep -q ":${FRP_PORT} "; then
        echo -e "${RED}[!] Control port ${FRP_PORT} is already in use on this server — use another one.${NC}"
        return 1
    fi
    # the pair must be free: another tunnel's /30 would share its routes
    gre_pair_ok "$LOCAL_GRE" "$PEER_GRE" || return 1
    [[ -z "$NAME" ]] && NAME="peer-${ID}"
    # this server's first tunnel (the hub copy makes it with add-peer too):
    # what setup-iran does around it, so a fresh hub is set up the same way
    local FIRST_TUN=1
    tunnel_present && FIRST_TUN=0
    grep -q '"id"' "$PEERS_FILE" 2>/dev/null && FIRST_TUN=0
    # free: one tunnel; every tunnel after the first needs a license
    [[ "$FIRST_TUN" -eq 1 ]] || pro_ok multi_tunnel "A second tunnel" || return 1
    [[ "$FIRST_TUN" -eq 1 ]] && { backup_configs "pre_setup_iran" >/dev/null 2>&1 || true; ensure_dependencies_smart; }
    install_frp_binaries || return 1
    if [[ "$ID" -eq 1 && "$FIRST_TUN" -eq 1 ]]; then
        # this server's first tunnel keeps the old names (gre-tunnel, frps).
        # Not one that only gets number 1 because the first was removed: it is
        # one tunnel among others, under its own names.
        setup_gre_systemd "$LOCAL_PUB" "$REMOTE_PUB" "$LOCAL_GRE" "$PEER_GRE"
        [[ "$POOLED" == 1 ]] && LB_BIND_ADDR=$(lb_addr_for_svc frps)
        peer_write_frps "" "$FRP_PORT" "$TOKEN"
        GRE_IF="$TUNNEL_NAME"; FRPS_SVC="frps"; LEGACY=true
        else
        GRE_IF="gre-t${ID}"; FRPS_SVC="frps-${ID}"; LEGACY=false
        setup_gre_iface "$GRE_IF" "$LOCAL_PUB" "$REMOTE_PUB" "$LOCAL_GRE" "$PEER_GRE"
        [[ "$POOLED" == 1 ]] && LB_BIND_ADDR=$(lb_addr_for_svc "frps-${ID}")
        peer_write_frps "-${ID}" "$FRP_PORT" "$TOKEN"
        # point the new unit at the right interface
        sed -i "s/After=network.target/After=network.target ${GRE_IF}.service/" /etc/systemd/system/${FRPS_SVC}.service
        systemctl daemon-reload; systemctl restart "$FRPS_SVC"
        fi
    sleep 1
    if ! systemctl is-active --quiet "$FRPS_SVC"; then
        echo -e "${RED}[!] Error: ${FRPS_SVC} failed to start. Generated configuration might be invalid.${NC}"
        peer_add_rollback "$FRPS_SVC" "$GRE_IF" "${CONFIG_DIR}/${FRPS_SVC}.toml"
        return 1
    fi
    frps_ufw_open "$FRP_PORT" "$CLEANED"
    if [[ "$FIRST_TUN" -eq 1 ]]; then
        tune_apply >/dev/null 2>&1 || true
        watchdog_timer_ensure >/dev/null 2>&1 || true  # drives Auto-Pool + schedules, not just alerts
        init_watchdog_json >/dev/null 2>&1 || true
    fi
    if [[ "${PEER_FRP_TRANSPORT:-tcp}" == "wss" ]]; then
        local _fsuf=""; [[ "$LEGACY" == "true" ]] || _fsuf="-${ID}"
        frps_wss_front_ensure "$_fsuf" "$FRP_PORT" || echo -e "${YELLOW}[!] WSS TLS front could not be started for this peer.${NC}"
    fi
    # registry record (ports as JSON array)
    local PORTS_JSON
    PORTS_JSON=$(echo "$CLEANED" | python3 -c 'import json,sys; print(json.dumps([int(x) for x in sys.stdin.read().split()]))')
    PEERS_F="$PEERS_FILE" FRP_TRANS="$PEER_FRP_TRANSPORT" python3 - "$ID" "$NAME" "$LOCAL_PUB" "$REMOTE_PUB" "$FRP_PORT" "$TOKEN" "$LOCAL_GRE" "$PEER_GRE" "$PORTS_JSON" "$GRE_IF" "$FRPS_SVC" "$LEGACY" <<'PYEOF'
import json, os, sys
f = os.environ["PEERS_F"]
iid, name, lip, rip, fport, tok, lgre, pgre, pjson, gif, svc, leg = sys.argv[1:]
d = json.load(open(f))
rec = {"id": int(iid), "name": name, "local_pub": lip,
  "remote_pub": rip, "frp_port": int(fport), "token": tok, "local_gre": lgre,
  "peer_gre": pgre, "ports": json.loads(pjson), "gre_if": gif, "frps_svc": svc,
  "legacy": leg == "true"}
if os.environ.get("FRP_TRANS", "tcp") != "tcp":
    rec["frp_transport"] = os.environ["FRP_TRANS"]
d.setdefault("peers", []).append(rec)
tmp = f + ".tmp"
json.dump(d, open(tmp, "w"), indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, f)
PYEOF
    echo -e "${GREEN}[OK] Peer '${NAME}' (id ${ID}) added: GRE ${LOCAL_PUB} <-> ${REMOTE_PUB} (${LOCAL_GRE} peer ${PEER_GRE} on ${GRE_IF}), ${FRPS_SVC} :${FRP_PORT}${NC}"
    echo -e "${YELLOW}Token for '${NAME}': ${TOKEN} (enter it on the FOREIGN side with ports: ${CLEANED})${NC}"
    echo -e "BUNDLE:$(bundle_make "$LOCAL_PUB" "$FRP_PORT" "$LOCAL_GRE" "$PEER_GRE" "$TOKEN" "$CLEANED")"
    echo -e "${CYAN}Foreign side: frpc server ${LOCAL_GRE}:${FRP_PORT}${NC}"
}

# remove one peer ($1=id). Legacy peer 1 also drops the old single tunnel.
cli_remove_peer() {
    local ID="" FORCE=0
    while [[ $# -gt 0 ]]; do
        case "$1" in --id) ID="$2"; shift 2 ;; --force) FORCE=1; shift ;;
            -h|--help) echo 'Usage: hashem.sh remove-peer --id N [--force]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;; esac
    done
    [[ "$ID" =~ ^[0-9]+$ ]] || { echo -e "${RED}[!] --id N is required.${NC}"; return 1; }
    peer_init; peer_require_py || return 1
    local rec
    rec=$(peer_get "$ID")
    [[ -n "$rec" ]] || { echo -e "${RED}[!] No peer with id $ID.${NC}"; return 1; }
    local NAME GIF SVC LEG
    NAME=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("name") or "peer-'"$ID"'")')
    GIF=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("gre_if") or "gre-t'"$ID"'")')
    SVC=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("frps_svc") or "frps-'"$ID"'")')
    LEG=$(echo "$rec" | python3 -c 'import json,sys; print("1" if str(json.load(sys.stdin).get("legacy")).lower() in ("true","1") else "0")')
    if [[ "$FORCE" -ne 1 ]]; then
        read -p "Remove peer '${NAME}' (id ${ID})? GRE + its frps go away. (y/N): " CONFIRM
        [[ "$CONFIRM" =~ ^[Yy]$ ]] || { echo -e "${YELLOW}[*] Aborted.${NC}"; return 0; }
    fi
    if [[ "$LEG" == "1" ]]; then
        # peer 1 on the legacy names is the first tunnel: only it goes
        remove_base_tunnel "$ID"
    else
        frps_wss_front_remove "-${ID}"
        [[ "$SVC" == backhaul-* ]] && backhaul_udp_remove "$SVC"
        # a unit stuck in its stop job held the removal (and the panel's
        # request) for minutes: stop it with a limit, then kill it
        if ! timeout 25 systemctl stop "$SVC" "${GIF}.service" >/dev/null 2>&1; then
            systemctl kill -s KILL "$SVC" "${GIF}.service" >/dev/null 2>&1 || true
            systemctl stop --no-block "$SVC" "${GIF}.service" >/dev/null 2>&1 || true
        fi
        systemctl disable "$SVC" "${GIF}.service" >/dev/null 2>&1
        rm -f "/etc/systemd/system/${SVC}.service" "/etc/systemd/system/${GIF}.service" "/etc/frp/frps-${ID}.toml" "/etc/backhaul/server-${ID}.toml"
        systemctl daemon-reload; systemctl reset-failed >/dev/null 2>&1 || true
        if [[ "$GIF" != "none" && -n "$GIF" ]]; then
            ip tunnel del "$GIF" >/dev/null 2>&1 || true
        fi
    fi
    [[ -f "$PEERS_FILE" ]] && PEERS_F="$PEERS_FILE" PEER_ID="$ID" python3 -c \
'import json,os; f=os.environ["PEERS_F"]; d=json.load(open(f)); d["peers"]=[p for p in d.get("peers",[]) if str(p.get("id","")).strip()!=os.environ["PEER_ID"]]; t=f+".tmp"; json.dump(d,open(t,"w"),indent=2); os.chmod(t,0o600); os.replace(t,f)'
    # what the panel learned about that server's panel (address, pinned certificate)
    tunnel_link_forget "$ID"
    # its ports: out of the firewall and the kernel's reserved list again
    peer_sweep_orphans
    hashem_ufw_release
    reserve_service_ports
    echo -e "${GREEN}[OK] Peer '${NAME}' (id ${ID}) removed.${NC}"
}

# tunnel_link_forget ID|all: drops a removed peer's record from the panel's
# tunnel_links.json (where its foreign panel answers, its pinned certificate).
tunnel_link_forget() {
    local f="${PANEL_CONFIG_DIR}/tunnel_links.json"
    [[ -f "$f" ]] || return 0
    if [[ "$1" == "all" ]]; then rm -f "$f"; return 0; fi
    command -v python3 >/dev/null 2>&1 || return 0
    LINKS_F="$f" PEER_ID="$1" python3 -c '
import json, os
f = os.environ["LINKS_F"]
try:
    d = json.load(open(f))
    if d.pop(os.environ["PEER_ID"], None) is not None:
        if d:
            tmp = f + ".tmp"
            json.dump(d, open(tmp, "w"), indent=2)
            os.chmod(tmp, 0o600)
            os.replace(tmp, f)
        else:
            os.remove(f)
except Exception:
    pass
' 2>/dev/null || true
}

