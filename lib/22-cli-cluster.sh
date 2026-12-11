cli_cluster() {
    local bin="${PANEL_BIN:-/usr/local/bin/gre-panel}"
    if [[ ! -x "$bin" ]]; then
        echo -e "${RED}[!] The cluster runs in the panel; install it first (run: hashem).${NC}"
        return 1
    fi
    case "${1:-status}" in
        status|events|rules|help|-h|--help) ;;
        *) pro_ok cluster Cluster || return 1 ;;
    esac
    "$bin" cluster "$@"
}

hubs_init() {
    [[ -f "$HUBS_FILE" ]] && return 0
    mkdir -p "$PANEL_CONFIG_DIR"
    echo '{"hubs": []}' > "$HUBS_FILE"
    chmod 600 "$HUBS_FILE" 2>/dev/null || true
}

# main_hub_ip: the Iran hub of this server's first tunnel
main_hub_ip() {
    ip tunnel show "$TUNNEL_NAME" 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "remote") print $(i + 1)}' | head -n1
}

hub_next_id() {
    python3 - "$HUBS_FILE" <<'PYEOF'
import json, sys
d = json.load(open(sys.argv[1]))
used = {h.get("id") for h in d.get("hubs", [])}
print(next((i for i in range(2, 10) if i not in used), 0))
PYEOF
}

# hub_write_frpc FILE ADDR PORT TOKEN TRANSPORT "PORTS" RELAY_IP: the client of
# an extra hub, with the same Performance options as the first one.
hub_write_frpc() {
    local f=$1 addr=$2 port=$3 tok=$4 tr=$5 ports=$6 relay=${7:-127.0.0.1}
    local pool _max pp enc comp tcpx udpx p
    read -r pool _max <<< "$(pool_effective_values)"
    pp=$(perf_get_str proxy_protocol off)
    enc=$(perf_get_enc); comp=$(perf_get_comp)
    tcpx=$(perf_frpc_extra_lines tcp 2>/dev/null); udpx=$(perf_frpc_extra_lines udp 2>/dev/null)
    {
        printf 'serverAddr = "%s"\nserverPort = %s\nauth.method = "token"\nauth.token = "%s"\nloginFailExit = false\n' "$addr" "$port" "$tok"
        printf 'transport.protocol = "%s"\n' "$tr"
        perf_tcpmux_lines; echo  # it ends without a newline
        printf 'transport.heartbeatInterval = 15\ntransport.heartbeatTimeout = 45\ntransport.dialServerTimeout = 10\ntransport.dialServerKeepalive = 15\ntransport.poolCount = %s\n\n' "$pool"
        for p in $ports; do
            printf '[[proxies]]\nname = "tcp_%s"\ntype = "tcp"\nlocalIP = "%s"\nlocalPort = %s\nremotePort = %s\n' "$p" "$relay" "$p" "$p"
            [[ "$pp" == v1 || "$pp" == v2 ]] && printf 'transport.proxyProtocolVersion = "%s"\n' "$pp"
            [[ "$enc" == 1 ]] && printf 'transport.useEncryption = true\n'
            [[ "$comp" == 1 ]] && printf 'transport.useCompression = true\n'
            [[ -n "$tcpx" ]] && printf '%s\n' "$tcpx"
            printf '\n[[proxies]]\nname = "udp_%s"\ntype = "udp"\nlocalIP = "%s"\nlocalPort = %s\nremotePort = %s\n' "$p" "$relay" "$p" "$p"
            [[ -n "$udpx" ]] && printf '%s\n' "$udpx"
            printf '\n'
        done
    } > "$f"
    chmod 600 "$f" 2>/dev/null || true  # holds the auth token
}

# hub_write_frpc_unit SVC CONF GRE_IF
hub_write_frpc_unit() {
    local after=""
    [[ "$3" != "none" ]] && after=" $3.service"
    cat <<EOF > "/etc/systemd/system/$1.service"
[Unit]
Description=FRP Client for an extra Iran hub ($1)
After=network.target network-online.target${after}
Wants=network-online.target

[Service]
Type=simple
User=root
Restart=always
RestartSec=5s
LimitNOFILE=1048576
ExecStart=${INSTALL_DIR}/frpc -c $2

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable "$1" >/dev/null 2>&1 || true
    systemctl restart "$1"
}

