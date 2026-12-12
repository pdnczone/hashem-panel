main_menu() {
    menu_loop
}

# Non-interactive CLI: hashem.sh setup-iran|setup-foreign with flags.
# The setup_*_noninteractive + _setup_foreign_full functions above are the
# SINGLE source of truth — menu, CLI, and web panel all run the same steps.
usage_cli() {
    cat <<EOF
Usage:
  hashem                                    # the terminal app: arrow keys, Enter, Esc (installs on the first run)
  hashem setup-iran    --local-pub IP --remote-pub IP [--frp-port N] [--local-gre IP] [--peer-gre IP] [--token T] [--force]
  hashem setup-foreign --local-pub IP --remote-pub IP [--frp-port N] --token T --ports "443, 2083" [--local-gre IP] [--peer-gre IP] [--force]
                       # ... or: hashem setup-foreign --bundle hsh1_... / bh1_... / gh1_...
  hashem setup-backhaul-iran    --remote-pub IP --port P [--transport tcpmux] [--token K] [--ports "..."]
  hashem setup-backhaul-foreign --bundle bh1_... | --remote-pub IP --port P --token K [--transport tcpmux]
  hashem setup-gre-backhaul-iran    --remote-pub IP --port P [--transport tcpmux] [--local-gre IP] [--peer-gre IP] [--ports "..."]
  hashem setup-gre-backhaul-foreign --bundle gh1_... | --remote-pub IP --port P --token K [--transport tcpmux]
  hashem add-backhaul-peer      --remote-pub IP --port P --transport T --token K --ports "..." [--no-gre]
  hashem status | remove-tunnel [--force] | show-panel-url | reset-password [new_pass]
  hashem panel-port <port> | panel-user <name> | panel-path <path>
  hashem uninstall [--force]                   # full wipe: tunnel + panel + 'hashem' itself
  hashem add-peer --local-pub IP --remote-pub IP [--frp-port N] --token T --local-gre IP --peer-gre IP --ports "443, 2083" [--name LABEL] [--bundle hsh1_...]
  hashem remove-peer --id N [--force] | edit-peer --id N [--name L] [--remote-pub IP] [--carrier C] [--ports "..."] | edit-peer-ports --id N --ports "443, 2083" | peer-list | peer-token --id N
  hashem logs | restart
  hashem tls [status | issue DOMAIN [EMAIL] | renew | remove | ip [IP] | custom CERT KEY]   # panel HTTPS (Settings tab)
  hashem settings [show | 2fa off | terminal on|off | terminal-allow [IP ...] | idle MIN]  # panel settings
  hashem license [status | activate KEY | machine-id | deactivate]
  hashem cluster [status | pool add PORT [--mode M] | pool rm|mode ... | member add|rm|drain|resume PORT LINK | join-code | add-hub CODE | remove-hub ID | leave | events | rules]
  hashem panel [status | install | remove]   # this server with the web panel, or as a node core (no panel, managed by its central)
  hashem node-join <hn1.code | -> [--name N] [--core] | node [status | leave | move]   # this server as a node of a central panel (move: look for the Iran panel's move offer again)
  hashem join-hub --bundle hsh1_...|bh1_...|gh1_... | leave-hub --id N | hubs   # foreign side: serve several Iran hubs
  hashem optimize | restore | tune-status
  hashem carrier [status|mode auto|direct|fou:P|wss:P|set direct|fou:P|wss:P|next] # multi-carrier failover
  hashem ssh-fwd [status|enable|disable|gen-key|clear-dnat] # SSH port forward carrier
  hashem g6fwd [status | check | import hg6_... | start ID | stop ID | encrypt ID on|off]   # IPv6 GRE Forward: ports over GRE on IPv6 when IPv4 carries no data (encrypt: FRP with TLS inside it)
  hashem dial [status|auto|gre|public]         # foreign side: reach the Iran hub over GRE, its public IP, or auto (GRE if it works)
  hashem perf status|apply|reset|enc on|off|comp on|off|tcpmux on|off|autopool on|off
  hashem perf proxy-protocol off|v1|v2 | bandwidth MB | health-check on|off | backhaul-pool N
  hashem watchdog on|off|status|test|tick      # tunnel watchdog monitoring & alerts
  hashem autopilot [status|on|off]             # Pro: move a tunnel that stays down to a carrier that gets through
  hashem backup now [--keep N] | restore <f> | schedule ... | status | key
  hashem tgsend "msg"                          # send Telegram alert manually
  hashem doctor [server|stop-server|fix]       # latency, jitter, MTU & speed; fix = the panel's Quick Repair
  hashem stress-test [host] [port] [conns]     # high-concurrency connection stress test (verify zero drops)
  hashem update | update-all                   # update script + panel to the latest release of the update channel
  hashem update-channel [stable|dev]           # show / set update channel (default stable; dev = test builds)
  hashem download-cores                        # download FRP and Backhaul if missing; upgrade an older FRP
  hashem cores-upgrade                         # move an FRP from an older release to the pinned version (restarts FRP services)
  hashem backhaul                              # Backhaul menu: setup, status, logs, bundle
  hashem backhaul-migrate                      # move tunnels from the old Modified Backhaul script into Hashem
  hashem free-ram                              # cap journald + drop cache + 1GB swap

Setup bundles:
  FRP:              hsh1_<IRAN_PUB>_<FRP_PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TOKEN>[_<PORTS>]
  Backhaul No-GRE:  bh1_<IRAN_PUB>_<BH_PORT>_<TRANSPORT>_<TOKEN>[_<PORTS>]
  GRE + Backhaul:   gh1_<IRAN_PUB>_<BH_PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TRANSPORT>_<TOKEN>[_<PORTS>]
  Printed as BUNDLE:... by setup / add-peer; paste it into --bundle (CLI) or panel Foreign token field.
EOF
}


