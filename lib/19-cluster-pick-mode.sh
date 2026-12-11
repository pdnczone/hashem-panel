cluster_pick_mode() { # $1=varname
    local __m
    ui_menu __m "Pool mode" "" \
        "1|Failover|All traffic on the first healthy server; the next takes over in seconds." \
        "2|Balance|Each new connection to a server, by weight." \
        "3|Sticky per user|Each user always on the same server (their exit IP stays the same)." \
        "4|Lowest latency|All traffic on the server with the lowest ping." \
        "5|Least connections|New connections to the servers with the fewest open ones."
    case "$__m" in
        1) printf -v "$1" '%s' failover ;;
        2) printf -v "$1" '%s' balance ;;
        3) printf -v "$1" '%s' sticky ;;
        4) printf -v "$1" '%s' latency ;;
        5) printf -v "$1" '%s' least ;;
        *) printf -v "$1" '%s' "" ;;
    esac
}

menu_cluster() {
    local c a b w m
    ui_pro cluster Cluster || return 0
    if cluster_is_spoke; then
        menu_cluster_spoke
        return 0
    fi
    while true; do
        ui_menu c "Cluster" "Pools: one public port served by several foreign servers. Hubs: Iran servers that back each other up." \
            "-|Pools" \
            "1|Status|Pools, members and Iran hubs." \
            "2|New pool|A public port served by several foreign servers." \
            "3|Pool settings|Mode, service check, failback, enable or disable." \
            "4|Members|Add, remove, drain, standby, weight, priority, connection limit." \
            "5|Remove a pool|Its port goes back to a single tunnel." \
            "-|Iran hubs" \
            "6|Join code|The code another Iran hub pastes to link with this one." \
            "7|Link a hub|Paste the join code of another Iran hub." \
            "8|Unlink a hub|Stop backing up with a hub." \
            "11|Leave the cluster|Reset: unlink every hub, remove the pools and DNS failover here." \
            "-|Log" \
            "9|Events|Failovers, servers going down and up, rule changes." \
            "10|Kernel rules|The DNAT rules the cluster keeps."
        case "$c" in
            1) ui_run "Cluster status" cluster_cmd status ;;
            2)
                ui_page "New pool"
                echo -e " A pool serves one public port from several tunnels. Tunnel ids: 0 is the main"
                echo -e " tunnel, N is peer N (hashem peer-list). Empty takes every tunnel that has the port."
                echo -e " Several ports at once: 443,8443 or 2000-2005 (one pool each).\n"
                ui_ask a "Public port(s)"
                [[ "$a" =~ ^[0-9][0-9,\ -]*$ ]] || { ui_pause; continue; }
                ui_ask b "Protocol (tcp, udp or both)" "both"
                cluster_pick_mode m
                [[ -n "$m" ]] || continue
                ui_page "New pool"
                ui_ask w "Tunnel ids, comma separated" ""
                cluster_cmd pool add "$a" --proto "$b" --mode "$m" ${w:+--links "$w"}
                ui_pause
                ;;
            3)
                ui_page "Pool settings"
                ui_ask a "Pool port"
                [[ "$a" =~ ^[0-9]+$ ]] || { ui_pause; continue; }
                ui_menu m "Pool $a" "" \
                    "1|Mode|Failover, balance, sticky, lowest latency or least connections." \
                    "2|Service check on|Connect through each foreign server to the service behind it." \
                    "3|Service check off|Tunnel health only." \
                    "4|Failback automatic|Back to the first server as soon as it works again." \
                    "5|Failback manual|Stay on the backup until Fail back now." \
                    "6|Fail back now|New connections go to the first server again." \
                    "7|Disable|Stop balancing: the port goes to one tunnel (lowest id); nothing restarts." \
                    "8|Enable|The pool serves its port again."
                case "$m" in
                    1) cluster_pick_mode w; [[ -n "$w" ]] && ui_run "Pool mode" cluster_cmd pool mode "$a" "$w" ;;
                    2) ui_page "Service check"; ui_ask w "Check every (seconds, 1-60)" "3"
                       cluster_cmd pool set "$a" --check tcp --check-every "$w"; ui_pause ;;
                    3) ui_run "Service check" cluster_cmd pool set "$a" --check off ;;
                    4) ui_run "Failback" cluster_cmd pool set "$a" --no-failback no ;;
                    5) ui_run "Failback" cluster_cmd pool set "$a" --no-failback yes ;;
                    6) ui_run "Fail back now" cluster_cmd pool failback "$a" ;;
                    7) ui_run "Disable pool" cluster_cmd pool disable "$a" ;;
                    8) ui_run "Enable pool" cluster_cmd pool enable "$a" ;;
                esac
                ;;
            4)
                ui_page "Members"
                ui_ask a "Pool port"
                [[ "$a" =~ ^[0-9]+$ ]] || { ui_pause; continue; }
                ui_ask b "Tunnel id (0 = the tunnel made in Setup, N = peer N)"
                [[ "$b" =~ ^[0-9]+$ ]] || { ui_pause; continue; }
                ui_menu m "Member $b of pool $a" "" \
                    "1|Add|The tunnel serves this pool." \
                    "2|Remove|The tunnel leaves the pool (and is not added back by itself)." \
                    "3|Drain|No new connections; open ones finish. For maintenance." \
                    "4|Resume|New connections again." \
                    "5|Weight|Share of traffic in balance, sticky and least-connections modes." \
                    "6|Priority|Order in failover mode (0 first)." \
                    "7|Standby on|Traffic only when no other member can take it." \
                    "8|Standby off|A normal member again." \
                    "9|Connection limit|No new connections above it (0 = no limit)."
                case "$m" in
                    1) ui_run "Add member" cluster_cmd member add "$a" "$b" ;;
                    2) ui_run "Remove member" cluster_cmd member rm "$a" "$b" ;;
                    3) ui_run "Drain member" cluster_cmd member drain "$a" "$b" ;;
                    4) ui_run "Resume member" cluster_cmd member resume "$a" "$b" ;;
                    5) ui_page "Weight"; ui_ask w "Weight (1-100)" "1"; cluster_cmd member set "$a" "$b" --weight "$w"; ui_pause ;;
                    6) ui_page "Priority"; ui_ask w "Priority (0-1000, lower first)" "0"; cluster_cmd member set "$a" "$b" --priority "$w"; ui_pause ;;
                    7) ui_run "Standby" cluster_cmd member set "$a" "$b" --backup yes ;;
                    8) ui_run "Standby" cluster_cmd member set "$a" "$b" --backup no ;;
                    9) ui_page "Connection limit"; ui_ask w "Open connections (0 = no limit)" "0"; cluster_cmd member set "$a" "$b" --max-conn "$w"; ui_pause ;;
                esac
                ;;
            5)
                ui_page "Remove a pool"
                ui_ask a "Pool port"
                [[ "$a" =~ ^[0-9]+$ ]] && ui_confirm "Remove the pool on port $a?" && cluster_cmd pool rm "$a"
                ui_pause
                ;;
            6) ui_run "Join code" cluster_cmd join-code ;;
            7)
                ui_page "Link a hub"
                echo -e " On the other Iran hub: Cluster > Join code. Paste it here.\n"
                ui_ask a "Join code (hc1_...)"
                [[ -n "$a" ]] && cluster_cmd add-hub "$a"
                ui_pause
                ;;
            8)
                ui_page "Unlink a hub"
                cluster_cmd status | sed -n '/^Iran hubs/,$p'
                ui_ask a "Hub id"
                [[ -n "$a" ]] && cluster_cmd remove-hub "$a"
                ui_pause
                ;;
            9) ui_run "Cluster events" cluster_cmd events ;;
            10) ui_run "Cluster kernel rules" cluster_cmd rules ;;
            11)
                ui_page "Leave the cluster"
                echo -e " Every linked hub is told and forgets this one. When this hub controls DNS"
                echo -e " failover, another hub takes control. The pools, DNS failover and the hub"
                echo -e " links are removed here; the tunnels stay.\n"
                ui_confirm "Leave the cluster?" && cluster_cmd leave
                ui_pause
                ;;
            0) return 0 ;;
        esac
    done
}