# join-hub: this foreign server also serves another Iran hub. On that hub, add
# this server as a peer (Setup, or hashem add-peer) and paste its bundle here.
cli_join_hub() {
    local BUNDLE="" NAME="" DIAL="${FRP_DIAL:-auto}" RELAY_IP="127.0.0.1"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --bundle) BUNDLE="$2"; shift 2 ;;
            --name) NAME="$2"; shift 2 ;;
            --dial) DIAL="$2"; shift 2 ;;
            --relay-ip) RELAY_IP="$2"; shift 2 ;;
            -h|--help) echo 'Usage: hashem join-hub --bundle hsh1_...|bh1_...|gh1_... [--name LABEL] [--dial auto|gre|public] [--relay-ip IP]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    pro_ok cluster "Serving several Iran hubs" || return 1
    [[ -n "$BUNDLE" ]] || { echo -e "${RED}[!] --bundle is required: on the other Iran hub add this server as a peer and paste the bundle it prints.${NC}"; return 1; }
    bundle_parse "$BUNDLE" || { echo -e "${RED}[!] Not a valid bundle (hsh1_, bh1_ or gh1_).${NC}"; return 1; }
    case "$DIAL" in auto|gre|public) ;; *) DIAL=auto ;; esac
    is_valid_ip "$RELAY_IP" || { echo -e "${RED}[!] Invalid --relay-ip '${RELAY_IP}'.${NC}"; return 1; }
    if ! systemctl is-enabled --quiet frpc 2>/dev/null && ! systemctl is-enabled --quiet backhaul-client 2>/dev/null && [[ "$(hubs_joined)" -eq 0 ]]; then
        echo -e "${RED}[!] Set this server up with its first Iran hub first (Setup, or hashem setup-foreign --bundle ...). join-hub adds the second and later hubs.${NC}"
        return 1
    fi
    hubs_init; peer_require_py || return 1
    if [[ "$(main_hub_ip)" == "$B_IRAN_PUB" ]] || grep -q "\"iran_pub\": *\"${B_IRAN_PUB}\"" "$HUBS_FILE" 2>/dev/null; then
        echo -e "${RED}[!] This server already serves the Iran hub ${B_IRAN_PUB}.${NC}"
        return 1
    fi
    local ID
    ID=$(hub_next_id)
    [[ "$ID" -ge 2 ]] || { echo -e "${RED}[!] A foreign server can serve at most 9 Iran hubs.${NC}"; return 1; }
    [[ -n "$NAME" ]] || NAME="hub-${ID}"
    local LOCAL_PUB GRE_IF="none" DIAL_ADDR="$B_IRAN_PUB" SVC CONF SPORT="$B_FRP_PORT"
    LOCAL_PUB=$(ip route get "$B_IRAN_PUB" 2>/dev/null | awk '/src/ {for (i = 1; i <= NF; i++) if ($i == "src") {print $(i + 1); exit}}')
    # GRE when the bundle carries one and its inner addresses are free here
    if [[ "$B_ENGINE" != "backhaul" && -n "${B_FOREIGN_GRE:-}" ]]; then
        local GRE_WHY
        GRE_WHY=$(gre_py clash "$B_FOREIGN_GRE" "$B_IRAN_GRE" 2>/dev/null)
        [[ "$GRE_WHY" == warn:* ]] && { echo -e "${YELLOW}[!] GRE ${GRE_WHY#warn:}.${NC}"; GRE_WHY=""; }
        if [[ -n "$GRE_WHY" ]]; then
            echo -e "${YELLOW}[!] GRE of this bundle: ${GRE_WHY}; this hub is dialed on its public IP, without GRE.${NC}"
        else
            GRE_IF="gre-h${ID}"
            carrier_init_kernel 2>/dev/null || true
            setup_gre_iface "$GRE_IF" "$LOCAL_PUB" "$B_IRAN_PUB" "$B_FOREIGN_GRE" "$B_IRAN_GRE" || GRE_IF="none"
        fi
    fi
    if [[ "$B_ENGINE" == "frp" ]]; then
        install_frp_binaries || return 1
        case "${B_TRANSPORT:-tcp}" in
            quic) SPORT=$((B_FRP_PORT + 1)); (( SPORT > 65535 )) && SPORT=$((B_FRP_PORT - 1)) ;;
            wss) SPORT=$(wss_front_port "$B_FRP_PORT") ;;
        esac
        [[ "$GRE_IF" != "none" ]] && DIAL_ADDR=$(dial_pick "$DIAL" "$B_IRAN_GRE" "$B_IRAN_PUB" "$SPORT")
        SVC="frpc-h${ID}"; CONF="${CONFIG_DIR}/frpc-h${ID}.toml"
        mkdir -p "$CONFIG_DIR"
        hub_write_frpc "$CONF" "$DIAL_ADDR" "$SPORT" "$B_TOKEN" "${B_TRANSPORT:-tcp}" "$B_PORTS" "$RELAY_IP"
        hub_write_frpc_unit "$SVC" "$CONF" "$GRE_IF"
    else
        install_backhaul_binaries || return 1
        [[ "$GRE_IF" != "none" ]] && DIAL_ADDR=$(dial_pick "$DIAL" "$B_IRAN_GRE" "$B_IRAN_PUB" "$B_FRP_PORT")
        SVC="backhaul-client-h${ID}"; CONF="${BACKHAUL_CONFIG_DIR}/client-h${ID}.toml"
        backhaul_write_client_conf "$CONF" "$(hostport "$DIAL_ADDR" "$B_FRP_PORT")" "${B_TRANSPORT:-tcpmux}" "$B_TOKEN"
        setup_backhaul_client_systemd "$SVC" "$CONF" >/dev/null
        if [[ "$GRE_IF" != "none" ]]; then
            sed -i "s/After=network.target/After=network.target ${GRE_IF}.service/" "/etc/systemd/system/${SVC}.service" 2>/dev/null || true
            systemctl daemon-reload
        fi
    fi
    HUBS_F="$HUBS_FILE" python3 - "$ID" "$NAME" "$B_IRAN_PUB" "$B_ENGINE" "$SVC" "$CONF" "$GRE_IF" "$B_FRP_PORT" "${B_IRAN_GRE:-}" "${B_FOREIGN_GRE:-}" "${B_TRANSPORT:-}" "${B_PORTS:-}" "$DIAL_ADDR" <<'PYEOF'