cli_setup_iran() {
    local LOCAL_PUB="" REMOTE_PUB="" FRP_PORT="" LOCAL_GRE="" PEER_GRE="" GP="" TOKEN="" FORCE=0 PORTS="" FRP_TRANSPORT="tcp"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --frp-port) FRP_PORT="$2"; shift 2 ;;
            --local-gre) LOCAL_GRE="$2"; shift 2 ;;
            --peer-gre) PEER_GRE="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --frp-transport) FRP_TRANSPORT="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            -h|--help) usage_cli; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; usage_cli; return 1 ;;
        esac
    done
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    FRP_PORT=${FRP_PORT:-$(gen_random_port)}
    [[ -n "$LOCAL_GRE" ]] || { GP=$(gre_default_pair); LOCAL_GRE=${GP% *}; PEER_GRE=${PEER_GRE:-${GP#* }}; }
    PEER_GRE=${PEER_GRE:-$(gre_other_end "$LOCAL_GRE")}
    validate_setup_common "$LOCAL_PUB" "$REMOTE_PUB" "$FRP_PORT" "$LOCAL_GRE" || return 1
    is_valid_ip "$PEER_GRE" || { echo -e "${RED}[!] Invalid peer GRE IP: '$PEER_GRE'${NC}"; return 1; }
    if [[ -z "$TOKEN" ]]; then
        TOKEN=$(gen_token32)
        echo -e "${CYAN}[*] Generated token: ${TOKEN}${NC}"
    fi
    if tunnel_present && [[ "$FORCE" -ne 1 ]]; then
        echo -e "${RED}[!] Tunnel already exists — pass --force to overwrite.${NC}"
        return 1
    fi
    gre_pair_ok "$LOCAL_GRE" "$PEER_GRE" "$TUNNEL_NAME" || return 1
    setup_iran_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$FRP_PORT" "$TOKEN" "$LOCAL_GRE" "$PEER_GRE" "$PORTS" "$FRP_TRANSPORT"
}

# foreign_first_allowed: Setup on a foreign server that still serves other Iran
# hubs but no first one any more makes one more hub, as join-hub does.
foreign_first_allowed() {
    [[ "$(hubs_joined)" -eq 0 ]] && return 0
    systemctl is-enabled --quiet frpc 2>/dev/null && return 0
    systemctl is-enabled --quiet backhaul-client 2>/dev/null && return 0
    pro_ok cluster "Serving several Iran hubs"
}

cli_setup_foreign() {
    local LOCAL_PUB="" REMOTE_PUB="" FRP_PORT="" LOCAL_GRE="" PEER_GRE="" TOKEN="" PORTS="" FORCE=0 BUNDLE=""
    local FOREIGN_GRE_DEF="$FOREIGN_GRE_IP" IRAN_GRE_DEF="$IRAN_GRE_IP"
    local RELAY_IP="" PROXY_PROTOCOL="off"
    local FRP_TRANSPORT="tcp" FRP_ENCRYPTION="off" FRP_COMPRESSION="off"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --frp-port) FRP_PORT="$2"; shift 2 ;;
            --local-gre) LOCAL_GRE="$2"; shift 2 ;;
            --peer-gre) PEER_GRE="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --bundle) BUNDLE="$2"; shift 2 ;;
            --relay-ip) RELAY_IP="$2"; shift 2 ;;
            --proxy-protocol) PROXY_PROTOCOL="$2"; shift 2 ;;
            --frp-transport) FRP_TRANSPORT="$2"; shift 2 ;;
            --encrypt) FRP_ENCRYPTION="on"; shift ;;
            --compress) FRP_COMPRESSION="on"; shift ;;
            --frp-encryption) FRP_ENCRYPTION="$2"; shift 2 ;;
            --frp-compression) FRP_COMPRESSION="$2"; shift 2 ;;
            --dial) FRP_DIAL="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            -h|--help) usage_cli; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; usage_cli; return 1 ;;
        esac
    done
    foreign_first_allowed || return 1
    if [[ -n "$BUNDLE" ]]; then
        bundle_parse "$BUNDLE" || { echo -e "${RED}[!] Bad --bundle (want hsh1_<IRAN_PUB>_<PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TOKEN>[_<PORTS>]).${NC}"; return 1; }
        # Backhaul bundles go to their own setup. "$@" is empty here (the
        # flag loop shifted everything), so pass the bundle and the flags
        # those setups understand explicitly.
        if [[ "$B_ENGINE" == "backhaul" || "$B_ENGINE" == "gre-backhaul" ]]; then
            local BH_ARGS=(--bundle "$BUNDLE")
            [[ -n "$LOCAL_PUB" ]] && BH_ARGS+=(--local-pub "$LOCAL_PUB")
            [[ "$FORCE" -eq 1 ]] && BH_ARGS+=(--force)
            if [[ "$B_ENGINE" == "backhaul" ]]; then
                cli_setup_backhaul_foreign "${BH_ARGS[@]}"
            else
                [[ -n "$LOCAL_GRE" ]] && BH_ARGS+=(--local-gre "$LOCAL_GRE")
                [[ -n "$PEER_GRE" ]] && BH_ARGS+=(--peer-gre "$PEER_GRE")
                cli_setup_gre_backhaul_foreign "${BH_ARGS[@]}"
            fi
            return $?
        fi
        TOKEN=$B_TOKEN
        REMOTE_PUB=$B_IRAN_PUB
        # Bundle FRP server port is the absolute source of truth
        FRP_PORT=$B_FRP_PORT
        LOCAL_GRE=$B_FOREIGN_GRE
        PEER_GRE=$B_IRAN_GRE
        # B_PORTS may be empty if bundle had no ports segment (e.g. hsh1_...token__fouXXX)
        # Only override PORTS from bundle if not already provided via --ports and bundle has ports
        [[ -z "$PORTS" && -n "$B_PORTS" ]] && PORTS=$B_PORTS
        carrier_set_fou_ports "$B_FOU_P1" "$B_FOU_P2" 2>/dev/null || true
        carrier_init_kernel 2>/dev/null || true
        if [[ -n "$B_TRANSPORT" && "$FRP_TRANSPORT" == "tcp" ]]; then
            FRP_TRANSPORT="$B_TRANSPORT"
        fi
        echo -e "${CYAN}[*] Bundle applied: Source of Truth enforced (Iran ${REMOTE_PUB}, FRP port ${FRP_PORT}, transport ${FRP_TRANSPORT}).${NC}"
    fi
    # --bundle replaces --token as the required secret
    [[ -z "$TOKEN" && -n "$BUNDLE" ]] && TOKEN=$B_TOKEN
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    FRP_PORT=${FRP_PORT:-$(gen_random_port)}
    LOCAL_GRE=${LOCAL_GRE:-$FOREIGN_GRE_DEF}
    PEER_GRE=${PEER_GRE:-$IRAN_GRE_DEF}
    validate_setup_common "$LOCAL_PUB" "$REMOTE_PUB" "$FRP_PORT" "$LOCAL_GRE" || return 1
    is_valid_ip "$PEER_GRE" || { echo -e "${RED}[!] Invalid peer GRE IP: '$PEER_GRE'${NC}"; return 1; }
    [[ -n "$TOKEN" ]] || { echo -e "${RED}[!] --token is required (copy it from the Iran side).${NC}"; return 1; }
    local CLEANED
    CLEANED=$(expand_ports "$PORTS")
    if [[ -z "$CLEANED" ]]; then
        # Bundle had empty ports segment — non-interactive path cannot prompt;
        # the panel must always pass --ports explicitly when bundle has none.
        echo -e "${RED}[!] --ports needs at least one valid port (e.g. \"443, 2083\"). The bundle did not include ports — pass --ports explicitly.${NC}"
        return 1
    fi

    # No local check of FRP_PORT here (M21): on the foreign side frpc only
    # dials Iran:FRP_PORT and never binds it, and letting the admin "pick
    # another port" made it disagree with the Iran server's frps.

    case "$FRP_TRANSPORT" in
        tcp|kcp|quic|websocket|wss) ;;
        *) echo -e "${YELLOW}[!] Unknown FRP transport '${FRP_TRANSPORT}', defaulting to tcp.${NC}"; FRP_TRANSPORT="tcp" ;;
    esac

    if tunnel_present && [[ "$FORCE" -ne 1 ]]; then
        echo -e "${RED}[!] Tunnel already exists — pass --force to overwrite.${NC}"
        return 1
    fi
    gre_pair_ok "$LOCAL_GRE" "$PEER_GRE" "$TUNNEL_NAME" || return 1
    setup_foreign_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$FRP_PORT" "$TOKEN" "$LOCAL_GRE" "$PEER_GRE" "$CLEANED" "$RELAY_IP" "$PROXY_PROTOCOL" "$FRP_TRANSPORT" "$FRP_ENCRYPTION" "$FRP_COMPRESSION"
}

