setup_foreign_server_noninteractive() {
    local IP_FOREIGN=$1 IP_IRAN=$2 SERVER_PORT=$3 TOKEN=$4
    local LOCAL_GRE=${5:-$FOREIGN_GRE_IP} PEER_GRE=${6:-$IRAN_GRE_IP}
    local PORTS_CLEANED=${7:-}
    local RELAY_IP=${8:-}
    local PROXY_PROTOCOL=${9:-off}
    local FRP_TRANSPORT=${10:-tcp}
    local FRP_ENCRYPTION=${11:-off}
    local FRP_COMPRESSION=${12:-off}
    _setup_foreign_full "$IP_FOREIGN" "$IP_IRAN" "$SERVER_PORT" "$TOKEN" "$LOCAL_GRE" "$PEER_GRE" "$PORTS_CLEANED" "$RELAY_IP" "$PROXY_PROTOCOL" "$FRP_TRANSPORT" "$FRP_ENCRYPTION" "$FRP_COMPRESSION"
}

# shared full foreign path: GRE + ping feedback + frpc binaries/config/service + panel.
# Called by the interactive menu, the CLI, and (via CLI) the web panel.
_setup_foreign_full() {
    local IP_FOREIGN=$1 IP_IRAN=$2 SERVER_PORT=$3 TOKEN=$4
    local LOCAL_GRE=$5 PEER_GRE=$6 PORTS_CLEANED
    PORTS_CLEANED=$(expand_ports "$7")
    local RELAY_IP=${8:-}
    local PROXY_PROTOCOL=${9:-off}
    local FRP_TRANSPORT=${10:-tcp}
    local FRP_ENCRYPTION=${11:-off}
    local FRP_COMPRESSION=${12:-off}
    
    log_msg "tunnel" "INFO" "Starting FOREIGN server setup: GRE ${IP_FOREIGN} <-> ${IP_IRAN}, serverPort: ${SERVER_PORT}, reverse ports: ${PORTS_CLEANED}"
    backup_configs "pre_setup_foreign"
    engine_retire_others frpc
    ensure_dependencies_smart

    local STATUS_GRE="OK"
    local STATUS_PING="OK"
    local STATUS_FRP="OK"
    local STATUS_PANEL="OK"
    local GRE_ERR="" PING_ERR="" FRP_ERR="" PANEL_ERR=""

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

    install_frp_binaries
    local EFF_ENC=$(perf_get_enc)
    local EFF_COMP=$(perf_get_comp)
    local EFF_POOL _MAXPOOL
    read -r EFF_POOL _MAXPOOL <<< "$(pool_effective_values)"
    local EFF_SERVER_PORT="${SERVER_PORT}"
    if [[ "$FRP_TRANSPORT" == "quic" ]]; then
        EFF_SERVER_PORT=$((SERVER_PORT + 1))
        if [[ "$EFF_SERVER_PORT" -gt 65535 ]]; then EFF_SERVER_PORT=$((SERVER_PORT - 1)); fi
    elif [[ "$FRP_TRANSPORT" == "wss" ]]; then
        EFF_SERVER_PORT=$(wss_front_port "$SERVER_PORT")
    fi
    # Dial route: GRE inner address when it works, else the hub's public IP (hub listens on 0.0.0.0)
    local DIAL_ADDR
    DIAL_ADDR=$(dial_pick "${FRP_DIAL:-auto}" "$PEER_GRE" "$IP_IRAN" "$EFF_SERVER_PORT")
    if [[ "$DIAL_ADDR" != "$PEER_GRE" ]]; then
        echo -e "${YELLOW}[!] GRE path to ${PEER_GRE} is not usable — frpc will dial the Iran public IP ${IP_IRAN} directly.${NC}"
    fi
    dial_env_write "${FRP_DIAL:-auto}" frp "$PEER_GRE" "$IP_IRAN"
    mkdir -p "${CONFIG_DIR}"
    cat <<EOF > "${CONFIG_DIR}/frpc.toml"
serverAddr = "${DIAL_ADDR}"
serverPort = ${EFF_SERVER_PORT}
auth.method = "token"
auth.token = "${TOKEN}"
loginFailExit = false
$(frp_log_lines)
transport.protocol = "${FRP_TRANSPORT}"
$(perf_tcpmux_lines)
transport.heartbeatInterval = 15
transport.heartbeatTimeout = 45
transport.dialServerTimeout = 10
transport.dialServerKeepalive = 15
transport.poolCount = ${EFF_POOL}

EOF
    chmod 600 "${CONFIG_DIR}/frpc.toml" 2>/dev/null || true  # holds the auth token
    local PROXY_TARGET_IP="${RELAY_IP:-127.0.0.1}"
    local PP_LINE=""
    if [[ "$PROXY_PROTOCOL" == "v2" || "$PROXY_PROTOCOL" == "v1" ]]; then
        PP_LINE="transport.proxyProtocolVersion = \"${PROXY_PROTOCOL}\""
    fi
    local ENC_LINE=""
    if [[ "$FRP_ENCRYPTION" == "on" || "$FRP_ENCRYPTION" == "1" || "$FRP_ENCRYPTION" == "true" ]]; then
        ENC_LINE="transport.useEncryption = true"
    fi
    local COMP_LINE=""
    if [[ "$FRP_COMPRESSION" == "on" || "$FRP_COMPRESSION" == "1" || "$FRP_COMPRESSION" == "true" ]]; then
        COMP_LINE="transport.useCompression = true"
    fi
    case "$PROXY_PROTOCOL" in v1|v2) ;; *) PROXY_PROTOCOL="off" ;; esac
    perf_set_val proxy_protocol "$PROXY_PROTOCOL" >/dev/null 2>&1 || true
    local TCP_EXTRA UDP_EXTRA
    TCP_EXTRA=$(perf_frpc_extra_lines tcp 2>/dev/null)
    UDP_EXTRA=$(perf_frpc_extra_lines udp 2>/dev/null)
    local PORT
    for PORT in $PORTS_CLEANED; do
        cat <<EOF >> "${CONFIG_DIR}/frpc.toml"
