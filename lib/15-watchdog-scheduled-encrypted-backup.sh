# ---- Watchdog & Scheduled Encrypted Backup ----
init_watchdog_json() {
    mkdir -p "$PANEL_CONFIG_DIR"
    if [[ ! -f "$WATCHDOG_FILE" ]]; then
        cat << 'EOF' > "$WATCHDOG_FILE"
{
  "enabled": false,
  "interval_sec": 60,
  "fail_threshold": 2,
  "auto_restart": false,
  "restart_every_hours": 0,
  "last_restart": 0,
  "last_restart_date": "",
  "tg_bot_token": "",
  "tg_chat_id": "",
  "tg_route": "auto",
  "tg_tunnel_port": 0,
  "backup_every_hours": 0,
  "backup_daily_at": "",
  "last_check": "",
  "consec_fails": 0,
  "last_alert": ""
}
EOF
        chmod 600 "$WATCHDOG_FILE" 2>/dev/null || true
    fi
}

watchdog_get_peer_gre() {
    local PEER=""
    if ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
        local INNER
        INNER=$(ip -4 addr show dev "$TUNNEL_NAME" 2>/dev/null | awk '/inet / {print $2}' | cut -d/ -f1 | head -n1)
        if [[ -n "$INNER" ]]; then
            PEER=$(gre_other_end "$INNER")
        fi
    fi
    if [[ -z "$PEER" && -f "$PEERS_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        PEER=$(python3 -c '
import json
try:
    with open("'"$PEERS_FILE"'") as f:
        d = json.load(f)
        peers = d.get("peers", [])
        if peers and "peer_gre" in peers[0]:
            print(peers[0]["peer_gre"])
except Exception:
    pass
' 2>/dev/null)
    fi
    echo "$PEER"
}

# backhaul_session_ok <unit>: 0 unless the newest control-channel outcome in the
# unit's journal is a failure. Backhaul restarts itself internally, so the unit
# stays "active" across a dead session; the journal is the only signal.
backhaul_session_ok() {
    local unit="$1" line
    while IFS= read -r line; do
        case "${line,,}" in
            *"control channel established successfully"*|*"control channel successfully established"*) return 0 ;;
            *"failed to receive control channel response"*|*"invalid security token"*|*"failed to read from control channel"*|*"neither server nor client configuration"*) return 1 ;;
            # transport mismatch (tcp vs tcpmux, ws vs wsmux): "established", but no data
            *"failed to resolve remote port: invalid port format"*|*"unexpected response from channel"*|*"invalid signal received for channel"*|*"control channel dialer: unexpected eof"*) return 1 ;;
        esac
    done < <(journalctl -u "$unit" -n 80 --no-pager 2>/dev/null | tac)
    return 0
}

