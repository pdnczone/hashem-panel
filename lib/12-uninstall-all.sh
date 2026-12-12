uninstall_all() {
    echo -e "\n${RED}=== Uninstalling EVERYTHING (tunnel + panel + hashem command) ===${NC}"
    read -p "Are you sure? This removes GRE & FRP, the web panel AND the 'hashem' command. (y/N): " CONFIRM
    if [[ "$CONFIRM" =~ ^[Yy]$ ]]; then
        uninstall_all_force
    else
        echo -e "${YELLOW}[*] Aborted.${NC}"
    fi
}

# Non-interactive core: full wipe. Called by uninstall_all() after confirm
# and by `hashem uninstall --force`. Must also delete the menu entrypoints
# (/usr/local/bin/hashem + /usr/local/bin/hashem.sh + legacy gre.sh) so
# `hashem` stops working.
uninstall_all_force() {
        echo -e "${CYAN}[*] Performing complete uninstallation of Hashem...${NC}"
        # 0. Leave the cluster first, so the other Iran hubs forget this one
        # (and DNS failover moves on) instead of keeping a hub that never comes back
        if [[ -x "$PANEL_BIN" ]] && grep -q '"secret"' "${PANEL_CONFIG_DIR}/cluster.json" 2>/dev/null; then
            timeout 30 "$PANEL_BIN" cluster leave >/dev/null 2>&1 || true
        fi
        # 1. Stop & disable all services & timers (bounded: a stuck unit is killed)
        timeout 15 systemctl stop hashem-watchdog.timer gre-panel >/dev/null 2>&1 || systemctl kill -s KILL gre-panel >/dev/null 2>&1 || true
        purge_legacy_obfuscation
        # sold customer tunnels (panel Customers tab), stopped before the panel
        # binary goes so it cannot restart them
        customers_teardown
        purge_hashem_units
        nft delete table inet hashem_rescue >/dev/null 2>&1 || true
        nft delete table inet hashem_dnat >/dev/null 2>&1 || true
        nft delete table inet hashem_spoof >/dev/null 2>&1 || true

        # 2. Terminate any leftover processes
        pkill -9 -f "${INSTALL_DIR}/frps" >/dev/null 2>&1 || true
        pkill -9 -f "${INSTALL_DIR}/frpc" >/dev/null 2>&1 || true
        pkill -9 -f "${INSTALL_DIR}/backhaul" >/dev/null 2>&1 || true
        pkill -9 -f "backhaul-core/backhaul_premium" >/dev/null 2>&1 || true
        pkill -9 -f "${INSTALL_DIR}/gre-panel" >/dev/null 2>&1 || true
        pkill -9 -f "${INSTALL_DIR}/spoof" >/dev/null 2>&1 || true
        # encrypted IPv6 GRE Forward links run their own FRP copy (units
        # hashem-g6frp*, purged above with every hashem-* unit)
        pkill -9 -f "^/usr/local/lib/hashem-g6/" >/dev/null 2>&1 || true
        rm -rf /usr/local/lib/hashem-g6

        # 3. Remove all systemd files
        rm -f /etc/systemd/system/frps*.service /etc/systemd/system/frpc*.service \
              /etc/systemd/system/backhaul*.service /etc/systemd/system/${TUNNEL_NAME}.service \
              /etc/systemd/system/gre-t*.service /etc/systemd/system/gre-panel.service \
              /etc/systemd/system/gre-h*.service /etc/systemd/system/hashem-lb-net.service \
              /etc/systemd/system/hashem-watchdog.*
        rm -f /var/lock/hashem-watchdog.lock
        remove_legacy_units
        systemctl daemon-reload
        systemctl reset-failed >/dev/null 2>&1 || true

        # 4. Remove our GRE interfaces and FOU ports
        remove_hashem_tunnel_ifaces

        # 5. Clean iptables / firewall rules
        if command -v iptables >/dev/null 2>&1; then
            iptables -t mangle -D POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true
            mss_clamp_drop POSTROUTING
            iptables -t nat -D OUTPUT -p udp --dport 19999 -j DNAT --to-destination 127.0.0.1:19999 2>/dev/null || true
            iptables -D INPUT -p tcp --dport 8443 -j ACCEPT 2>/dev/null || true
            # cluster pools and hub forwarding
            [[ -x "$PANEL_BIN" ]] && "$PANEL_BIN" cluster reset >/dev/null 2>&1 || true
            acct_chains_drop
            limits_drop
        fi
        systemctl disable --now hashem-lb-net.service >/dev/null 2>&1 || true
        rm -f /etc/systemd/system/hashem-lb-net.service
        ip link del hashem-lb >/dev/null 2>&1 || true
        rm -f "$PANEL_CONFIG_DIR/gre_mtu"

        # 6. Revert network tuning
        tune_restore >/dev/null 2>&1 || true
        rm -f /etc/sysctl.d/99-hashem.conf /etc/sysctl.d/99-gre-panel.conf "$TUNE_SYSCTL" "$TUNE_SYSCTL_OLD"
        net_queues_remove >/dev/null 2>&1 || true
        if [[ -f /etc/systemd/journald.conf.d/99-hashem.conf ]]; then
            rm -f /etc/systemd/journald.conf.d/99-hashem.conf
            systemctl restart systemd-journald >/dev/null 2>&1 || true
        fi
        command -v sysctl >/dev/null 2>&1 && sysctl --system >/dev/null 2>&1 || true

        # 6b. Bagher: the SSH carriers (one per foreign server), frps or frpc
        bagher_link_units | xargs -r systemctl disable --now >/dev/null 2>&1 || true
        systemctl disable --now hashem-bagher hashem-bagher-frps hashem-bagher-frpc hashem-ssh-fwd hashem-ssh-frps >/dev/null 2>&1 || true
        rm -f /etc/systemd/system/hashem-bagher*.service /etc/systemd/system/hashem-ssh-fwd.service /etc/systemd/system/hashem-ssh-frps.service
        systemctl daemon-reload >/dev/null 2>&1 || true

        # 6c. Xray tunnel: its units and its own Xray-core (never an Xray panel's)
        xray_remove_all

        # 7. Remove all binaries (and the Spoof tunnel: its core, WireGuard link, configs)
        systemctl disable --now wg-quick@wg-spoof spoof-core >/dev/null 2>&1 || true
        rm -f /etc/systemd/system/spoof-core.service /etc/wireguard/wg-spoof.conf
        rm -rf /etc/spoof
        rm -f "${INSTALL_DIR}/frps" "${INSTALL_DIR}/frpc" "${INSTALL_DIR}/backhaul" "${INSTALL_DIR}/spoof"
        rm -f /usr/local/bin/gre-panel /usr/local/bin/grepanel

        # 8. Remove configs, data, registries, logs, cron
        rm -rf "$CONFIG_DIR" "$BACKHAUL_CONFIG_DIR" "$BACKHAUL_LEGACY_DIR"
        rm -f /usr/local/bin/hashem-backhaul.sh
        rm -rf "$PANEL_CONFIG_DIR" /usr/local/gre-panel
        rm -f /etc/sysctl.d/99-hashem-reserved-ports.conf
        sysctl -w net.ipv4.ip_local_reserved_ports="" >/dev/null 2>&1 || true
        rm -rf /var/log/hashem /var/log/gre-panel /var/lock/hashem* /tmp/hashem_install.log /tmp/hashem-frp-upgrade.lock
        rm -f /etc/cron.d/hashem* /etc/cron.daily/hashem*
        if crontab -l >/dev/null 2>&1; then
            local _ct
            _ct=$(crontab -l 2>/dev/null | grep -v 'hashem' || true)
            if [[ -n "$_ct" ]]; then
                printf '%s\n' "$_ct" | crontab - 2>/dev/null || true
            else
                crontab -r 2>/dev/null || true
            fi
        fi

        # 9. Remove entrypoints last
        rm -f /usr/local/bin/hashem /usr/local/bin/hashem.sh /usr/local/bin/gre.sh

        echo -e "${GREEN}[OK] Complete uninstallation finished: all tunnels, services, panel, and files removed.${NC}"
}

