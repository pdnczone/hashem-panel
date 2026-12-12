tune_restore() {
    if [[ ! -f "$TUNE_BACKUP" ]]; then
        echo -e "${YELLOW}[!] No backup found at ${TUNE_BACKUP} — nothing to restore.${NC}"
        return 1
    fi
    echo -e "${CYAN}[*] Restoring pre-optimization settings...${NC}"
    local k v
    while IFS='=' read -r k v; do
        case "$k" in
            net.*) [[ -n "$v" ]] && sysctl -w "$k=$v" >/dev/null 2>&1 && echo -e "${GREEN}[OK] $k → $v${NC}" ;;
            gre_mtu)
                if [[ -n "$v" ]] && ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
                    v=$(gre_mtu_for "$v")
                    ip link set dev "$TUNNEL_NAME" mtu "$v" >/dev/null 2>&1 && echo -e "${GREEN}[OK] ${TUNNEL_NAME} MTU → $v${NC}"
                fi ;;
            mss_clamp)
                if [[ "$v" == "absent" ]]; then
                    mss_clamp_drop POSTROUTING
                    iptables -t mangle -D POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu >/dev/null 2>&1 || true
                    # Also remove per-GRE-iface FORWARD clamp rules added by tune_apply
                    local gri
                    for gri in $(ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | cut -d'@' -f1 | grep -E '^(gre-t|gre-tunnel)'); do
                        mss_clamp_drop FORWARD -o "$gri"
                    done
                    echo -e "${GREEN}[OK] MSS clamp removed (POSTROUTING + FORWARD)${NC}"
                fi ;;
        esac
    done < "$TUNE_BACKUP"
    rm -f "$TUNE_SYSCTL" "$TUNE_SYSCTL_OLD"
    net_queues_remove
    echo -e "${GREEN}[OK] Restored — backup kept at ${TUNE_BACKUP} (deleted on next optimize run).${NC}"
    rm -f "$TUNE_BACKUP"
}

tune_status() {
    echo -e "${CYAN}=== Tunnel Optimization Status ===${NC}"
    echo "CC:        $(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo ?) ($(sysctl -n net.core.default_qdisc 2>/dev/null || echo ?))"
    echo "rmem_max:  $(sysctl -n net.core.rmem_max 2>/dev/null || echo ?)"
    echo "wmem_max:  $(sysctl -n net.core.wmem_max 2>/dev/null || echo ?)"
    tune_scale_values "$(tune_mem_mb)"
    echo "RAM:       ${TUNE_MEM_MB}MB -> targets: tcp_rmem/wmem=[${TUNE_TCP_RMEM}] conntrack_max=${TUNE_CT_MAX} tw_buckets=${TUNE_TW_BUCKETS} orphans=${TUNE_MAX_ORPHANS}"
    echo "tcp_rmem:  $(sysctl -n net.ipv4.tcp_rmem 2>/dev/null || echo ?)"
    echo "conntrack: $(sysctl -n net.netfilter.nf_conntrack_max 2>/dev/null || echo ?)"
    echo "backlog:   $(sysctl -n net.core.netdev_max_backlog 2>/dev/null || echo ?)"
    echo "forward:   $(sysctl -n net.ipv4.ip_forward 2>/dev/null || echo ?)"
    echo "GRE MTU:   $(ip link show "$TUNNEL_NAME" 2>/dev/null | grep -o 'mtu [0-9]*' | awk '{print $2}' || echo 'no interface')"
    [[ -n "$(gre_path_mtu)" ]] && echo "Path MTU:  $(gre_path_mtu) (measured by Diagnostics; 1380 does not cross)"
    if iptables -t mangle -C POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss "$(gre_mss)" >/dev/null 2>&1 || \
       iptables -t mangle -C POSTROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu >/dev/null 2>&1; then
        echo "MSS clamp: on ($(gre_mss))"
    else
        echo "MSS clamp: off"
    fi
    if [[ -f "$TUNE_BACKUP" ]]; then echo "Backup:    $TUNE_BACKUP (restore available)"; else echo "Backup:    none"; fi
    local _nq; _nq=$(net_default_iface)
    [[ -n "$_nq" ]] && echo "RPS:       ${_nq} rps_cpus=$(cat "${HASHEM_SYS_NET:-/sys/class/net}/${_nq}/queues/rx-0/rps_cpus" 2>/dev/null || echo ?) txqueuelen=$(cat "${HASHEM_SYS_NET:-/sys/class/net}/${_nq}/tx_queue_len" 2>/dev/null || echo ?)"
    if [[ -f "$TUNE_SYSCTL" ]]; then echo "Persisted: yes (${TUNE_SYSCTL})"
    elif [[ -f "$TUNE_SYSCTL_OLD" ]]; then echo "Persisted: yes (${TUNE_SYSCTL_OLD}, an older name: run optimize again)"
    else echo "Persisted: no"; fi
}

