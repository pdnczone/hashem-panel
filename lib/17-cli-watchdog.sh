cli_watchdog() {
    local SUB="$1"
    shift || true
    case "$SUB" in
        on|off|status|test)
            # Hashem Pro, as in the panel; a running watchdog (timer, tick,
            # check) keeps its alerts, backups and repairs without a license.
            pro_ok watchdog Watchdog || return 1
            ;;
    esac
    case "$SUB" in
        on) watchdog_on ;;
        off) watchdog_off ;;
        timer) watchdog_timer_ensure ;;
        status) watchdog_status_full ;;
        test) watchdog_test ;;
        tick) watchdog_tick ;;
        check) watchdog_check ;;
        *) echo -e "${RED}[!] Unknown watchdog command: '$SUB' (want on|off|status|test|tick)${NC}"; return 1 ;;
    esac
}

cli_backup() {
    local SUB="$1"
    shift || true
    # Making and scheduling backups is part of the Watchdog (Hashem Pro, as in
    # the panel). Restore, status and the key stay free: nobody is locked out
    # of their own data, and schedules already set keep running.
    case "$SUB" in
        now|schedule) pro_ok watchdog "Encrypted backup" || return 1 ;;
    esac
    case "$SUB" in
        now) backup_now "$@" ;;
        restore) backup_restore "$@" ;;
        key)
            # Backups are encrypted with this key, which lives only on this
            # server: without a copy, a downloaded backup cannot be opened
            # once the server is gone (M6). Keep it somewhere safe.
            ensure_backup_key
            [[ -s /etc/gre-panel/backup.key ]] || { echo -e "${RED}[!] No backup key on this server.${NC}"; return 1; }
            echo -e "${YELLOW}[!] Backup encryption key — store it outside this server (password manager):${NC}" >&2
            cat /etc/gre-panel/backup.key; echo
            echo -e "${CYAN}Decrypt elsewhere: openssl enc -d -aes-256-cbc -pbkdf2 -pass file:backup.key -in <backup>.enc | tar -tz${NC}" >&2
            ;;
        status)
            echo -e "${CYAN}=== Hashem Backups (${BACKUP_DIR}) ===${NC}"
            if [[ -d "$BACKUP_DIR" ]]; then
                ls -lh "$BACKUP_DIR"/hashem-backup-*.enc 2>/dev/null || echo "(no backups found)"
            else
                echo "(no backup directory)"
            fi
            ;;
        schedule)
            local MODE="" HOURS=0 DAILY=""
            while [[ $# -gt 0 ]]; do
                case "$1" in
                    --every|every) HOURS="$2"; MODE="interval"; shift 2 ;;
                    --daily|daily) DAILY="$2"; MODE="daily"; shift 2 ;;
                    --off|off) MODE="off"; shift ;;
                    *) shift ;;
                esac
            done
            init_watchdog_json
            if [[ "$MODE" == "interval" ]]; then
                if [[ "$HOURS" =~ ^[0-9]+$ ]] && (( HOURS >= 1 && HOURS <= 168 )); then
                    python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["backup_every_hours"] = int("'"$HOURS"'")
    d["backup_daily_at"] = ""
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                    echo -e "${GREEN}[OK] Backup scheduled every ${HOURS} hours.${NC}"
                else
                    echo -e "${RED}[!] Invalid interval hours: '$HOURS' (1-168)${NC}"; return 1
                fi
            elif [[ "$MODE" == "daily" ]]; then
                if [[ "$DAILY" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
                    python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["backup_every_hours"] = 0
    d["backup_daily_at"] = "'"$DAILY"'"
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                    echo -e "${GREEN}[OK] Backup scheduled daily at ${DAILY}.${NC}"
                else
                    echo -e "${RED}[!] Invalid daily time format: '$DAILY' (HH:MM e.g. 03:00)${NC}"; return 1
                fi
            elif [[ "$MODE" == "off" ]]; then
                python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["backup_every_hours"] = 0
    d["backup_daily_at"] = ""
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                echo -e "${GREEN}[OK] Scheduled backups disabled.${NC}"
            else
                echo -e "${RED}[!] Usage: hashem backup schedule [--every N | --daily HH:MM | --off]${NC}"; return 1
            fi
            ;;
        *)
            echo -e "${RED}[!] Unknown backup command: '$SUB' (want now|restore|schedule|status)${NC}"
            return 1
            ;;
    esac
}

