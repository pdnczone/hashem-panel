cli_perf() {
    local SUB="${1:-status}"
    # Hashem Pro, as in the panel. Settings already applied keep working: the
    # watchdog's Auto Pool tick and the update's re-apply call perf_apply and
    # autopool_tick directly.
    case "$SUB ${2:-}" in
        "autopool tick"|"pool "*|"-h "*|"--help "*|"help "*) ;;
        # tcpMux must match on both ends or FRP cannot log in (E-FRP-10 says
        # to run this, then apply): a fix for a free tunnel, not a speed
        # option. Apply only writes back what perf.json already holds.
        "tcpmux "*|"mux "*|"apply "*) ;;
        *) pro_ok performance Performance || return 1 ;;
    esac
    case "$SUB" in
        status)
            init_perf_json
            local ENC=$(perf_get_enc)
            local COMP=$(perf_get_comp)

            echo -e "\n${CYAN}==========================================================${NC}"
            echo -e "${CYAN}                 Performance Status                       ${NC}"
            echo -e "${CYAN}==========================================================${NC}"
            echo -e "Settings (/etc/gre-panel/perf.json):"
            echo -e "  Proxy Encryption:  $([[ "$ENC" == "1" ]] && echo -e "${GREEN}on${NC}" || echo -e "${YELLOW}off${NC}")"
            echo -e "  Proxy Compression: $([[ "$COMP" == "1" ]] && echo -e "${GREEN}on${NC}" || echo -e "${YELLOW}off${NC}")"
            local MUX_CFG=$(perf_get_tcpmux)
            echo -e "  TCP Multiplexing:  $([[ "$MUX_CFG" == "1" ]] && echo -e "${YELLOW}on (slower over GRE)${NC}" || { [[ "$MUX_CFG" == "0" ]] && echo -e "${GREEN}off (speed-first)${NC}" || echo -e "${CYAN}not set (live toml unchanged)${NC}"; })"
            local EP EM
            read -r EP EM <<< "$(pool_effective_values)"
            echo -e "  Auto Pool:         $([[ "$(perf_get_auto_pool)" == "1" ]] && echo -e "${GREEN}on${NC}" || echo -e "${YELLOW}off (manual)${NC}") — poolCount ${EP}, maxPoolCount ${EM}"
            local PP_CFG BW_CFG
            PP_CFG=$(perf_get_str proxy_protocol "")
            BW_CFG=$(perf_get_int bandwidth_limit_mb 0)
            echo -e "  PROXY protocol:    ${PP_CFG:-not set (setup value kept)}"
            echo -e "  Bandwidth limit:   $([[ "$BW_CFG" =~ ^[0-9]+$ && "$BW_CFG" -gt 0 ]] && echo "${BW_CFG} MB/s per proxy" || echo "none")"
            echo -e "  Health check:      $(grep -q '"health_check"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" 2>/dev/null && echo on || echo off)"
            echo -e "  Backhaul pool:     $(backhaul_pool_size) (connection_pool of the Backhaul client)"

            if [[ -n "${PERF_ENC:-}" || -n "${PERF_COMP:-}" ]]; then
                echo -e "${YELLOW}[!] Env overrides active: PERF_ENC=${PERF_ENC:-unset} PERF_COMP=${PERF_COMP:-unset}${NC}"
            fi

            echo ""
            echo -e "Live Tunnel Configuration:"
            local MATCH=1

            if [[ -f "${CONFIG_DIR}/frpc.toml" ]]; then
                local LIVE_ENC=0 LIVE_COMP=0
                grep -E -q '^[[:space:]]*transport\.useEncryption[[:space:]]*=[[:space:]]*true' "${CONFIG_DIR}/frpc.toml" && LIVE_ENC=1
                grep -E -q '^[[:space:]]*transport\.useCompression[[:space:]]*=[[:space:]]*true' "${CONFIG_DIR}/frpc.toml" && LIVE_COMP=1

                if [[ "$MUX_CFG" == "0" || "$MUX_CFG" == "1" ]]; then
                    local LIVE_MUX=1
                    grep -E -q '^[[:space:]]*transport\.tcpMux[[:space:]]*=[[:space:]]*false' "${CONFIG_DIR}/frpc.toml" && LIVE_MUX=0
                    echo -e "  Live TCP Multiplexing:  $([[ "$LIVE_MUX" == "1" ]] && echo "on" || echo "off") $([[ "$LIVE_MUX" == "$MUX_CFG" ]] && echo -e "${GREEN}[MATCH]${NC}" || echo -e "${RED}[MISMATCH]${NC}")"
                else
                    # unset: still show the live value (a missing tcpMux line means FRP's own default = on); must equal the hub's
                    grep -E -q '^[[:space:]]*transport\.tcpMux[[:space:]]*=[[:space:]]*false' "${CONFIG_DIR}/frpc.toml" \
                        && echo -e "  Live TCP Multiplexing:  off (must match the hub)" \
                        || echo -e "  Live TCP Multiplexing:  ${YELLOW}on${NC} (must match the hub; run: hashem perf tcpmux off on BOTH ends for max speed)"
                fi
                echo -e "  Role: Foreign client (frpc)"
                echo -e "  Live Proxy Encryption:  $([[ "$LIVE_ENC" == "1" ]] && echo "on" || echo "off") $([[ "$LIVE_ENC" == "$ENC" ]] && echo -e "${GREEN}[MATCH]${NC}" || echo -e "${RED}[MISMATCH]${NC}")"
                echo -e "  Live Proxy Compression: $([[ "$LIVE_COMP" == "1" ]] && echo "on" || echo "off") $([[ "$LIVE_COMP" == "$COMP" ]] && echo -e "${GREEN}[MATCH]${NC}" || echo -e "${RED}[MISMATCH]${NC}")"
                local LIVE_POOL; LIVE_POOL=$(autopool_live_toml_int "${CONFIG_DIR}/frpc.toml" transport.poolCount)
                echo -e "  Live poolCount:         ${LIVE_POOL:-unset}"
                # MATCH=0 inside $(...) is lost (subshell) - evaluate mismatches here instead
                [[ "$LIVE_ENC" == "$ENC" && "$LIVE_COMP" == "$COMP" ]] || MATCH=0
                [[ "$MUX_CFG" != "0" && "$MUX_CFG" != "1" ]] || [[ "$LIVE_MUX" == "$MUX_CFG" ]] || MATCH=0
            elif [[ -f "${CONFIG_DIR}/frps.toml" ]] || ls "${CONFIG_DIR}"/frps*.toml >/dev/null 2>&1; then
                local F
                if [[ "$MUX_CFG" == "0" || "$MUX_CFG" == "1" ]]; then
                    local LIVE_MUX=1
                    for F in "${CONFIG_DIR}"/frps*.toml; do
                        [[ -f "$F" ]] || continue
                        grep -E -q '^[[:space:]]*transport\.tcpMux[[:space:]]*=[[:space:]]*false' "$F" && LIVE_MUX=0
                    done
                    echo -e "  Live TCP Multiplexing:  $([[ "$LIVE_MUX" == "1" ]] && echo "on" || echo "off") $([[ "$LIVE_MUX" == "$MUX_CFG" ]] && echo -e "${GREEN}[MATCH]${NC}" || echo -e "${RED}[MISMATCH]${NC}")"
                else
                    local UNSET_MUX="off" F
                    for F in "${CONFIG_DIR}"/frps*.toml; do
                        [[ -f "$F" ]] || continue
                        grep -E -q '^[[:space:]]*transport\.tcpMux[[:space:]]*=[[:space:]]*false' "$F" || UNSET_MUX="on"
                    done
                    echo -e "  Live TCP Multiplexing:  ${UNSET_MUX} (must match every spoke; a missing line means FRP's default = on)"
                fi
                echo -e "  Role: Iran server (frps)"
                [[ "$MUX_CFG" != "0" && "$MUX_CFG" != "1" ]] || [[ "$LIVE_MUX" == "$MUX_CFG" ]] || MATCH=0
                echo -e "  (Proxy encryption & compression are client-side settings on Foreign VPS)"
            else
                echo -e "  No live tunnel configs found."
            fi

            echo ""
            if [[ "$MATCH" -eq 1 ]]; then
                echo -e "${GREEN}[OK] Live configuration matches effective settings.${NC}"
            else
                echo -e "${RED}[!] Live configuration does NOT match settings. Run 'hashem perf apply' to sync.${NC}"
            fi
            ;;
        enc)
            local VAL="${2:-}"
            case "$VAL" in
                on)  perf_set_val "proxy_encryption" "true" 1; echo -e "${GREEN}[OK] Proxy encryption set to 'on'. Run 'hashem perf apply' to apply and restart tunnels.${NC}" ;;
                off) perf_set_val "proxy_encryption" "false" 1; echo -e "${GREEN}[OK] Proxy encryption set to 'off'. Run 'hashem perf apply' to apply and restart tunnels.${NC}" ;;
                *)   echo -e "${RED}[!] Usage: hashem perf enc on|off${NC}"; return 1 ;;
            esac
            ;;
        comp)
            local VAL="${2:-}"
            case "$VAL" in
                on)  perf_set_val "proxy_compression" "true" 1; echo -e "${GREEN}[OK] Proxy compression set to 'on'. Run 'hashem perf apply' to apply and restart tunnels.${NC}" ;;
                off) perf_set_val "proxy_compression" "false" 1; echo -e "${GREEN}[OK] Proxy compression set to 'off'. Run 'hashem perf apply' to apply and restart tunnels.${NC}" ;;
                *)   echo -e "${RED}[!] Usage: hashem perf comp on|off${NC}"; return 1 ;;
            esac
            ;;
        tcpmux|mux)
            local VAL="${2:-}"
            case "$VAL" in
                on)  perf_set_val "tcp_mux" "true" 1; echo -e "${GREEN}[OK] TCP multiplexing set to 'on'. It MUST match on the Iran hub and every foreign spoke. Run 'hashem perf apply' on each server.${NC}" ;;
                off) perf_set_val "tcp_mux" "false" 1; echo -e "${GREEN}[OK] TCP multiplexing set to 'off' (speed-first). It MUST match on the Iran hub and every foreign spoke. Run 'hashem perf apply' on each server.${NC}" ;;
                *)   echo -e "${RED}[!] Usage: hashem perf tcpmux on|off${NC}"; return 1 ;;
            esac
            ;;
        autopool|auto-pool)
            local VAL="${2:-status}"
            case "$VAL" in
                on)  perf_set_val "auto_pool" "true" 1; echo -e "${GREEN}[OK] Auto Pool set to 'on'. The 1-min timer (watchdog) resizes frpc poolCount; no restart now.${NC}" ;;
                off) perf_set_val "auto_pool" "false" 1; echo -e "${GREEN}[OK] Auto Pool set to 'off' (manual frp_pool_count / frp_max_pool). Run 'hashem perf apply' to apply.${NC}" ;;
                tick) autopool_tick ;;
                status)
                    local EP EM
                    read -r EP EM <<< "$(pool_effective_values)"
                    echo "auto_pool=$(perf_get_auto_pool) poolCount=${EP} maxPoolCount=${EM}"
                    echo "last_decision=$(autopool_state_get last_decision none) reason=$(autopool_state_get last_reason -)"
                    echo "quiet_ticks=$(autopool_state_get quiet_ticks 0) last_restart=$(autopool_state_get last_restart 0) frps_restart_needed=$(autopool_state_get frps_restart_needed false)"
                    ;;
                *)   echo -e "${RED}[!] Usage: hashem perf autopool on|off|status|tick${NC}"; return 1 ;;
            esac
            ;;
        proxy-protocol|pp)
            case "${2:-}" in
                off|v1|v2)
                    perf_set_val proxy_protocol "$2"
                    echo -e "${GREEN}[OK] PROXY protocol: $2. Run 'hashem perf apply' on this foreign server to apply.${NC}"
                    [[ "$2" != off ]] && echo -e "${YELLOW}    The service behind each port must expect it (Xray: acceptProxyProtocol), or its connections fail.${NC}"
                    ;;
                *) echo -e "${RED}[!] Usage: hashem perf proxy-protocol off|v1|v2${NC}"; return 1 ;;
            esac
            ;;
        bandwidth|bw)
            local BW="${2:-}"
            if [[ ! "$BW" =~ ^[0-9]+$ ]] || (( BW > 10000 )); then
                echo -e "${RED}[!] Usage: hashem perf bandwidth MB   (MB/s per proxy, 0 = no limit, max 10000)${NC}"; return 1
            fi
            perf_set_val bandwidth_limit_mb "$BW" 1
            echo -e "${GREEN}[OK] Bandwidth limit: $([[ "$BW" -gt 0 ]] && echo "${BW} MB/s per proxy" || echo none). Run 'hashem perf apply' to apply.${NC}"
            ;;
        health-check|hc)
            case "${2:-}" in
                on)  perf_set_val health_check true 1; echo -e "${GREEN}[OK] Health check on. Run 'hashem perf apply' to apply.${NC}" ;;
                off) perf_set_val health_check false 1; echo -e "${GREEN}[OK] Health check off. Run 'hashem perf apply' to apply.${NC}" ;;
                *)   echo -e "${RED}[!] Usage: hashem perf health-check on|off${NC}"; return 1 ;;
            esac
            ;;
        backhaul-pool|bh-pool)
            local N="${2:-}"
            if [[ ! "$N" =~ ^[0-9]+$ ]] || (( N < 1 || N > 64 )); then
                echo -e "${RED}[!] Usage: hashem perf backhaul-pool N   (1-64, default 8)${NC}"; return 1
            fi
            perf_set_val backhaul_pool "$N" 1
            backhaul_pool_apply "$N"
            ;;
        pool)
            pool_effective_values
            ;;
        apply)
            perf_apply
            ;;
        reset)
            init_perf_json
            perf_set_val "proxy_encryption" "false" 1
            perf_set_val "proxy_compression" "false" 1
            perf_set_val "tcp_mux" "false" 1
            perf_set_val "auto_pool" "true" 1
            perf_apply
            echo -e "${GREEN}[OK] Performance RESET to safe defaults (encryption: off, compression: off, tcpMux: off, Auto Pool: on).${NC}"
            ;;
        -h|--help|help)
            echo "Usage: hashem perf status|apply|reset|enc on|off|comp on|off|tcpmux on|off|autopool on|off|status|tick|proxy-protocol off|v1|v2|bandwidth MB|health-check on|off|backhaul-pool N|pool"
            ;;
        *)
            echo -e "${RED}[!] Unknown subcommand: $SUB${NC}"
            echo "Usage: hashem perf status|apply|reset|enc on|off|comp on|off|tcpmux on|off|autopool on|off|status|tick|proxy-protocol off|v1|v2|bandwidth MB|health-check on|off|backhaul-pool N|pool"
            return 1
            ;;
    esac
}