# journald_cap_apply [SYSTEM_MAX RUNTIME_MAX]: caps the journal with a drop-in
# (default 500M on disk, 200M in /run). A log storm from one service filled a
# disk through the journal before. The smaller cap that `hashem free-ram`
# wrote is kept. HASHEM_JOURNALD_DIR is overridable for tests.
journald_cap_apply() {
    local d="${HASHEM_JOURNALD_DIR:-/etc/systemd/journald.conf.d}" sys="${1:-}" run="${2:-}" note="hashem"
    local f="$d/99-hashem.conf"
    if [[ -z "$sys" ]]; then
        grep -q '^# hashem free-ram' "$f" 2>/dev/null && return 0
        sys=500M; run=200M
    else
        note="hashem free-ram"
    fi
    local want
    want=$(printf '# %s: journal size cap (rewritten automatically)\n[Journal]\nSystemMaxUse=%s\nRuntimeMaxUse=%s' "$note" "$sys" "$run")
    [[ "$(cat "$f" 2>/dev/null)" == "$want" ]] && return 0
    mkdir -p "$d" 2>/dev/null || return 0
    printf '%s\n' "$want" > "$f" 2>/dev/null || return 0
    systemctl restart systemd-journald >/dev/null 2>&1 || true
}

# free_ram: drop page caches + compact memory + journald cap + ensure 1G swap.
# Safe on any Ubuntu host: no service is touched, kernel reclaims only
# discardable cache; swap is created once and reused afterwards.
free_ram() {
    echo -e "${CYAN}[*] Freeing RAM (safe: caches only, no service touched)...${NC}"
    local before
    before=$(free -m | awk '/^Mem:/{print $7}')
    # 1. journald cap (the #1 silent RAM eater on Ubuntu: 100M+ in RAM)
    if [[ -f /etc/systemd/journald.conf ]]; then
        sed -i 's/^#*SystemMaxUse=.*/SystemMaxUse=32M/' /etc/systemd/journald.conf
        sed -i 's/^#*RuntimeMaxUse=.*/RuntimeMaxUse=16M/' /etc/systemd/journald.conf
        grep -q '^SystemMaxUse=32M' /etc/systemd/journald.conf || echo 'SystemMaxUse=32M' >> /etc/systemd/journald.conf
        grep -q '^RuntimeMaxUse=16M' /etc/systemd/journald.conf || echo 'RuntimeMaxUse=16M' >> /etc/systemd/journald.conf
        journalctl --vacuum-size=16M >/dev/null 2>&1
        journald_cap_apply 32M 16M   # the drop-in wins over journald.conf: keep both the same
        systemctl restart systemd-journald >/dev/null 2>&1
        echo -e "${GREEN}[OK] journald capped at 16M (was the main RAM eater)${NC}"
    fi
    # 2. drop page caches + compact
    sync
    echo 3 > /proc/sys/vm/drop_caches 2>/dev/null
    echo 1 > /proc/sys/vm/compact_memory 2>/dev/null
    echo -e "${GREEN}[OK] page cache dropped + memory compacted${NC}"
    # 3. ensure 1G swap (safety net for 1GB VPS)
    if ! swapon --show 2>/dev/null | grep -q '/swapfile'; then
        echo -e "${CYAN}[*] Creating 1G swapfile...${NC}"
        if fallocate -l 1G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1024 2>/dev/null; then
            chmod 600 /swapfile
            mkswap /swapfile >/dev/null 2>&1
            swapon /swapfile >/dev/null 2>&1
            grep -q '/swapfile' /etc/fstab 2>/dev/null || echo '/swapfile none swap sw 0 0' >> /etc/fstab
            echo -e "${GREEN}[OK] 1G swap created${NC}"
        else
            echo -e "${YELLOW}[!] Could not create swapfile (disk full?)${NC}"
        fi
    else
        echo -e "${GREEN}[OK] swap already active${NC}"
    fi
    sysctl -w vm.swappiness=15 >/dev/null 2>&1
    echo 'vm.swappiness=15' > /etc/sysctl.d/99-swappiness.conf 2>/dev/null
    local after
    after=$(free -m | awk '/^Mem:/{print $7}')
    echo -e "${GREEN}[OK] Available RAM: ${before}M → ${after}M${NC}"
    free -m | head -2
}