# On a foreign server the cluster means serving several Iran hubs.
menu_cluster_spoke() {
    local c a
    while true; do
        ui_menu c "Cluster" "This foreign server can serve several Iran hubs: when one Iran server dies, users of the others keep working." \
            "1|Hubs served|The Iran hubs this server is linked with." \
            "2|Join another Iran hub|On that hub add this server as a peer, then paste the bundle here." \
            "3|Leave a hub|Stop serving one of the extra hubs."
        case "$c" in
            1) ui_run "Hubs served" cli_hubs ;;
            2)
                ui_page "Join another Iran hub"
                ui_ask a "Bundle (hsh1_, bh1_ or gh1_)"
                [[ -n "$a" ]] && cli_join_hub --bundle "$a"
                ui_pause
                ;;
            3)
                ui_page "Leave a hub"
                cli_hubs
                echo
                ui_ask a "Hub id (2 or more)"
                [[ "$a" =~ ^[0-9]+$ ]] && ui_confirm "Stop serving hub $a?" && cli_leave_hub --id "$a"
                ui_pause
                ;;
            0) return 0 ;;
        esac
    done
}

# ---------------------------------------------------------- Diagnostics -----
show_ports_routes() {
    echo -e "${CYAN}Listening ports (FRP, Backhaul, panel)${NC}"
    if command -v ss >/dev/null 2>&1; then
        ss -tulpn 2>/dev/null | grep -E "frps|frpc|backhaul|gre-panel" || ss -tulpn 2>/dev/null | head -15
    else
        netstat -tulpn 2>/dev/null | grep -E "frps|frpc|backhaul|gre-panel" || true
    fi
    echo -e "\n${CYAN}Routes${NC}"
    ip route show
    echo -e "${CYAN}IP forwarding:${NC} $(sysctl -n net.ipv4.ip_forward 2>/dev/null || cat /proc/sys/net/ipv4/ip_forward 2>/dev/null)"
}