menu_perf() {
    local c v
    ui_pro performance Performance || return 0
    while true; do
        local pp bw
        pp=$(perf_get_str proxy_protocol "")
        bw=$(perf_get_int bandwidth_limit_mb 0)
        [[ "$bw" =~ ^[0-9]+$ && "$bw" -gt 0 ]] && bw="${bw} MB/s" || bw="none"
        ui_menu c "Performance" "$(cli_perf status 2>&1 | tail -n 1)" \
            "-|FRP (set on the foreign server)" \
            "1|Proxy encryption: $(ui_onoff "$(perf_get_enc)")|Encrypts proxy traffic inside FRP. Costs CPU; the tunnel is private already." \
            "2|Proxy compression: $(ui_onoff "$(perf_get_comp)")|Helps text-heavy traffic, slows already-compressed traffic." \
            "3|PROXY protocol: ${pp:-setup value}|Passes the real client IP. The service behind each port must expect it." \
            "4|Bandwidth limit: ${bw}|A cap per proxy, in MB/s (0 = none)." \
            "5|Health check: $(grep -q '"health_check"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" 2>/dev/null && echo on || echo off)|FRP stops a proxy whose local service does not answer." \
            "-|Pools and multiplexing" \
            "6|TCP multiplexing: $(ui_onoff "$(perf_get_tcpmux)")|Must match on the Iran server and every foreign server." \
            "7|Auto pool: $(ui_onoff "$(perf_get_auto_pool)")|Resizes the FRP connection pool to the load." \
            "8|Backhaul pool: $(backhaul_pool_size)|connection_pool of the Backhaul client (1-64)." \
            "-|Apply" \
            "9|Apply now|Writes the settings into the tunnel configs and restarts the tunnel." \
            "10|Reset to safe defaults|Encryption, compression and TCP mux off, auto pool on." \
            "-|System" \
            "11|Network tuning|BBR, TCP buffers and MSS clamp." \
            "12|Undo network tuning|Back to the default sysctl values." \
            "13|Free memory|Cap journald, drop caches, add a 1 GB swap file."
        case "$c" in
            1) if [[ "$(perf_get_enc)" == "1" ]]; then cli_perf enc off >/dev/null; else cli_perf enc on >/dev/null; fi ;;
            2) if [[ "$(perf_get_comp)" == "1" ]]; then cli_perf comp off >/dev/null; else cli_perf comp on >/dev/null; fi ;;
            3)
                ui_menu v "PROXY protocol" "The local service behind each port must expect it (Xray: acceptProxyProtocol), or its connections fail." \
                    "1|Off|Recommended unless the service needs the client IP." \
                    "2|v2|Binary header; most services that support it read v2." \
                    "3|v1|Text header, for older services."
                case "$v" in
                    1) cli_perf proxy-protocol off >/dev/null ;;
                    2) cli_perf proxy-protocol v2 >/dev/null ;;
                    3) cli_perf proxy-protocol v1 >/dev/null ;;
                esac
                ;;
            4) ui_page "Bandwidth limit"; ui_ask v "MB/s per proxy (0 = no limit)" "0"; cli_perf bandwidth "$v"; ui_pause ;;
            5) if grep -q '"health_check"[[:space:]]*:[[:space:]]*true' "$PERF_FILE" 2>/dev/null; then cli_perf health-check off >/dev/null; else cli_perf health-check on >/dev/null; fi ;;
            6) if [[ "$(perf_get_tcpmux)" == "1" ]]; then cli_perf tcpmux off >/dev/null; else cli_perf tcpmux on >/dev/null; fi ;;
            7) if [[ "$(perf_get_auto_pool)" == "1" ]]; then cli_perf autopool off >/dev/null; else cli_perf autopool on >/dev/null; fi ;;
            8) ui_page "Backhaul pool"; ui_ask v "Connections (1-64)" "$(backhaul_pool_size)"; cli_perf backhaul-pool "$v"; ui_pause ;;
            9) ui_run "Apply performance settings" cli_perf apply ;;
            10) ui_page "Reset"; ui_confirm "Reset performance settings and restart the tunnel?" && cli_perf reset; ui_pause ;;
            11) ui_run "Network tuning" tune_apply ;;
            12) ui_run "Undo network tuning" tune_restore ;;
            13) ui_run "Free memory" free_ram ;;
            0) return 0 ;;
        esac
    done
}