[[proxies]]
name = "tcp_${PORT}"
type = "tcp"
localIP = "${PROXY_TARGET_IP}"
localPort = ${PORT}
remotePort = ${PORT}
${PP_LINE:+$PP_LINE
}${ENC_LINE:+$ENC_LINE
}${COMP_LINE:+$COMP_LINE
}${TCP_EXTRA:+$TCP_EXTRA
}
[[proxies]]
name = "udp_${PORT}"
type = "udp"
localIP = "${PROXY_TARGET_IP}"
localPort = ${PORT}
remotePort = ${PORT}
${UDP_EXTRA:+$UDP_EXTRA
}
EOF
    done

    cat <<EOF > /etc/systemd/system/frpc.service
[Unit]
Description=FRP Client Reverse Service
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
ExecStartPre=-/bin/sh -c "if [ -x /usr/local/bin/hashem ]; then timeout 30 /usr/local/bin/hashem dial-select >/dev/null 2>&1; fi; true"
ExecStart=${INSTALL_DIR}/frpc -c ${CONFIG_DIR}/frpc.toml

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl reset-failed frpc >/dev/null 2>&1 || true
    systemctl enable frpc >/dev/null 2>&1
    systemctl restart frpc

    local _frpc_ok=0
    for _i in {1..5}; do
        sleep 2
        if systemctl is-active --quiet frpc 2>/dev/null; then
            _frpc_ok=1
            break
        fi
    done

    if [[ "$_frpc_ok" -ne 1 ]]; then
        STATUS_FRP="FAILED"
        FRP_ERR="frpc service failed to start — check: journalctl -u frpc"
        log_msg "tunnel" "ERROR" "frpc service failed to start"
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

    if [[ "$STATUS_FRP" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     FRP Client Service (frpc active, connecting to ${DIAL_ADDR}:${EFF_SERVER_PORT})"
        echo -e "         Reverse ports: ${PORTS_CLEANED} (TCP & UDP, TLS)"
    else
        echo -e "[${RED}FAILED${NC}] FRP Client Service (${FRP_ERR})"
    fi

    if [[ "${GRE_SKIP_PANEL:-0}" != "1" ]]; then
        if [[ "$STATUS_PANEL" == "OK" ]]; then
            echo -e "[${GREEN}OK${NC}]     Web Panel (healthy and accessible)"
        else
            echo -e "[${RED}FAILED${NC}] Web Panel (${PANEL_ERR})"
        fi
    fi
    echo "=============================================================="

    # Success: GRE interface up + frpc connected = tunnel functional.
    # PING=WARN is acceptable: ICMP is often filtered by the ISP on GRE tunnels
    # in Iran while TCP (used by frpc) works fine. Only treat ping as blocking
    # failure if frpc itself also failed.
    local _ping_blocking=0
    if [[ "$STATUS_PING" != "OK" && "$STATUS_FRP" != "OK" ]]; then
        _ping_blocking=1
    fi

    if [[ "$STATUS_GRE" == "OK" && "$STATUS_FRP" == "OK" && "$_ping_blocking" -eq 0 ]]; then
        if [[ "$STATUS_PING" != "OK" ]]; then
            echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC} ${YELLOW}(ICMP ping filtered — tunnel TCP is working)${NC}\n"
        else
            echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC}\n"
        fi
        log_msg "tunnel" "INFO" "FOREIGN server setup completed successfully (PING=${STATUS_PING})"
        return 0
    else
        echo -e "Overall Installation Status: ${RED}PARTIALLY FAILED${NC}"
        echo -e "${YELLOW}[!] Review component failure(s) above. Do NOT assume tunnel is ready.${NC}\n"
        log_msg "tunnel" "ERROR" "FOREIGN server setup partially failed: GRE=${STATUS_GRE}, FRP=${STATUS_FRP}, PING=${STATUS_PING}"
        return 1
    fi
}