import json, os, sys
f = os.environ["HUBS_F"]
iid, name, pub, eng, svc, conf, gif, port, igre, fgre, tr, ports, dial = sys.argv[1:]
d = json.load(open(f))
d.setdefault("hubs", []).append({"id": int(iid), "name": name, "iran_pub": pub, "engine": eng,
    "svc": svc, "conf": conf, "gre_if": gif, "port": int(port), "iran_gre": igre, "foreign_gre": fgre,
    "transport": tr, "ports": [int(x) for x in ports.replace("-", " ").replace(",", " ").split() if x.isdigit()],
    "dial": dial})
tmp = f + ".tmp"
json.dump(d, open(tmp, "w"), indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, f)
PYEOF
    sleep 2
    if systemctl is-active --quiet "$SVC"; then
        echo -e "${GREEN}[OK] This server now also serves the Iran hub ${B_IRAN_PUB} ('${NAME}', ${SVC}, dialing ${DIAL_ADDR}).${NC}"
    else
        echo -e "${YELLOW}[!] ${SVC} did not start yet: journalctl -u ${SVC}${NC}"
    fi
}

# leave-hub --id N: stop serving an extra Iran hub
cli_leave_hub() {
    local ID=""
    while [[ $# -gt 0 ]]; do
        case "$1" in --id) ID="$2"; shift 2 ;; *) ID="$1"; shift ;; esac
    done
    [[ "$ID" =~ ^[0-9]+$ ]] || { echo "Usage: hashem leave-hub --id N   (hashem hubs lists them)"; return 1; }
    hubs_init; peer_require_py || return 1
    local rec SVC CONF GIF NAME
    rec=$(HUBS_F="$HUBS_FILE" python3 -c 'import json,os,sys; d=json.load(open(os.environ["HUBS_F"])); h=[x for x in d.get("hubs",[]) if x.get("id")==int(sys.argv[1])]; print("|".join([h[0]["svc"],h[0]["conf"],h[0]["gre_if"],h[0]["name"]]) if h else "")' "$ID")
    [[ -n "$rec" ]] || { echo -e "${RED}[!] No extra hub with id ${ID}.${NC}"; return 1; }
    IFS='|' read -r SVC CONF GIF NAME <<< "$rec"
    [[ "$SVC" == backhaul-* ]] && backhaul_udp_remove "$SVC"
    systemctl stop "$SVC" >/dev/null 2>&1; systemctl disable "$SVC" >/dev/null 2>&1
    rm -f "/etc/systemd/system/${SVC}.service" "$CONF"
    if [[ -n "$GIF" && "$GIF" != "none" ]]; then
        systemctl stop "${GIF}.service" >/dev/null 2>&1; systemctl disable "${GIF}.service" >/dev/null 2>&1
        rm -f "/etc/systemd/system/${GIF}.service"
        ip link del "$GIF" >/dev/null 2>&1 || ip tunnel del "$GIF" >/dev/null 2>&1 || true
    fi
    systemctl daemon-reload; systemctl reset-failed >/dev/null 2>&1 || true
    HUBS_F="$HUBS_FILE" python3 -c 'import json,os,sys; f=os.environ["HUBS_F"]; d=json.load(open(f)); d["hubs"]=[x for x in d.get("hubs",[]) if x.get("id")!=int(sys.argv[1])]; json.dump(d,open(f,"w"),indent=2)' "$ID"
    echo -e "${GREEN}[OK] Stopped serving the Iran hub '${NAME}'.${NC}"
}