# remove_legacy_units: older releases installed hashem-monitor.service and
# hashem-webui.service (ExecStart=hashem --monitor / --webui). Those verbs no
# longer exist, so the units crash-looped forever (Restart=always) and flooded
# journald. Remove them (idempotent; only when ExecStart really is the dead verb).
# HASHEM_SYSTEMD_DIR is overridable for tests.
remove_legacy_units() {
    local dir="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" name unit removed=0
    for name in hashem-monitor hashem-webui; do
        unit="${dir}/${name}.service"
        [[ -f "$unit" ]] || continue
        grep -Eq '^ExecStart=.*/hashem(\.sh)? +--(monitor|webui)([[:space:]]|$)' "$unit" || continue
        systemctl stop "${name}.service" >/dev/null 2>&1 || true
        systemctl disable "${name}.service" >/dev/null 2>&1 || true
        rm -f "$unit" "${dir}/multi-user.target.wants/${name}.service"
        systemctl reset-failed "${name}.service" >/dev/null 2>&1 || true
        echo -e "${GREEN}[OK] Removed obsolete unit ${name}.service${NC}"
        removed=1
    done
    if [[ -L "${dir}/multi-user.target.wants/gre-panel.service" && ! -f "${dir}/gre-panel.service" ]]; then
        rm -f "${dir}/multi-user.target.wants/gre-panel.service"
        removed=1
    fi
    (( removed )) && { systemctl daemon-reload >/dev/null 2>&1 || true; }
    return 0
}