cli_setup_backhaul_iran() {
    local LOCAL_PUB="" REMOTE_PUB="" PORT="" TRANSPORT="tcpmux" TOKEN="" PORTS="" FORCE=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --port) PORT="$2"; shift 2 ;;
            --transport) TRANSPORT="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --udp) BH_ACCEPT_UDP=1; shift ;;
            --udp-port) BH_ACCEPT_UDP=1; BH_UDP_PORT="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            -h|--help) echo 'Usage: hashem setup-backhaul-iran [--local-pub IP] [--remote-pub IP] --port P [--transport T] [--token K] [--ports "..."] [--udp]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    PORT=${PORT:-$(gen_random_port)}
    is_valid_ip_any "$LOCAL_PUB" || { echo -e "${RED}[!] Invalid local IP: '$LOCAL_PUB'${NC}"; return 1; }
    is_valid_port "$PORT" || { echo -e "${RED}[!] Invalid port: '$PORT'${NC}"; return 1; }
    if [[ -z "$TOKEN" ]]; then
        TOKEN=$(gen_token32)
        echo -e "${CYAN}[*] Generated token: ${TOKEN}${NC}"
    fi
    if [[ "$FORCE" -ne 1 ]] && systemctl is-active --quiet backhaul-server 2>/dev/null; then
        echo -e "${RED}[!] Backhaul server already active — pass --force to overwrite.${NC}"
        return 1
    fi
    setup_backhaul_iran_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "$TRANSPORT" "$PORTS"
}