menu_diagnostics() {
    local c h p n
    ui_pro diagnostics Diagnostics || return 0
    while true; do
        ui_menu c "Diagnostics" "" \
            "1|Full health check|Doctor: services, GRE, MTU, latency, jitter and what to fix." \
            "2|Fix what the check found|Doctor fix: safe repairs only." \
            "3|Ports and routes|Listening ports, routing table, IP forwarding." \
            "4|Reverse-path check|rp_filter problems that drop tunnel replies." \
            "5|Connection stress test|Many connections at once; checks nothing drops." \
            "6|System tuning status|BBR, buffers and MTU clamp."
        case "$c" in
            1) ui_run "Full health check" doctor_health_check ;;
            2) ui_run "Doctor fix" cli_doctor fix ;;
            3) ui_run "Ports and routes" show_ports_routes ;;
            4) ui_run "Reverse-path check" cli_revpath ;;
            5)
                ui_page "Connection stress test"
                ui_ask h "Target host" "127.0.0.1"
                ui_ask p "Target port" "443"
                ui_ask n "Connections at once" "50"
                cli_stress_test "$h" "$p" "$n"
                ui_pause
                ;;
            6) ui_run "System tuning status" tune_status ;;
            0) return 0 ;;
        esac
    done
}

# ------------------------------------------------------------------ Logs ----
# Follow a unit's log; Ctrl+C returns to the menu instead of quitting Hashem.
ui_follow() {
    command -v journalctl >/dev/null 2>&1 || { echo -e "${YELLOW}[!] journalctl is not available on this system.${NC}"; ui_pause; return 0; }
    trap ':' INT
    journalctl "$@" -n 80 -f -o short-iso 2>/dev/null
    trap 'ui_cleanup; echo; exit 0' INT
}