cli_hubs() {
    local main
    main=$(main_hub_ip)
    echo -e "${BOLD}Iran hubs this server serves${NC}"
    if systemctl is-enabled --quiet frpc 2>/dev/null || systemctl is-enabled --quiet backhaul-client 2>/dev/null; then
        echo -e "  1  first hub      ${main:-?}"
    elif [[ "$(hubs_joined)" -gt 0 ]]; then
        : # its first hub was removed; the others are listed below
    else
        echo "  (none: this is not a foreign server)"
        return 0
    fi
    [[ -f "$HUBS_FILE" ]] || return 0
    python3 - "$HUBS_FILE" <<'PYEOF' | while IFS='|' read -r id name pub svc; do
import json, sys
for h in json.load(open(sys.argv[1])).get("hubs", []):
    print("|".join(str(h.get(k, "")) for k in ("id", "name", "iran_pub", "svc")))
PYEOF
        local st="down"
        systemctl is-active --quiet "$svc" && st="running"
        printf '  %-2s %-14s %-16s %s (%s)\n' "$id" "$name" "$pub" "$svc" "$st"
    done
}

if [[ $# -gt 0 ]]; then
    case "$1" in
        -h|--help|help) usage_cli; exit 0 ;;
        bundle)
            shift
            case "${1:-}" in
                inspect) shift; cli_bundle_inspect "$@" ;;
                *) echo "Usage: hashem bundle inspect <bundle> [--show-token]"; exit 1 ;;
            esac
            exit $?
            ;;
    esac

    check_root
    case "$1" in
        menu) main_menu ;;
        setup-iran) shift; cli_setup_iran "$@" ;;
        setup-foreign) shift; cli_setup_foreign "$@" ;;
        setup-backhaul-iran) shift; cli_setup_backhaul_iran "$@" ;;
        setup-backhaul-foreign) shift; cli_setup_backhaul_foreign "$@" ;;
        setup-gre-backhaul-iran) shift; cli_setup_gre_backhaul_iran "$@" ;;
        setup-gre-backhaul-foreign) shift; cli_setup_gre_backhaul_foreign "$@" ;;
        add-peer) shift; cli_add_peer "$@" ;;
        add-backhaul-peer) shift; cli_add_backhaul_peer "$@" ;;
        remove-peer) shift; cli_remove_peer "$@" ;;
        edit-peer) shift; cli_edit_peer "$@" ;;
        edit-peer-ports) shift; cli_edit_peer_ports "$@" ;;
        peer-list) peer_list ;;
        logs) show_logs ;;
        restart) restart_all ;;
        restart-lite|tunnel-restart-lite) restart_all_lite; echo -e "${GREEN}[OK] Tunnel services restarted successfully.${NC}" ;;
        perf) shift; cli_perf "$@" ;;
        watchdog) shift; cli_watchdog "$@" ;;
        autopilot) shift; cli_autopilot "$@" ;;
        backup) shift; cli_backup "$@" ;;
        tgsend) shift; watchdog_send "$1" ;;
        update|update-all) shift; update_all "$@" ;;
        update-channel) shift; cli_update_channel "$@" ;;
        cleanup-legacy) remove_legacy_units ;;
        peer-token)
            shift; ID=""
            while [[ $# -gt 0 ]]; do case "$1" in --id) ID="$2"; shift 2 ;; *) shift ;; esac; done
            peer_token "$ID" ;;
        status) check_status ;;
        panel-limits) shift; cli_panel_limits "$@" ;;
        revpath) shift; cli_revpath "$@" ;;
        doctor|test|diagnose) shift; cli_doctor "$@" ;;
        stress-test|test-load|stress) shift; cli_stress_test "$@" ;;
        panel-tls) shift; panel_tls_issue "$@" ;;
        tls|https)
            shift
            case "${1:-status}" in
                status) panel_tls_status ;;
                issue|letsencrypt) shift; panel_tls_issue "$@" ;;
                renew) panel_tls_renew ;;
                remove) panel_tls_remove ;;
                ip) shift; panel_tls_ip "${1:-}" ;;
                custom) shift; panel_tls_custom "$@" ;;
                *) echo "Usage: hashem tls [status | issue DOMAIN [EMAIL] | renew | remove | ip [IP] | custom CERT KEY]"; exit 1 ;;
            esac
            ;;
        settings) shift; panel_settings "$@" ;;
        panel-tls-custom) shift; panel_tls_custom "$@" ;;
        panel-port) shift; cli_panel_port "${1:-}" ;;
        panel-user) shift; cli_panel_user "${1:-}" ;;
        panel-path) shift; cli_panel_path "${1:-}" ;;
        panel-tls-ip) shift; panel_tls_ip "${1:-}" ;;
        panel-remove-domain|panel-tls-remove) panel_tls_remove ;;
        carrier) shift; cli_carrier "$@" ;;
        bagher|hashem-bagher|ssh-fwd|sshfwd) shift; cli_bagher "$@" ;;
        license|lic) shift; cli_license "$@" ;;
        cluster|mesh) shift; cli_cluster "$@" ;;
        join-hub) shift; cli_join_hub "$@" ;;
        node) shift; cli_node "$@" ;;
        node-join) shift; cli_node_join "$@" ;;
        panel) shift; cli_panel_kind "$@" ;;
        leave-hub) shift; cli_leave_hub "$@" ;;
        hubs) cli_hubs ;;
        carrier-kernel-init) carrier_init_kernel ;;
        dial) shift; cli_dial "$@" ;;
        dial-select) dial_reselect >/dev/null 2>&1; exit 0 ;;
        backhaul-udp-conf) shift; backhaul_udp_conf "$@"; exit $? ;;  # ExecCondition of a backhaul-udp-* unit
        carrier-apply-active) shift; carrier_apply_active "$1" ;;
        optimize) tune_apply ;;
        net-queues) net_queues_apply && echo "$NETQ_MSG" ;;
        restore) tune_restore ;;
        tune-status) tune_status ;;
        free-ram|optimize-ram) free_ram ;;
        download-cores|cores)
            echo -e "${CYAN}[*] Downloading and verifying core binaries from pdnczone repository...${NC}"
            install_frp_binaries "all" || { echo -e "${RED}[!] Failed to install FRP binaries.${NC}"; exit 1; }
            frp_upgrade || true
            install_backhaul_binaries || { echo -e "${RED}[!] Failed to install Backhaul binary.${NC}"; exit 1; }
            echo -e "${GREEN}[OK] All core binaries (frps, frpc, backhaul) are cached in ${INSTALL_DIR}.${NC}"
            ;;
        cores-upgrade) frp_upgrade ;;
        backhaul|bh|modified-backhaul|backhaul-premium|mbh)
            menu_backhaul ;;
        backhaul-migrate) cli_backhaul_migrate ;;
        spoof|spoof-tunnel) shift; cli_spoof "$@" ;;
        g6fwd|ipv6-gre-forward) shift; cli_g6fwd "$@" ;;
        xray|xray-tunnel) shift; cli_xray "$@" ;;
        remove-tunnel)
            case "${2:-}" in
                --force) remove_tunnel_force ;;
                --base) remove_base_tunnel ;;
                *) remove_tunnel ;;
            esac ;;
        uninstall)
            if [[ "${2:-}" == "--force" ]]; then uninstall_all_force; else uninstall_all; fi ;;
        show-panel-url) show_panel_url ;;
        pass|password|reset-password|reset-pass)
            shift
            if [[ -n "${1:-}" ]]; then
                cli_set_panel_password "$1"
            else
                reset_panel_password
            fi
            ;;
        *) echo -e "${RED}[!] Unknown command: $1${NC}"; usage_cli; exit 1 ;;
    esac
    exit $?
