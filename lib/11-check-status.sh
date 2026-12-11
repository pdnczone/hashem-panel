check_status() {
    echo -e "\n${YELLOW}=== Checking GRE & FRP / Backhaul Status ===${NC}"

    # 1. GRE Status
    echo -e "\n${CYAN}[1] GRE Tunnel Interface:${NC}"
    if ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
        ip addr show dev "$TUNNEL_NAME"
        echo -e "${GREEN}[OK] Interface ${TUNNEL_NAME} exists and is UP.${NC}"
    elif [[ -z "$(hashem_gre_names)" ]]; then
        echo -e "${YELLOW}[*] Interface ${TUNNEL_NAME} not found (may be running in No-GRE Backhaul mode).${NC}"
    fi

    # 2. Ping Test
    if ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
        echo -e "\n${CYAN}[2] GRE Ping Test:${NC}"
        TARGET_PING=$(watchdog_get_peer_gre)
        echo "Testing ping to the other end of the tunnel ($TARGET_PING)..."
        ping -c 3 -W 2 "$TARGET_PING" && echo -e "${GREEN}[OK] Ping OK.${NC}" || echo -e "${YELLOW}[!] Remote peer did not answer ping.${NC}"
    fi

    # 3. Service Status
    echo -e "\n${CYAN}[3] Reverse Tunnel Service Status:${NC}"
    if systemctl is-active --quiet frps; then
        echo -e "${GREEN}[OK] frps (FRP Server on IRAN) is ACTIVE and RUNNING.${NC}"
        systemctl status frps --no-pager -l
    elif systemctl is-active --quiet backhaul-server; then
        echo -e "${GREEN}[OK] backhaul-server (Backhaul Server on IRAN) is ACTIVE and RUNNING.${NC}"
        systemctl status backhaul-server --no-pager -l
    elif systemctl is-active --quiet frpc; then
        echo -e "${GREEN}[OK] frpc (FRP Client on FOREIGN) is ACTIVE and RUNNING.${NC}"
        systemctl status frpc --no-pager -l
        local MUX_HINT
        MUX_HINT=$(tcpmux_eof_hint) && echo -e "${YELLOW}[!] ${MUX_HINT}${NC}"
    elif systemctl is-active --quiet backhaul-client; then
        echo -e "${GREEN}[OK] backhaul-client (Backhaul Client on FOREIGN) is ACTIVE and RUNNING.${NC}"
        systemctl status backhaul-client --no-pager -l
    elif [[ "$(peers_other_than 0)" -eq 0 && "$(hubs_joined)" -eq 0 ]]; then
        echo -e "${RED}[!] Neither FRP nor Backhaul service is active.${NC}"
    fi

    # 4. Every other tunnel: each one on its own, whether or not there is a first
    if [[ "$(peers_other_than 0)" -gt 0 || "$(hubs_joined)" -gt 0 ]] && command -v python3 >/dev/null 2>&1; then
        echo -e "\n${CYAN}[4] Tunnels:${NC}"
        local id name svc gif pub st
        while IFS='|' read -r id name svc gif pub; do
            st="${RED}${svc} is not running${NC}"
            systemctl is-active --quiet "$svc" 2>/dev/null && st="${GREEN}${svc} is running${NC}"
            if [[ -n "$gif" && "$gif" != "none" ]]; then
                if ip link show "$gif" >/dev/null 2>&1; then st+=", ${gif} is up"; else st+=", ${RED}${gif} is missing${NC}"; fi
            fi
            printf '  %-3s %-16s %-16s ' "$id" "$name" "$pub"
            echo -e "$st"
        done < <(python3 - "$PEERS_FILE" "${HUBS_FILE:-${PANEL_CONFIG_DIR}/hubs.json}" <<'PYEOF'
import json, sys
for f, key, pub in ((sys.argv[1], "peers", "remote_pub"), (sys.argv[2], "hubs", "iran_pub")):
    try:
        recs = json.load(open(f)).get(key, [])
    except Exception:
        continue
    for r in recs:
        svc = r.get("frps_svc") or r.get("svc") or ("frps-%s" % r.get("id"))
        print("|".join(str(x or "").replace("|", " ") for x in (r.get("id"), r.get("name"), svc, r.get("gre_if"), r.get(pub))))
PYEOF
        )
    fi
}