setup_backhaul_iran_server_noninteractive() {
    pro_ok backhaul Backhaul || return 1
    local IP_IRAN=$1 IP_FOREIGN=$2 BIND_PORT=$3 TOKEN=$4 TRANSPORT=${5:-tcpmux} PORTS=${6:-}
    backhaul_setup_guard "$TRANSPORT" "$PORTS" || return 1
    PORTS=$BH_PORTS_NORM

    log_msg "tunnel" "INFO" "Starting Standalone Backhaul IRAN server setup: port ${BIND_PORT}, transport ${TRANSPORT}"
    backup_configs "pre_setup_backhaul_iran"
    engine_retire_others backhaul-server nogre
    ensure_dependencies_smart

    local STATUS_BH="OK"
    local STATUS_PANEL="OK"
    local BH_ERR="" PANEL_ERR=""

    install_backhaul_binaries || { STATUS_BH="FAILED"; BH_ERR="Failed to download/install backhaul binary"; }
    backhaul_ensure_tls "$TRANSPORT"

    if [[ "$STATUS_BH" == "OK" ]]; then
        mkdir -p "${BACKHAUL_CONFIG_DIR}"
        backhaul_write_server_conf "${BACKHAUL_CONFIG_DIR}/config.toml" "0.0.0.0:${BIND_PORT}" "$TRANSPORT" "$TOKEN" "$PORTS"
        setup_backhaul_server_systemd "backhaul-server" "${BACKHAUL_CONFIG_DIR}/config.toml"

        local _bh_ok=0
        for _i in {1..5}; do
            sleep 2
            if systemctl is-active --quiet backhaul-server 2>/dev/null; then
                _bh_ok=1
                break
            fi
        done

        if [[ "$_bh_ok" -ne 1 ]]; then
            STATUS_BH="FAILED"
            BH_ERR="backhaul-server service failed to start — check: journalctl -u backhaul-server"
            log_msg "tunnel" "ERROR" "backhaul-server service failed to start"
        fi
    fi

    hashem_ufw_allow "${BIND_PORT}/$([[ "$TRANSPORT" == udp ]] && echo udp || echo tcp)"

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
    if [[ "$STATUS_BH" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     Backhaul Server Service (listening on :${BIND_PORT}, transport: ${TRANSPORT})"
    else
        echo -e "[${RED}FAILED${NC}] Backhaul Server Service (${BH_ERR})"
    fi

    if [[ "${GRE_SKIP_PANEL:-0}" != "1" ]]; then
        if [[ "$STATUS_PANEL" == "OK" ]]; then
            echo -e "[${GREEN}OK${NC}]     Web Panel (healthy and accessible)"
        else
            echo -e "[${RED}FAILED${NC}] Web Panel (${PANEL_ERR})"
        fi
    fi
    echo "=============================================================="

    if [[ "$STATUS_BH" == "OK" ]]; then
        echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC}\n"
        echo -e "Iran Public IP:       ${CYAN}${IP_IRAN}${NC}"
        echo -e "Backhaul Port:        ${CYAN}${BIND_PORT}${NC}"
        echo -e "Transport Protocol:   ${CYAN}${TRANSPORT}${NC}"
        echo -e "Secret Token:         ${CYAN}${TOKEN}${NC}"
        local BUNDLE_STR
        BUNDLE_STR=$(bundle_make_backhaul "$IP_IRAN" "$BIND_PORT" "$TRANSPORT" "$TOKEN" "$PORTS")
        echo -e "Setup Bundle:         ${CYAN}${BUNDLE_STR}${NC}"
        echo -e "BUNDLE:${BUNDLE_STR}"
        log_msg "tunnel" "INFO" "IRAN Backhaul server setup completed successfully"
        return 0
    else
        echo -e "Overall Installation Status: ${RED}PARTIALLY FAILED${NC}"
        log_msg "tunnel" "ERROR" "IRAN Backhaul server setup failed"
        return 1
    fi
}

setup_backhaul_foreign_server_noninteractive() {
    pro_ok backhaul Backhaul || return 1
    local IP_FOREIGN=$1 IP_IRAN=$2 SERVER_PORT=$3 TOKEN=$4 TRANSPORT=${5:-tcpmux}
    backhaul_setup_guard "$TRANSPORT" || return 1

    log_msg "tunnel" "INFO" "Starting Standalone Backhaul FOREIGN setup: remote ${IP_IRAN}:${SERVER_PORT}, transport ${TRANSPORT}"
    backup_configs "pre_setup_backhaul_foreign"
    engine_retire_others backhaul-client nogre
    ensure_dependencies_smart

    local STATUS_BH="OK"
    local STATUS_LINK="OK"
    local STATUS_PANEL="OK"
    local BH_ERR="" PANEL_ERR="" _bh_since=""

    install_backhaul_binaries || { STATUS_BH="FAILED"; BH_ERR="Failed to install backhaul binary"; }
    backhaul_ensure_tls "$TRANSPORT"

    if [[ "$STATUS_BH" == "OK" ]]; then
        mkdir -p "${BACKHAUL_CONFIG_DIR}"
        backhaul_write_client_conf "${BACKHAUL_CONFIG_DIR}/client.toml" "$(hostport "$IP_IRAN" "$SERVER_PORT")" "$TRANSPORT" "$TOKEN"
        _bh_since=$(date '+%Y-%m-%d %H:%M:%S')
        setup_backhaul_client_systemd "backhaul-client" "${BACKHAUL_CONFIG_DIR}/client.toml"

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
            echo -e "${CYAN}[*] Waiting for the Backhaul link to Iran (${IP_IRAN}:${SERVER_PORT})...${NC}"
            backhaul_wait_link backhaul-client "$_bh_since" 15
            case $? in
                0) ;;
                1) STATUS_LINK="FAILED"; log_msg "tunnel" "ERROR" "backhaul-client link failed: ${BH_LINK_ERR}" ;;
                *) STATUS_LINK="WARN"; BH_LINK_ERR="no answer from ${IP_IRAN}:${SERVER_PORT} yet: check that the Iran server is set up and the port is open" ;;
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
    if [[ "$STATUS_BH" != "OK" ]]; then
        echo -e "[${RED}FAILED${NC}] Backhaul Client Service (${BH_ERR})"
    elif [[ "$STATUS_LINK" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     Backhaul Link (${IP_IRAN}:${SERVER_PORT}, transport: ${TRANSPORT})"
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

    if [[ "$STATUS_BH" == "OK" && "$STATUS_LINK" != "FAILED" ]]; then
        echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC}\n"
        log_msg "tunnel" "INFO" "FOREIGN Backhaul client setup completed successfully"
        return 0
    else
        echo -e "Overall Installation Status: ${RED}FAILED${NC}"
        log_msg "tunnel" "ERROR" "FOREIGN Backhaul client setup failed"
        return 1
    fi
}