install_panel_smart() {
    local status
    status=$(get_component_status panel)
    case "$status" in
        RUNNING)
            echo -e "${GREEN}[OK] Web Panel is already installed and running.${NC}"
            echo -e "${CYAN}[*] Skipping redundant reinstallation to preserve system state.${NC}"
            show_panel_url
            return 0
            ;;
        STOPPED)
            echo -e "${YELLOW}[!] Web Panel is installed but currently STOPPED.${NC}"
            if [[ -t 0 ]]; then
                read -p "Start Web Panel service now? [Y/n]: " START_OPT
                if [[ ! "$START_OPT" =~ ^[Nn]$ ]]; then
                    if [[ ! -f /etc/systemd/system/gre-panel.service ]]; then
                        backup_configs "panel_unit_repair"
                        install_panel
                        return $?
                    fi
                    systemctl start gre-panel
                    sleep 2
                    if systemctl is-active --quiet gre-panel; then
                        echo -e "${GREEN}[OK] Web Panel started successfully.${NC}"
                        show_panel_url
                        return 0
                    else
                        echo -e "${RED}[!] Failed to start Web Panel.${NC}"
                    fi
                fi
            else
                # B-02: binary present but unit missing (e.g. copied in by an
                # updater, or unit removed) => `systemctl start` can never work.
                if [[ ! -f /etc/systemd/system/gre-panel.service ]]; then
                    backup_configs "panel_unit_repair"
                    install_panel
                    return $?
                fi
                systemctl start gre-panel
                sleep 2
                systemctl is-active --quiet gre-panel && return 0
            fi
            ;;
        BROKEN)
            echo -e "${RED}[!] Web Panel is installed but UNHEALTHY / BROKEN.${NC}"
            if [[ -t 0 ]]; then
                echo "Options:"
                echo "  1) Repair (reset-failed & restart service)"
                echo "  2) Reinstall (clean download & install)"
                echo "  3) Skip"
                echo "  4) Back"
                read -p "Select option [1-4]: " BROKEN_OPT
                case "$BROKEN_OPT" in
                    1)
                        echo -e "${CYAN}[*] Attempting repair...${NC}"
                        systemctl reset-failed gre-panel >/dev/null 2>&1 || true
                        systemctl restart gre-panel >/dev/null 2>&1 || true
                        sleep 2
                        if systemctl is-active --quiet gre-panel; then
                            echo -e "${GREEN}[OK] Web Panel repaired and running!${NC}"
                            show_panel_url
                            return 0
                        else
                            echo -e "${RED}[!] Repair failed. Falling back to clean install...${NC}"
                            backup_configs "panel_broken"
                            install_panel
                            return $?
                        fi
                        ;;
                    2)
                        backup_configs "panel_reinstall"
                        install_panel
                        return $?
                        ;;
                    3|4)
                        return 0
                        ;;
                    *)
                        echo -e "${YELLOW}[*] Action skipped.${NC}"
                        return 0
                        ;;
                esac
            else
                backup_configs "panel_reinstall"
                install_panel
                return $?
            fi
            ;;
        NOT_INSTALLED|*)
            ensure_dependencies_smart
            backup_configs "panel_install"
            install_panel
            return $?
            ;;
    esac
}