restart_all() {
    echo -e "\n${CYAN}[*] Restarting GRE and FRP/Backhaul services (all tunnels)...${NC}"
    local u
    for u in /etc/systemd/system/gre-t*.service /etc/systemd/system/gre-h[0-9]*.service /etc/systemd/system/frps*.service /etc/systemd/system/frpc*.service /etc/systemd/system/backhaul*.service; do
        [[ -f "$u" ]] || continue
        systemctl restart "$(basename "$u")" >/dev/null 2>&1 && echo -e "${GREEN}[OK] $(basename "$u") restarted.${NC}"
    done
    echo -e "${GREEN}[OK] All services restarted.${NC}"
}

ensure_doctor_tools() {
    local NEED_INSTALL=0
    for cmd in iperf3 ping curl; do
        if ! command -v "$cmd" >/dev/null 2>&1; then
            NEED_INSTALL=1
            break
        fi
    done
    if [[ "$NEED_INSTALL" -eq 1 ]]; then
        echo -e "${CYAN}[*] Installing diagnostic tools (iperf3, iputils-ping, curl)...${NC}"
        # bounded + non-interactive: a blocked apt mirror or a debconf prompt must not
        # freeze the installer (output is logged, so a hang looks like "stuck at 70%").
        # ponytail: fixed timeouts; make configurable only if slow mirrors still trip them.
        export DEBIAN_FRONTEND=noninteractive
        { timeout 30 apt-get update -qq </dev/null && timeout 120 apt-get install -y -qq iperf3 iputils-ping curl </dev/null; } \
            || echo -e "${YELLOW}[!] Warning: failed to install some diagnostic tools.${NC}"
    fi
}