remove_tunnel() {
    echo -e "\n${RED}=== Removing GRE + FRP Tunnel (panel stays) ===${NC}"
    read -p "Remove the tunnel from THIS server? Panel stays installed. (y/N): " CONFIRM
    if [[ "$CONFIRM" =~ ^[Yy]$ ]]; then
        remove_tunnel_force
    else
        echo -e "${YELLOW}[*] Aborted.${NC}"
    fi
}

# Non-interactive core: stop/disable units, drop interface, remove FRP files.
# Panel files/services are never touched here.
remove_tunnel_force() {
    rm -f "${PANEL_CONFIG_DIR}/first_tunnel.json" 2>/dev/null # the panel's record of the first tunnel (setup_plan.go)
        echo -e "${CYAN}[*] Removing all tunnel components...${NC}"
        # Stop & disable services
        frps_wss_front_remove ""
        systemctl stop frps frpc "${TUNNEL_NAME}.service" backhaul-server backhaul-client backhaul >/dev/null 2>&1 || true
        systemctl stop 'frps*' 'frpc*' 'backhaul*' 'gre-t*' >/dev/null 2>&1 || true
        systemctl disable frps frpc "${TUNNEL_NAME}.service" backhaul-server backhaul-client backhaul >/dev/null 2>&1 || true
        systemctl disable 'frps*' 'frpc*' 'backhaul*' 'gre-t*' >/dev/null 2>&1 || true
        purge_legacy_obfuscation

        # Kill stray tunnel processes
        pkill -9 -f "${INSTALL_DIR}/frps" >/dev/null 2>&1 || true
        pkill -9 -f "${INSTALL_DIR}/frpc" >/dev/null 2>&1 || true
        pkill -9 -f "${INSTALL_DIR}/backhaul" >/dev/null 2>&1 || true
        pkill -9 -f "backhaul-core/backhaul_premium" >/dev/null 2>&1 || true

        # the clients of the extra Iran hubs this server serves (join-hub):
        # left enabled, they started at boot with their configs gone
        local _u
        for _u in /etc/systemd/system/frpc-h[0-9]*.service /etc/systemd/system/gre-h[0-9]*.service; do
            [[ -f "$_u" ]] || continue
            systemctl disable --now "$(basename "$_u")" >/dev/null 2>&1 || true
            rm -f "$_u"
        done
        ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | cut -d@ -f1 | grep -E '^gre-h[0-9]+$' | while read -r _u; do
            ip link del "$_u" >/dev/null 2>&1 || true
        done
        rm -f "${PANEL_CONFIG_DIR}/hubs.json"

        # Remove systemd files
        rm -f /etc/systemd/system/frps*.service /etc/systemd/system/frpc.service \
              /etc/systemd/system/backhaul*.service /etc/systemd/system/${TUNNEL_NAME}.service \
              /etc/systemd/system/gre-t*.service
        systemctl daemon-reload
        systemctl reset-failed >/dev/null 2>&1 || true

        # Remove our GRE interfaces and FOU ports
        remove_hashem_tunnel_ifaces

        # Clean firewall rules. The saved path MTU belonged to this peer.
        if command -v iptables >/dev/null 2>&1; then
            iptables -t mangle -D POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true
            mss_clamp_drop POSTROUTING
            iptables -t nat -D OUTPUT -p udp --dport 19999 -j DNAT --to-destination 127.0.0.1:19999 2>/dev/null || true
            iptables -D INPUT -p tcp --dport 8443 -j ACCEPT 2>/dev/null || true
            # cluster pools and hub forwarding
            [[ -x "$PANEL_BIN" ]] && "$PANEL_BIN" cluster reset >/dev/null 2>&1 || true
            acct_chains_drop
            limits_drop
        fi
        systemctl disable --now hashem-lb-net.service >/dev/null 2>&1 || true
        rm -f /etc/systemd/system/hashem-lb-net.service
        ip link del hashem-lb >/dev/null 2>&1 || true
        rm -f "$PANEL_CONFIG_DIR/gre_mtu"

        # Remove configs
        rm -rf "$CONFIG_DIR" "$BACKHAUL_CONFIG_DIR" "$BACKHAUL_LEGACY_DIR"
        rm -f /usr/local/bin/hashem-backhaul.sh
        rm -f "$PEERS_FILE" "${PEERS_FILE}.bak"
        tunnel_link_forget all
        hashem_ufw_release
        reserve_service_ports

        echo -e "${GREEN}[OK] Tunnel removed — GRE interface, FRP/Backhaul services, binaries and configs gone. Panel still running.${NC}"
}