cli_setup_backhaul_foreign() {
    local LOCAL_PUB="" REMOTE_PUB="" PORT="" TRANSPORT="tcpmux" TOKEN="" BUNDLE="" FORCE=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --port) PORT="$2"; shift 2 ;;
            --transport) TRANSPORT="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --bundle) BUNDLE="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            --udp) BH_ACCEPT_UDP=1; shift ;;
            --udp-port) BH_ACCEPT_UDP=1; BH_UDP_PORT="$2"; shift 2 ;;
            -h|--help) echo 'Usage: hashem setup-backhaul-foreign --remote-pub IP --port P --token K [--transport T] [--udp [--udp-port P]] | --bundle bh1_...'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    foreign_first_allowed || return 1
    if [[ -n "$BUNDLE" ]]; then
        bundle_parse "$BUNDLE" || { echo -e "${RED}[!] Bad bundle: $BUNDLE${NC}"; return 1; }
        REMOTE_PUB=$B_IRAN_PUB
        PORT=$B_FRP_PORT
        TRANSPORT=$B_TRANSPORT
        TOKEN=$B_TOKEN
    fi
    [[ -z "$TOKEN" && -n "$BUNDLE" ]] && TOKEN=$B_TOKEN
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    is_valid_ip_any "$REMOTE_PUB" || { echo -e "${RED}[!] Invalid remote public IP: '$REMOTE_PUB'${NC}"; return 1; }
    is_valid_port "$PORT" || { echo -e "${RED}[!] Invalid port: '$PORT'${NC}"; return 1; }
    [[ -n "$TOKEN" ]] || { echo -e "${RED}[!] --token or --bundle is required.${NC}"; return 1; }
    if [[ "$FORCE" -ne 1 ]] && systemctl is-active --quiet backhaul-client 2>/dev/null; then
        echo -e "${RED}[!] Backhaul client already active — pass --force to overwrite.${NC}"
        return 1
    fi
    setup_backhaul_foreign_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "$TRANSPORT"
}