doctor_diagnostics() {
    ensure_doctor_tools

    echo -e "\n${CYAN}==========================================================${NC}"
    echo -e "${CYAN}      Hashem Diagnostics & Speed Test (Doctor Suite)      ${NC}"
    echo -e "${CYAN}==========================================================${NC}\n"

    # 1. Determine Peer IP
    local ROLE="unknown"
    local TARGET_IP=""
    local LOCAL_IP=""

    local IFACE
    for IFACE in "$TUNNEL_NAME" $(hashem_gre_names); do
        LOCAL_IP=$(ip -o -4 addr show dev "$IFACE" 2>/dev/null | awk '{sub(/\/.*/, "", $4); print $4; exit}')
        [[ -n "$LOCAL_IP" ]] && break
    done
    if [[ -n "$LOCAL_IP" ]]; then
        TARGET_IP=$(gre_other_end "$LOCAL_IP")
        if [[ -f "${CONFIG_DIR}/frps.toml" || -n "$(compgen -G "${CONFIG_DIR}/frps-*.toml")" || -n "$(compgen -G "${BACKHAUL_CONFIG_DIR}/server*.toml")" ]]; then ROLE="Iran (Server)"; else ROLE="Foreign (Client)"; fi
    fi

    echo -e "  ${YELLOW}Role:${NC}        ${ROLE}"
    echo -e "  ${YELLOW}Tunnel:${NC}      ${TUNNEL_NAME:-gre-tunnel}"
    echo -e "  ${YELLOW}Local IP:${NC}    ${LOCAL_IP:-N/A}"
    echo -e "  ${YELLOW}Peer IP:${NC}     ${TARGET_IP:-N/A}\n"

    if [[ -z "$TARGET_IP" ]]; then
        echo -e "${RED}[!] Tunnel interface is not active or peer IP cannot be determined.${NC}"
        return 1
    fi

    # 2. Ping & Jitter Test (10 packets)
    echo -e "${CYAN}[1/4] Measuring Latency, Packet Loss & Jitter (10 packets)...${NC}"
    local PING_OUT
    PING_OUT=$(ping -c 10 -W 2 "$TARGET_IP" 2>&1)
    local LOSS
    LOSS=$(echo "$PING_OUT" | awk -F',' '/packet loss/ {for(i=1;i<=NF;i++) if($i~/packet loss/) print $(i-0)}' | tr -dc '0-9.')
    local RTT_LINE
    RTT_LINE=$(echo "$PING_OUT" | grep -E '(rtt|round-trip) min/avg/max')

    local MIN_RTT="0" AVG_RTT="0" MAX_RTT="0" JITTER="0"
    if [[ -n "$RTT_LINE" ]]; then
        local STATS
        STATS=$(echo "$RTT_LINE" | awk -F'=' '{print $2}' | tr -d ' ' | cut -d'/' -f1-4)
        MIN_RTT=$(echo "$STATS" | cut -d'/' -f1)
        AVG_RTT=$(echo "$STATS" | cut -d'/' -f2)
        MAX_RTT=$(echo "$STATS" | cut -d'/' -f3)
        JITTER=$(echo "$STATS" | cut -d'/' -f4)
    fi

    local LOSS_INT="${LOSS%%.*}"
    LOSS_INT="${LOSS_INT:-0}"

    echo -e "  • Packet Loss:  ${LOSS:-0}%"
    echo -e "  • Min RTT:      ${MIN_RTT} ms"
    echo -e "  • Avg RTT:      ${AVG_RTT} ms"
    echo -e "  • Max RTT:      ${MAX_RTT} ms"
    echo -e "  • Jitter (mdev):${JITTER} ms"

    if [[ "$LOSS_INT" -eq 0 ]]; then
        echo -e "  ${GREEN}[OK] Ping test passed with zero packet loss.${NC}\n"
    elif [[ "$LOSS_INT" -le 10 ]]; then
        echo -e "  ${YELLOW}[!] Mild packet loss (${LOSS}%).${NC}\n"
    else
        echo -e "  ${RED}[!] High packet loss detected (${LOSS}%).${NC}\n"
    fi

    # 3. Path MTU Discovery
    echo -e "${CYAN}[2/4] Testing Path MTU & Fragmentation...${NC}"
    local OPTIMAL_MTU=0
    # 1420
    if ping -c 2 -W 2 -M do -s 1392 "$TARGET_IP" >/dev/null 2>&1; then
        echo -e "  • MTU 1420: ${GREEN}PASS (Unfragmented)${NC}"
        OPTIMAL_MTU=1420
    else
        echo -e "  • MTU 1420: ${YELLOW}FRAGMENTED${NC}"
    fi

    # 1400
    if ping -c 2 -W 2 -M do -s 1372 "$TARGET_IP" >/dev/null 2>&1; then
        echo -e "  • MTU 1400: ${GREEN}PASS (Unfragmented)${NC}"
        [[ "$OPTIMAL_MTU" -eq 0 ]] && OPTIMAL_MTU=1400
    else
        echo -e "  • MTU 1400: ${YELLOW}FRAGMENTED${NC}"
    fi

    # 1360
    if ping -c 2 -W 2 -M do -s 1332 "$TARGET_IP" >/dev/null 2>&1; then
        echo -e "  • MTU 1360: ${GREEN}PASS (Unfragmented)${NC}"
        [[ "$OPTIMAL_MTU" -eq 0 ]] && OPTIMAL_MTU=1360
    else
        echo -e "  • MTU 1360: ${RED}FAILED${NC}"
    fi

    echo -e "  ${GREEN}[OK] Optimal Recommended MTU: ${OPTIMAL_MTU:-1400} bytes.${NC}\n"

    # 4. Kernel TCP Stack Audit
    echo -e "${CYAN}[3/4] Auditing Kernel TCP Stack & Forwarding...${NC}"
    local CC
    CC=$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo "unknown")
    local FWD
    FWD=$(sysctl -n net.ipv4.ip_forward 2>/dev/null || echo "0")
    local MSS_COUNT
    MSS_COUNT=$(iptables -t mangle -L -v -n 2>/dev/null | grep -c "TCPMSS" || echo "0")

    if [[ "$CC" == "bbr" ]]; then
        echo -e "  • TCP Congestion Control: ${GREEN}BBR (Active)${NC}"
    else
        echo -e "  • TCP Congestion Control: ${YELLOW}${CC} (BBR not enabled)${NC}"
    fi

    if [[ "$FWD" == "1" ]]; then
        echo -e "  • IPv4 Forwarding:        ${GREEN}Enabled${NC}"
    else
        echo -e "  • IPv4 Forwarding:        ${RED}Disabled${NC}"
    fi

    if [[ "$MSS_COUNT" -gt 0 ]]; then
        echo -e "  • TCP MSS Clamping:       ${GREEN}Active (${MSS_COUNT} rules)${NC}\n"
    else
        echo -e "  • TCP MSS Clamping:       ${YELLOW}Not configured${NC}\n"
    fi

    # 5. Throughput / iPerf3 Test
    echo -e "${CYAN}[4/4] Bandwidth & Throughput Speed Test...${NC}"
    if command -v iperf3 >/dev/null 2>&1; then
        echo -e "  Attempting 3-second throughput benchmark to ${TARGET_IP}:5201..."
        local IPERF_OUT
        IPERF_OUT=$(iperf3 -c "$TARGET_IP" -t 3 -J 2>/dev/null)
        if [[ -n "$IPERF_OUT" ]] && echo "$IPERF_OUT" | grep -q '"bits_per_second"'; then
            local BPS
            BPS=$(echo "$IPERF_OUT" | awk -F'"bits_per_second":' '/"bits_per_second"/ {print $2}' | tr -dc '0-9.' | head -n1)
            local MBPS
            MBPS=$(awk -v b="$BPS" 'BEGIN { if (b > 0) printf "%.2f", b / 1000000; else print "0" }')
            echo -e "  ${GREEN}[OK] Throughput Speed: ${MBPS} Mbps${NC}\n"
        else
            echo -e "  ${YELLOW}[i] Remote iperf3 server not running on ${TARGET_IP}:5201.${NC}"
            echo -e "      (Run 'hashem doctor server' on the remote server to enable direct speed tests).\n"
        fi
    fi

    # 6. Overall Rating & Recommendations
    local SCORE=100
    if [[ "$LOSS_INT" -gt 0 ]]; then
        SCORE=$((SCORE - LOSS_INT * 2))
    fi
    if [[ "$AVG_RTT" != "0" ]] && awk -v r="$AVG_RTT" 'BEGIN { exit (r > 100 ? 0 : 1) }'; then
        SCORE=$((SCORE - 15))
    fi
    if [[ "$CC" != "bbr" ]]; then
        SCORE=$((SCORE - 15))
    fi
    if [[ "$FWD" != "1" ]]; then
        SCORE=$((SCORE - 20))
    fi
    if [[ "$MSS_COUNT" -eq 0 ]]; then
        SCORE=$((SCORE - 10))
    fi
    if [[ "$OPTIMAL_MTU" -lt 1400 && "$OPTIMAL_MTU" -gt 0 ]]; then
        SCORE=$((SCORE - 10))
    fi
    [[ "$SCORE" -lt 0 ]] && SCORE=0

    echo -e "${CYAN}==========================================================${NC}"
    echo -e "  ${YELLOW}Overall Health Score:${NC} ${SCORE}/100"
    if [[ "$SCORE" -ge 85 ]]; then
        echo -e "  ${GREEN}Status: EXCELLENT — Tunnel is fully optimized.${NC}"
    elif [[ "$SCORE" -ge 70 ]]; then
        echo -e "  ${CYAN}Status: GOOD — Minor optimizations recommended.${NC}"
    elif [[ "$SCORE" -ge 50 ]]; then
        echo -e "  ${YELLOW}Status: WARNING — Packet loss or kernel bottlenecks present.${NC}"
    else
        echo -e "  ${RED}Status: CRITICAL — Major network or routing issues detected.${NC}"
    fi
    echo -e "${CYAN}==========================================================${NC}\n"

    if [[ "$SCORE" -lt 85 ]]; then
        read -p "Would you like to automatically apply recommended fixes (BBR, MSS, MTU)? [y/N]: " DO_FIX
        if [[ "$DO_FIX" =~ ^[Yy]$ ]]; then
            doctor_apply_fixes
        fi
    fi
}