# peers_other_than ID: how many peer records other than ID are in the registry.
peers_other_than() {
    [[ -f "$PEERS_FILE" ]] || { echo 0; return; }
    grep -o '"id": *[0-9]*' "$PEERS_FILE" 2>/dev/null | grep -o '[0-9]*$' | grep -cvx "${1:-0}"
}

# hubs_joined: how many extra Iran hubs this foreign server serves (join-hub).
hubs_joined() {
    [[ -f "${HUBS_FILE:-${PANEL_CONFIG_DIR}/hubs.json}" ]] || { echo 0; return; }
    grep -o '"id": *[0-9]*' "${HUBS_FILE:-${PANEL_CONFIG_DIR}/hubs.json}" 2>/dev/null | grep -c .
}

# remove_base_tunnel: the first tunnel only (gre-tunnel, frps/frpc or the base
# Backhaul unit, and their configs). The other tunnels' units, interfaces and
# configs stay (a hub's peers, or the other Iran hubs of a foreign server),
# and so do the rules every tunnel shares (MSS clamp, pools, limits). With no
# other tunnel left this is remove_tunnel_force.
remove_base_tunnel() {
    if [[ "$(peers_other_than "${1:-0}")" -eq 0 && "$(hubs_joined)" -eq 0 ]]; then
        remove_tunnel_force
        return
    fi
    local d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" u
    echo -e "${CYAN}[*] Removing the first tunnel; the other tunnels keep running...${NC}"
    rm -f "${PANEL_CONFIG_DIR}/first_tunnel.json" 2>/dev/null
    frps_wss_front_remove ""
    backhaul_udp_remove backhaul-server
    backhaul_udp_remove backhaul-client
    for u in frps frpc backhaul-server backhaul-client backhaul "$TUNNEL_NAME"; do
        systemctl disable --now "${u}.service" >/dev/null 2>&1 || true
        rm -f "$d/${u}.service"
    done
    systemctl daemon-reload; systemctl reset-failed >/dev/null 2>&1 || true
    ip link del "$TUNNEL_NAME" >/dev/null 2>&1 || ip tunnel del "$TUNNEL_NAME" >/dev/null 2>&1 || true
    ip link del "$(gre6_sit_name "$TUNNEL_NAME")" >/dev/null 2>&1 || true
    rm -f "${CONFIG_DIR}/frps.toml" "${CONFIG_DIR}/frpc.toml" \
          "${BACKHAUL_CONFIG_DIR}/config.toml" "${BACKHAUL_CONFIG_DIR}/server.toml" "${BACKHAUL_CONFIG_DIR}/client.toml" \
          "${PANEL_CONFIG_DIR}/server.toml" "${PANEL_CONFIG_DIR}/client.toml" \
          "${CONFIG_DIR}/dial.env" "${CONFIG_DIR}/dial.streak" "${CONFIG_DIR}/dial.hold" # the first tunnel's route
    hashem_ufw_release
    reserve_service_ports
    echo -e "${GREEN}[OK] First tunnel removed. The other tunnels are untouched.${NC}"
}