cli_setup_gre_backhaul_iran() {
    local LOCAL_PUB="" REMOTE_PUB="" PORT="" LOCAL_GRE="" PEER_GRE="" GP="" TRANSPORT="tcpmux" TOKEN="" PORTS="" FORCE=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --port) PORT="$2"; shift 2 ;;
            --local-gre) LOCAL_GRE="$2"; shift 2 ;;
            --peer-gre) PEER_GRE="$2"; shift 2 ;;
            --transport) TRANSPORT="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --udp) BH_ACCEPT_UDP=1; shift ;;
            --udp-port) BH_ACCEPT_UDP=1; BH_UDP_PORT="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            -h|--help) echo 'Usage: hashem setup-gre-backhaul-iran --remote-pub IP [--port P] [--transport T] [--local-gre IP] [--peer-gre IP] [--ports "..."] [--udp]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    PORT=${PORT:-$(gen_random_port)}
    [[ -n "$LOCAL_GRE" ]] || { GP=$(gre_default_pair); LOCAL_GRE=${GP% *}; PEER_GRE=${PEER_GRE:-${GP#* }}; }
    PEER_GRE=${PEER_GRE:-$(gre_other_end "$LOCAL_GRE")}
    validate_setup_common "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$LOCAL_GRE" || return 1
    is_valid_ip "$PEER_GRE" || { echo -e "${RED}[!] Invalid peer GRE IP: '$PEER_GRE'${NC}"; return 1; }
    if [[ -z "$TOKEN" ]]; then
        TOKEN=$(gen_token32)
        echo -e "${CYAN}[*] Generated token: ${TOKEN}${NC}"
    fi
    if tunnel_present && [[ "$FORCE" -ne 1 ]]; then
        echo -e "${RED}[!] Tunnel already exists — pass --force to overwrite.${NC}"
        return 1
    fi
    gre_pair_ok "$LOCAL_GRE" "$PEER_GRE" "$TUNNEL_NAME" || return 1
    setup_gre_backhaul_iran_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "$LOCAL_GRE" "$PEER_GRE" "$TRANSPORT" "$PORTS"
}

cli_setup_gre_backhaul_foreign() {
    local LOCAL_PUB="" REMOTE_PUB="" PORT="" LOCAL_GRE="" PEER_GRE="" TRANSPORT="tcpmux" TOKEN="" BUNDLE="" FORCE=0
    local FOREIGN_GRE_DEF="$FOREIGN_GRE_IP" IRAN_GRE_DEF="$IRAN_GRE_IP"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --port) PORT="$2"; shift 2 ;;
            --local-gre) LOCAL_GRE="$2"; shift 2 ;;
            --peer-gre) PEER_GRE="$2"; shift 2 ;;
            --transport) TRANSPORT="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --bundle) BUNDLE="$2"; shift 2 ;;
            --dial) FRP_DIAL="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            --udp) BH_ACCEPT_UDP=1; shift ;;
            --udp-port) BH_ACCEPT_UDP=1; BH_UDP_PORT="$2"; shift 2 ;;
            -h|--help) echo 'Usage: hashem setup-gre-backhaul-foreign --bundle gh1_... | --remote-pub IP --port P --token K [--udp [--udp-port P]]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    foreign_first_allowed || return 1
    if [[ -n "$BUNDLE" ]]; then
        bundle_parse "$BUNDLE" || { echo -e "${RED}[!] Bad bundle: $BUNDLE${NC}"; return 1; }
        TOKEN=$B_TOKEN
        REMOTE_PUB=$B_IRAN_PUB
        PORT=$B_FRP_PORT
        LOCAL_GRE=$B_FOREIGN_GRE
        PEER_GRE=$B_IRAN_GRE
        TRANSPORT=$B_TRANSPORT
    fi
    [[ -z "$TOKEN" && -n "$BUNDLE" ]] && TOKEN=$B_TOKEN
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    LOCAL_GRE=${LOCAL_GRE:-$FOREIGN_GRE_DEF}
    PEER_GRE=${PEER_GRE:-$IRAN_GRE_DEF}
    validate_setup_common "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$LOCAL_GRE" || return 1
    is_valid_ip "$PEER_GRE" || { echo -e "${RED}[!] Invalid peer GRE IP: '$PEER_GRE'${NC}"; return 1; }
    [[ -n "$TOKEN" ]] || { echo -e "${RED}[!] --token or --bundle is required.${NC}"; return 1; }
    if tunnel_present && [[ "$FORCE" -ne 1 ]]; then
        echo -e "${RED}[!] Tunnel already exists — pass --force to overwrite.${NC}"
        return 1
    fi
    gre_pair_ok "$LOCAL_GRE" "$PEER_GRE" "$TUNNEL_NAME" || return 1
    setup_gre_backhaul_foreign_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "$LOCAL_GRE" "$PEER_GRE" "$TRANSPORT"
}