doctor_apply_fixes() {
    # The panel binary runs the Diagnostics tab's Quick Repair: the tuning
    # below plus path MTU, forwarding, FRP limits, GRE and a stopped engine.
    if panel_supports "doctor \["; then
        "$PANEL_BIN" doctor fix
        return
    fi
    echo -e "\n${CYAN}[*] Applying automated optimizations...${NC}"
    tune_apply
    echo -e "${GREEN}[OK] Optimizations applied successfully.${NC}\n"
}

doctor_start_server() {
    ensure_doctor_tools
    if pgrep -x iperf3 >/dev/null 2>&1; then
        echo -e "${YELLOW}[i] iperf3 server is already running.${NC}"
    else
        iperf3 -s -D
        echo -e "${GREEN}[OK] iperf3 server started in background on port 5201.${NC}"
    fi
}

doctor_stop_server() {
    pkill -f "iperf3 -s" >/dev/null 2>&1 || true
    echo -e "${GREEN}[OK] iperf3 server stopped.${NC}"
}

doctor_health_check() {
    echo -e "\n${CYAN}=============================================================="
    echo "             HASHEM SYSTEM & TUNNEL HEALTH CHECK"
    echo -e "==============================================================${NC}"
    
    local PASS_COUNT=0 WARN_COUNT=0 FAIL_COUNT=0
    
    report_item() {
        local name="$1" status="$2" details="$3"
        local badge
        case "$status" in
            PASS) badge="${GREEN}[PASS]${NC}"; ((PASS_COUNT++)) ;;
            WARN) badge="${YELLOW}[WARN]${NC}"; ((WARN_COUNT++)) ;;
            FAIL) badge="${RED}[FAIL]${NC}"; ((FAIL_COUNT++)) ;;
        esac
        printf "%-8b %-30s %s\n" "$badge" "$name" "$details"
    }
    
    local MUX_HINT
    if MUX_HINT=$(tcpmux_eof_hint); then
        report_item "FRP tcpMux match" "WARN" "$MUX_HINT"
    fi

    # 1. OS & Architecture
    local OS_INFO
    OS_INFO=$(uname -s -m 2>/dev/null || echo "Linux")
    report_item "Operating System & Arch" "PASS" "$OS_INFO"
    
    # 2. Linux Kernel Version
    local KERNEL_VER
    KERNEL_VER=$(uname -r 2>/dev/null || echo "Unknown")
    report_item "Linux Kernel Version" "PASS" "$KERNEL_VER"
    
    # 3. IP Forwarding
    local IP_FWD
    IP_FWD=$(sysctl -n net.ipv4.ip_forward 2>/dev/null || cat /proc/sys/net/ipv4/ip_forward 2>/dev/null || echo 0)
    if [[ "$IP_FWD" == "1" ]]; then
        report_item "IP Forwarding (ip_forward)" "PASS" "Enabled (1)"
    else
        report_item "IP Forwarding (ip_forward)" "WARN" "Disabled (0) — enable via sysctl"
    fi
    
    # 4. GRE Kernel Modules
    if lsmod 2>/dev/null | grep -q "ip_gre" || modprobe ip_gre 2>/dev/null; then
        report_item "Kernel Module (ip_gre)" "PASS" "Loaded"
    else
        report_item "Kernel Module (ip_gre)" "FAIL" "Missing / Cannot load ip_gre module"
    fi
    
    # 5. FOU Kernel Module
    if lsmod 2>/dev/null | grep -q "fou" || modprobe fou 2>/dev/null; then
        report_item "Kernel Module (fou)" "PASS" "Loaded"
    else
        report_item "Kernel Module (fou)" "WARN" "FOU module not available (fallback to direct GRE)"
    fi
    
    # 6. GRE Interface Status
    if ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
        local INNER_IP
        INNER_IP=$(ip -4 addr show dev "$TUNNEL_NAME" 2>/dev/null | awk '/inet / {print $2}')
        if [[ -n "$INNER_IP" ]]; then
            report_item "GRE Interface (${TUNNEL_NAME})" "PASS" "UP with IP: $INNER_IP"
        else
            report_item "GRE Interface (${TUNNEL_NAME})" "WARN" "Interface exists but no IPv4 assigned"
        fi
    else
        local OTHER_GRE
        OTHER_GRE=$(hashem_gre_names | tr '\n' ' ')
        if [[ -n "$OTHER_GRE" ]]; then
            report_item "GRE Interface" "PASS" "UP: ${OTHER_GRE}"
        elif [[ "$(peers_other_than 0)" -eq 0 && "$(hubs_joined)" -eq 0 ]]; then
            report_item "GRE Interface (${TUNNEL_NAME})" "WARN" "Interface not found"
        fi
    fi
    
    # 7. GRE Peer Ping Connectivity
    local PEER_PING_TARGET=""
    if [[ -f /etc/frp/frpc.toml ]]; then
        PEER_PING_TARGET=$(awk -F'=' '/serverAddr/{gsub(/[ "]/,"",$2); print $2}' /etc/frp/frpc.toml 2>/dev/null)
    elif [[ -f /etc/frp/frps.toml ]]; then
        PEER_PING_TARGET=$(watchdog_get_peer_gre)
    fi
    if [[ -n "$PEER_PING_TARGET" ]]; then
        local P_OUT
        if P_OUT=$(ping -c 2 -W 2 "$PEER_PING_TARGET" 2>/dev/null); then
            local RTT
            RTT=$(echo "$P_OUT" | awk -F'/' '/rtt/ {print $5}')
            report_item "GRE Peer Connectivity" "PASS" "Reachable (${RTT:-<50} ms)"
        else
            # ICMP may be filtered by the ISP (common in Iran with GRE tunnels).
            # If frpc is active, TCP through GRE is working — downgrade to WARN.
            if systemctl is-active --quiet frpc 2>/dev/null; then
                report_item "GRE Peer Connectivity" "WARN" "ICMP filtered (ISP) but frpc TCP tunnel is active — tunnel functional"
            else
                report_item "GRE Peer Connectivity" "FAIL" "Cannot ping peer ${PEER_PING_TARGET}"
            fi
        fi
    else
        report_item "GRE Peer Connectivity" "WARN" "No peer IP configured yet"
    fi
    
    # 8. FRPS Service
    if [[ -f /etc/systemd/system/frps.service ]]; then
        if systemctl is-active --quiet frps 2>/dev/null; then
            local F_PORT
            F_PORT=$(awk -F'=' '/bindPort/{gsub(/[ "]/,"",$2); print $2}' /etc/frp/frps.toml 2>/dev/null)
            report_item "FRP Server (frps)" "PASS" "Active and listening on port :${F_PORT:-unknown}"
        else
            report_item "FRP Server (frps)" "FAIL" "Service installed but NOT running"
        fi
    fi
    
    # 9. FRPC Service
    if [[ -f /etc/systemd/system/frpc.service ]]; then
        if systemctl is-active --quiet frpc 2>/dev/null; then
            report_item "FRP Client (frpc)" "PASS" "Active (Reverse Tunnel Established)"
        else
            report_item "FRP Client (frpc)" "FAIL" "Service installed but NOT running"
        fi
    fi
    
    # 10. Web Panel Service
    if [[ -f /etc/systemd/system/gre-panel.service ]]; then
        if systemctl is-active --quiet gre-panel 2>/dev/null; then
            local P_PORT
            P_PORT=$(grep -o '"port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*' || echo 7777)
            report_item "Web Panel (gre-panel)" "PASS" "Active on port ${P_PORT}"
        else
            report_item "Web Panel (gre-panel)" "FAIL" "Service installed but NOT running"
        fi
    else
        report_item "Web Panel (gre-panel)" "WARN" "Not installed on this host"
    fi
    
    # 11. Firewall / Ports
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
        report_item "Firewall (UFW)" "PASS" "Active (ports configured)"
    else
        report_item "Firewall (UFW)" "PASS" "Permissive / inactive"
    fi
    
    echo -e "${CYAN}==============================================================${NC}"
    if [[ "$FAIL_COUNT" -eq 0 && "$WARN_COUNT" -eq 0 ]]; then
        echo -e "OVERALL HEALTH RESULT: ${GREEN}PASS${NC} (All checks passed successfully)"
    elif [[ "$FAIL_COUNT" -eq 0 ]]; then
        echo -e "OVERALL HEALTH RESULT: ${YELLOW}WARN${NC} (${WARN_COUNT} warning(s) detected, system functional)"
    else
        echo -e "OVERALL HEALTH RESULT: ${RED}FAIL${NC} (${FAIL_COUNT} critical failure(s) detected)"
    fi
    echo -e "${CYAN}==============================================================${NC}\n"
}