UPDATE_FILE="${PANEL_CONFIG_DIR}/update.json"
UPDATE_API="https://api.github.com/repos/pdnczone/hashem-panel"

# Update channel: stable (default) or dev. Same file the web panel reads.
update_get_channel() {
    local C
    C=$(python3 -c "import json; c=json.load(open('$UPDATE_FILE')).get('channel'); print(c if c in ('stable','dev') else 'stable')" 2>/dev/null) || C=""
    [[ "$C" == "dev" ]] && echo dev || echo stable
}

update_set_channel() {
    [[ "$1" == "stable" || "$1" == "dev" ]] || return 1
    mkdir -p "$PANEL_CONFIG_DIR" 2>/dev/null || true
    ( umask 077; printf '{"channel": "%s"}\n' "$1" > "${UPDATE_FILE}.tmp" ) && mv -f "${UPDATE_FILE}.tmp" "$UPDATE_FILE"
}

# Prints the release tag to install for the active channel (empty = unknown).
# stable: newest vX.Y.Z that is not a prerelease/draft, else GitHub's "Latest".
# dev:    newest dev-rN prerelease. Never falls back across channels.
# A release tag may only look like vX.Y.Z, dev-rN or panel-rN before it is used in a URL.
update_tag_ok() { [[ "${1:-}" =~ ^(v[0-9]+\.[0-9]+\.[0-9]+|dev-r[0-9]+|panel-r[0-9]+)$ ]]; }

# update_verify_asset <file> <tag> <asset>: sha256 against that release's checksums.txt.
# 0 = verified, 1 = MISMATCH (never fall back after this), 2 = no manifest/entry (legacy release).
update_verify_asset() {
    local F="$1" TAG="$2" ASSET="$3" SUMS WANT GOT
    SUMS=$(gh_fetch "https://github.com/pdnczone/hashem-panel/releases/download/${TAG}/checksums.txt" 15) || return 2
    WANT=$(printf '%s\n' "$SUMS" | awk -v a="$ASSET" '$2==a {print $1; exit}')
    [[ -n "$WANT" ]] || return 2
    GOT=$(sha256sum "$F" 2>/dev/null | awk '{print $1}')
    [[ -n "$GOT" && "$GOT" == "$WANT" ]] && return 0
    return 1
}

update_pick_tag() {
    local CH JSON="" U ROWS TAG=""
    CH=$(update_get_channel)
    for U in "${UPDATE_API}/releases?per_page=30" "$(gh_mirror_url "${UPDATE_API}/releases?per_page=30")" "https://mirror.ghproxy.com/${UPDATE_API}/releases?per_page=30"; do
        JSON=$(curl -fsSL --connect-timeout 4 --max-time 10 "$U" 2>/dev/null) || JSON=""
        [[ -n "$JSON" ]] && break
    done
    # one "tag draft prerelease" row per release
    ROWS=$(printf '%s' "$JSON" | tr -d ' \n\r\t' | tr ',{}' '\n\n\n' \
        | awk -F'"' '/^"tag_name":/{t=$4} /^"draft":/{d=$3} /^"prerelease":/{if (t != "") print t, d, $3; t=""}')
    if [[ "$CH" == "dev" ]]; then
        TAG=$(printf '%s\n' "$ROWS" | awk '$2==":false" && $3==":true" && $1 ~ /^dev-r[0-9]+$/ {sub(/^dev-r/,"",$1); print $1}' | sort -n | tail -1)
        [[ -n "$TAG" ]] && TAG="dev-r${TAG}"
    else
        TAG=$(printf '%s\n' "$ROWS" | awk '$2==":false" && $3==":false" && $1 ~ /^v[0-9]+\.[0-9]+\.[0-9]+$/ {print $1}' | sort -V | tail -1)
        if [[ -z "$TAG" ]]; then
            TAG=$(gh_fetch "${UPDATE_API}/releases/latest" 10 | grep -m1 '"tag_name":' | cut -d'"' -f4)
        fi
    fi
    update_tag_ok "$TAG" || TAG=""
    echo "$TAG"
}