menu_logs() {
    local c
    while true; do
        ui_menu c "Logs" "Follow opens the live log; Ctrl+C comes back here." \
            "1|Tunnel (follow)|FRP, Backhaul and GRE services." \
            "2|Panel (follow)|The web panel service." \
            "3|Watchdog (last 100 lines)|Checks, alerts and backups." \
            "4|Bagher (follow)|The Bagher SSH tunnel." \
            "5|Everything from Hashem (last 200 lines)|All Hashem services together."
        case "$c" in
            1) ui_page "Tunnel log"; ui_follow -u 'frps*' -u frpc -u 'backhaul-*' -u 'gre-t*' ;;
            2) ui_page "Panel log"; ui_follow -u gre-panel ;;
            3) ui_run "Watchdog log" journalctl -u hashem-watchdog -n 100 --no-pager -o short-iso ;;
            4) ui_page "Bagher log"; ui_follow -u 'hashem-bagher*' ;;
            5) ui_run "Hashem log" journalctl -u 'frps*' -u frpc -u 'backhaul-*' -u 'gre-*' -u 'hashem-bagher*' -u hashem-watchdog -n 200 --no-pager -o short-iso ;;
            0) return 0 ;;
        esac
    done
}
show_logs() { ui_follow -u 'frps*' -u frpc -u 'backhaul-*' -u 'gre-t*'; }

# ---------------------------------------------------------------- Backup ----
menu_backup() {
    local c f h d
    while true; do
        ui_menu c "Backup" "Encrypted snapshots of every config in ${BACKUP_DIR}." \
            "1|Back up now [PRO]|An encrypted, dated snapshot." \
            "2|Restore|Pick a snapshot; configs are replaced and services restarted." \
            "3|Schedule [PRO]|Every N hours, daily at a time, or off." \
            "4|Status and snapshots|Schedule, key and stored snapshots." \
            "5|Show the backup key|Needed to restore on another server."
        case "$c" in
            1) ui_run "Back up now" cli_backup now ;;
            2)
                ui_page "Restore"
                cli_backup status
                echo
                ui_ask f "Full path of the snapshot to restore"
                if [[ -n "$f" && -f "$f" ]]; then
                    ui_confirm "Replace the current configs and restart services?" && backup_restore "$f"
                elif [[ -n "$f" ]]; then
                    echo -e "${RED}[!] File not found: $f${NC}"
                fi
                ui_pause
                ;;
            3)
                ui_menu d "Backup schedule" "" \
                    "1|Every N hours|For example every 6 hours." \
                    "2|Daily at a time|For example 03:00." \
                    "3|Off|No automatic backups."
                case "$d" in
                    1) ui_page "Backup schedule"; ui_ask h "Hours between backups (1-168)" "6"; cli_backup schedule --every "$h"; ui_pause ;;
                    2) ui_page "Backup schedule"; ui_ask h "Time of day (HH:MM)" "03:00"; cli_backup schedule --daily "$h"; ui_pause ;;
                    3) ui_run "Backup schedule" cli_backup schedule --off ;;
                esac
                ;;
            4) ui_run "Backup status" cli_backup status ;;
            5) ui_run "Backup key" cli_backup key ;;
            0) return 0 ;;
        esac
    done
}