update_all() {
    local WANT_TAG="${1:-}"
    if [[ -n "$WANT_TAG" ]]; then
        update_tag_ok "$WANT_TAG" || { echo -e "${RED}[!] Bad tag: $WANT_TAG (want vX.Y.Z, dev-rN or panel-rN)${NC}"; return 1; }
        echo -e "${YELLOW}[!] Installing ${WANT_TAG} even if older than running (downgrade).${NC}"
    fi
    echo -e "${CYAN}[*] Updating Hashem (script + panel binary)...${NC}"
    TMP_U="$(mktemp -d)"
    trap 'rm -rf "$TMP_U"' RETURN
    # 1. fresh script from the channel's release (main only if the tag has no asset)
    UPD_TAG="${WANT_TAG:-$(update_pick_tag)}"
    echo -e "${CYAN}[*] Channel: $(update_get_channel)${UPD_TAG:+ (release ${UPD_TAG})}${NC}"
    if [[ -n "$UPD_TAG" ]]; then
        download_with_fallback "$TMP_U/hashem.sh" "https://github.com/pdnczone/hashem-panel/releases/download/${UPD_TAG}/hashem.sh" 30 || rm -f "$TMP_U/hashem.sh"
        if [[ -s "$TMP_U/hashem.sh" ]]; then
            update_verify_asset "$TMP_U/hashem.sh" "$UPD_TAG" hashem.sh; _VR=$?
            if [[ $_VR -eq 1 ]]; then
                echo -e "${RED}[!] hashem.sh does not match ${UPD_TAG}/checksums.txt — refusing, nothing changed.${NC}"
                return 1
            elif [[ $_VR -ne 0 && "${GRE_PANEL_ALLOW_UNVERIFIED_UPDATE:-0}" != "1" ]]; then
                echo -e "${RED}[!] Cannot verify hashem.sh against ${UPD_TAG}/checksums.txt — refusing, nothing changed.${NC}"
                echo -e "${YELLOW}    Retry when GitHub or pdnczone.com is reachable, or set GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1 to accept the risk.${NC}"
                return 1
            fi
        fi
    fi
    if [[ ! -s "$TMP_U/hashem.sh" ]] && [[ "$(update_get_channel)" == "dev" ]]; then
        echo -e "${RED}[!] No dev release script available — nothing changed.${NC}"
        return 1
    fi
    if [[ ! -s "$TMP_U/hashem.sh" ]]; then
        # Fallback to main branch only from first-party GitHub or pdnczone.com (never third-party proxies)
        if ! gh_fetch "${HASHEM_URL_BASE}/hashem.sh" 30 > "$TMP_U/hashem.sh" || [[ ! -s "$TMP_U/hashem.sh" ]]; then
            rm -f "$TMP_U/hashem.sh"
            echo -e "${RED}[!] Failed to download latest hashem.sh — nothing changed.${NC}"
            return 1
        fi
    fi
    bash -n "$TMP_U/hashem.sh" || { echo -e "${RED}[!] Downloaded script failed syntax check — nothing changed.${NC}"; return 1; }
    if cmp -s "$TMP_U/hashem.sh" "$0" 2>/dev/null || cmp -s "$TMP_U/hashem.sh" ./hashem.sh 2>/dev/null; then
        echo -e "${GREEN}[OK] hashem.sh is already the latest version.${NC}"
    else
        echo -e "${GREEN}[OK] New hashem.sh downloaded and syntax-checked.${NC}"
    fi
    remove_legacy_units
    peer_sweep_orphans # a failed add-peer of an older release: its port is free again
    # 2. reinstall panel binary from latest release (downloads prebuilt, restarts service)
    echo -e "${CYAN}[*] Updating panel binary...${NC}"
    # backup panel config so a failed update can be rolled back
    PANEL_BAK=""
    if [[ -f /etc/gre-panel/panel.json ]]; then
        PANEL_BAK="$(mktemp -d)"
        cp -a /etc/gre-panel/panel.json "$PANEL_BAK/" 2>/dev/null || true
    fi
    if ! install_panel; then
        echo -e "${RED}[!] Panel update failed — restoring previous config.${NC}"
        [[ -n "$PANEL_BAK" ]] && cp -a "$PANEL_BAK/panel.json" /etc/gre-panel/ 2>/dev/null || true
        systemctl restart gre-panel 2>/dev/null || true
        return 1
    fi
    [[ -n "$PANEL_BAK" ]] && rm -rf "$PANEL_BAK"
    # 3. replace running script atomically only after everything succeeded
    if [[ -f "$0" && "$0" != "$HASHEM_BIN" && "$0" != "$HASHEM_SCRIPT" ]]; then
        install -m 0755 "$TMP_U/hashem.sh" "${0}.new" 2>/dev/null && mv -f "${0}.new" "$0" 2>/dev/null || \
            { install -m 0755 "$TMP_U/hashem.sh" "./hashem.sh.new" 2>/dev/null && mv -f "./hashem.sh.new" ./hashem.sh; } || true
    fi
    # 4. sync copies next to the panel binary + the hashem command + legacy
    # gre.sh symlink, so the web panel + grepanel always shell out to the
    # latest tune/setup logic (single source of truth)
    install -m 0755 "$TMP_U/hashem.sh" "${HASHEM_SCRIPT}.new" 2>/dev/null && mv -f "${HASHEM_SCRIPT}.new" "$HASHEM_SCRIPT" 2>/dev/null || true
    install -m 0755 "$TMP_U/hashem.sh" "${HASHEM_BIN}.new" 2>/dev/null && mv -f "${HASHEM_BIN}.new" "$HASHEM_BIN" 2>/dev/null || true
    ln -sf "$HASHEM_SCRIPT" /usr/local/bin/gre.sh 2>/dev/null || true
    # 5. Retire removed features (chaff service, DPI shield, force_tls/auto_tune keys) left by older releases
    purge_legacy_obfuscation
    perf_prune_legacy_keys

    # 6. Legacy hub tomls with no transport.tcpMux line run FRP's default (ON) while new spokes
    # write false => EOF. Warn only: changing it automatically would flip a live pair.
    if [[ -z "$(perf_get_tcpmux)" ]]; then
        local _frps_f
        for _frps_f in "$CONFIG_DIR"/frps*.toml; do
            [[ -f "$_frps_f" ]] || continue
            grep -Eq '^[[:space:]]*transport\.tcpMux[[:space:]]*=' "$_frps_f" 2>/dev/null && continue
            echo -e "${YELLOW}[!] $(basename "$_frps_f") has no transport.tcpMux line (FRP default = ON); set explicitly with: hashem perf tcpmux on|off on hub AND spokes${NC}"
        done
    fi
    perf_apply >/dev/null 2>&1 || true
    # An installed Spoof core moves to the pinned build (the new script's
    # install_spoof_binary does the sha256 check and the restart).
    if [[ -x "${INSTALL_DIR}/spoof" ]]; then
        "$HASHEM_BIN" spoof install </dev/null >/dev/null 2>&1 || true
    fi
    # FRP from an older release moves to the pinned version (the new script's
    # frp_upgrade checks the configs and restarts the FRP services).
    "$HASHEM_BIN" cores-upgrade </dev/null || true
    # The timer runs whether or not alerts are on: scheduled backups,
    # restarts and Auto-Pool depend on it (M6).
    watchdog_timer_ensure >/dev/null 2>&1 || true
    PANEL_VER=$("$PANEL_BIN" --version 2>/dev/null || echo "unknown")
    echo -e "${GREEN}[OK] Update complete — script + panel are latest (panel: ${PANEL_VER}). Re-run the script to use the new menu.${NC}"
    node_migrate_hint
}