render_install_progress() {
    local percent="$1"
    local desc="$2"
    local width=28
    local filled=$(( percent * width / 100 ))
    local empty=$(( width - filled ))
    local bar=""
    local i
    for ((i=0; i<filled; i++)); do bar="${bar}█"; done
    for ((i=0; i<empty; i++)); do bar="${bar}░"; done

    if [[ -t 1 ]]; then
        printf "\r\033[K${CYAN}[${GREEN}%s${CYAN}] %3d%%  ${YELLOW}%-40s${NC}" "$bar" "$percent" "$desc"
        if [[ "$percent" -ge 100 ]]; then
            echo ""
        fi
    else
        echo "[${percent}%] ${desc}" >> "$INSTALL_LOG" 2>&1
    fi
}

# ---- Auto-install: smart automated first-run installation with single progress bar ----
auto_install_and_show() {
    INSTALL_LOG="/var/log/hashem/install.log"
    (umask 077; mkdir -p /var/log/hashem; : > "$INSTALL_LOG")
    echo "=== Hashem Smart Installer started: $(date) ===" > "$INSTALL_LOG"

    echo ""
    echo -e "${CYAN}╔══════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${CYAN}║                                                              ║${NC}"
    echo -e "${CYAN}║${NC}   ${GREEN}██╗  ██╗ █████╗ ███████╗██╗  ██╗███████╗███╗   ███╗${NC}       ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}   ${GREEN}██║  ██║██╔══██╗██╔════╝██║  ██║██╔════╝████╗ ████║${NC}       ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}   ${GREEN}███████║███████║███████╗███████║█████╗  ██╔████╔██║${NC}       ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}   ${GREEN}██╔══██║██╔══██║╚════██║██╔══██║██╔══╝  ██║╚██╔╝██║${NC}       ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}   ${GREEN}██║  ██║██║  ██║███████║██║  ██║███████╗██║ ╚═╝ ██║${NC}       ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}   ${GREEN}╚═╝  ╚═╝╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝╚═╝     ╚═╝${NC}       ${CYAN}║${NC}"
    echo -e "${CYAN}║                                                              ║${NC}"
    echo -e "${CYAN}║${NC}        ${YELLOW}Smart Automated Installer & Self-Diagnostics${NC}           ${CYAN}║${NC}"
    echo -e "${CYAN}╚══════════════════════════════════════════════════════════════╝${NC}"
    echo ""

    render_install_progress 5 "Checking environment & architecture..."
    detect_arch >> "$INSTALL_LOG" 2>&1 || true
    mkdir -p /etc/gre-panel "$CONFIG_DIR" >> "$INSTALL_LOG" 2>&1 || true

    render_install_progress 20 "Installing system dependencies..."
    ensure_dependencies_smart >> "$INSTALL_LOG" 2>&1

    render_install_progress 45 "Downloading FRP tunnel binaries..."
    install_frp_binaries "all" >> "$INSTALL_LOG" 2>&1 || {
        install_frp_binaries "all" >> "$INSTALL_LOG" 2>&1 || true
    }

    render_install_progress 70 "Installing Web Panel & core assets..."
    install_panel >> "$INSTALL_LOG" 2>&1 || {
        install_panel >> "$INSTALL_LOG" 2>&1 || true
    }

    render_install_progress 88 "Configuring systemd service & port..."
    if is_port_in_use 7777; then
        local OCCUPIER
        OCCUPIER=$(lsof -i :7777 -sTCP:LISTEN 2>/dev/null || ss -tulpn "sport = :7777" 2>/dev/null || true)
        if ! echo "$OCCUPIER" | grep -qi "gre-panel"; then
            local CANDIDATE_PORT=7778
            while is_port_in_use "$CANDIDATE_PORT" && [[ "$CANDIDATE_PORT" -lt 7800 ]]; do
                CANDIDATE_PORT=$((CANDIDATE_PORT + 1))
            done
            if [[ -f "/etc/gre-panel/panel.json" ]]; then
                sed -i "s/\"port\": *[0-9]*/\"port\": ${CANDIDATE_PORT}/" /etc/gre-panel/panel.json 2>/dev/null || true
            fi
        fi
    fi
    ensure_panel_pass >/dev/null 2>&1 || true

    render_install_progress 95 "Starting Web Panel & validating health..."
    systemctl daemon-reload >> "$INSTALL_LOG" 2>&1 || true
    systemctl enable gre-panel >> "$INSTALL_LOG" 2>&1 || true
    systemctl restart gre-panel >> "$INSTALL_LOG" 2>&1 || true

    local P_OK=0
    for i in {1..5}; do
        if systemctl is-active --quiet gre-panel 2>/dev/null; then
            P_OK=1
            break
        fi
        sleep 1
    done

    if [[ "$P_OK" -eq 1 ]]; then
        render_install_progress 100 "Installation completed successfully!"
    else
        render_install_progress 100 "Installation complete (Service restarting)"
    fi

    echo ""
    echo -e "${CYAN}╔══════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${CYAN}║              ${GREEN}✔  INSTALLATION COMPLETE${NC}                       ${CYAN}║${NC}"
    echo -e "${CYAN}╠══════════════════════════════════════════════════════════════╣${NC}"
    show_panel_url
    echo -e "${CYAN}╠══════════════════════════════════════════════════════════════╣${NC}"
    echo -e "${CYAN}║${NC}  ${YELLOW}Quick Access:${NC}                                               ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}  • Open the Web Panel link above in your browser            ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}  • Run ${GREEN}hashem${NC} anytime to open the terminal management menu   ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}  • Detailed installation log: ${CYAN}/tmp/hashem_install.log${NC}        ${CYAN}║${NC}"
    echo -e "${CYAN}╚══════════════════════════════════════════════════════════════╝${NC}"
    echo ""
    echo -e "${GREEN}${BOLD}DNC MADE THIS${NC}"
    echo -e "Hashem Pro (Bagher, Backhaul, Performance, Watchdog, Benchmark, Diagnostics): buy a license at ${CYAN}https://pdnczone.com${NC}"
    echo ""

    if [[ -t 0 ]]; then
        read -p "Would you like to open the management menu now? [Y/n]: " ENTER_MENU
        ENTER_MENU="${ENTER_MENU:-Y}"
        case "$ENTER_MENU" in
            [Yy]*|"")
                main_menu
                ;;
            *)
                echo -e "${GREEN}[OK] All done! You can open the menu anytime by typing: ${CYAN}hashem${NC}\n"
                ;;
        esac
    fi
}