# ---------------------------------------------------------------- Update ----
menu_update() {
    local c ch
    while true; do
        ui_menu c "Update" "Channel: $(update_get_channel)   Panel: ${UI_VER:-not installed}" \
            "1|Update now|Latest hashem and panel from the current channel (configs are backed up first)." \
            "2|Update channel|stable, or dev for test builds." \
            "3|Download core binaries|FRP and Backhaul; an older FRP is upgraded (its services restart)." \
            "4|Refresh system packages|The tools Hashem needs (iproute2, curl, ...)." \
            "5|Load kernel modules|ip_gre and fou."
        case "$c" in
            1)
                ui_page "Update"
                backup_configs "pre_update"
                update_all
                doctor_health_check
                ui_pause
                ;;
            2)
                ui_menu ch "Update channel" "Now: $(update_get_channel)" \
                    "1|stable|Releases (recommended)." \
                    "2|dev|Test builds, before they are released."
                case "$ch" in
                    1) ui_run "Update channel" cli_update_channel stable ;;
                    2) ui_run "Update channel" cli_update_channel dev ;;
                esac
                ;;
            3)
                ui_page "Core binaries"
                install_frp_binaries "both" || true
                frp_upgrade || true
                install_backhaul_binaries "both" || true
                echo -e "${GREEN}[OK] Core binaries are ready.${NC}"
                ui_pause
                ;;
            4)
                ui_page "System packages"
                rm -f "${PANEL_CONFIG_DIR}/.deps_installed" 2>/dev/null
                ensure_dependencies_smart
                echo -e "${GREEN}[OK] System packages refreshed.${NC}"
                ui_pause
                ;;
            5)
                ui_page "Kernel modules"
                if modprobe ip_gre 2>/dev/null && modprobe fou 2>/dev/null; then
                    echo -e "${GREEN}[OK] ip_gre and fou are loaded.${NC}"
                else
                    echo -e "${YELLOW}[!] modprobe failed; the modules may be built into the kernel.${NC}"
                fi
                ui_pause
                ;;
            0) return 0 ;;
        esac
    done
}

# -------------------------------------------------------------- Settings ----
menu_tls() {
    local c d e ip crt key
    while true; do
        local info
        info=$(panel_tls_status 2>&1)
        ui_menu c "Settings / HTTPS certificate" "$info" \
            "1|Let's Encrypt for a domain|The domain's A record must point here and port 80 must be open." \
            "2|Renew now|Renews the way it was made (Let's Encrypt or the IP certificate)." \
            "3|Self-signed for this IP|No domain needed; install the CA file once in the browser." \
            "4|Your own certificate|Certificate and key files already on this server." \
            "5|Remove HTTPS|Back to plain HTTP on the panel port."
        case "$c" in
            1)
                ui_page "HTTPS: Let's Encrypt"
                ui_ask d "Domain (e.g. panel.example.com)"
                if [[ -n "$d" ]]; then
                    ui_ask e "Email for expiry notices (Enter to skip)"
                    panel_tls_issue "$d" "${e:--}"
                fi
                ui_pause
                ;;
            2) ui_run "HTTPS: renew" panel_tls_renew ;;
            3)
                ui_page "HTTPS: self-signed IP certificate"
                ui_ask ip "Server IP (Enter = detect)"
                panel_tls_ip "$ip"
                ui_pause
                ;;
            4)
                ui_page "HTTPS: your own certificate"
                ui_ask crt "Certificate file (PEM)"
                ui_ask key "Private key file (PEM)"
                [[ -n "$crt" && -n "$key" ]] && panel_tls_custom "$crt" "$key"
                ui_pause
                ;;
            5) ui_page "HTTPS: remove"; ui_confirm "Remove HTTPS from the panel?" && panel_tls_remove; ui_pause ;;
            0) return 0 ;;
        esac
    done
}

menu_license() {
    local c k
    while true; do
        local info
        info=$(cli_license status 2>&1)
        ui_menu c "Settings / License" "$info" \
            "1|Activate a license key|Paste the key; it is checked before it replaces the current one." \
            "2|Buy a license|Where to buy Hashem Pro." \
            "3|Deactivate|Back to the free edition on this server."
        case "$c" in
            1)
                ui_page "Activate a license"
                ui_ask k "License key"
                [[ -n "$k" ]] && cli_license activate "$k"
                ui_pause
                ;;
            2)
                ui_page "Buy a license"
                echo -e "Hashem Pro unlocks Bagher, Backhaul, Performance, Watchdog, Benchmark, Diagnostics and the path test."
                echo -e "Buy it at ${CYAN}https://pdnczone.com${NC}"
                echo -e "Give the seller this server's machine hash:"
                cli_license machine-id
                ui_pause
                ;;
            3) ui_page "Deactivate"; ui_confirm "Remove the license from this server?" && cli_license deactivate; ui_pause ;;
            0) return 0 ;;
        esac
    done
}