setup_gre_backhaul_iran_server_noninteractive() {
    pro_ok backhaul Backhaul || return 1
    local IP_IRAN=$1 IP_FOREIGN=$2 BIND_PORT=$3 TOKEN=$4
    local LOCAL_GRE=${5:-$IRAN_GRE_IP} PEER_GRE=${6:-$FOREIGN_GRE_IP}
    local TRANSPORT=${7:-tcpmux} PORTS=${8:-}
    backhaul_setup_guard "$TRANSPORT" "$PORTS" || return 1
    PORTS=$BH_PORTS_NORM

    log_msg "tunnel" "INFO" "Starting GRE+Backhaul IRAN setup: GRE ${IP_IRAN} <-> ${IP_FOREIGN}, port: ${BIND_PORT}, transport: ${TRANSPORT}"
    backup_configs "pre_setup_gre_backhaul_iran"
    engine_retire_others backhaul-server
    ensure_dependencies_smart

    local STATUS_GRE="OK"
    local STATUS_BH="OK"
    local STATUS_PANEL="OK"
    local GRE_ERR="" BH_ERR="" PANEL_ERR=""

    # 1. Setup GRE interface
    if ! setup_gre_systemd "$IP_IRAN" "$IP_FOREIGN" "$LOCAL_GRE" "$PEER_GRE"; then
        STATUS_GRE="FAILED"
        GRE_ERR="GRE interface failed to start or configure IP"
        log_msg "tunnel" "ERROR" "GRE setup failed on IRAN server"
    fi

    # 2. Setup Backhaul Server
    install_backhaul_binaries || { STATUS_BH="FAILED"; BH_ERR="Failed to install backhaul binary"; }
    backhaul_ensure_tls "$TRANSPORT"

    if [[ "$STATUS_BH" == "OK" ]]; then
        mkdir -p "${BACKHAUL_CONFIG_DIR}"
        backhaul_write_server_conf "${BACKHAUL_CONFIG_DIR}/config.toml" "0.0.0.0:${BIND_PORT}" "$TRANSPORT" "$TOKEN" "$PORTS"
        setup_backhaul_server_systemd "backhaul-server" "${BACKHAUL_CONFIG_DIR}/config.toml"
        sed -i "s/After=network.target/After=network.target ${TUNNEL_NAME}.service/" /etc/systemd/system/backhaul-server.service 2>/dev/null || true
        systemctl daemon-reload
        systemctl restart backhaul-server

        local _bh_ok=0
        for _i in {1..5}; do
            sleep 2
            if systemctl is-active --quiet backhaul-server 2>/dev/null; then
                _bh_ok=1
                break
            fi
        done

        if [[ "$_bh_ok" -ne 1 ]]; then
            STATUS_BH="FAILED"
            BH_ERR="backhaul-server service failed to start — check: journalctl -u backhaul-server"
            log_msg "tunnel" "ERROR" "backhaul-server service failed to start"
        fi
    fi

    hashem_ufw_allow "${BIND_PORT}/$([[ "$TRANSPORT" == udp ]] && echo udp || echo tcp)"

    tune_apply >/dev/null 2>&1 || true
    watchdog_timer_ensure >/dev/null 2>&1 || true  # drives Auto-Pool + schedules, not just alerts
    init_watchdog_json >/dev/null 2>&1 || true

    # 3. Web Panel
    if [[ "${GRE_SKIP_PANEL:-0}" == "1" ]]; then
        echo -e "${CYAN}[*] Skipping panel install (called from panel or flag).${NC}"
    else
        if ! install_panel_smart; then
            STATUS_PANEL="FAILED"
            PANEL_ERR="Panel installation or start failed"
        fi
    fi

    # 4. Summary & Verification
    echo -e "\n=============================================================="
    echo "                   INSTALLATION SUMMARY"
    echo "=============================================================="
    if [[ "$STATUS_GRE" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     GRE Tunnel Interface (${TUNNEL_NAME}: ${IP_IRAN} <-> ${IP_FOREIGN}, IP: ${LOCAL_GRE})"
    else
        echo -e "[${RED}FAILED${NC}] GRE Tunnel Interface (${GRE_ERR})"
    fi

    if [[ "$STATUS_BH" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     Backhaul Server Service (listening on :${BIND_PORT}, transport: ${TRANSPORT})"
    else
        echo -e "[${RED}FAILED${NC}] Backhaul Server Service (${BH_ERR})"
    fi

    if [[ "${GRE_SKIP_PANEL:-0}" != "1" ]]; then
        if [[ "$STATUS_PANEL" == "OK" ]]; then
            echo -e "[${GREEN}OK${NC}]     Web Panel (healthy and accessible)"
        else
            echo -e "[${RED}FAILED${NC}] Web Panel (${PANEL_ERR})"
        fi
    fi
    echo "=============================================================="

    if [[ "$STATUS_GRE" == "OK" && "$STATUS_BH" == "OK" ]]; then
        echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC}\n"
        echo -e "GRE Public Link:      ${CYAN}${IP_IRAN} <--> ${IP_FOREIGN}${NC}"
        echo -e "IRAN GRE Internal IP: ${CYAN}${LOCAL_GRE}${NC}"
        echo -e "Backhaul Port:        ${CYAN}${BIND_PORT}${NC}"
        echo -e "Transport Protocol:   ${CYAN}${TRANSPORT}${NC}"
        echo -e "Secret Token:         ${CYAN}${TOKEN}${NC}"
        local BUNDLE_STR
        BUNDLE_STR=$(bundle_make_gre_backhaul "$IP_IRAN" "$BIND_PORT" "$LOCAL_GRE" "$PEER_GRE" "$TRANSPORT" "$TOKEN" "$PORTS")
        echo -e "Setup Bundle:         ${CYAN}${BUNDLE_STR}${NC}"
        echo -e "BUNDLE:${BUNDLE_STR}"
        log_msg "tunnel" "INFO" "IRAN GRE+Backhaul setup completed successfully"
        return 0
    else
        echo -e "Overall Installation Status: ${RED}PARTIALLY FAILED${NC}"
        log_msg "tunnel" "ERROR" "IRAN GRE+Backhaul setup partially failed: GRE=${STATUS_GRE}, BH=${STATUS_BH}"
        return 1
    fi
}