# node_migrate_hint: once after an update, an Iran server with foreign
# servers is told it can manage them all from its panel (nodes). Nothing is
# changed here; the panel's Nodes page has the offer.
node_migrate_hint() {
    local d="$PANEL_CONFIG_DIR" mark="$PANEL_CONFIG_DIR/node_migrate_hint"
    [[ -f $mark || -f $d/node.json ]] && return 0
    grep -q '"never": *true' "$d/node_migrate.json" 2>/dev/null && return 0
    if grep -q '"id"' "$d/peers.json" 2>/dev/null || { grep -q '"role": *"master"' "$d/peer_link.json" 2>/dev/null &&
        { [[ -f $d/first_tunnel.json ]] || ip link show gre-tunnel >/dev/null 2>&1 || [[ -f ${FRP_CONF_DIR:-/etc/frp}/frps.toml ]]; }; }; then
        echo -e "${CYAN}[i] New: manage all your foreign servers from this panel. Open the panel → Nodes → \"Yes, move to nodes\". Running tunnels are not touched.${NC}"
        : >"$mark" 2>/dev/null || true
    fi
}

cli_carrier() {
    init_carrier_json
    local SUB="${1:-status}"
    case "$SUB" in
        set|set-active|apply)
            shift
            local T="${1:-}" GIF="" L6="" R6=""
            if [[ -z "$T" ]]; then
                echo -e "${RED}[!] Usage: hashem carrier set <direct|wss[:PORT]|6to4|4in6> [--if IF] [--local6 IP --remote6 IP]${NC}"
                return 1
            fi
            shift
            while [[ $# -gt 0 ]]; do
                case "$1" in
                    --if) GIF="$2"; shift 2 ;;
                    --local6) L6="$2"; shift 2 ;;
                    --remote6) R6="$2"; shift 2 ;;
                    *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
                esac
            done
            [[ -z "$L6" ]] || is_valid_ip6 "$L6" || { echo -e "${RED}[!] Invalid --local6: $L6${NC}"; return 1; }
            [[ -z "$R6" ]] || is_valid_ip6 "$R6" || { echo -e "${RED}[!] Invalid --remote6: $R6${NC}"; return 1; }
            [[ -n "$L6" ]] && gre6_set "${GIF:-$TUNNEL_NAME}" LOCAL6 "$L6"
            [[ -n "$R6" ]] && gre6_set "${GIF:-$TUNNEL_NAME}" REMOTE6 "$R6"
            carrier_apply "$T" "$GIF" || return 1
            echo -e "${GREEN}[OK] Carrier now: ${T}${NC}"
            ;;
        mode|set-mode)
            local T="${2:-direct}"
            [[ "$T" == "auto" ]] && T="direct" # automatic switching was removed
            carrier_set_mode "$T" || { echo -e "${RED}[!] Invalid carrier: $T${NC}"; return 1; }
            carrier_apply "$T" || return 1
            echo -e "${GREEN}[OK] Carrier mode set to: ${T}${NC}"
            ;;
        cycle|next)
            carrier_cycle_next
            ;;
        set-ports)
            shift
            carrier_set_fou_ports "${1:-443}" "${2:-55555}"
            ;;
        init|kernel-init)
            carrier_init_kernel
            ;;
        status)
            local ACT KIND PGRE PING_OUT="no peer"
            ACT=$(carrier_get_active)
            KIND=$(gre_dev_kind "$TUNNEL_NAME")
            PGRE=$(watchdog_get_peer_gre 2>/dev/null)
            if [[ -n "$PGRE" ]]; then
                local RTT
                RTT=$(ping -c 1 -W 2 "$PGRE" 2>/dev/null | sed -n 's/.*time=\([0-9.]*\) *ms.*/\1/p' | head -n1)
                if [[ -n "$RTT" ]]; then
                    PING_OUT="${GREEN}OK (${RTT}ms to ${PGRE})${NC}"
                else
                    PING_OUT="${RED}FAIL (no reply from ${PGRE})${NC}"
                fi
            fi
            echo -e "Active Carrier: ${GREEN}${ACT}${NC}"
            echo -e "Mode:           $(carrier_get_mode)"
            echo -e "GRE device:     ${KIND:-none} (${TUNNEL_NAME})"
            if [[ "$ACT" == 4in6 ]]; then
                echo -e "IPv6 ends:      $(gre6_get "$TUNNEL_NAME" LOCAL6) -> $(gre6_get "$TUNNEL_NAME" REMOTE6)"
            fi
            echo -e "Tunnel health:  ${PING_OUT}"
            ;;
        *)
            echo "Usage: hashem carrier [status | set <direct|wss[:PORT]|6to4|4in6> [--if IF] [--local6 IP] [--remote6 IP] | mode <...> | cycle | set-ports P1 P2 | init]"
            return 1
            ;;
    esac
}

