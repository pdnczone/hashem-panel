backup_now() {
    local OUTDIR="$BACKUP_DIR"
    local KEEP=7
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --keep) KEEP="$2"; shift 2 ;;
            *)
                if [[ "$1" != --* ]]; then
                    OUTDIR="$1"
                fi
                shift
                ;;
        esac
    done

    mkdir -p "$OUTDIR"
    chmod 700 "$OUTDIR" 2>/dev/null || true

    ensure_backup_key
    if [[ ! -f /etc/gre-panel/backup.key ]]; then
        echo -e "${RED}[!] /etc/gre-panel/backup.key not found — cannot encrypt backup.${NC}" >&2
        return 1
    fi

    local DATE_STR
    DATE_STR=$(date +%Y%m%d-%H%M%S)
    local OUT_FILE="${OUTDIR}/hashem-backup-${DATE_STR}.enc"

    local FILES=()
    mapfile -t FILES < <(backup_file_list)

    if [[ ${#FILES[@]} -eq 0 ]]; then
        echo -e "${RED}[!] No configuration or unit files found to back up.${NC}" >&2
        return 1
    fi

    local TMP_B
    TMP_B=$(umask 077; mktemp -d)

    if ! tar -czf "$TMP_B/backup.tar.gz" "${FILES[@]}" 2>/dev/null; then
        echo -e "${RED}[!] Failed to pack backup archive.${NC}" >&2
        rm -rf "$TMP_B"
        return 1
    fi
    if ! (umask 077; openssl enc -aes-256-cbc -pbkdf2 -pass file:/etc/gre-panel/backup.key -in "$TMP_B/backup.tar.gz" -out "${OUT_FILE}.tmp") || ! mv -f "${OUT_FILE}.tmp" "$OUT_FILE"; then
        echo -e "${RED}[!] Failed to create encrypted backup.${NC}" >&2
        rm -rf "$TMP_B"
        rm -f "${OUT_FILE}.tmp" "$OUT_FILE"
        return 1
    fi
    rm -rf "$TMP_B"

    chmod 600 "$OUT_FILE" 2>/dev/null || true
    local SIZE
    SIZE=$(stat -c%s "$OUT_FILE" 2>/dev/null || echo 0)
    local HSIZE
    HSIZE=$(du -h "$OUT_FILE" 2>/dev/null | cut -f1)

    echo "BACKUP path=${OUT_FILE} size=${SIZE}"
    echo -e "${GREEN}[OK] Backup created: ${OUT_FILE} (${HSIZE})${NC}"

    if [[ "$KEEP" -gt 0 ]]; then
        local OLD_FILES
        OLD_FILES=$(ls -1t "$OUTDIR"/hashem-backup-*.enc 2>/dev/null | tail -n +$((KEEP + 1)))
        if [[ -n "$OLD_FILES" ]]; then
            echo "$OLD_FILES" | xargs -r rm -f
            echo -e "${CYAN}[*] Pruned old backups (kept latest ${KEEP}).${NC}"
        fi
    fi
    return 0
}

backup_restore() {
    local FILE=""
    local DRY_RUN=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --dry-run) DRY_RUN=1; shift ;;
            *) FILE="$1"; shift ;;
        esac
    done

    if [[ -z "$FILE" || ! -f "$FILE" ]]; then
        echo -e "${RED}[!] Backup file not found: '${FILE}'${NC}" >&2
        return 1
    fi
    ensure_backup_key
    local KEY_FILE="/etc/gre-panel/backup.key"
    if [[ ! -f "$KEY_FILE" && -f "/etc/gre-panel/panel.pass" ]]; then
        KEY_FILE="/etc/gre-panel/panel.pass"
    fi
    if [[ ! -f "$KEY_FILE" ]]; then
        echo -e "${RED}[!] Backup encryption key not found — cannot decrypt backup.${NC}" >&2
        return 1
    fi

    local TMP_D
    TMP_D=$(mktemp -d)
    trap 'rm -rf "$TMP_D"' RETURN

    echo -e "${CYAN}[*] Decrypting backup archive...${NC}"
    if ! openssl enc -d -aes-256-cbc -pbkdf2 -pass file:"$KEY_FILE" -in "$FILE" -out "$TMP_D/backup.tar.gz" 2>/dev/null; then
        echo -e "${RED}[!] Decryption failed: invalid encryption key or file corrupted.${NC}" >&2
        return 1
    fi

    echo -e "${CYAN}[*] Verifying archive contents...${NC}"
    if ! tar -ztf "$TMP_D/backup.tar.gz" >"$TMP_D/list.txt" 2>/dev/null; then
        echo -e "${RED}[!] Archive verification failed: invalid tar archive.${NC}" >&2
        return 1
    fi

    if ! backup_listing_safe "$TMP_D/list.txt" || ! backup_archive_safe "$TMP_D/backup.tar.gz"; then
        echo -e "${RED}[!] Archive contains unsafe entries or paths outside the allowed config directories — refusing to restore.${NC}" >&2
        return 1
    fi

    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo -e "${GREEN}[OK] Archive verified OK. Files inside:${NC}"
        cat "$TMP_D/list.txt"
        return 0
    fi

    echo -e "${CYAN}[*] Saving a safety backup of the current configuration first...${NC}"
    backup_now --keep 5 "${BACKUP_DIR}/pre-restore" >/dev/null 2>&1 \
        && echo -e "${GREEN}[OK] Current state saved in ${BACKUP_DIR}/pre-restore (roll back with: hashem backup restore <file>).${NC}" \
        || echo -e "${YELLOW}[!] Could not save a safety backup; continuing.${NC}"

    echo -e "${CYAN}[*] Restoring configuration files and systemd units...${NC}"
    if ! tar -xzf "$TMP_D/backup.tar.gz" -C /; then
        echo -e "${RED}[!] Failed to extract backup archive.${NC}" >&2
        return 1
    fi
    chmod 600 /etc/gre-panel/*.json 2>/dev/null || true
    chmod 600 /etc/gre-panel/*.pass /etc/gre-panel/*.key /root/.ssh/hashem-fwd 2>/dev/null || true
    echo -e "${GREEN}[OK] Files restored:${NC}"
    cat "$TMP_D/list.txt"

    echo -e "${CYAN}[*] Reloading systemd daemon...${NC}"
    systemctl daemon-reload

    echo -e "${CYAN}[*] Restarting tunnel services...${NC}"
    restart_all

    echo -e "${GREEN}[OK] Restore completed successfully.${NC}"
    return 0
}

install_watchdog_units() {
    [[ -x "$HASHEM_BIN" ]] || { cp "$0" "$HASHEM_BIN" 2>/dev/null && chmod +x "$HASHEM_BIN"; } || true
    cat << 'EOF' > /etc/systemd/system/hashem-watchdog.service
[Unit]
Description=Hashem Watchdog and Scheduled Backup Tick
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/hashem watchdog tick
EOF

    cat << 'EOF' > /etc/systemd/system/hashem-watchdog.timer
[Unit]
Description=Run Hashem Watchdog every minute
After=network.target

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
Persistent=true

[Install]
WantedBy=timers.target
EOF

    systemctl daemon-reload
}

watchdog_on() {
    init_watchdog_json
    install_watchdog_units
    systemctl enable --now hashem-watchdog.timer >/dev/null 2>&1
    python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["enabled"] = True
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null || true
    echo -e "${GREEN}[OK] Watchdog enabled (systemd timer active, checks every 1 min).${NC}"
}

# watchdog_timer_ensure installs and starts the 1-minute timer. It drives more
# than the down-alerts: scheduled backups, scheduled tunnel restarts and
# Auto-Pool all run from watchdog_tick, each with its own on/off setting.
watchdog_timer_ensure() {
    install_watchdog_units
    systemctl enable --now hashem-watchdog.timer >/dev/null 2>&1 || true
}

# watchdog_off turns off the down-alerts only (M6). Stopping the timer here
# also silently stopped scheduled backups, scheduled restarts and Auto-Pool.
watchdog_off() {
    init_watchdog_json
    watchdog_timer_ensure
    python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["enabled"] = False
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null || true
    echo -e "${YELLOW}[*] Watchdog alerts disabled (the timer keeps running scheduled backups/restarts and Auto-Pool).${NC}"
}

watchdog_status_full() {
    init_watchdog_json
    echo -e "${CYAN}==========================================================${NC}"
    echo -e "${CYAN}                 Hashem Watchdog Status                   ${NC}"
    echo -e "${CYAN}==========================================================${NC}"

    local INFO
    INFO=$(python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    en = "Enabled" if d.get("enabled", False) else "Disabled"
    tok = d.get("tg_bot_token", "").strip()
    if tok:
        masked = tok[:6] + "..." + tok[-4:] if len(tok) > 10 else "******"
    else:
        masked = "(not configured)"
    cid = str(d.get("tg_chat_id", "")) or "(not configured)"
    route = d.get("tg_route", "auto")
    port = str(d.get("tg_tunnel_port", 0))
    fails = str(d.get("consec_fails", 0))
    thresh = str(d.get("fail_threshold", 2))
    last_c = d.get("last_check", "") or "(none yet)"
    last_a = d.get("last_alert", "") or "(none)"
    be = int(d.get("backup_every_hours", 0))
    bd = d.get("backup_daily_at", "")
    if be > 0:
        sched = f"Every {be} hours"
    elif bd:
        sched = f"Daily at {bd}"
    else:
        sched = "Disabled"
    print(f"{en}\t{masked}\t{cid}\t{route}\t{port}\t{fails}\t{thresh}\t{last_c}\t{last_a}\t{sched}")
except Exception as e:
    print(f"Error\t-\t-\t-\t-\t0\t2\t-\t-\tDisabled")
' 2>/dev/null)

    local EN TOK CID ROUTE PORT FAILS THRESH LAST_C LAST_A SCHED
    IFS=$'\t' read -r EN TOK CID ROUTE PORT FAILS THRESH LAST_C LAST_A SCHED <<< "$INFO"

    local TIMER_ACTIVE="inactive"
    if systemctl is-active --quiet hashem-watchdog.timer 2>/dev/null; then
        TIMER_ACTIVE="active (every 1 min)"
    fi

    echo -e "Watchdog State:     ${CYAN}${EN}${NC} (systemd timer: ${TIMER_ACTIVE})"
    echo -e "Consecutive Fails:  ${FAILS} / ${THRESH}"
    echo -e "Last Check:         ${LAST_C}"
    echo -e "Last Alert:         ${LAST_A}"
    echo ""
    echo -e "${YELLOW}── Telegram Alerts ──${NC}"
    echo -e "Bot Token:          ${TOK}"
    echo -e "Chat ID:            ${CID}"
    if [[ "$ROUTE" == "tunnel" ]]; then
        echo -e "Route:              tunnel (SOCKS5 127.0.0.1:${PORT})"
    else
        echo -e "Route:              direct"
    fi
    echo ""
    echo -e "${YELLOW}── Backup Schedule & Files ──${NC}"
    echo -e "Schedule:           ${SCHED}"
    local BC=0
    if [[ -d "$BACKUP_DIR" ]]; then
        BC=$(ls -1 "$BACKUP_DIR"/hashem-backup-*.enc 2>/dev/null | wc -l)
    fi
    echo -e "Stored Backups:     ${BC} in ${BACKUP_DIR}"
    if [[ "$BC" -gt 0 ]]; then
        ls -lh "$BACKUP_DIR"/hashem-backup-*.enc 2>/dev/null | awk '{print "  " $9 " (" $5 ", " $6 " " $7 " " $8 ")"}' | tail -n 5
    fi
    echo ""
    echo -e "${YELLOW}── Live Health Check ──${NC}"
    watchdog_check
    echo -e "${CYAN}==========================================================${NC}"
}

find_live_proxy_ports() {
    local PORTS=()
    if [[ -f /etc/frp/frpc.toml ]]; then
        while read -r p; do
            [[ -n "$p" ]] && PORTS+=("$p")
        done < <(grep -E '^(remotePort|localPort)\s*=' /etc/frp/frpc.toml 2>/dev/null | awk -F= '{print $2}' | tr -d ' "')
    fi
    local f
    for f in /etc/frp/frps*.toml; do
        [[ -f "$f" ]] || continue
        while read -r p; do
            [[ -n "$p" ]] && PORTS+=("$p")
        done < <(grep -E '^(remotePort|localPort)\s*=' "$f" 2>/dev/null | awk -F= '{print $2}' | tr -d ' "')
    done
    if [[ -f "$PEERS_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        while read -r p; do
            [[ -n "$p" ]] && PORTS+=("$p")
        done < <(python3 -c '
import json
try:
    with open("'"$PEERS_FILE"'") as f:
        d = json.load(f)
        for peer in d.get("peers", []):
            for port in peer.get("ports", []):
                print(port)
except Exception:
    pass
' 2>/dev/null)
    fi
    if [[ ${#PORTS[@]} -gt 0 ]]; then
        printf "%s\n" "${PORTS[@]}" | sort -n -u
    fi
}

menu_watchdog() {
    ui_pro watchdog Watchdog || return 0
    while true; do
        init_watchdog_json
        local W_EN
        W_EN=$(python3 -c '
import json
try:
    with open("'"$WATCHDOG_FILE"'") as f:
        print("ENABLED" if json.load(f).get("enabled", False) else "DISABLED")
except Exception:
    print("DISABLED")
' 2>/dev/null)
        local W_INFO SUBOPT
        if [[ "$W_EN" == "ENABLED" ]]; then
            W_INFO="Watchdog: ${GREEN}on${NC} (checks every minute)"
        else
            W_INFO="Watchdog: off"
        fi
        ui_menu SUBOPT "Watchdog" "$W_INFO" \
            "1|Turn $([[ "$W_EN" == "ENABLED" ]] && echo off || echo on)|Checks the tunnel every minute and repairs it." \
            "2|Telegram bot|Bot token and chat id for alerts." \
            "3|Send a test alert|Checks the Telegram settings." \
            "4|Alert route|Send alerts directly or through the tunnel (SOCKS port)." \
            "5|Back up now|Encrypted snapshot of the configs." \
            "6|Backup schedule|Every N hours or daily at a time." \
            "7|Restore a backup|Pick a stored snapshot." \
            "8|Full status|Watchdog state and stored backups."
        [[ "$SUBOPT" != "0" ]] && ui_page "Watchdog"
        case "$SUBOPT" in
            1)
                if [[ "$W_EN" == "ENABLED" ]]; then
                    watchdog_off
                else
                    watchdog_on
                fi
                ui_pause
                ;;
            2)
                echo -e "\n${CYAN}── Configure Telegram Alerts ──${NC}"
                read -p "Enter Telegram Bot Token: " INPUT_TOKEN
                read -p "Enter Telegram Chat ID: " INPUT_CID
                if [[ -n "$INPUT_TOKEN" || -n "$INPUT_CID" ]]; then
                    python3 - "$WATCHDOG_FILE" "$INPUT_TOKEN" "$INPUT_CID" <<'PY' 2>/dev/null
import json, os, sys
path, tok, cid = sys.argv[1], sys.argv[2].strip(), sys.argv[3].strip()
try:
    with open(path) as f:
        d = json.load(f)
    if tok:
        d["tg_bot_token"] = tok
    if cid:
        d["tg_chat_id"] = cid
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception as e:
    print(e)
PY
                    echo -e "${GREEN}[OK] Telegram settings saved.${NC}"
                else
                    echo -e "${YELLOW}[*] No changes made.${NC}"
                fi
                ui_pause
                ;;
            3)
                watchdog_test
                ui_pause
                ;;
            4)
                echo -e "\n${CYAN}── Telegram Delivery Route ──${NC}"
                echo "  1) Direct only"
                echo "  2) Via Tunnel (SOCKS5 through tunnel port)"
                echo "  3) Automatic (direct, then through this server's tunnels)"
                read -p "Choose route [1-3]: " ROUTE_CHOICE
                if [[ "$ROUTE_CHOICE" == "1" || "$ROUTE_CHOICE" == "3" ]]; then
                    local ROUTE_NAME=direct
                    [[ "$ROUTE_CHOICE" == "3" ]] && ROUTE_NAME=auto
                    python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["tg_route"] = "'"$ROUTE_NAME"'"
    d["tg_one_bot"] = True
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                    echo -e "${GREEN}[OK] Route set to ${ROUTE_NAME}.${NC}"
                elif [[ "$ROUTE_CHOICE" == "2" ]]; then
                    local PORTS=()
                    mapfile -t PORTS < <(find_live_proxy_ports)
                    local CHOSEN_PORT=0
                    if [[ ${#PORTS[@]} -gt 0 ]]; then
                        echo -e "\nDetected live tunnel ports:"
                        local idx=1
                        for p in "${PORTS[@]}"; do
                            echo "  $idx) Port $p"
                            ((idx++))
                        done
                        echo "  $idx) Enter custom port manually"
                        read -p "Select port [1-$idx]: " PIDX
                        if [[ "$PIDX" =~ ^[0-9]+$ ]] && (( PIDX >= 1 && PIDX < idx )); then
                            CHOSEN_PORT="${PORTS[$((PIDX-1))]}"
                        else
                            read -p "Enter SOCKS5 tunnel port (1-65535): " CHOSEN_PORT
                        fi
                    else
                        read -p "Enter SOCKS5 tunnel port (1-65535): " CHOSEN_PORT
                    fi
                    if is_valid_port "$CHOSEN_PORT"; then
                        python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["tg_route"] = "tunnel"
    d["tg_tunnel_port"] = int("'"$CHOSEN_PORT"'")
    d.pop("tg_tunnel_id", None)  # a port typed here replaces a tunnel the panel picked
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                        echo -e "${GREEN}[OK] Route set to Tunnel (127.0.0.1:${CHOSEN_PORT}).${NC}"
                    else
                        echo -e "${RED}[!] Invalid port number.${NC}"
                    fi
                fi
                ui_pause
                ;;
            5)
                echo -e "\n${CYAN}── Creating Encrypted Backup ──${NC}"
                backup_now
                ui_pause
                ;;
            6)
                echo -e "\n${CYAN}── Schedule Encrypted Backup ──${NC}"
                echo "  1) Every N hours"
                echo "  2) Daily at fixed time (HH:MM)"
                echo "  3) Disable scheduled backups"
                read -p "Select schedule mode [1-3]: " S_CHOICE
                case "$S_CHOICE" in
                    1)
                        read -p "Enter interval in hours (e.g. 6): " N_HOURS
                        if [[ "$N_HOURS" =~ ^[0-9]+$ ]] && (( N_HOURS >= 1 && N_HOURS <= 168 )); then
                            python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["backup_every_hours"] = int("'"$N_HOURS"'")
    d["backup_daily_at"] = ""
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                            echo -e "${GREEN}[OK] Backup scheduled every ${N_HOURS} hours.${NC}"
                        else
                            echo -e "${RED}[!] Invalid hours (must be 1-168).${NC}"
                        fi
                        ;;
                    2)
                        read -p "Enter daily time in 24h format HH:MM (e.g. 03:00): " DAILY_T
                        if [[ "$DAILY_T" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
                            python3 -c '
import json
path = "'"$WATCHDOG_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    d["backup_every_hours"] = 0
    d["backup_daily_at"] = "'"$DAILY_T"'"
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    import os
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
' 2>/dev/null
                            echo -e "${GREEN}[OK] Backup scheduled daily at ${DAILY_T}.${NC}"
                        else
                            echo -e "${RED}[!] Invalid time format (use HH:MM e.g. 03:00).${NC}"
                        fi
                        ;;
                    3)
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
                        ;;
                    *)
                        echo -e "${RED}[!] Invalid option.${NC}"
                        ;;
                esac
                ui_pause
                ;;
            7)
                echo -e "\n${CYAN}── Restore Backup ──${NC}"
                local BAKS=()
                if [[ -d "$BACKUP_DIR" ]]; then
                    mapfile -t BAKS < <(ls -1t "$BACKUP_DIR"/hashem-backup-*.enc 2>/dev/null)
                fi
                if [[ ${#BAKS[@]} -eq 0 ]]; then
                    echo -e "${YELLOW}[!] No backups found in ${BACKUP_DIR}.${NC}"
                    read -p "Enter full path to backup file manually (or Enter to cancel): " MAN_FILE
                    if [[ -n "$MAN_FILE" ]]; then
                        backup_restore "$MAN_FILE"
                    fi
                else
                    echo "Available backups:"
                    local bidx=1
                    for b in "${BAKS[@]}"; do
                        local bsz
                        bsz=$(du -h "$b" 2>/dev/null | cut -f1)
                        echo "  $bidx) $(basename "$b") ($bsz)"
                        ((bidx++))
                    done
                    read -p "Select backup to restore [1-$((bidx-1))]: " PICK_B
                    if [[ "$PICK_B" =~ ^[0-9]+$ ]] && (( PICK_B >= 1 && PICK_B < bidx )); then
                        local SELECTED="${BAKS[$((PICK_B-1))]}"
                        read -p "Restore $(basename "$SELECTED")? Current configs will be overwritten and services restarted. (y/N): " CONFIRM_R
                        if [[ "$CONFIRM_R" =~ ^[Yy]$ ]]; then
                            backup_restore "$SELECTED"
                        else
                            echo -e "${YELLOW}[*] Restore cancelled.${NC}"
                        fi
                    else
                        echo -e "${RED}[!] Invalid choice.${NC}"
                    fi
                fi
                ui_pause
                ;;
            8)
                watchdog_status_full
                ui_pause
                ;;
            0)
                return 0
                ;;
            *)
                echo -e "${RED}[!] Invalid option.${NC}"
                sleep 1
                ;;
        esac
    done
}

# hashem autopilot [status | on [-down N] [-cooldown N] [-per-day N] [-no-path-test] | off]
# Autopilot lives in the panel (autopilot.go): this only sets it. Turning it
# on is Hashem Pro, as in the panel; status and off never ask.
cli_autopilot() {
    local SUB="${1:-status}"
    shift || true
    local bin="${PANEL_BIN:-/usr/local/bin/gre-panel}"
    [[ -x "$bin" ]] || { echo -e "${RED}[!] The panel is not installed: Autopilot is part of it.${NC}"; return 1; }
    case "$SUB" in
        on|enable) pro_ok autopilot Autopilot || return 1; "$bin" autopilot on "$@" ;;
        off|disable) "$bin" autopilot off ;;
        status) "$bin" autopilot status ;;
        *) echo "Usage: hashem autopilot [status | on [-down 5] [-cooldown 30] [-per-day 6] [-no-path-test] | off]"; return 2 ;;
    esac
}