PANEL_DIR="/usr/local/gre-panel"
PANEL_BIN="/usr/local/bin/gre-panel"

# ---- Network optimization for tunnel throughput ----
# Same on both roles (auto-detects nothing: these are role-independent).
# Backup lives in /etc/gre-panel/tune.bak (key=value snapshot), restored by
# tune_restore(). Idempotent — safe to run twice.
TUNE_BACKUP="/etc/gre-panel/tune.bak"
TUNE_SYSCTL="/etc/sysctl.d/99-zz-hashem-perf.conf"
TUNE_SYSCTL_OLD="/etc/sysctl.d/99-gre-tune.conf"

# ---- packet steering (RPS/RFS) and the transmit queue ----
# A GRE or TCP tunnel's packets all arrive on one receive queue, so one CPU
# does all the softirq work (time_squeeze in /proc/net/softnet_stat) while
# the others idle. RPS spreads them over every CPU.
net_default_iface() {
    ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}'
}

# rps_cpu_mask N: the rps_cpus mask for N CPUs (32 bits per comma group)
rps_cpu_mask() {
    local n="${1:-1}" out="" i
    [[ "$n" =~ ^[0-9]+$ ]] && (( n > 0 )) || n=1
    (( n % 32 > 0 )) && out=$(printf '%x' $(( (1 << (n % 32)) - 1 )))
    for ((i = 0; i < n / 32; i++)); do out="${out:+${out},}ffffffff"; done
    echo "$out"
}

# net_queues_apply [IFACE]: txqueuelen 10000 and RPS/RFS on the default
# interface. With one CPU there is nothing to spread, so only the queue
# length is set. Sets NETQ_MSG. HASHEM_SYS_NET is overridable for tests.
net_queues_apply() {
    local ifc="${1:-$(net_default_iface)}" sys="${HASHEM_SYS_NET:-/sys/class/net}" ncpu q mask
    NETQ_MSG=""
    [[ -n "$ifc" && -d "$sys/$ifc" ]] || return 1
    ip link set dev "$ifc" txqueuelen 10000 >/dev/null 2>&1 || true
    ncpu=$(nproc 2>/dev/null || echo 1)
    [[ "$ncpu" =~ ^[0-9]+$ ]] || ncpu=1
    NETQ_MSG="${ifc}: txqueuelen 10000"
    (( ncpu > 1 )) || return 0
    mask=$(rps_cpu_mask "$ncpu")
    for q in "$sys/$ifc"/queues/rx-*; do
        [[ -d "$q" ]] || continue
        echo "$mask" > "$q/rps_cpus" 2>/dev/null || true
        echo 4096 > "$q/rps_flow_cnt" 2>/dev/null || true
    done
    NETQ_MSG="${ifc}: txqueuelen 10000, RPS/RFS over ${ncpu} CPUs (rps_cpus=${mask})"
}

# net_queues_persist: a oneshot that runs net_queues_apply at every boot
# (rps_cpus and txqueuelen are not sysctls and reset with the interface).
net_queues_persist() {
    local dir="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"
    cat > "$dir/hashem-netq.service" <<EOF
[Unit]
Description=Hashem packet steering (RPS/RFS) and transmit queue
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=${HASHEM_BIN:-/usr/local/bin/hashem} net-queues

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl enable hashem-netq.service >/dev/null 2>&1 || true
}