panel_settings() { # gre-panel settings ARGS..., then restart the panel when it changed something
    if ! panel_supports "settings \["; then
        echo -e "${YELLOW}[!] Update the panel first (Update > Update now): this panel version has no terminal settings.${NC}"
        return 1
    fi
    "$PANEL_BIN" settings "$@" || return 1
    [[ "${1:-show}" == "show" ]] || panel_restart_quiet
}

menu_settings() {
    local c v
    while true; do
        ui_menu c "Settings" "" \
            "-|Panel" \
            "1|Address and login|Panel URL, username and how to sign in." \
            "2|Change password|Signs every other session out." \
            "3|Change username|The login name." \
            "4|Change HTTP port|The panel moves to the new port; tunnels keep running." \
            "5|Change address path|The secret path after IP:port/." \
            "6|HTTPS certificate|Let's Encrypt, self-signed IP or your own." \
            "7|License|Activate, buy or deactivate Hashem Pro." \
            "-|Security" \
            "8|Two-factor sign-in|See it, or turn it off when the phone is lost." \
            "9|Web terminal tab|The root shell in the panel: on or off, and who may open it." \
            "10|Idle sign-out|Minutes without activity before the panel signs out." \
            "-|Service" \
            "11|Restart the panel|Only the web panel; tunnels keep running." \
            "12|Repair or reinstall the panel|Download and install the panel again."
        case "$c" in
            1) ui_page "Address and login"; show_panel_url; panel_supports "settings \[" && { echo; "$PANEL_BIN" settings show; }; ui_pause ;;
            2) ui_run "Change password" reset_panel_password ;;
            3) ui_page "Change username"; ui_ask v "New username"; [[ -n "$v" ]] && cli_panel_user "$v"; ui_pause ;;
            4) ui_page "Change HTTP port"; ui_ask v "New port (1-65535)"; [[ -n "$v" ]] && cli_panel_port "$v"; ui_pause ;;
            5) ui_page "Change address path"; ui_ask v "New path (letters and digits)"; [[ -n "$v" ]] && cli_panel_path "$v"; ui_pause ;;
            6) menu_tls ;;
            7) menu_license ;;
            8)
                ui_page "Two-factor sign-in"
                panel_settings show 2>/dev/null | grep -i 'two-factor' || true
                echo "Turn it on in the panel (Settings > Two-factor): it needs your authenticator app."
                ui_confirm "Turn two-factor sign-in off?" && panel_settings 2fa off
                ui_pause
                ;;
            9)
                ui_menu v "Web terminal tab" "$(panel_settings show 2>/dev/null | grep -i 'terminal')" \
                    "1|Turn on|Shows the Terminal tab (password asked again to open it)." \
                    "2|Turn off|Hides the tab and refuses new shells." \
                    "3|Allowed addresses|Only these IPs/CIDRs may open it (empty = any)."
                case "$v" in
                    1) ui_run "Web terminal" panel_settings terminal on ;;
                    2) ui_run "Web terminal" panel_settings terminal off ;;
                    3) ui_page "Web terminal: allowed addresses"; ui_ask v "IPs or CIDRs, space separated (Enter = any)"; panel_settings terminal-allow $v; ui_pause ;;
                esac
                ;;
            10) ui_page "Idle sign-out"; ui_ask v "Minutes (0 = off, 5-1440)" "0"; panel_settings idle "$v"; ui_pause ;;
            11) ui_run "Restart the panel" panel_restart_quiet ;;
            12) ui_page "Repair the panel"; ui_confirm "Download and reinstall the panel?" && install_panel_smart; ui_pause ;;
            0) return 0 ;;
        esac
    done
}