menu_carrier() {
    local c
    while true; do
        # this menu changes this server only; the panel's Tunnel tab switches both
        ui_menu c "Tunnel / Carrier" "$(cli_carrier status 2>&1; echo "Switch the other server too, or use the panel (Tunnel tab), which switches both.")" \
            "1|Direct GRE|Plain GRE (IP protocol 47). Fastest when it is not blocked." \
            "2|WSS (port 8443)|GRE inside WebSocket over TLS; looks like HTTPS." \
            "3|6to4|GRE over a private IPv6 inside IPv4 (protocol 41), when 47 is blocked." \
            "4|4in6|GRE over both servers' public IPv6 addresses." \
            "5|Next candidate|Try the next carrier in the list now."
        case "$c" in
            1) ui_run "Carrier" cli_carrier mode direct ;;
            2) ui_run "Carrier" cli_carrier mode wss:8443 ;;
            3) ui_run "Carrier" cli_carrier mode 6to4 ;;
            4) local r6=""
               read -r -p "IPv6 of the other server (Enter to keep the saved one): " r6
               if [[ -n "$r6" ]] && ! is_valid_ip6 "$r6"; then
                   echo -e "${RED}[!] Invalid IPv6: $r6${NC}"
               else
                   [[ -n "$r6" ]] && gre6_set "$TUNNEL_NAME" REMOTE6 "$r6"
                   ui_run "Carrier" cli_carrier mode 4in6
               fi ;;
            5) ui_run "Carrier" cli_carrier cycle ;;
            0) return 0 ;;
        esac
    done
}