watchdog_check() {
    init_watchdog_json
    local PEER_GRE
    PEER_GRE=$(watchdog_get_peer_gre)
    local GRE_OK=0 GRE_ICMP=0
    if [[ -n "$PEER_GRE" ]]; then
        if ping -c 1 -W 2 "$PEER_GRE" >/dev/null 2>&1; then
            GRE_OK=1; GRE_ICMP=1
        elif ss -tn state established 2>/dev/null | grep -qF "$PEER_GRE"; then
            GRE_OK=1
        elif nc -z -w 2 "$PEER_GRE" 22 >/dev/null 2>&1 || nc -z -w 2 "$PEER_GRE" 7777 >/dev/null 2>&1 || nc -z -w 2 "$PEER_GRE" 5201 >/dev/null 2>&1; then
            GRE_OK=1
        elif [[ "$PEER_GRE" =~ ^[0-9a-fA-F.:]+$ ]] && { timeout 2 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$PEER_GRE" 22 >/dev/null 2>&1 || timeout 2 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$PEER_GRE" 7777 >/dev/null 2>&1; }; then
            GRE_OK=1
        fi
    fi

    local FRP_NAME=""
    local FRP_OK=0
    local BH_UNIT=""
    if systemctl is-active --quiet backhaul-client 2>/dev/null; then
        BH_UNIT="backhaul-client"
    elif systemctl is-active --quiet backhaul-server 2>/dev/null; then
        BH_UNIT="backhaul-server"
    else
        # an Iran hub whose tunnels are all added peers: backhaul-server-N
        BH_UNIT=$(systemctl list-units --type=service --state=active --plain --no-legend 'backhaul-server-*' 2>/dev/null | awk 'NR==1 {sub(/\.service$/, "", $1); print $1}')
    fi
    if [[ -n "$BH_UNIT" ]] && ! systemctl is-active --quiet frpc 2>/dev/null && ! systemctl is-active --quiet frps 2>/dev/null; then
        # Backhaul engine: unit state alone is not enough, check the session
        FRP_NAME="$BH_UNIT"
        if backhaul_session_ok "$BH_UNIT"; then
            FRP_OK=1
            # A healthy session proves the link on either side, even if ICMP is
            # filtered or the client fell back to the public IP; and Backhaul
            # without GRE has no GRE to ping (the Iran side was always "down").
            GRE_OK=1
        fi
    elif [[ -f /etc/frp/frpc.toml ]] || systemctl list-unit-files 2>/dev/null | grep -q "^frpc\.service"; then
        FRP_NAME="frpc"
        systemctl is-active --quiet frpc 2>/dev/null && FRP_OK=1
    elif [[ -f /etc/frp/frps.toml ]] || systemctl list-unit-files 2>/dev/null | grep -q "^frps\.service"; then
        FRP_NAME="frps"
        systemctl is-active --quiet frps 2>/dev/null && FRP_OK=1
    else
        if systemctl list-units --type=service 2>/dev/null | grep -q 'frps'; then
            FRP_NAME="frps"
            # list-units also lists failed units: only a running one is "ok"
            systemctl list-units --type=service --state=active --plain --no-legend 'frps*' 2>/dev/null | grep -q . && FRP_OK=1
        fi
    fi

    # Foreign spoke resilience: if GRE ICMP ping fails (datacenter firewall/filtering or relay),
    # but frpc is active AND holds established TCP sockets to the FRP control/reverse port,
    # the transport is alive and passing traffic — do NOT trigger false-down restart loops.
    # The port comes from frpc.toml (L19): the old hardcoded 4773x/7000 also
    # matched unrelated connections and missed custom control ports.
    if [[ $GRE_OK -eq 0 && "$FRP_NAME" == "frpc" && $FRP_OK -eq 1 ]]; then
        local _sp
        _sp=$(autopool_live_toml_int "${CONFIG_DIR}/frpc.toml" serverPort 2>/dev/null)
        if [[ "$_sp" =~ ^[0-9]+$ ]] && [[ -n "$(ss -Htn state established "( dport = :${_sp} )" 2>/dev/null)" ]]; then
            GRE_OK=1
        fi
    fi

    if [[ $GRE_OK -eq 0 && "$FRP_NAME" == "frpc" && $FRP_OK -eq 1 ]]; then
        local _da _dp
        _da=$(dial_current_addr frp 2>/dev/null); _dp=$(dial_current_port frp 2>/dev/null)
        if [[ -n "$_da" && -n "$_dp" ]] && dial_connected "$_da" "$_dp"; then
            GRE_OK=1
        fi
    fi

    # Iran hub: the same rule for frps. A client that holds a session on the
    # control port, over GRE or over the public IP, is the proof the link works;
    # an unanswered ping alone (ICMP dropped inside GRE) must not read as down.
    if [[ $GRE_OK -eq 0 && "$FRP_NAME" == "frps" && $FRP_OK -eq 1 ]]; then
        local _bp
        _bp=$(autopool_live_toml_int "${CONFIG_DIR}/frps.toml" bindPort 2>/dev/null)
        if [[ "$_bp" =~ ^[0-9]+$ ]] && [[ -n "$(ss -Htn state established "( sport = :${_bp} )" 2>/dev/null)" ]]; then
            GRE_OK=1
        fi
    fi

    # Any side: a GRE interface that is receiving packets is carrying traffic
    # (TCP passes inside GRE while ICMP is dropped), the same test the restart
    # path uses before it would touch the interface.
    if [[ $GRE_OK -eq 0 && -n "$PEER_GRE" ]] && gre_if_healthy "$TUNNEL_NAME"; then
        GRE_OK=1
    fi

    local FAILS=0
    if [[ -f "$WATCHDOG_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        FAILS=$(python3 -c '
import json
try:
    with open("'"$WATCHDOG_FILE"'") as f:
        print(int(json.load(f).get("consec_fails", 0)))
except Exception:
    print(0)
' 2>/dev/null || echo 0)
    fi

    local STATUS="down"
    local DETAIL=""
    if [[ $GRE_OK -eq 1 && $FRP_OK -eq 1 ]]; then
        STATUS="up"
        if [[ "$FRP_NAME" == backhaul-* ]]; then
            DETAIL="Backhaul ${FRP_NAME} session up"
        else
            if [[ $GRE_ICMP -eq 1 ]]; then
                DETAIL="GRE ping OK ($PEER_GRE), ${FRP_NAME:-FRP} active"
            else
                DETAIL="GRE carries traffic (ping filtered), ${FRP_NAME:-FRP} active"
            fi
        fi
    else
        local ERR_PARTS=()
        if [[ $GRE_OK -ne 1 ]]; then
            if [[ -z "$PEER_GRE" ]]; then
                ERR_PARTS+=("GRE interface missing/down")
            else
                ERR_PARTS+=("GRE ping $PEER_GRE failed")
            fi
        fi
        if [[ $FRP_OK -ne 1 ]]; then
            if [[ "$FRP_NAME" == backhaul-* ]]; then ERR_PARTS+=("Backhaul ${FRP_NAME} session down"); else ERR_PARTS+=("FRP ${FRP_NAME:-service} inactive"); fi
        fi
        DETAIL=$(IFS="; "; echo "${ERR_PARTS[*]}")
    fi

    # IPv6 GRE Forward links: a tunnel carried by one counts as up when its
    # link answers (its own carrier is expected to be down then), and a link
    # that does not answer makes the status down.
    local G6L G6BAD=() G6MAIN=""
    while read -r G6L; do
        [[ "$G6L" == G6\ * ]] || continue
        local G6ID G6T G6U G6P
        G6ID=$(sed -n 's/.* id=\([0-9]*\).*/\1/p' <<<"$G6L")
        G6T=$(sed -n 's/.* tunnel=\([0-9]*\).*/\1/p' <<<"$G6L")
        G6U=$(sed -n 's/.* unit=\([a-z]*\).*/\1/p' <<<"$G6L")
        G6P=$(sed -n 's/.* ping=\([a-z]*\).*/\1/p' <<<"$G6L")
        if [[ "$G6U" == active && "$G6P" == ok ]]; then
            [[ "$G6T" == 1 ]] && G6MAIN="$G6ID"
        else
            G6BAD+=("IPv6 GRE Forward link $G6ID: service $G6U, ping $G6P")
        fi
    done < <(g6fwd_watch)
    if [[ -n "$G6MAIN" && "$STATUS" != up ]]; then
        STATUS="up"
        DETAIL="carried by IPv6 GRE Forward link $G6MAIN (ping OK); its own carrier: ${DETAIL:-down}"
    fi
    if (( ${#G6BAD[@]} )); then
        STATUS="down"
        DETAIL="${DETAIL:+$DETAIL; }$(IFS="; "; echo "${G6BAD[*]}")"
    fi

    echo "WATCHDOG status=$STATUS fails=$FAILS detail=$DETAIL"
    return 0
}

# tg_tunnel_host PORT: the address a tunnel port listens on. 127.0.0.1 when it
# listens on loopback or every address; else the address it is bound to (a
# cluster hub binds its tunnel ports to 169.254.77.N, never to 127.0.0.1).
tg_tunnel_host() {
    local port="$1" a best=""
    while read -r a; do
        a="${a%:*}"; a="${a#[}"; a="${a%]}"
        case "$a" in
            "*"|0.0.0.0|::|127.*) echo "127.0.0.1"; return 0 ;;
        esac
        [[ "$a" == *:* ]] && a="[${a}]"
        [[ -z "$best" ]] && best="$a"
    done < <(ss -H -ltn "sport = :${port}" 2>/dev/null | awk '{print $4}')
    echo "${best:-127.0.0.1}"
}

# tg_bridge_ports: the panel's loopback bridges to its tunnels (17080 + the
# tunnel's number; tunnel_egress.go), the ones that listen now.
tg_bridge_ports() {
    ss -H -ltn 2>/dev/null | awk '{print $4}' | sed -n 's/^127\.0\.0\.1:\(17\(0[89]\|1[0-9]\|2[0-7]\)[0-9]\|17280\)$/\1/p' | sort -n | head -n 4
}

# watchdog_send TEXT: one Telegram bot for the panel and the watchdog. The
# message goes to every account paired with the bot (telegram_bot.json) that
# did not mute alerts, and to the extra chat (tg_chat_id) when one is set.
watchdog_send() {
    local TEXT="$1"
    [[ -z "$TEXT" ]] && return 1
    init_watchdog_json

    local CFG BOT=0
    pro_ok telegram_bot "Telegram bot" >/dev/null 2>&1 && BOT=1
    CFG=$(BOT="$BOT" BOT_FILE="$(dirname "$WATCHDOG_FILE")/telegram_bot.json" python3 -c '
import json, os
try:
    with open("'"$WATCHDOG_FILE"'") as f:
        d = json.load(f)
except Exception:
    d = {}
try:
    with open(os.environ["BOT_FILE"]) as f:
        b = json.load(f)
except Exception:
    b = {}
tok = str(d.get("tg_bot_token") or "").strip() or str(b.get("token") or "").strip()
ids = []
for cid in [d.get("tg_chat_id")] + ([u.get("id") for u in b.get("users") or [] if not u.get("mute")] if os.environ["BOT"] == "1" and b.get("enabled") else []):
    cid = str(cid or "").strip()
    if cid and cid not in ids:
        ids.append(cid)
route = str(d.get("tg_route") or "auto").strip()
port = str(d.get("tg_tunnel_port") or 0)
print("|".join([tok or "-", ",".join(ids) or "-", route, port]))
' 2>/dev/null)

    local TG_TOKEN TG_CHATS TG_ROUTE TG_PORT
    IFS='|' read -r TG_TOKEN TG_CHATS TG_ROUTE TG_PORT <<< "$CFG"

    if [[ -z "$TG_TOKEN" || "$TG_TOKEN" == "-" || -z "$TG_CHATS" || "$TG_CHATS" == "-" ]]; then
        echo -e "${YELLOW}[!] Telegram is not set up: set a bot token and pair an account (panel: Settings, Telegram bot), or set a chat ID in ${WATCHDOG_FILE}.${NC}" >&2
        return 1
    fi

    local HOST
    HOST="$(hostname 2>/dev/null || echo 'server')"
    local FULL_MSG="[Hashem ${HOST}] ${TEXT}"

    # the ways to Telegram, in order ("direct" or a SOCKS5 port on this server)
    local -a WAYS=(direct)
    local p
    if [[ "$TG_ROUTE" == "tunnel" ]]; then
        if [[ -z "$TG_PORT" || "$TG_PORT" -le 0 ]]; then
            echo -e "${RED}[!] Telegram route is set to tunnel but tunnel port is not configured.${NC}" >&2
            return 1
        fi
        WAYS=("$TG_PORT" direct)   # the tunnel may be the one that is down
    elif [[ "$TG_ROUTE" != "direct" ]]; then
        for p in $(tg_bridge_ports); do WAYS+=("$p"); done
    fi

    local CHAT WAY CURL_OUT RET SENT=0 LAST_OUT="" LAST_RET=0
    local -a CURL_ARGS CHATS
    IFS=',' read -r -a CHATS <<< "$TG_CHATS"
    for CHAT in "${CHATS[@]}"; do
        for WAY in "${WAYS[@]}"; do
            # no -f: for a 4xx Telegram's reason ("Unauthorized", "chat not found") is in the body
            # pass URL via stdin (-K -) so the bot token never appears in ps argv
            CURL_ARGS=(-sS --connect-timeout 7 --max-time 15)
            [[ "$WAY" != "direct" ]] && CURL_ARGS=(-sS --max-time 20 --socks5-hostname "$(tg_tunnel_host "$WAY"):${WAY}")
            CURL_OUT=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TG_TOKEN" | curl "${CURL_ARGS[@]}" -K - -d "chat_id=${CHAT}" --data-urlencode "text=${FULL_MSG}" 2>&1)
            RET=$?
            if [[ $RET -eq 0 ]] && grep -Eq '"ok" *: *(true|false)' <<<"$CURL_OUT"; then
                WAYS=("$WAY")   # Telegram answered: the other chats go the same way
                break
            fi
        done
        if [[ $RET -eq 0 ]] && grep -Eq '"ok" *: *true' <<<"$CURL_OUT"; then
            SENT=$((SENT + 1))
        else
            LAST_OUT="$CURL_OUT"; LAST_RET=$RET
            [[ $RET -ne 0 ]] && break   # not reached: it will not be for the others either
        fi
    done
    [[ $SENT -gt 0 ]] && return 0

    if [[ $LAST_RET -ne 0 ]]; then
        local REDACTED_ERR="${LAST_OUT//"$TG_TOKEN"/[REDACTED]}"
        echo -e "${RED}[!] Telegram send failed: ${REDACTED_ERR}${NC}" >&2
        return 1
    fi
    local WHY
    WHY=$(sed -n 's/.*"description" *: *"\([^"]*\)".*/\1/p' <<<"$LAST_OUT" | head -n1)
    echo -e "${RED}[!] Telegram said: ${WHY:-$LAST_OUT}${NC}" >&2
    return 1
}

watchdog_test() {
    echo -e "${CYAN}[*] Testing Telegram alerts...${NC}"
    if watchdog_send "✅ Hashem watchdog test OK"; then
        echo -e "${GREEN}[OK] Telegram test message sent successfully.${NC}"
        return 0
    else
        echo -e "${RED}[!] Telegram test message failed. Check token, chat ID, and route.${NC}"
        return 1
    fi
}

# gre_if_peer IF: the other end of the tunnel's inner /30 (or its "peer" address)
gre_if_peer() {
    local line inner a b c d
    line=$(ip -4 -o addr show dev "$1" 2>/dev/null | head -n1)
    [[ -n "$line" ]] || return 1
    if [[ "$line" =~ peer[[:space:]]+([0-9.]+) ]]; then echo "${BASH_REMATCH[1]}"; return 0; fi
    inner=$(awk '{for (i = 1; i < NF; i++) if ($i == "inet") {print $(i + 1); exit}}' <<< "$line" | cut -d/ -f1)
    IFS=. read -r a b c d <<< "$inner"
    [[ "$d" =~ ^[0-9]+$ ]] || return 1
    if (( d % 2 == 0 )); then echo "$a.$b.$c.$((d - 1))"; else echo "$a.$b.$c.$((d + 1))"; fi
}

# gre_if_healthy IF: 0 when the tunnel on IF works: its other end answers a
# ping, or (ICMP filtered) packets are arriving on it right now. Restarting
# its unit deletes and rebuilds the interface, which drops every connection
# bound to it, so a working one is left alone.
gre_if_healthy() {
    local ifc="$1" sys="${HASHEM_SYS_NET:-/sys/class/net}" peer rx1 rx2
    ip link show "$ifc" >/dev/null 2>&1 || return 1
    peer=$(gre_if_peer "$ifc")
    [[ -n "$peer" ]] && ping -c 1 -W 2 "$peer" >/dev/null 2>&1 && return 0
    rx1=$(cat "$sys/$ifc/statistics/rx_packets" 2>/dev/null) || return 1
    sleep "${GRE_HEALTH_WAIT:-1}"
    rx2=$(cat "$sys/$ifc/statistics/rx_packets" 2>/dev/null) || return 1
    [[ "$rx1" =~ ^[0-9]+$ && "$rx2" =~ ^[0-9]+$ ]] && (( rx2 > rx1 ))
}

# restart_all_lite [--broken-only]
# Without a flag (the Restart Tunnel Now button, `hashem restart-lite`): the
# GRE interfaces, and on a foreign server its engine too.
# --broken-only (the Watchdog: tunnel down, or the restart schedule): a GRE
# interface that works is not touched, on either side; on the Iran server an
# engine is restarted only when its unit has failed. A foreign server's
# engine is still restarted, which is what the schedule is for.
restart_all_lite() {
    local u ifc broken=0
    [[ "${1:-}" == "--broken-only" ]] && broken=1
    local dir="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"
    # On Iran Hub (frps services exist and frpc does not):
    # NEVER blindly restart listening frps server daemons! Listening frps instances
    # do not recover broken client routes by restarting; restarting frps severs all
    # active client/user sessions across ALL other healthy connected spokes simultaneously.
    # Only restart GRE tunnel interfaces on the hub.
    # an Iran hub: any relay unit (frps, frps-N, backhaul-server, backhaul-server-N).
    # Only frps.toml was looked at, so a hub whose first tunnel was removed or
    # whose tunnels are all Backhaul was taken for a foreign server and nothing
    # was restarted.
    local hub=0
    [[ -f "${CONFIG_DIR:-/etc/frp}/frps.toml" ]] && hub=1
    for u in "$dir"/frps.service "$dir"/frps-[0-9]*.service "$dir"/backhaul-server.service "$dir"/backhaul-server-[0-9]*.service; do
        [[ -f "$u" ]] && hub=1
    done
    if (( hub )); then
        for u in "$dir"/gre-t*.service; do   # gre-tunnel.service too: listing it again restarted it twice
            [[ -f "$u" ]] || continue
            ifc=$(basename "$u" .service)
            if (( broken )) && gre_if_healthy "$ifc"; then
                echo "watchdog: ${ifc} is carrying traffic, not restarted"
                continue
            fi
            systemctl restart "${ifc}.service" >/dev/null 2>&1
        done
        if (( broken )); then
            # a relay that is not running (failed, or stopped after a crash):
            # "is-failed" alone left a stopped one down for good
            # (an engine switch of the first tunnel stops the old engine and
            # leaves it enabled: frps and backhaul-server are never both
            # started, and a stopped one is left alone while the other runs)
            local base_on=""
            for u in frps backhaul-server; do
                systemctl is-active --quiet "$u" 2>/dev/null && base_on="$u"
            done
            for u in "$dir"/frps*.service "$dir"/backhaul-server*.service; do
                [[ -f "$u" ]] || continue
                u=$(basename "$u" .service)
                if systemctl is-failed --quiet "$u.service" 2>/dev/null; then
                    [[ -n "$base_on" && "$base_on" != "$u" && ( "$u" == frps || "$u" == backhaul-server ) ]] && continue
                    systemctl restart "$u.service" >/dev/null 2>&1
                    continue
                fi
                [[ "$u" == frps-wss* ]] && continue  # a WSS front: only when it failed
                systemctl is-active --quiet "$u.service" 2>/dev/null && continue
                systemctl is-enabled --quiet "$u.service" 2>/dev/null || continue
                [[ ( "$u" == frps || "$u" == backhaul-server ) && -n "$base_on" ]] && continue
                systemctl restart "$u.service" >/dev/null 2>&1
            done
        fi
        return 0
    fi

    # On foreign node (frpc client):
    local list=()
    for u in "$dir"/gre-tunnel.service "$dir"/frpc.service "$dir"/backhaul-client.service; do
        [[ -f "$u" ]] || continue
        if (( broken )) && [[ "$(basename "$u")" == gre-tunnel.service ]] && gre_if_healthy gre-tunnel; then
            echo "watchdog: gre-tunnel is carrying traffic, not restarted"
            continue
        fi
        list+=("$(basename "$u")")
    done
    for u in "${list[@]}"; do
        systemctl restart "$u" >/dev/null 2>&1
    done
    # the other Iran hubs this server serves (join-hub): their GRE interface
    # when it does not work, their client when it is not running. They were
    # never restarted, so a foreign server lost its second hub for good.
    if (( broken )); then
        for u in "$dir"/gre-h[0-9]*.service; do
            [[ -f "$u" ]] || continue
            ifc=$(basename "$u" .service)
            gre_if_healthy "$ifc" || systemctl restart "${ifc}.service" >/dev/null 2>&1
        done
        for u in "$dir"/frpc-h[0-9]*.service "$dir"/backhaul-client-h[0-9]*.service; do
            [[ -f "$u" ]] || continue
            systemctl is-active --quiet "$(basename "$u")" 2>/dev/null || systemctl restart "$(basename "$u")" >/dev/null 2>&1
        done
    fi
}


# watchdog_panel_watches: 0 while the panel watches the tunnels itself. It
# rewrites watchdog_panel.json at least every 30 s while it does.
watchdog_panel_watches() {
    local f="${PANEL_CONFIG_DIR}/watchdog_panel.json" at now
    [[ -f "$f" ]] || return 1
    systemctl is-active --quiet gre-panel 2>/dev/null || return 1
    at=$(sed -n 's/^[[:space:]]*"at":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$f" 2>/dev/null | head -n1)
    [[ "$at" =~ ^[0-9]+$ ]] || return 1
    now=$(date +%s)
    (( now - at <= 150 ))
}

watchdog_tick() {
    local LOCKFILE="/var/lock/hashem-watchdog.lock"
    mkdir -p /var/lock 2>/dev/null || true
    exec 200>"$LOCKFILE" 2>/dev/null || exec 200>/tmp/hashem-watchdog.lock
    if ! flock -n 200; then
        echo "watchdog_tick: another instance running, exiting"
        return 0
    fi

    init_watchdog_json
    dial_watch_tick 2>/dev/null || true
    autopool_tick 2>/dev/null || true

    local TICK_ACTION
    TICK_ACTION=$(python3 -c '
import json, time
try:
    with open("'"$WATCHDOG_FILE"'") as f:
        d = json.load(f)
    enabled = d.get("enabled", False)
    backup_every = int(d.get("backup_every_hours", 0))
    backup_daily = d.get("backup_daily_at", "").strip()
    last_backup = int(d.get("last_backup", 0))
    last_bdate = d.get("last_backup_date", "")
    restart_every = int(d.get("restart_every_hours", 0))
    last_restart = int(d.get("last_restart", 0))
    now = int(time.time())
    do_backup = False
    if backup_every > 0:
        if (now - last_backup) >= (backup_every * 3600):
            do_backup = True
    elif backup_daily:
        cur_hm = time.strftime("%H:%M")
        cur_date = time.strftime("%Y-%m-%d")
        if cur_hm == backup_daily and last_bdate != cur_date:
            do_backup = True
    do_restart = False
    if restart_every > 0:
        if (now - last_restart) >= (restart_every * 3600):
            do_restart = True
    print(f"{enabled} {do_backup} {do_restart}")
except Exception as e:
    print("False False False")
' 2>/dev/null)

    local IS_ENABLED="False"
    local DO_BACKUP="False"
    local DO_RESTART_SCHED="False"
    read -r IS_ENABLED DO_BACKUP DO_RESTART_SCHED <<< "$TICK_ACTION"

    if [[ "$IS_ENABLED" == "True" || "$IS_ENABLED" == "true" ]] && watchdog_panel_watches; then
        # the panel watches every tunnel of this Iran server itself (alerts
        # and restarts per tunnel): checking only the first one here too would
        # send a second, vaguer message
        IS_ENABLED="panel"
    fi
    if [[ "$IS_ENABLED" == "True" || "$IS_ENABLED" == "true" ]]; then
        local CHECK_OUT
        CHECK_OUT=$(watchdog_check)
        local STATUS DETAIL
        STATUS=$(echo "$CHECK_OUT" | sed -n 's/.*status=\([^ ]*\).*/\1/p')
        DETAIL=$(echo "$CHECK_OUT" | sed -n 's/.*detail=\(.*\)/\1/p')

        local DECISION
        DECISION=$(CHECK_STATUS="$STATUS" CHECK_DETAIL="$DETAIL" python3 -c '
import json, os, time

path = "'"$WATCHDOG_FILE"'"
st = os.environ.get("CHECK_STATUS", "down")
detail = os.environ.get("CHECK_DETAIL", "")
now = int(time.time())
now_str = time.strftime("%Y-%m-%d %H:%M:%S")

try:
    with open(path) as f:
        d = json.load(f)
except Exception:
    d = {"enabled": True, "fail_threshold": 2, "consec_fails": 0, "last_alert": ""}

threshold = int(d.get("fail_threshold", 2))
consec = int(d.get("consec_fails", 0))
last_alert = d.get("last_alert", "")
down_since = int(d.get("down_since", 0))

action = "NONE"

if st == "up":
    if last_alert == "down":
        down_min = max(1, int((now - down_since + 59) / 60))
        action = f"RECOVERED {down_min}"
        d["last_alert"] = "up"
        d["down_since"] = 0
    d["consec_fails"] = 0
else:
    consec += 1
    d["consec_fails"] = consec
    if consec >= threshold:
        if last_alert != "down":
            action = "DOWN"
            d["last_alert"] = "down"
            d["down_since"] = now
        elif consec % 2 == 0:
            action = "DOWN_RETRY"

d["last_check"] = now_str

tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(d, f, indent=2)
os.replace(tmp, path)
os.chmod(path, 0o600)
print(action)
' 2>/dev/null)

        local DO_RESTART
        DO_RESTART=$(python3 -c "import json; print(json.load(open('$WATCHDOG_FILE')).get('auto_restart', False))" 2>/dev/null || echo "False")
        if [[ "$DECISION" == DOWN* ]]; then
            if [[ "$DECISION" == "DOWN" ]]; then
                if [[ "$DO_RESTART" == "True" || "$DO_RESTART" == "true" ]]; then
                    watchdog_send "🔴 Tunnel DOWN: ${DETAIL} (attempting tunnel restart)" || true
                else
                    watchdog_send "🔴 Tunnel DOWN: ${DETAIL} (alert only, auto-restart disabled)" || true
                fi
            fi
            if [[ "$DO_RESTART" == "True" || "$DO_RESTART" == "true" ]]; then
                restart_all_lite --broken-only
            fi
        elif [[ "$DECISION" == RECOVERED* ]]; then
            local DMIN
            DMIN=$(echo "$DECISION" | awk '{print $2}')
            watchdog_send "🟢 Tunnel RECOVERED (was down ${DMIN}m)" || true
        fi
    fi

    if [[ "$DO_BACKUP" == "True" || "$DO_BACKUP" == "true" ]]; then
        if backup_now >/dev/null 2>&1; then
            python3 - "$WATCHDOG_FILE" <<'PY' 2>/dev/null || true
import json, os, sys, time
path = sys.argv[1]
try:
    with open(path) as f:
        d = json.load(f)
    d["last_backup"] = int(time.time())
    d["last_backup_date"] = time.strftime("%Y-%m-%d")
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
PY
        fi
    fi

    if [[ "$DO_RESTART_SCHED" == "True" || "$DO_RESTART_SCHED" == "true" ]]; then
        restart_all_lite --broken-only >/dev/null 2>&1 || true
        python3 - "$WATCHDOG_FILE" <<'PY' 2>/dev/null || true
import json, os, sys, time
path = sys.argv[1]
try:
    with open(path) as f:
        d = json.load(f)
    d["last_restart"] = int(time.time())
    d["last_restart_date"] = time.strftime("%Y-%m-%d %H:%M:%S")
    with open(path + ".tmp", "w") as f:
        json.dump(d, f, indent=2)
    os.replace(path + ".tmp", path)
    os.chmod(path, 0o600)
except Exception:
    pass
PY
    fi

    return 0
}

# backup_file_list: every config/unit worth restoring that exists on this host.
# BK_ROOT (default empty) prefixes all paths so tests can use a throwaway tree.
backup_file_list() {
    local r="${BK_ROOT:-}" f
    local -a pats=(
        "$r"/etc/frp/*.toml "$r"/etc/frp/dial.env
        "$r"/etc/backhaul/*.toml "$r"/etc/backhaul/udp/*.toml
        "$r"/etc/gre-panel/panel.json "$r"/etc/gre-panel/peers.json "$r"/etc/gre-panel/watchdog.json
        "$r"/etc/gre-panel/perf.json "$r"/etc/gre-panel/backup.key
        "$r"/etc/gre-panel/alerts.json "$r"/etc/gre-panel/carrier.json "$r"/etc/gre-panel/wss_carrier.json
        "$r"/etc/gre-panel/auto_pool.json "$r"/etc/gre-panel/peer_link.json "$r"/etc/gre-panel/setup.json
        "$r"/etc/gre-panel/rescue.json "$r"/etc/gre-panel/tls/*
        "$r"/etc/gre-panel/cluster.json "$r"/etc/gre-panel/sshfwd.json "$r"/etc/gre-panel/license.key
        "$r"/etc/gre-panel/sentinel.json "$r"/etc/gre-panel/update.json "$r"/etc/gre-panel/bagher/*.toml
        "$r"/etc/gre-panel/nodes.json "$r"/etc/gre-panel/node.json "$r"/etc/gre-panel/node.key
        "$r"/etc/gre-panel/customers.json "$r"/etc/gre-panel/customers/*
        "$r"/etc/gre-panel/xray.json "$r"/etc/gre-panel/xray/*
        "$r"/etc/gre-panel/g6fwd.json "$r"/etc/gre-panel/g6fwd/*
        "$r"/etc/gre-panel/spoof.json "$r"/etc/gre-panel/telegram_bot.json
        "$r"/etc/gre-panel/autopilot.json "$r"/etc/gre-panel/limits.json
        "$r"/etc/gre-panel/hubs.json "$r"/etc/gre-panel/first_tunnel.json "$r"/etc/gre-panel/tunnel_links.json
        "$r"/etc/gre-panel/gre6/*.env "$r"/etc/gre-panel/gre_mtu
        "$r"/etc/gre-panel/lb-binds "$r"/etc/gre-panel/lb-ports "$r"/etc/gre-panel/ufw.opened
        "$r"/etc/spoof/* "$r"/etc/wireguard/wg-spoof.conf
        "$r"/root/.ssh/hashem-fwd "$r"/root/.ssh/hashem-fwd.pub
        "$r"/etc/systemd/system/hashem-bagher*.service
        "$r"/etc/systemd/system/hashem-xray-*.service "$r"/etc/systemd/system/hashem-g6*.service
        "$r"/etc/systemd/system/spoof-core.service "$r"/etc/systemd/system/hashem-lb-net.service
        "$r"/etc/systemd/system/gre-*.service "$r"/etc/systemd/system/frps*.service
        "$r"/etc/systemd/system/frpc*.service "$r"/etc/systemd/system/backhaul-*.service
    )
    for f in "${pats[@]}"; do
        [[ -f "$f" ]] && echo "$f"
    done
}

# backup_listing_safe <listing-file>: 0 only if every entry stays inside the
# directories a backup may contain (no absolute paths, no "..", no links out).
backup_listing_safe() {
    local line
    while IFS= read -r line; do
        [[ -z "$line" ]] && continue
        case "$line" in
            /*|*..*) return 1 ;;
            etc/frp/*|etc/backhaul/*|etc/gre-panel/*|etc/systemd/system/*|etc/spoof/*|etc/wireguard/wg-spoof.conf|root/.ssh/hashem-fwd|root/.ssh/hashem-fwd.pub) ;;
            *) return 1 ;;
        esac
    done < "$1"
    return 0
}

# backup_archive_safe <tar.gz>: 0 only if every tar member is a plain regular
# file or directory (reject symlinks, hardlinks, FIFOs, device nodes).
backup_archive_safe() {
    local line
    while IFS= read -r line; do
        [[ -z "$line" ]] && continue
        case "$line" in
            -*|d*) ;;
            *) return 1 ;;
        esac
    done < <(tar -ztvf "$1" 2>/dev/null)
    return 0
}