# ------------------------------------------------------------- Uninstall ----
menu_uninstall() {
    local c
    while true; do
        ui_menu c "Uninstall" "" \
            "1|Panel only|Removes the web panel; tunnels keep running." \
            "2|Tunnels only|Removes every tunnel; the panel stays." \
            "3|Everything|Tunnels, panel, firewall rules and the hashem command."
        case "$c" in
            1)
                ui_page "Uninstall the panel"
                if ui_confirm "Uninstall the web panel?"; then
                    systemctl stop gre-panel 2>/dev/null || true
                    systemctl disable gre-panel 2>/dev/null || true
                    pkill -9 -f "${INSTALL_DIR}/gre-panel" >/dev/null 2>&1 || true
                    rm -f /etc/systemd/system/gre-panel.service /usr/local/bin/gre-panel /usr/local/bin/grepanel
                    rm -rf /etc/gre-panel/tls /var/log/gre-panel*
                    systemctl daemon-reload
                    systemctl reset-failed >/dev/null 2>&1 || true
                    echo -e "${GREEN}[OK] Web panel uninstalled.${NC}"
                fi
                ui_pause
                ;;
            2)
                ui_page "Remove all tunnels"
                if ui_confirm "Remove every tunnel on this server?"; then
                    remove_tunnel_force
                    echo -e "${GREEN}[OK] All tunnel components removed.${NC}"
                fi
                ui_pause
                ;;
            3)
                ui_page "Uninstall everything"
                if ui_confirm "Delete ALL tunnels, the panel and every config?"; then
                    uninstall_all_force
                    echo -e "${GREEN}[OK] Hashem is uninstalled.${NC}"
                    ui_cleanup
                    exit 0
                fi
                ui_pause
                ;;
            0) return 0 ;;
        esac
    done
}

# ------------------------------------------------------------- Main menu ----
menu_loop() {
    ui_init
    echo -e "${CYAN}[*] Opening the Hashem menu...${NC}"
    trap 'ui_cleanup; echo; exit 0' INT TERM
    trap ui_cleanup EXIT
    local c
    while true; do
        ui_menu c "Main menu" "" \
            "1|Status|Tunnel, services and the panel address." \
            "2|Setup|Set this server up: Iran or foreign, GRE + FRP, Backhaul or Bagher." \
            "3|Tunnel|Peers, bundle, carrier, route, restart, tear down." \
            "4|Bagher [PRO]|Stealth hybrid tunnel over SSH." \
            "5|Cluster [PRO]|Pools of foreign servers, linked Iran hubs, failover." \
            "6|Performance [PRO]|FRP and Backhaul options, pools, network tuning." \
            "7|Watchdog [PRO]|Tunnel checks, Telegram alerts, encrypted backups." \
            "8|Diagnostics [PRO]|Health check, fixes, ports, stress test." \
            "9|Logs|Live service logs." \
            "10|Backup|Back up, restore and schedule." \
            "11|Update|Update Hashem, channel, core binaries." \
            "12|Settings|Panel login and address, HTTPS, license, two-factor, web terminal." \
            "13|Uninstall|Remove the panel, the tunnels, or everything."
        case "$c" in
            1) page_status ;;
            2) menu_setup ;;
            3) menu_tunnel ;;
            4) menu_bagher ;;
            5) menu_cluster ;;
            6) menu_perf ;;
            7) menu_watchdog ;;
            8) menu_diagnostics ;;
            9) menu_logs ;;
            10) menu_backup ;;
            11) menu_update ;;
            12) menu_settings ;;
            13) menu_uninstall ;;
            0|q|exit)
                ui_cleanup
                (( UI_TTY )) && printf '\033[H\033[2J'
                echo -e "${CYAN}Bye. Run 'hashem' to come back.${NC}"
                exit 0
                ;;
        esac
    done
}