fi

# ---- No arguments: first-run auto-install OR interactive menu ----
check_root

PANEL_STATUS=$(get_component_status panel)
case "$PANEL_STATUS" in
    NOT_INSTALLED)
        # First run: auto-install everything and show credentials
        auto_install_and_show
        exit 0
        ;;
    RUNNING)
        # Already installed and healthy — open interactive menu if in terminal, else show credentials
        if [[ -t 0 ]]; then
            main_menu
        else
            show_credentials_and_exit
            exit 0
        fi
        ;;
    STOPPED)
        # Installed but stopped — start it
        echo -e "${YELLOW}[*] Panel is installed but stopped. Starting...${NC}"
        systemctl start gre-panel 2>/dev/null || true
        sleep 2
        if systemctl is-active --quiet gre-panel 2>/dev/null; then
            if [[ -t 0 ]]; then
                main_menu
            else
                show_credentials_and_exit
                exit 0
            fi
        else
            echo -e "${RED}[!] Failed to start panel — entering interactive menu for troubleshooting.${NC}"
            main_menu
        fi
        ;;
    BROKEN)
        # Broken panel — let user repair interactively
        echo -e "${RED}[!] Panel is installed but BROKEN / UNHEALTHY.${NC}"
        echo "Options:"
        echo "  1) Repair (reset-failed & restart service)"
        echo "  2) Reinstall (clean download & install)"
        echo "  3) Enter interactive menu"
        read -p "Select option [1-3]: " BROKEN_OPT
        case "$BROKEN_OPT" in
            1)
                echo -e "${CYAN}[*] Attempting repair...${NC}"
                systemctl reset-failed gre-panel >/dev/null 2>&1 || true
                systemctl restart gre-panel >/dev/null 2>&1 || true
                sleep 2
                if systemctl is-active --quiet gre-panel; then
                    echo -e "${GREEN}[OK] Panel repaired and running!${NC}"
                    if [[ -t 0 ]]; then
                        main_menu
                    else
                        show_credentials_and_exit
                        exit 0
                    fi
                else
                    echo -e "${RED}[!] Repair failed. Reinstalling...${NC}"
                    backup_configs "panel_broken"
                    auto_install_and_show
                    exit 0
                fi
                ;;
            2)
                backup_configs "panel_reinstall"
                auto_install_and_show
                exit 0
                ;;
            3|*)
                main_menu
                ;;
        esac
        ;;
    *)
        # Unknown state — fall back to interactive menu
        main_menu
        ;;
esac