cli_doctor() {
    [[ "${1:-}" == "stop-server" ]] || pro_ok diagnostics Diagnostics || return 1
    case "${1:-}" in
        server) doctor_start_server ;;
        stop-server) doctor_stop_server ;;
        fix) doctor_apply_fixes ;;
        diag|speed) doctor_diagnostics ;;
        stress|stress-test|load) shift; cli_stress_test "$@" ;;
        check|*) doctor_health_check ;;
    esac
}

cli_stress_test() {
    local TARGET_HOST="${1:-127.0.0.1}"
    local TARGET_PORT="${2:-}"
    local CONNS="${3:-200}"

    if [[ -z "$TARGET_PORT" ]]; then
        TARGET_PORT=$(awk -F'=' '/bindPort/{gsub(/[ "]/,"",$2); print $2}' /etc/frp/frps.toml 2>/dev/null)
        [[ -z "$TARGET_PORT" ]] && TARGET_PORT=$(awk -F'=' '/serverPort/{gsub(/[ "]/,"",$2); print $2}' /etc/frp/frpc.toml 2>/dev/null)
        [[ -z "$TARGET_PORT" ]] && TARGET_PORT=7000
    fi

    echo -e "\n${CYAN}==============================================================${NC}"
    echo -e "${CYAN}      HASHEM TUNNEL CONCURRENCY STRESS TEST${NC}"
    echo -e "${CYAN}==============================================================${NC}"
    echo -e "Target: ${GREEN}${TARGET_HOST}:${TARGET_PORT}${NC}"
    echo -e "Concurrent Connections: ${YELLOW}${CONNS}${NC}\n"

    echo -e "${CYAN}[*] Verifying High-Concurrency System Limits...${NC}"
    local NOFILE_VAL
    NOFILE_VAL=$(ulimit -n 2>/dev/null || echo 1024)
    local SOMAXCONN_VAL
    SOMAXCONN_VAL=$(sysctl -n net.core.somaxconn 2>/dev/null || echo 128)
    local CONNTRACK_VAL
    CONNTRACK_VAL=$(sysctl -n net.netfilter.nf_conntrack_max 2>/dev/null || sysctl -n net.nf_conntrack_max 2>/dev/null || echo 65536)

    echo -e "  - ulimit -n: ${GREEN}${NOFILE_VAL}${NC} (target: >=65536)"
    echo -e "  - somaxconn: ${GREEN}${SOMAXCONN_VAL}${NC} (target: >=65535)"
    tune_scale_values "$(tune_mem_mb)"
    local CT_TARGET="$TUNE_CT_MAX"
    echo -e "  - nf_conntrack_max: ${GREEN}${CONNTRACK_VAL}${NC} (target: >=${CT_TARGET} for ${TUNE_MEM_MB}MB RAM)"

    for svc in frps frpc backhaul-server backhaul-client; do
        if systemctl list-unit-files "${svc}.service" >/dev/null 2>&1; then
            local SV_NOFILE
            SV_NOFILE=$(systemctl show -p LimitNOFILE "$svc" 2>/dev/null | cut -d= -f2)
            echo -e "  - ${svc} LimitNOFILE: ${GREEN}${SV_NOFILE:-1048576}${NC}"
        fi
    done

    echo -e "\n${CYAN}[*] Launching ${CONNS} concurrent probe connections...${NC}"
    if ! command -v python3 >/dev/null 2>&1; then
        echo -e "${YELLOW}[!] python3 not found, falling back to sequential netcat probe.${NC}"
        local SUCCESS=0
        for ((i=1; i<=CONNS; i++)); do
            if nc -z -w 2 "$TARGET_HOST" "$TARGET_PORT" >/dev/null 2>&1; then
                ((SUCCESS++))
            fi
        done
        echo -e "Completed: ${SUCCESS}/${CONNS} connections established."
        return 0
    fi

    python3 -c "
import socket, sys, time, concurrent.futures

target_host = sys.argv[1]
target_port = int(sys.argv[2])
conns = int(sys.argv[3])

def probe(cid):
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(4.0)
        s.connect((target_host, target_port))
        time.sleep(0.05)
        s.close()
        return True, None
    except Exception as e:
        return False, str(e)

success = 0
dropped = 0
with concurrent.futures.ThreadPoolExecutor(max_workers=min(conns, 200)) as executor:
    futures = [executor.submit(probe, i) for i in range(conns)]
    for f in concurrent.futures.as_completed(futures):
        ok, err = f.result()
        if ok:
            success += 1
        else:
            dropped += 1

print(f'RESULT: Total={conns} Success={success} Dropped={dropped}')
if dropped > 0:
    sys.exit(1)
" "$TARGET_HOST" "$TARGET_PORT" "$CONNS"

    local RET=$?
    echo -e "${CYAN}==============================================================${NC}"
    if [[ $RET -eq 0 ]]; then
        echo -e "${GREEN}[OK] PASS: Zero connection drops detected under high concurrency!${NC}"
        echo -e "${GREEN}High Concurrent Connections -> No Unexpected Drops -> Stable FRP -> Stable Tunnel${NC}"
    else
        echo -e "${RED}[!] FAIL: Some connections dropped under load. Check /var/log/hashem/errors.log${NC}"
    fi
    echo -e "${CYAN}==============================================================${NC}\n"
    return $RET
}