# ---- show_credentials_and_exit: pretty credentials banner for already-installed panel ----
show_credentials_and_exit() {
    echo ""
    echo -e "${CYAN}╔══════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${CYAN}║              ${GREEN}✔  HASHEM PANEL IS RUNNING${NC}                      ${CYAN}║${NC}"
    echo -e "${CYAN}╠══════════════════════════════════════════════════════════════╣${NC}"
    show_panel_url
    echo -e "${CYAN}╠══════════════════════════════════════════════════════════════╣${NC}"
    echo -e "${CYAN}║${NC}  • Run ${GREEN}hashem${NC} for the interactive management menu          ${CYAN}║${NC}"
    echo -e "${CYAN}║${NC}  • Run ${GREEN}hashem --help${NC} for CLI commands                      ${CYAN}║${NC}"
    echo -e "${CYAN}╚══════════════════════════════════════════════════════════════╝${NC}"
    echo ""
    echo -e "${GREEN}${BOLD}DNC MADE THIS${NC}"
    echo ""
}


# bagher_link_units: the carrier units of the foreign servers after the first
# (hashem-bagher-2.service, ...), one per line.
bagher_link_units() {
    local f
    for f in /etc/systemd/system/hashem-bagher-[0-9]*.service; do
        [[ -f $f ]] && basename "$f"
    done
    return 0
}