net_queues_remove() {
    local dir="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" ifc sys="${HASHEM_SYS_NET:-/sys/class/net}" q
    [[ -f "$dir/hashem-netq.service" ]] || return 0
    systemctl disable hashem-netq.service >/dev/null 2>&1 || true
    rm -f "$dir/hashem-netq.service"
    systemctl daemon-reload >/dev/null 2>&1 || true
    ifc=$(net_default_iface)
    [[ -n "$ifc" ]] || return 0
    ip link set dev "$ifc" txqueuelen 1000 >/dev/null 2>&1 || true
    for q in "$sys/$ifc"/queues/rx-*; do
        [[ -d "$q" ]] || continue
        echo 0 > "$q/rps_cpus" 2>/dev/null || true
        echo 0 > "$q/rps_flow_cnt" 2>/dev/null || true
    done
}

tune_backup_once() {
    if [[ -f "$TUNE_BACKUP" ]]; then return 0; fi
    mkdir -p "$(dirname "$TUNE_BACKUP")"
    : > "$TUNE_BACKUP"
    local k v
    for k in net.ipv4.ip_forward net.core.rmem_max net.core.wmem_max \
             net.core.rmem_default net.core.wmem_default net.ipv4.tcp_rmem net.ipv4.tcp_wmem \
             net.core.netdev_max_backlog net.core.somaxconn net.ipv4.tcp_max_syn_backlog \
             net.ipv4.tcp_slow_start_after_idle net.ipv4.tcp_window_scaling net.ipv4.tcp_mtu_probing \
             net.ipv4.tcp_keepalive_time net.ipv4.tcp_keepalive_intvl net.ipv4.tcp_keepalive_probes \
             net.core.default_qdisc net.ipv4.tcp_congestion_control \
             net.ipv4.tcp_fastopen net.ipv4.ip_local_port_range \
             net.ipv4.tcp_max_tw_buckets net.ipv4.tcp_max_orphans net.ipv4.tcp_mem \
             net.core.rps_sock_flow_entries net.core.netdev_budget net.core.netdev_budget_usecs \
             net.netfilter.nf_conntrack_max net.netfilter.nf_conntrack_tcp_timeout_established; do
        v=$(sysctl -n "$k" 2>/dev/null) || v=""
        echo "$k=$v" >> "$TUNE_BACKUP"
    done
    if lsmod 2>/dev/null | grep -q "^tcp_bbr"; then echo "tcp_bbr=loaded" >> "$TUNE_BACKUP";
    else echo "tcp_bbr=absent" >> "$TUNE_BACKUP"; fi
    echo "gre_mtu=$(ip link show "$TUNNEL_NAME" 2>/dev/null | grep -o 'mtu [0-9]*' | awk '{print $2}')" >> "$TUNE_BACKUP"
    if iptables -t mangle -C POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss "$(gre_mss)" >/dev/null 2>&1 || \
       iptables -t mangle -C POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu >/dev/null 2>&1; then
        echo "mss_clamp=present" >> "$TUNE_BACKUP"
    else
        echo "mss_clamp=absent" >> "$TUNE_BACKUP"
    fi
    echo -e "${CYAN}[*] Current settings backed up to ${TUNE_BACKUP}.${NC}"
}

# tune_scale_values <mem_mb>: RAM-scaled kernel targets (sets TUNE_* globals).
# Fixed 1MB per-socket defaults / 1M conntrack made 30k sockets exhaust a 1-2GB box.
tune_scale_values() {
    local mem_mb="${1:-0}"
    [[ "$mem_mb" =~ ^[0-9]+$ ]] && (( mem_mb > 0 )) || mem_mb=1024
    TUNE_MEM_MB="$mem_mb"
    TUNE_RMEM_DEFAULT=262144
    # largest socket buffer: 16MB up to 4GB of RAM, 32MB up to 12GB, 64MB above
    TUNE_BUF_MAX=16777216
    (( mem_mb > 4500 )) && TUNE_BUF_MAX=33554432
    (( mem_mb > 12500 )) && TUNE_BUF_MAX=67108864
    TUNE_TCP_RMEM="4096 131072 ${TUNE_BUF_MAX}"
    TUNE_TCP_WMEM="4096 131072 ${TUNE_BUF_MAX}"
    # all TCP buffers together, in 4K pages: pressure at 15% of RAM, hard stop at 20%
    TUNE_TCP_MEM="$(( mem_mb * 256 / 10 )) $(( mem_mb * 256 * 15 / 100 )) $(( mem_mb * 256 / 5 ))"
    TUNE_CT_MAX=$(( mem_mb * 128 ))
    (( TUNE_CT_MAX < 65536 )) && TUNE_CT_MAX=65536
    (( TUNE_CT_MAX > 1048576 )) && TUNE_CT_MAX=1048576
    TUNE_CT_BUCKETS=$(( TUNE_CT_MAX / 4 ))
    TUNE_CT_EST_TIMEOUT=3600
    TUNE_TW_BUCKETS=$(( mem_mb * 256 ))
    (( TUNE_TW_BUCKETS < 65536 )) && TUNE_TW_BUCKETS=65536
    (( TUNE_TW_BUCKETS > 2000000 )) && TUNE_TW_BUCKETS=2000000
    TUNE_MAX_ORPHANS=$(( mem_mb * 32 ))
    (( TUNE_MAX_ORPHANS < 8192 )) && TUNE_MAX_ORPHANS=8192
    (( TUNE_MAX_ORPHANS > 262144 )) && TUNE_MAX_ORPHANS=262144
}