prompt_backhaul_transport() { # $1=varname
    local __var=$1 __in __i=1 __t __list=()
    echo "Backhaul transport:"
    for __t in tcpmux tcp wssmux wsmux wss ws udp; do
        backhaul_transport_ok "$__t" || continue
        __list+=("$__t")
        case "$__t" in
            tcpmux) echo "  $__i) tcpmux  (recommended, TCP)" ;;
            tcp) echo "  $__i) tcp     (TCP; UDP rides inside the tunnel)" ;;
            wssmux) echo "  $__i) wssmux  (TLS, looks like HTTPS, TCP)" ;;
            udp) echo "  $__i) udp     (UDP only)" ;;
            *) echo "  $__i) $__t" ;;
        esac
        __i=$((__i + 1))
    done
    while true; do
        read -p "Select [1-${#__list[@]}] (default 1 = tcpmux): " __in
        __in=${__in:-1}
        if [[ "$__in" =~ ^[0-9]+$ ]] && (( __in >= 1 && __in <= ${#__list[@]} )); then
            printf -v "$__var" '%s' "${__list[$((__in - 1))]}"; return 0
        fi
        backhaul_transport_ok "$__in" && { printf -v "$__var" '%s' "$__in"; return 0; }
        echo -e "${RED}[!] Pick a number from the list.${NC}"
    done
}

prompt_backhaul_udp() { # $1=transport; sets BH_ACCEPT_UDP
    BH_ACCEPT_UDP=0
    [[ "$1" == "udp" ]] && return 0  # carries UDP only
    local __in
    read -p "Also forward UDP on these ports (games, QUIC, WireGuard...)? (y/N): " __in
    [[ "$__in" =~ ^[Yy]$ ]] && BH_ACCEPT_UDP=1
    return 0
}

prompt_backhaul_ports() { # $1=varname
    local __var=$1 __in __out
    echo "Ports to forward. Formats: 443 | 10000-10050 | 2083=8443 | 10000-10050=443"
    while true; do
        read -p "Ports (comma-separated): " __in
        if __out=$(backhaul_ports_normalize "$__in" 2>/dev/null); then
            printf -v "$__var" '%s' "$__out"; return 0
        fi
        echo -e "${RED}[!] '$(backhaul_ports_normalize "$__in" 2>&1 >/dev/null)' is not a valid entry.${NC}"
    done
}

# Tunnels made by the old separate Modified Backhaul script: configs in
# /root/backhaul-core, units backhaul-iranN / backhaul-kharejN.
BACKHAUL_LEGACY_DIR="/root/backhaul-core"

backhaul_legacy_units() {
    local u
    for u in "${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"/backhaul-iran[0-9]*.service "${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"/backhaul-kharej[0-9]*.service; do
        [[ -f "$u" ]] && echo "$u"
    done
}

# bh_legacy_get FILE SECTION KEY: a value from the sectioned (v2) toml.
bh_legacy_get() {
    awk -v s="[$2]" -v k="$3" '
        /^[[:space:]]*\[/ { sec = $0; gsub(/[[:space:]]/, "", sec); next }
        sec == s {
            line = $0; sub(/^[[:space:]]+/, "", line)
            key = line; sub(/[[:space:]]*=.*/, "", key)
            if (key == k) { sub(/^[^=]*=[[:space:]]*/, "", line); gsub(/^"|"[[:space:]]*$/, "", line); print line; exit }
        }' "$1" 2>/dev/null
}

# bh_legacy_ports FILE: the [ports] mapping entries, comma-separated.
bh_legacy_ports() {
    awk '
        /^[[:space:]]*\[/ { sec = $0; gsub(/[[:space:]]/, "", sec); m = 0; next }
        sec == "[ports]" && /^[[:space:]]*mapping/ { m = 1 }
        m { s = $0; while (match(s, /"[^"]*"/)) { print substr(s, RSTART + 1, RLENGTH - 2); s = substr(s, RSTART + RLENGTH) } }
        m && /\]/ { m = 0 }' "$1" 2>/dev/null | paste -sd, -
}

# cli_backhaul_migrate moves tunnels made by the old Modified Backhaul script
# into Hashem's own Backhaul (backhaul-server / backhaul-client, /etc/backhaul),
# so the panel, watchdog, backup and uninstall see them. Their sectioned
# configs never ran on the core hashem installs, so the old units are retired.
# A unit whose core really is v2.x is left alone.
cli_backhaul_migrate() {
    local units u name kind conf bin ver tr tok addr ports port moved=0 kept=0
    units=$(backhaul_legacy_units)
    if [[ -z "$units" ]]; then
        echo -e "${GREEN}[OK] No old Modified Backhaul tunnels found.${NC}"
        rm -f /usr/local/bin/hashem-backhaul.sh 2>/dev/null
        return 0
    fi
    local LEGACY_BAK="${BACKHAUL_CONFIG_DIR}/legacy"
    mkdir -p "$LEGACY_BAK"; chmod 700 "$LEGACY_BAK" 2>/dev/null || true
    for u in $units; do
        name=$(basename "$u" .service); kind=${name#backhaul-}; kind=${kind%%[0-9]*}
        conf=$(awk -F' -c ' '/^ExecStart=/{print $2; exit}' "$u" | awk '{print $1}')
        [[ -n "$conf" ]] || conf="${BACKHAUL_LEGACY_DIR}/${name#backhaul-}.toml"
        bin=$(awk '/^ExecStart=/{sub(/^ExecStart=/, ""); print $1; exit}' "$u")
        ver=$("$bin" -v 2>/dev/null | head -n1)
        if [[ "$ver" =~ ^v?2\. ]]; then
            echo -e "${YELLOW}[!] ${name} runs a ${ver} core; left as it is.${NC}"
            kept=$((kept + 1)); continue
        fi
        tr=$(bh_legacy_get "$conf" transport type)
        tok=$(bh_legacy_get "$conf" security token)
        ports=$(bh_legacy_ports "$conf")
        if [[ "$kind" == "iran" ]]; then addr=$(bh_legacy_get "$conf" listener bind_addr); else addr=$(bh_legacy_get "$conf" dialer remote_addr); fi
        port=${addr##*:}
        systemctl disable --now "${name}.service" >/dev/null 2>&1 || true
        rm -f "$u"
        [[ -f "$conf" ]] && mv -f "$conf" "$LEGACY_BAK/" 2>/dev/null
        echo -e "${CYAN}[*] Retired ${name} (old script, ${tr:-unknown} transport). Config kept in ${LEGACY_BAK}.${NC}"
        if ! backhaul_transport_ok "$tr" || [[ -z "$tok" ]] || ! is_valid_port "$port"; then
            echo -e "${YELLOW}    It used '${tr:-?}', which Hashem's Backhaul core does not have. Set it up again from: hashem backhaul${NC}"
            continue
        fi
        [[ -n "$ports" ]] && { ports=$(backhaul_ports_normalize "$ports" 2>/dev/null) || ports=""; }
        install_backhaul_binaries >/dev/null 2>&1 || { echo -e "${RED}[!] Backhaul core missing; run: hashem backhaul${NC}"; continue; }
        if [[ "$kind" == "iran" ]]; then
            if [[ -f "${BACKHAUL_CONFIG_DIR}/config.toml" ]]; then
                echo -e "${YELLOW}    This server already has a Hashem Backhaul server. Add the old one as a peer:${NC}"
                echo "    hashem add-backhaul-peer --no-gre --remote-pub <FOREIGN_IP> --port ${port} --transport ${tr} --token ${tok} --ports \"${ports}\""
                continue
            fi
            backhaul_write_server_conf "${BACKHAUL_CONFIG_DIR}/config.toml" "0.0.0.0:${port}" "$tr" "$tok" "$ports"
            setup_backhaul_server_systemd "backhaul-server" "${BACKHAUL_CONFIG_DIR}/config.toml"
        else
            if [[ -f "${BACKHAUL_CONFIG_DIR}/client.toml" ]]; then
                echo -e "${YELLOW}    This server already has a Hashem Backhaul client; the old one was not moved.${NC}"
                continue
            fi
            backhaul_write_client_conf "${BACKHAUL_CONFIG_DIR}/client.toml" "$addr" "$tr" "$tok"
            setup_backhaul_client_systemd "backhaul-client" "${BACKHAUL_CONFIG_DIR}/client.toml"
        fi
        echo -e "${GREEN}[OK] Moved into Hashem as backhaul-$([[ "$kind" == iran ]] && echo server || echo client) (port ${port}, ${tr}).${NC}"
        moved=$((moved + 1))
    done
    systemctl daemon-reload >/dev/null 2>&1 || true
    if (( kept == 0 )); then
        if [[ -d "$BACKHAUL_LEGACY_DIR" ]]; then
            rm -f "${BACKHAUL_LEGACY_DIR}/backhaul_premium"
            mv -f "$BACKHAUL_LEGACY_DIR" "$LEGACY_BAK/backhaul-core.$(date +%s)" 2>/dev/null || true
        fi
        rm -f /usr/local/bin/hashem-backhaul.sh 2>/dev/null
    fi
    log_msg "tunnel" "INFO" "Old Modified Backhaul tunnels: ${moved} moved into Hashem, ${kept} left on a v2 core" 2>/dev/null || true
    return 0
}