# ---- SINGLE SOURCE OF TRUTH for install logic ----
# setup_iran_server_noninteractive / setup_foreign_server_noninteractive do the
# real work. The interactive menu functions below only prompt + validate, then
# delegate here. The web panel calls the same functions via the CLI flags at
# the bottom of this file (setup-iran / setup-foreign), so all three paths
# (menu, CLI, panel) execute identical steps.
# Args: $1=local_pub $2=remote_pub $3=frp_port $4=token [$5=local_gre [$6=peer_gre [$7="cleaned ports"]]]
# wss_front_port <control_port>: FRP "wss" needs a TLS terminator in front of
# frps (frpc speaks WebSocket-over-TLS, frps only cleartext WebSocket). The
# front listens on control_port+2 (quic uses +1); wraps below 65535.
wss_front_port() {
    local p=$(( $1 + 2 ))
    (( p > 65535 )) && p=$(( $1 - 2 ))
    echo "$p"
}

# frps_wss_front_ensure <suffix> <control_port>: (re)create + start the
# TLS front unit frps-wss<suffix>.service (idempotent).
frps_wss_front_ensure() {
    local SUF="$1" CPORT="$2"
    local FPORT SVC="frps-wss${1}" PBIN="${PANEL_BIN:-/usr/local/bin/gre-panel}"
    FPORT=$(wss_front_port "$CPORT")
    if [[ ! -x "$PBIN" ]]; then
        echo -e "${YELLOW}[!] ${PBIN} not found — cannot start the WSS TLS front on :${FPORT}.${NC}"
        return 1
    fi
    cat > "${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}/${SVC}.service" <<UNIT
[Unit]
Description=Hashem FRP WSS TLS front (:${FPORT} -> 127.0.0.1:${CPORT})
After=network.target frps${SUF}.service

[Service]
Type=simple
User=root
Restart=always
RestartSec=3s
LimitNOFILE=1048576
CPUWeight=100
ExecStart=${PBIN} tls-proxy -listen 0.0.0.0:${FPORT} -target 127.0.0.1:${CPORT}

[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl enable "$SVC" >/dev/null 2>&1 || true
    systemctl restart "$SVC" >/dev/null 2>&1 || true
    hashem_ufw_allow "${FPORT}/tcp"
    echo -e "${GREEN}[OK] WSS TLS front listening on :${FPORT} (-> frps :${CPORT})${NC}"
}

# hashem_ufw_allow RULE...: with ufw active, allows each rule ("443/tcp") and
# records the ones it added in ufw.opened, so removing the tunnel closes them
# again (hashem_ufw_release). A rule that was there before ("Skipping") is the
# admin's own: it is not recorded and never deleted. The panel records the
# same way (allowUFWTunnelPorts, setup_ports.go).
hashem_ufw_allow() {
    command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active" || return 0
    local f="${PANEL_CONFIG_DIR}/ufw.opened" r out
    for r in "$@"; do
        out=$(ufw allow "$r" 2>&1) || continue
        [[ "$out" == *Skipping* ]] && continue
        mkdir -p "$PANEL_CONFIG_DIR" 2>/dev/null
        grep -qxF "$r" "$f" 2>/dev/null || echo "$r" >> "$f"
    done
}

# hashem_ports_needed: every port the configs still on this server use (the
# panel, frps and Backhaul control ports, WSS fronts, the tunnels' user ports).
hashem_ports_needed() {
    PEERS_F="$PEERS_FILE" FRP_D="$CONFIG_DIR" BH_D="$BACKHAUL_CONFIG_DIR" PANEL_D="$PANEL_CONFIG_DIR" \
    UNIT_D="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" python3 - <<'PYEOF'
import glob, json, os, re
need = {22}
def span(tok):
    tok = tok.strip().split("=")[0]
    if re.match(r"^\d+\.\d+\.\d+\.\d+:", tok):
        tok = tok.rsplit(":", 1)[-1]
    m = re.match(r"^(\d+)(?:-(\d+))?$", tok)
    if m:
        a = int(m.group(1)); b = int(m.group(2) or a)
        if 1 <= a <= b <= 65535:
            need.update(range(a, b + 1))
def text(p):
    try:
        return open(p).read()
    except OSError:
        return ""
for k in ("port", "tls_port"):
    for m in re.finditer(r'"%s": *(\d+)' % k, text(os.path.join(os.environ["PANEL_D"], "panel.json"))):
        need.add(int(m.group(1)))
for f in glob.glob(os.path.join(os.environ["FRP_D"], "frps*.toml")):
    for m in re.finditer(r"(?m)^\s*(?:bindPort|kcpBindPort|quicBindPort)\s*=\s*(\d+)", text(f)):
        need.add(int(m.group(1)))
bh = os.environ["BH_D"]
for f in glob.glob(os.path.join(bh, "*.toml")) + glob.glob(os.path.join(bh, "udp", "*.toml")):
    t = text(f)
    for m in re.finditer(r'(?m)^\s*bind_addr\s*=\s*"[^"]*:(\d+)"', t):
        need.add(int(m.group(1)))
    m = re.search(r"(?ms)^\s*ports\s*=\s*\[(.*?)\]", t)
    if m:
        for q in re.findall(r'"([^"]*)"', m.group(1)):
            span(q)
for f in glob.glob(os.path.join(os.environ["UNIT_D"], "frps-wss*.service")):
    for m in re.finditer(r"(?m)^ExecStart=.* -listen \S*:(\d+)", text(f)):
        need.add(int(m.group(1)))
try:
    for p in json.load(open(os.environ["PEERS_F"])).get("peers", []):
        for x in [p.get("frp_port")] + list(p.get("ports") or []):
            if isinstance(x, int):
                need.add(x)
        raw = p.get("raw_ports") or []
        for q in (raw.replace(",", " ").split() if isinstance(raw, str) else raw):
            span(str(q))
except (OSError, ValueError, AttributeError):
    pass
print(" ".join(str(x) for x in sorted(need)))
PYEOF
}

# hashem_ufw_release: deletes the ufw rules Hashem added (ufw.opened) for
# ports no remaining config uses. Called after a tunnel is removed, so its
# ports do not stay open in the firewall.
hashem_ufw_release() {
    local f="${PANEL_CONFIG_DIR}/ufw.opened" need r keep=""
    [[ -s "$f" ]] || return 0
    command -v ufw >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1 || return 0
    need=" $(hashem_ports_needed) " || return 0
    [[ "$need" == *" 22 "* ]] || return 0 # the list could not be built: close nothing
    while IFS= read -r r; do
        [[ "$r" =~ ^([0-9]+)/(tcp|udp)$ ]] || continue
        if [[ "$need" == *" ${BASH_REMATCH[1]} "* ]]; then
            keep+="${r}"$'\n'
        else
            ufw delete allow "$r" >/dev/null 2>&1 || true
        fi
    done < "$f"
    if [[ -n "$keep" ]]; then printf '%s' "$keep" > "$f"; else rm -f "$f"; fi
}

# peer_add_rollback SVC GRE_IF CONF: a tunnel whose service did not start
# leaves nothing behind. Its config used to stay on disk without a record in
# peers.json: the panel then counted its control port as taken for good, and
# the tunnel was in no list to remove it from.
peer_add_rollback() {
    local svc=$1 gif=$2 conf=$3 d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"
    [[ -n "$svc" && -n "$conf" ]] || return 0
    journalctl -u "$svc" -n 5 --no-pager 2>/dev/null | sed 's/^/    /' || true
    [[ "$svc" == backhaul-* ]] && backhaul_udp_remove "$svc"
    [[ "$svc" == frps* ]] && frps_wss_front_remove "${svc#frps}"
    systemctl disable --now "$svc" >/dev/null 2>&1 || true
    rm -f "${d:?}/${svc:?}.service" "${conf:?}"
    if [[ -n "$gif" && "$gif" != "none" ]]; then
        systemctl disable --now "${gif}.service" >/dev/null 2>&1 || true
        rm -f "${d:?}/${gif:?}.service"
        ip link del "$gif" >/dev/null 2>&1 || ip tunnel del "$gif" >/dev/null 2>&1 || true
        ip link del "$(gre6_sit_name "$gif")" >/dev/null 2>&1 || true
    fi
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl reset-failed >/dev/null 2>&1 || true
    hashem_ufw_release
    reserve_service_ports
    echo -e "${YELLOW}[*] Nothing of the failed tunnel was kept: its port is free again.${NC}"
}

# peer_sweep_orphans: removes the numbered relay configs (frps-N.toml,
# backhaul server-N.toml) that no peers.json record has and whose unit is not
# running: what a failed add-peer left behind before peer_add_rollback.
peer_sweep_orphans() {
    [[ -s "$PEERS_FILE" ]] && command -v python3 >/dev/null 2>&1 || return 0
    local ids f n svc d="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}" swept=0
    ids=$(PEERS_F="$PEERS_FILE" python3 -c 'import json,os; print(" ".join(["ok"]+[str(int(p["id"])) for p in json.load(open(os.environ["PEERS_F"])).get("peers",[])]))' 2>/dev/null) || return 0
    [[ "$ids" == ok* ]] || return 0
    for f in "${CONFIG_DIR}"/frps-*.toml "${BACKHAUL_CONFIG_DIR}"/server-*.toml; do
        [[ -f "$f" ]] || continue
        n=${f##*-}; n=${n%.toml}
        [[ "$n" =~ ^[0-9]+$ ]] || continue
        [[ " $ids " == *" $n "* ]] && continue
        if [[ "$f" == "${CONFIG_DIR}"/* ]]; then svc="frps-${n}"; else svc="backhaul-server-${n}"; fi
        systemctl is-active --quiet "$svc" 2>/dev/null && continue
        [[ "$svc" == backhaul-* ]] && backhaul_udp_remove "$svc"
        [[ "$svc" == frps-* ]] && frps_wss_front_remove "-${n}"
        systemctl disable --now "$svc" >/dev/null 2>&1 || true
        rm -f "${d:?}/${svc:?}.service" "${f:?}"
        echo -e "${CYAN}[*] Removed the left-over config of a tunnel that was never added: ${f}${NC}"
        swept=1
    done
    [[ "$swept" -eq 1 ]] || return 0
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl reset-failed >/dev/null 2>&1 || true
    hashem_ufw_release
    reserve_service_ports
}

# frps_ufw_open CONTROL_PORT [PORTS]: with ufw active, open what frps listens
# on: the control port (tcp, and udp for kcp), quic on the next port, and the
# users' ports (tcp and udp). Opening the control port's tcp alone left kcp,
# quic and every user port dropped.
frps_ufw_open() {
    command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active" || return 0
    local CPORT=$1 QPORT=$(($1 + 1)) p
    (( QPORT > 65535 )) && QPORT=$(($1 - 1))
    hashem_ufw_allow "${CPORT}/tcp" "${CPORT}/udp" "${QPORT}/udp"
    for p in $(echo "${2:-}" | tr ',' ' '); do
        is_valid_port "$p" || continue
        hashem_ufw_allow "$((10#$p))/tcp" "$((10#$p))/udp"
    done
}

# frps_wss_front_remove <suffix>
frps_wss_front_remove() {
    local SVC="frps-wss${1}"
    systemctl stop "$SVC" >/dev/null 2>&1 || true
    systemctl disable "$SVC" >/dev/null 2>&1 || true
    rm -f "${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}/${SVC}.service"
}

setup_iran_server_noninteractive() {
    local IP_IRAN=$1 IP_FOREIGN=$2 BIND_PORT=$3 TOKEN=$4
    local LOCAL_GRE=${5:-$IRAN_GRE_IP} PEER_GRE=${6:-$FOREIGN_GRE_IP}
    local PORTS_CLEANED
    PORTS_CLEANED=$(expand_ports "${7:-}")
    local FRP_TRANSPORT="${8:-tcp}"
    
    log_msg "tunnel" "INFO" "Starting IRAN server setup: GRE ${IP_IRAN} <-> ${IP_FOREIGN}, FRP port: ${BIND_PORT}"
    backup_configs "pre_setup_iran"
    engine_retire_others frps
    ensure_dependencies_smart

    local STATUS_GRE="OK"
    local STATUS_FRP="OK"
    local STATUS_PANEL="OK"
    local GRE_ERR="" FRP_ERR="" PANEL_ERR=""

    # 1. Setup GRE interface
    if ! setup_gre_systemd "$IP_IRAN" "$IP_FOREIGN" "$LOCAL_GRE" "$PEER_GRE"; then
        STATUS_GRE="FAILED"
        GRE_ERR="GRE interface failed to start or configure IP"
        log_msg "tunnel" "ERROR" "GRE setup failed on IRAN server"
    fi

    # 2. Setup FRP Server
    if ! install_frp_binaries; then
        STATUS_FRP="FAILED"
        FRP_ERR="FRP installation failed (binary download or extraction error)"
        log_msg "tunnel" "ERROR" "FRP binaries failed to install"
    fi
    local _POOL MAX_POOL
    read -r _POOL MAX_POOL <<< "$(pool_effective_values)"
    local QUIC_PORT=$((BIND_PORT + 1))
    if [[ "$QUIC_PORT" -gt 65535 ]]; then QUIC_PORT=$((BIND_PORT - 1)); fi
    mkdir -p "${CONFIG_DIR}"
    cat <<EOF > "${CONFIG_DIR}/frps.toml"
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
    chmod 600 "${CONFIG_DIR}/frps.toml" 2>/dev/null || true  # holds the auth token
    lb_frps_bind "${CONFIG_DIR}/frps.toml" frps
    cat <<EOF > /etc/systemd/system/frps.service
[Unit]
Description=FRP Server Service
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
ExecStart=${INSTALL_DIR}/frps -c ${CONFIG_DIR}/frps.toml

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl reset-failed frps >/dev/null 2>&1 || true
    systemctl enable frps >/dev/null 2>&1
    release_frps_port "$BIND_PORT" || true
    reserve_service_ports
    systemctl restart frps

    local _frps_ok=0
    for _i in {1..5}; do
        sleep 2
        if systemctl is-active --quiet frps 2>/dev/null; then
            _frps_ok=1
            break
        fi
    done

    if [[ "$_frps_ok" -ne 1 ]]; then
        STATUS_FRP="FAILED"
        local FRPS_LOG=""
        FRPS_LOG=$(journalctl -u frps -n 5 --no-pager 2>/dev/null | tr '\n' ' ' | head -c 200)
        FRP_ERR="frps service failed to start${FRPS_LOG:+: $FRPS_LOG}"
        log_msg "tunnel" "ERROR" "frps service failed to start"
    fi

    frps_ufw_open "$BIND_PORT" "$PORTS_CLEANED"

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

    # 3b. WSS transport needs a TLS front for frps (needs the panel binary installed above)
    if [[ "$FRP_TRANSPORT" == "wss" ]]; then
        frps_wss_front_ensure "" "$BIND_PORT" || { STATUS_FRP="FAILED"; FRP_ERR="WSS TLS front failed to start"; }
    else
        frps_wss_front_remove ""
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

    if [[ "$STATUS_FRP" == "OK" ]]; then
        echo -e "[${GREEN}OK${NC}]     FRP Server Service (frps listening on port :${BIND_PORT})"
    else
        echo -e "[${RED}FAILED${NC}] FRP Server Service (${FRP_ERR})"
    fi

    if [[ "${GRE_SKIP_PANEL:-0}" != "1" ]]; then
        if [[ "$STATUS_PANEL" == "OK" ]]; then
            echo -e "[${GREEN}OK${NC}]     Web Panel (healthy and accessible)"
        else
            echo -e "[${RED}FAILED${NC}] Web Panel (${PANEL_ERR})"
        fi
    fi
    echo "=============================================================="

    local BUNDLE_OUT
    BUNDLE_OUT=$(bundle_make "$IP_IRAN" "$BIND_PORT" "$LOCAL_GRE" "$PEER_GRE" "$TOKEN" "$PORTS_CLEANED" "" "$FRP_TRANSPORT")
    echo -e "Setup Bundle:         ${CYAN}${BUNDLE_OUT}${NC}"
    echo -e "BUNDLE:${BUNDLE_OUT}"

    if [[ "$STATUS_GRE" == "OK" && "$STATUS_FRP" == "OK" ]]; then
        echo -e "Overall Installation Status: ${GREEN}SUCCESS${NC}\n"
        echo -e "GRE Public Link:      ${CYAN}${IP_IRAN} <--> ${IP_FOREIGN}${NC}"
        echo -e "IRAN GRE Internal IP: ${CYAN}${LOCAL_GRE}${NC}"
        echo -e "FRP Bind Port:        ${CYAN}${BIND_PORT}${NC}"
        echo -e "Secret Token:         ${CYAN}${TOKEN}${NC}"
        log_msg "tunnel" "INFO" "IRAN server setup completed successfully"
        return 0
    else
        echo -e "Overall Installation Status: ${RED}PARTIALLY FAILED${NC}"
        echo -e "${YELLOW}[!] Review component failure(s) above. Do NOT assume tunnel is ready.${NC}\n"
        log_msg "tunnel" "ERROR" "IRAN server setup partially failed: GRE=${STATUS_GRE}, FRP=${STATUS_FRP}"
        return 1
    fi
}