tune_mem_mb() {
    local kb
    kb=$(awk '/^MemTotal:/{print $2; exit}' /proc/meminfo 2>/dev/null)
    [[ "$kb" =~ ^[0-9]+$ ]] && echo $(( kb / 1024 )) || echo 1024
}

# reserve_service_ports keeps the panel, frps, backhaul and forwarded ports out
# of the ephemeral range (net.ipv4.ip_local_reserved_ports), at runtime and
# in /etc/sysctl.d/99-hashem-reserved-ports.conf. Safe to call repeatedly.
reserve_service_ports() {
    local ports="" p f
    if [[ -f "${PANEL_CONFIG_DIR}/panel.json" ]]; then
        p=$(grep -o '"port": *[0-9]*' "${PANEL_CONFIG_DIR}/panel.json" | grep -o '[0-9]*$' | head -1); ports+=" ${p:-7777}"
        p=$(grep -o '"tls_port": *[0-9]*' "${PANEL_CONFIG_DIR}/panel.json" | grep -o '[0-9]*$' | head -1); ports+=" ${p:-7443}"
    fi
    for f in "${CONFIG_DIR}"/frps*.toml; do
        [[ -f "$f" ]] || continue
        ports+=" $(grep -E '^[[:space:]]*(bindPort|quicBindPort)[[:space:]]*=' "$f" | grep -o '[0-9]*$' | tr '
' ' ')"
    done
    for f in "${BACKHAUL_CONFIG_DIR}"/*.toml; do
        [[ -f "$f" ]] || continue
        ports+=" $(grep -E '^[[:space:]]*bind_addr[[:space:]]*=' "$f" | grep -o ':[0-9]*"' | tr -d ':"' | tr '
' ' ')"
    done
    if [[ -f "$PEERS_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        ports+=" $(PEERS_F="$PEERS_FILE" python3 -c 'import json,os
d=json.load(open(os.environ["PEERS_F"]))
print(" ".join(str(x) for p in d.get("peers",[]) for x in [p.get("frp_port")]+list(p.get("ports") or []) if isinstance(x,int)))' 2>/dev/null)"
    fi
    # every port the panel's configs take (sold customer tunnels, Xray, Bagher...)
    if [[ -f "${PANEL_CONFIG_DIR}/ports.reserved" ]]; then
        ports+=" $(grep -E '^[0-9]+$' "${PANEL_CONFIG_DIR}/ports.reserved" | tr '\n' ' ')"
    fi
    # keep 1024-65535 only (lower ports are never ephemeral), dedupe, sort
    local list
    list=$(printf '%s
' $ports | grep -E '^[0-9]+$' | awk '$1 >= 1024 && $1 <= 65535' | sort -n -u | paste -sd, -)
    if [[ -z "$list" ]]; then
        # nothing left to reserve: clear what an earlier run set
        if [[ -f /etc/sysctl.d/99-hashem-reserved-ports.conf ]]; then
            sysctl -w net.ipv4.ip_local_reserved_ports="" >/dev/null 2>&1 || true
            rm -f /etc/sysctl.d/99-hashem-reserved-ports.conf
        fi
        return 0
    fi
    sysctl -w net.ipv4.ip_local_reserved_ports="$list" >/dev/null 2>&1 || return 0
    printf '# hashem: service ports kept out of the ephemeral range (rewritten automatically)
net.ipv4.ip_local_reserved_ports = %s
' "$list"         > /etc/sysctl.d/99-hashem-reserved-ports.conf 2>/dev/null || true
}

tune_apply() {
    tune_scale_values "$(tune_mem_mb)"
    tune_backup_once
    echo -e "${CYAN}[*] Optimizing network stack for tunnel throughput & stability...${NC}"

    # 1. BBR congestion control + fq queuing (best for high-latency / lossy links)
    modprobe tcp_bbr >/dev/null 2>&1 || true
    sysctl -w net.core.default_qdisc=fq >/dev/null 2>&1 || true
    if sysctl -w net.ipv4.tcp_congestion_control=bbr >/dev/null 2>&1; then
        echo -e "${GREEN}[OK] TCP congestion control → bbr + fq${NC}"
    else
        echo -e "${YELLOW}[!] bbr unavailable — keeping current CC.${NC}"
    fi

    # 2. Bigger socket buffers (16/32/64MB by RAM) and full TCP window scaling
    sysctl -w net.core.rmem_max="$TUNE_BUF_MAX" >/dev/null 2>&1
    sysctl -w net.core.wmem_max="$TUNE_BUF_MAX" >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_mem="$TUNE_TCP_MEM" >/dev/null 2>&1
    sysctl -w net.core.rmem_default="$TUNE_RMEM_DEFAULT" >/dev/null 2>&1
    sysctl -w net.core.wmem_default="$TUNE_RMEM_DEFAULT" >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_rmem="$TUNE_TCP_RMEM" >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_wmem="$TUNE_TCP_WMEM" >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_window_scaling=1 >/dev/null 2>&1
    echo -e "${GREEN}[OK] Socket buffers → max $(( TUNE_BUF_MAX / 1048576 ))MB, default ${TUNE_RMEM_DEFAULT}/tcp 131072 (RAM ${TUNE_MEM_MB}MB)${NC}"

    # 3. Deeper NIC queue and high connection backlog
    sysctl -w net.core.netdev_max_backlog=65535 >/dev/null 2>&1
    sysctl -w net.core.somaxconn=65535 >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_max_syn_backlog=65535 >/dev/null 2>&1
    echo -e "${GREEN}[OK] Network backlog → 65535 / 65535${NC}"

    # 3b. Spread packet processing over every CPU (RPS/RFS) and a longer
    # transmit queue on the default interface, kept across reboots
    sysctl -w net.core.rps_sock_flow_entries=65536 >/dev/null 2>&1 || true
    sysctl -w net.core.netdev_budget=600 >/dev/null 2>&1 || true
    sysctl -w net.core.netdev_budget_usecs=8000 >/dev/null 2>&1 || true
    net_queues_apply && echo -e "${GREEN}[OK] ${NETQ_MSG}${NC}"
    net_queues_persist

    # 4. Anti-stall, keepalive, TIME_WAIT reuse, and fast connection tuning
    sysctl -w net.ipv4.tcp_slow_start_after_idle=0 >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_mtu_probing=1 >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_keepalive_time=30 >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_keepalive_intvl=10 >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_keepalive_probes=5 >/dev/null 2>&1
    sysctl -w net.ipv4.tcp_tw_reuse=1 >/dev/null 2>&1 || true
    sysctl -w net.ipv4.tcp_fin_timeout=15 >/dev/null 2>&1 || true
    sysctl -w net.ipv4.tcp_max_tw_buckets="$TUNE_TW_BUCKETS" >/dev/null 2>&1 || true
    sysctl -w net.ipv4.tcp_max_orphans="$TUNE_MAX_ORPHANS" >/dev/null 2>&1 || true
    sysctl -w fs.file-max=2097152 >/dev/null 2>&1 || true
    sysctl -w fs.nr_open=2097152 >/dev/null 2>&1 || true
    sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1
    # TCP Fast Open: eliminate 1 RTT on new connections (client+server)
    sysctl -w net.ipv4.tcp_fastopen=3 >/dev/null 2>&1 || true
    # Wider ephemeral port range: default 32768-60999 → 1024-65535
    # Prevents port exhaustion under high connection load
    sysctl -w net.ipv4.ip_local_port_range="1024 65535" >/dev/null 2>&1 || true
    # ...but keep the service ports out of it, or an outgoing connection can
    # grab 7777 or an frps control port and the restart fails with
    # "address already in use" (M20).
    reserve_service_ports

    # Conntrack table size & timeout optimization for high concurrent conns
    modprobe nf_conntrack >/dev/null 2>&1 || true
    sysctl -w net.netfilter.nf_conntrack_max="$TUNE_CT_MAX" >/dev/null 2>&1 || sysctl -w net.nf_conntrack_max="$TUNE_CT_MAX" >/dev/null 2>&1 || true
    # buckets: runtime-settable only via module param (ignore failure)
    if [[ -w /sys/module/nf_conntrack/parameters/hashsize ]] && \
       [[ "$(cat /sys/module/nf_conntrack/parameters/hashsize 2>/dev/null || echo 0)" -lt "$TUNE_CT_BUCKETS" ]]; then
        echo "$TUNE_CT_BUCKETS" > /sys/module/nf_conntrack/parameters/hashsize 2>/dev/null || true
    fi
    sysctl -w net.netfilter.nf_conntrack_tcp_timeout_established="$TUNE_CT_EST_TIMEOUT" >/dev/null 2>&1 || true
    sysctl -w net.netfilter.nf_conntrack_tcp_timeout_close_wait=60 >/dev/null 2>&1 || true
    sysctl -w net.netfilter.nf_conntrack_tcp_timeout_fin_wait=60 >/dev/null 2>&1 || true
    sysctl -w net.netfilter.nf_conntrack_tcp_timeout_time_wait=60 >/dev/null 2>&1 || true
    echo -e "${GREEN}[OK] TCP keepalive (30s) + Fast Open + TW reuse + Conntrack (${TUNE_CT_MAX}) + port range 1024-65535${NC}"

    # OS limits configuration for high concurrency
    mkdir -p /etc/security/limits.d
    cat > /etc/security/limits.d/99-hashem.conf <<'EOF'
* soft nofile 1048576
* hard nofile 1048576
root soft nofile 1048576
root hard nofile 1048576
* soft nproc 512000
* hard nproc 512000
EOF

    # 5. GRE MTU 1380 (or the smaller path MTU) for tunnel interface and any peer interfaces
    local iface GMTU
    GMTU=$(gre_mtu_for 1380)
    for iface in $(ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | cut -d'@' -f1 | grep -E '^gre-t'); do
        ip link set dev "$iface" mtu "$GMTU" >/dev/null 2>&1 || true
    done
    if ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
        ip link set dev "$TUNNEL_NAME" mtu "$GMTU" >/dev/null 2>&1 && echo -e "${GREEN}[OK] ${TUNNEL_NAME} MTU → ${GMTU}${NC}" || echo -e "${YELLOW}[!] Could not set GRE MTU.${NC}"
    else
        echo -e "${YELLOW}[*] No ${TUNNEL_NAME} interface yet — MTU will apply on next setup.${NC}"
    fi

    # 6. MSS clamp: POSTROUTING (general) + per GRE interface (precise)
    # --clamp-mss-to-pmtu is less predictable than a fixed value for tunnel links
    iptables -t mangle -D POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu >/dev/null 2>&1 || true
    mss_clamp_set POSTROUTING
    # Per-interface MSS clamp on all GRE ifaces (covers FORWARD path too)
    local gre_iface
    for gre_iface in $(ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | cut -d'@' -f1 | grep -E '^(gre-t|gre-tunnel)'); do
        mss_clamp_set FORWARD -o "$gre_iface"
    done
    echo -e "${GREEN}[OK] TCP MSS clamp → $(gre_mss) (POSTROUTING + FORWARD per GRE iface)${NC}"

    # 7. Persist across reboots
    # The name sorts after every other 99-*.conf, so another tool's file
    # (99-securebox-..., 99-sysctl.conf) cannot put smaller values back at boot.
    mkdir -p /etc/sysctl.d
    rm -f "$TUNE_SYSCTL_OLD"
    cat > "$TUNE_SYSCTL" <<EOF
# Hashem tunnel optimization (applied by Optimize button / tune command)
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.core.rmem_max = ${TUNE_BUF_MAX}
net.core.wmem_max = ${TUNE_BUF_MAX}
net.ipv4.tcp_mem = ${TUNE_TCP_MEM}
net.core.rps_sock_flow_entries = 65536
net.core.netdev_budget = 600
net.core.netdev_budget_usecs = 8000
net.core.rmem_default = ${TUNE_RMEM_DEFAULT}
net.core.wmem_default = ${TUNE_RMEM_DEFAULT}
net.ipv4.tcp_rmem = ${TUNE_TCP_RMEM}
net.ipv4.tcp_wmem = ${TUNE_TCP_WMEM}
net.core.netdev_max_backlog = 65535
net.core.somaxconn = 65535
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_slow_start_after_idle = 0
net.ipv4.tcp_window_scaling = 1
net.ipv4.tcp_mtu_probing = 1
net.ipv4.tcp_keepalive_time = 30
net.ipv4.tcp_keepalive_intvl = 10
net.ipv4.tcp_keepalive_probes = 5
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_max_tw_buckets = ${TUNE_TW_BUCKETS}
net.ipv4.tcp_max_orphans = ${TUNE_MAX_ORPHANS}
fs.file-max = 2097152
fs.nr_open = 2097152
net.ipv4.ip_forward = 1
net.ipv4.tcp_fastopen = 3
net.ipv4.ip_local_port_range = 1024 65535
net.netfilter.nf_conntrack_max = ${TUNE_CT_MAX}
net.netfilter.nf_conntrack_tcp_timeout_established = ${TUNE_CT_EST_TIMEOUT}
net.netfilter.nf_conntrack_tcp_timeout_close_wait = 60
net.netfilter.nf_conntrack_tcp_timeout_fin_wait = 60
net.netfilter.nf_conntrack_tcp_timeout_time_wait = 60
EOF
    echo -e "${GREEN}[OK] Settings persisted in ${TUNE_SYSCTL}${NC}"
    journald_cap_apply
    frp_units_refresh
    local _lvl_n; _lvl_n=$(frp_log_level_apply 2>/dev/null)
    [[ "$_lvl_n" =~ ^[1-9] ]] && echo -e "${GREEN}[OK] FRP log level → $(frp_log_level) in ${_lvl_n} config(s); it applies when that service next restarts${NC}"
    echo -e "${GREEN}[OK] Optimization done — run Restore if anything feels worse.${NC}"
}