cli_update_channel() {
    local CH="${1:-}"
    if [[ -z "$CH" ]]; then
        update_get_channel
        return 0
    fi
    if ! update_set_channel "$CH"; then
        echo -e "${RED}[!] Channel must be 'stable' or 'dev'.${NC}"
        return 1
    fi
    echo -e "${GREEN}[OK] Update channel set to ${CH}.${NC}"
    [[ "$CH" == "dev" ]] && echo -e "${YELLOW}[!] Dev builds are test builds and may break.${NC}"
    return 0
}

# RAM-scaled limits for the gre-panel unit (C2.6). Pure: MEM_MB in, directives out.
# The panel serves the UI, not traffic: it must stay responsive but never eat
# a small hub. Thresholds from the load lab (panel RSS well under 150MB at
# N=20; caps leave headroom for spikes + Go runtime + page cache pressure).
panel_limits_for_ram() { # $1 = total RAM in MB (defaults: autodetect, floor 512)
    local mem="${1:-}"
    [[ "$mem" =~ ^[0-9]+$ && "$mem" -gt 0 ]] || mem=$(awk '/^MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null)
    [[ "$mem" =~ ^[0-9]+$ && "$mem" -gt 0 ]] || mem=1024
    if (( mem <= 1250 )); then
        echo "280M 350M"
    elif (( mem <= 2560 )); then
        echo "450M 550M"
    elif (( mem <= 4200 )); then
        echo "700M 850M"
    else
        echo "1G 1.2G"
    fi
}

# Idempotent: ensure one "Key=Value" directive under [Service] in a unit file
# (replace if a different value exists, add if missing, keep user extras).
unit_set_directive() { # $1=file $2=key $3=value
    local f="$1" k="$2" v="$3"
    [[ -f "$f" ]] || return 1
    if grep -qE "^${k}=" "$f"; then
        sed -i -E "s|^${k}=.*|${k}=${v}|" "$f"
    else
        sed -i "0,/^\\[Service\\]/s//[Service]\n${k}=${v}/" "$f"
    fi
}

# unit_start_limit_fix FILE: StartLimitIntervalSec belongs in [Unit]. In
# [Service] systemd ignores it ("Unknown key name 'StartLimitIntervalSec' in
# section 'Service'") and its default limit applied instead. Every copy goes
# and [Unit] gets StartLimitIntervalSec=0: these services never give up
# restarting, which is what the ignored lines left them doing.
unit_start_limit_fix() { # $1=unit file
    local f="$1" tmp
    [[ -f "$f" ]] || return 1
    tmp=$(mktemp) || return 1
    awk '
        /^StartLimit(IntervalSec|Interval|Burst)=/ { next }
        { print }
        /^\[Unit\]/ && !done { print "StartLimitIntervalSec=0"; done = 1 }
    ' "$f" > "$tmp" && cat "$tmp" > "$f"
    rm -f "$tmp"
}

# unit_env_default FILE VAR VALUE: adds Environment=VAR=VALUE under [Service]
# unless the unit already sets VAR (a value the operator wrote stays).
unit_env_default() {
    local f="$1" var="$2" val="$3" tmp
    [[ -f "$f" ]] || return 1
    grep -Eq "^Environment=(.*[[:space:]\"])?${var}=" "$f" && return 0
    tmp=$(mktemp) || return 1
    awk -v line="Environment=${var}=${val}" '
        { print }
        /^\[Service\]/ && !done { print line; done = 1 }
    ' "$f" > "$tmp" && cat "$tmp" > "$f"
    rm -f "$tmp"
}

# frp_go_mem_for_ram [MB]: "GOMEMLIMIT GOGC" for one frps/frpc by total RAM.
# Without a limit the Go heap of a busy frpc grows until the kernel OOM-kills
# it; with one the collector works harder near the limit instead.
frp_go_mem_for_ram() {
    local mem="${1:-}"
    [[ "$mem" =~ ^[0-9]+$ && "$mem" -gt 0 ]] || mem=$(awk '/^MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null)
    [[ "$mem" =~ ^[0-9]+$ && "$mem" -gt 0 ]] || mem=1024
    if   (( mem <= 1250 ));  then echo "300MiB 40"
    elif (( mem <= 2560 ));  then echo "500MiB 40"
    elif (( mem <= 4200 ));  then echo "900MiB 40"
    elif (( mem <= 6400 ));  then echo "1400MiB 45"
    elif (( mem <= 8400 ));  then echo "1800MiB 50"
    elif (( mem <= 16500 )); then echo "2500MiB 50"
    else echo "4000MiB 50"
    fi
}

# [Service] lines for a new frps/frpc unit
frp_unit_env_lines() {
    local lim gc
    read -r lim gc <<< "$(frp_go_mem_for_ram)"
    printf 'Environment=GOMEMLIMIT=%s\nEnvironment=GOGC=%s' "$lim" "$gc"
}

# frp_units_refresh: brings the frps*/frpc* units of an older install up to
# date (StartLimit in [Unit], Go memory limit). Nothing is restarted: the
# memory limit applies from each service's next start.
frp_units_refresh() {
    local dir="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" f lim gc n=0
    read -r lim gc <<< "$(frp_go_mem_for_ram)"
    for f in "$dir"/frps*.service "$dir"/frpc*.service; do
        [[ -f "$f" ]] || continue
        unit_start_limit_fix "$f"
        unit_env_default "$f" GOMEMLIMIT "$lim"
        unit_env_default "$f" GOGC "$gc"
        n=$((n + 1))
    done
    (( n > 0 )) && { systemctl daemon-reload >/dev/null 2>&1 || true; }
    return 0
}

# Apply panel isolation limits to a unit file (no daemon-reload, no restart:
# callers do that once). $2 = "HIGH MAX" from panel_limits_for_ram.
apply_panel_unit_limits() { # $1=unit file [$2="HIGH MAX"]
    local f="$1" lim="${2:-$(panel_limits_for_ram)}" high max
    high="${lim%% *}"; max="${lim##* }"
    [[ -f "$f" ]] || return 1
    for kv in "OOMScoreAdjust=-900" "Nice=-5" "CPUWeight=200" "Restart=always" \
              "RestartSec=3" "LimitNOFILE=1048576" "LimitNPROC=512000" \
              "TasksMax=4096" "MemoryHigh=${high}" "MemoryMax=${max}"; do
        unit_set_directive "$f" "${kv%%=*}" "${kv#*=}"
    done
    unit_start_limit_fix "$f"
    # WatchdogSec makes systemd KILL a service that does not send WATCHDOG=1.
    # Only a panel binary that implements sd_notify may run under it; an older
    # binary (script updated before the panel) would be killed every 30 s.
    if panel_supports_watchdog; then
        unit_set_directive "$f" "WatchdogSec" "30"
        unit_set_directive "$f" "NotifyAccess" "all"
    else
        sed -i -E '/^(WatchdogSec|NotifyAccess)=/d' "$f"
    fi
}

# panel_supports_watchdog [binary]: true when the panel binary speaks sd_notify.
panel_supports_watchdog() {
    local b="${1:-${PANEL_BIN:-/usr/local/bin/gre-panel}}"
    [[ -f "$b" ]] && grep -qa 'NOTIFY_SOCKET' "$b"
}

# FRP units get a LOWER CPUWeight than the panel (C2.6): tunnels keep full
# throughput but the UI stays responsive when the box is saturated.
apply_frp_unit_weight() { # $1=unit file
    unit_set_directive "$1" "CPUWeight" "100"
}

# revpath CLI: query the local panel API (login with password from
# HASHEM_PANEL_PASS or an interactive prompt). Read-only unless --apply.
cli_revpath() { # [--peer ID] [--apply] [--auto]
    local peer="" apply="false" auto="false"
    while [[ $# -gt 0 ]]; do case "$1" in
        --peer) peer="$2"; shift 2 ;;
        --apply) apply="true"; shift ;;
        --auto) auto="true"; apply="true"; shift ;;
        *) shift ;;
    esac; done
    [[ -f /etc/gre-panel/panel.json ]] || { echo -e "${RED}[!] Panel is not installed on this server.${NC}"; return 1; }
    local port base user pass
    port=$(grep -o '"port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); port=${port:-7777}
    base=$(grep -o '"base_path": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4)
    user=$(grep -o '"username": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4); user=${user:-admin}
    pass="${HASHEM_PANEL_PASS:-}"
    if [[ -z "$pass" ]]; then
        if [[ ! -t 0 ]]; then echo -e "${RED}[!] Set HASHEM_PANEL_PASS or run interactively.${NC}"; return 1; fi
        read -rsp "Panel password for ${user}: " pass; echo
    fi
    if [[ -n "$peer" && ! "$peer" =~ ^[0-9]+$ ]]; then
        echo -e "${RED}[!] --peer must be a numeric peer ID.${NC}"
        return 1
    fi
    local jar; jar=$(umask 077; mktemp); trap 'rm -f "$jar"' RETURN
    local login
    login=$(python3 -c 'import json,sys; print(json.dumps({"username":sys.argv[1],"password":sys.argv[2]}))' "$user" "$pass" 2>/dev/null \
        | curl -sS --max-time 10 -c "$jar" -X POST "http://127.0.0.1:${port}/${base}/api/login" \
            -H 'Content-Type: application/json' --data-binary @- 2>/dev/null) || { echo -e "${RED}[!] Panel unreachable.${NC}"; return 1; }
    echo "$login" | grep -q '"status"' || { echo -e "${RED}[!] Login failed.${NC}"; return 1; }
    local csrf; csrf=$(grep -o 'gre_csrf[^;]*' "$jar" 2>/dev/null | tail -1 | cut -f2)
    local -a api_args=(-sS --max-time 30 -b "$jar" -H 'Content-Type: application/json')
    [[ -n "$csrf" ]] && api_args+=(-H "X-CSRF-Token: ${csrf}")
    local resp
    if [[ "$apply" == "true" ]]; then
        [[ -n "$peer" ]] || { echo -e "${RED}[!] --apply needs --peer ID.${NC}"; return 1; }
        resp=$(curl "${api_args[@]}" -X POST "http://127.0.0.1:${port}/${base}/api/revpath/fix" -d "{\"peer_id\":${peer},\"apply\":true,\"auto\":${auto}}")
        printf '%s\n' "$resp" | python3 -m json.tool 2>/dev/null || printf '%s\n' "$resp"
    elif [[ -n "$peer" ]]; then
        resp=$(curl "${api_args[@]}" -X POST "http://127.0.0.1:${port}/${base}/api/revpath/run" -d "{\"peer_id\":${peer}}")
        printf '%s\n' "$resp" | python3 -m json.tool 2>/dev/null || printf '%s\n' "$resp"
    else
        resp=$(curl "${api_args[@]}" "http://127.0.0.1:${port}/${base}/api/revpath")
        printf '%s\n' "$resp" | python3 -c 'import json,sys
d=json.load(sys.stdin)
for p in d.get("peers",[]):
    g=p.get("diagnosis",{})
    print("peer %s %s: %s (%s) - %s" % (p.get("peer_id"), p.get("name"), g.get("verdict"), g.get("confidence"), str(g.get("suggested_fix",""))[:100]))' 2>/dev/null || printf '%s\n' "$resp"
    fi
}

cli_panel_limits() { # [--apply] [--mem MB]: print (default) or apply panel limits
    local apply=0 mem=""
    while [[ $# -gt 0 ]]; do case "$1" in
        --apply) apply=1; shift ;;
        --mem) mem="$2"; shift 2 ;;
        *) shift ;;
    esac; done
    if (( apply == 1 )); then
        # --apply always uses the live host value: a synthetic --mem must never
        # be written to a real unit file.
        mem=$(awk '/^MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null)
    fi
    [[ -n "$mem" ]] || mem=$(awk '/^MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null)
    local lim high max
    lim=$(panel_limits_for_ram "$mem"); high="${lim%% *}"; max="${lim##* }"
    local unit=/etc/systemd/system/gre-panel.service
    if (( apply == 0 )); then
        echo "Host RAM: ${mem:-unknown} MB -> MemoryHigh=${high} MemoryMax=${max}"
        echo "Unit: ${unit}"
        if [[ -f "$unit" ]]; then
            for k in OOMScoreAdjust Nice CPUWeight MemoryHigh MemoryMax WatchdogSec LimitNOFILE; do
                v=$(grep -E "^${k}=" "$unit" 2>/dev/null | cut -d= -f2-)
                echo "  ${k}=${v:-(missing)}"
            done
        else
            echo "  (unit file not present)"
        fi
        return 0
    fi
    [[ -f "$unit" ]] || { echo -e "${RED}[!] ${unit} not found — install the panel first.${NC}"; return 1; }
    apply_panel_unit_limits "$unit" "$lim"
    systemctl daemon-reload 2>/dev/null || true
    systemctl restart gre-panel 2>/dev/null || true
    echo -e "${GREEN}[OK] Panel limits applied (RAM ${mem}MB -> ${high}/${max}).${NC}"
}

# Release integrity (H12): checksums.txt is fetched from GitHub, or the
# author's own mirror of it (pdnczone.com), never via a third-party mirror (a
# mirror could serve a forged binary and a matching manifest).
# Prints the manifest; $1 = release tag, empty for the latest release.
release_manifest_fetch() {
    local base="https://github.com/pdnczone/hashem-panel/releases/latest/download" n
    [[ -n "$1" ]] && base="https://github.com/pdnczone/hashem-panel/releases/download/$1"
    for n in checksums.txt SHA256SUMS; do
        gh_fetch "${base}/${n}" 30 && return 0
    done
    return 1
}

# release_verify FILE ASSET MANIFEST: 0 = match, 1 = mismatch, 2 = no entry.
release_verify() {
    local want got
    want=$(printf '%s\n' "$3" | awk -v a="$2" '{n=$2; sub(/^\*/, "", n); if (n == a) {print tolower($1); exit}}')
    [[ -n "$want" ]] || return 2
    got=$(sha256sum "$1" 2>/dev/null | awk '{print tolower($1)}')
    [[ "$got" == "$want" ]] && return 0
    return 1
}

# panel_is_core: 0 when this server runs (or is being given) the node core,
# the panel's build without the web page. HASHEM_NODE_CORE=1 / 0 decides for
# a new install or a change; otherwise the installed binary says.
panel_is_core() {
    case "${HASHEM_NODE_CORE:-}" in
        1) return 0 ;;
        0) return 1 ;;
    esac
    [[ -x "$PANEL_BIN" ]] || return 1
    "$PANEL_BIN" --help 2>/dev/null | grep -q '^Usage: hashem-node '
}