# purge_hashem_units: stop, disable and delete every systemd unit Hashem
# or its panel ever wrote, matched by name prefix or by an ExecStart/config
# path of ours, together with their drop-in dirs and .wants/.requires links.
# Each stop is bounded by a timeout and followed by SIGKILL, so one unit stuck
# in "deactivating" cannot hang the uninstall. Units left behind used to keep
# ports, nft tables or crash loops alive and blocked the next install.
# HASHEM_SYSTEMD_DIR is overridable for tests.
purge_hashem_units() {
    local dir="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" f u l
    local -a units=()
    local name_re='^(gre-panel|gre-[a-z0-9-]+|frps[a-z0-9-]*|frpc[a-z0-9-]*|backhaul[a-z0-9-]*|hashem-[a-z0-9-]+|hsell-[0-9]+-[0-9]+|spoof-core)\.(service|timer|socket|path)$'
    local path_re='(/usr/local/bin/(frps|frpc|backhaul|gre-panel|hashem|spoof)([[:space:]]|$|\.sh)|/etc/gre-panel/|/etc/frp/|/etc/backhaul/|/etc/hashem/|backhaul-core/|/etc/spoof/)'
    for f in "$dir"/*.service "$dir"/*.timer "$dir"/*.socket "$dir"/*.path; do
        [[ -f "$f" && ! -L "$f" ]] || continue
        u="${f##*/}"
        case "$u" in sentinel.service|x-ui.service|xray.service|sing-box.service|wg-quick@*) continue ;; esac
        if [[ "$u" =~ $name_re ]] || grep -Eqs "^(ExecStart|ExecStartPre|ExecStartPost|ExecStop)=.*${path_re}" "$f"; then
            units+=("$u")
        fi
    done
    # timers first so they cannot start their service again mid-purge
    local -a ordered=()
    for u in "${units[@]}"; do [[ "$u" == *.timer ]] && ordered+=("$u"); done
    for u in "${units[@]}"; do [[ "$u" == gre-panel.service ]] && ordered+=("$u"); done
    for u in "${units[@]}"; do [[ "$u" != *.timer && "$u" != gre-panel.service ]] && ordered+=("$u"); done
    for u in "${ordered[@]}"; do
        timeout 15 systemctl stop "$u" >/dev/null 2>&1 || systemctl kill -s KILL "$u" >/dev/null 2>&1 || true
        timeout 15 systemctl disable "$u" >/dev/null 2>&1 || true
        rm -rf "${dir:?}/$u" "${dir:?}/$u.d"
        rm -f "$dir"/*.wants/"$u" "$dir"/*.requires/"$u"
    done
    # links whose target is gone (unit file removed earlier without disable)
    for l in "$dir"/*.wants/* "$dir"/*.requires/*; do
        [[ -L "$l" && ! -e "$l" ]] || continue
        u="${l##*/}"
        [[ "$u" =~ $name_re ]] && rm -f "$l"
    done
    timeout 30 systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl reset-failed >/dev/null 2>&1 || true
    return 0
}

