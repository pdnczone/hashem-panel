backhaul_status() {
    local u name any=0 ver
    ver=$("${INSTALL_DIR}/backhaul" -v 2>/dev/null | head -n1)
    echo -e "Core:    ${ver:-not installed} (${INSTALL_DIR}/backhaul)"
    for u in /etc/systemd/system/backhaul-server.service /etc/systemd/system/backhaul-server-[0-9]*.service /etc/systemd/system/backhaul-client.service; do
        [[ -f "$u" ]] || continue
        any=1; name=$(basename "$u" .service)
        if ! systemctl is-active --quiet "$name"; then
            echo -e "${name}: ${RED}stopped${NC}"
        elif backhaul_session_ok "$name"; then
            echo -e "${name}: ${GREEN}running${NC}"
        else
            echo -e "${name}: ${YELLOW}running, but the link to the other server is down${NC} (journalctl -u ${name})"
        fi
        if [[ -f "/etc/systemd/system/$(backhaul_udp_unit "$name").service" ]]; then
            if systemctl is-active --quiet "$(backhaul_udp_unit "$name")"; then
                echo -e "  UDP ($(backhaul_udp_unit "$name"), port $(backhaul_udp_port "$name")): ${GREEN}running${NC}"
            else
                echo -e "  UDP ($(backhaul_udp_unit "$name"), port $(backhaul_udp_port "$name")): ${RED}stopped${NC}"
            fi
        fi
    done
    (( any )) || echo "No Backhaul tunnel on this server yet."
    [[ -n "$(backhaul_legacy_units)" ]] && echo -e "${YELLOW}Old Modified Backhaul tunnels found: pick 'Move old tunnels into Hashem'.${NC}"
    return 0
}

backhaul_show_bundle() {
    local conf="${BACKHAUL_CONFIG_DIR}/config.toml" pub port tr tok ports inner peer
    [[ -f "$conf" ]] || { echo -e "${YELLOW}[!] No Backhaul server on this server (bundles come from the Iran side).${NC}"; return 1; }
    local BH_ACCEPT_UDP=0
    backhaul_udp_on backhaul-server && BH_ACCEPT_UDP=1
    local BH_UDP_PORT; BH_UDP_PORT=$(backhaul_udp_port backhaul-server)
    port=$(awk -F'"' '/^bind_addr/{print $2; exit}' "$conf"); port=${port##*:}
    tr=$(awk -F'"' '/^transport/{print $2; exit}' "$conf")
    tok=$(awk -F'"' '/^token/{print $2; exit}' "$conf")
    ports=$(awk '/^ports/{p=1} p{print} p&&/\]/{exit}' "$conf" | grep -o '"[^"]*"' | tr -d '"' | paste -sd, -)
    pub=$(grep -o '"local_public": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4)
    [[ -z "$pub" ]] && pub=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    inner=$(ip -4 addr show dev "$TUNNEL_NAME" 2>/dev/null | awk '/inet / {print $2}' | cut -d/ -f1 | head -n1)
    echo -e "\n${GREEN}=== Bundle for the foreign server ===${NC}"
    if [[ -n "$inner" ]]; then
        peer=$(watchdog_get_peer_gre)
        echo -e "${CYAN}$(bundle_make_gre_backhaul "$pub" "$port" "$inner" "$peer" "$tr" "$tok" "$ports")${NC}"
    else
        echo -e "${CYAN}$(bundle_make_backhaul "$pub" "$port" "$tr" "$tok" "$ports")${NC}"
    fi
    echo "On the foreign server: hashem setup-foreign --bundle <this bundle>"
}

menu_backhaul() {
    local c b
    while true; do
        local -a extra=()
        [[ -n "$(backhaul_legacy_units)" ]] && extra=("7|Move old Backhaul tunnels in|Tunnels made by the old Modified Backhaul script.")
        ui_menu c "Backhaul" "$(backhaul_status 2>&1)" \
            "1|Set up the Iran server [PRO]|Asks whether to run it over GRE." \
            "2|Set up the foreign server [PRO]|From the bh1_ / gh1_ bundle." \
            "3|Bundle for the foreign server|Print it again." \
            "4|Logs|Last 60 lines of the Backhaul services." \
            "5|Restart Backhaul|Server and client services on this machine." \
            "6|Route to Iran|Foreign side: GRE, public IP or auto." \
            "${extra[@]}"
        case "$c" in
            1) ui_run "Backhaul: Iran server" setup_backhaul_iran_interactive ;;
            2)
                ui_page "Backhaul: foreign server"
                ui_ask b "Paste the bundle from the Iran server"
                [[ -n "$b" ]] && cli_setup_foreign --bundle "$b"
                ui_pause
                ;;
            3) ui_run "Backhaul bundle" backhaul_show_bundle ;;
            4) ui_page "Backhaul logs"; journalctl -u 'backhaul-*' -n 60 --no-pager -o cat 2>/dev/null | sed -E 's/(invalid security token received: ).*/\1[hidden]/'; ui_pause ;;
            5)
                ui_page "Restart Backhaul"
                local u
                for u in /etc/systemd/system/backhaul-server.service /etc/systemd/system/backhaul-server-[0-9]*.service /etc/systemd/system/backhaul-client.service; do
                    [[ -f "$u" ]] && systemctl restart "$(basename "$u")" && echo -e "${GREEN}[OK] Restarted $(basename "$u" .service)${NC}"
                done
                ui_pause
                ;;
            6) menu_dial_route ;;
            7) [[ ${#extra[@]} -gt 0 ]] && ui_run "Move old Backhaul tunnels" cli_backhaul_migrate ;;
            0) return 0 ;;
        esac
    done
}
# One Backhaul setup for the Iran server. GRE underneath is a question, not a
# separate engine: with GRE the foreign side dials the GRE address and falls
# back to the public IP when GRE is blocked (and returns once it works again);
# without GRE it dials the public IP and no GRE interface is made.
# $1 = yes / no skips the question.
setup_backhaul_iran_interactive() {
    pro_ok backhaul Backhaul || return 1
    local use_gre="${1:-}" MYIP REMOTE_PUB PORT TOKEN TRANSPORT PORTS __in
    if [[ -z "$use_gre" ]]; then
        echo "Run Backhaul over a GRE tunnel?"
        echo "  Yes: the foreign server uses GRE when it works and the public IP when GRE is blocked."
        echo "  No:  no GRE at all, for servers where GRE (protocol 47) is blocked for good."
        read -p "Use GRE? [Y/n]: " __in
        [[ "$__in" =~ ^[Nn] ]] && use_gre=no || use_gre=yes
    fi
    if [[ "$use_gre" == "yes" ]]; then
        echo -e "\n${YELLOW}=== Setup Backhaul Iran Server (with GRE) ===${NC}"
    else
        echo -e "\n${YELLOW}=== Setup Backhaul Iran Server (no GRE) ===${NC}"
    fi
    MYIP=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    [[ -z "$MYIP" ]] && MYIP=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    prompt_ip LOCAL_PUB "Enter IRAN Server Public IP" "$MYIP"
    prompt_ip REMOTE_PUB "Enter FOREIGN Server Public IP" ""
    prompt_port PORT "Enter Backhaul Server Port" "$(gen_random_port)"
    PORT=$(ensure_port_available "$PORT" "Backhaul Server Port" 0) || return 1
    AUTO_TOKEN=$(gen_token32)
    prompt_token TOKEN "Enter Secret Auth Token" "$AUTO_TOKEN"
    prompt_backhaul_transport TRANSPORT
    prompt_backhaul_udp "$TRANSPORT"
    prompt_backhaul_ports PORTS
    if [[ "$use_gre" == "yes" ]]; then
        local GP; GP=$(gre_default_pair)
        setup_gre_backhaul_iran_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "${GP% *}" "${GP#* }" "$TRANSPORT" "$PORTS"
    else
        setup_backhaul_iran_server_noninteractive "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "$TRANSPORT" "$PORTS"
    fi
}

setup_gre_backhaul_iran_interactive() { setup_backhaul_iran_interactive yes; }

# ============================================================================
# Terminal app (hashem with no arguments). Arrow keys or the item number move
# and choose, Enter runs, Esc / q / Left goes back. Without a terminal (pipe,
# TERM=dumb, HASHEM_PLAIN=1) the same menus are plain numbered prompts.
# Every item runs the same function as the matching CLI command and panel tab.
# ============================================================================

UI_TTY=0
UI_STATUS_AT=0
declare -A UI_LAST=() # last chosen row per menu title
UI_HLINE="-"
UI_PTR=">"
UI_ARROWS="Up/Down"

ui_init() {
    UI_TTY=0
    [[ -t 0 && -t 1 && "${TERM:-dumb}" != "dumb" && -z "${HASHEM_PLAIN:-}" ]] && UI_TTY=1
    case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
        *UTF-8*|*utf8*|*UTF8*|*utf-8*) UI_HLINE="─"; UI_PTR="›"; UI_ARROWS="↑↓" ;;
    esac
}

ui_cols() {
    local c
    c=$(tput cols 2>/dev/null || echo 80)
    [[ "$c" =~ ^[0-9]+$ ]] || c=80
    (( c > 100 )) && c=100
    (( c < 40 )) && c=40
    echo "$c"
}

ui_rule() { # a full-width line
    local n w; w=$(ui_cols)
    printf '%b' "$DIM"
    for ((n = 0; n < w; n++)); do printf '%s' "$UI_HLINE"; done
    printf '%b\n' "$NC"
}

ui_cursor() { # show | hide
    (( UI_TTY )) || return 0
    if [[ "$1" == "hide" ]]; then tput civis 2>/dev/null; else tput cnorm 2>/dev/null; fi
}

ui_cleanup() { ui_cursor show; printf '%b' "$NC"; }

# ui_status_refresh: the facts the header shows, read at most every 15 s so
# moving through a menu stays instant (no network calls here).
ui_status_refresh() {
    local now; now=$(date +%s)
    (( now - UI_STATUS_AT < 15 )) && return 0
    UI_STATUS_AT=$now
    UI_ROLE="Not set up"
    if [[ -f "${CONFIG_DIR}/frps.toml" || -f "${CONFIG_DIR}/frps.ini" || -f /etc/backhaul/config.toml || -f /etc/backhaul/server.toml ]] \
        || [[ -f /etc/systemd/system/hashem-bagher.service ]] || [[ "$(peers_other_than 0)" -gt 0 ]]; then
        UI_ROLE="Iran server"
    elif [[ "$(hubs_joined)" -gt 0 ]] || [[ -f "${CONFIG_DIR}/frpc.toml" || -f "${CONFIG_DIR}/frpc.ini" || -f /etc/backhaul/client.toml ]]; then
        UI_ROLE="Foreign server"
    fi
    UI_TUN="${DIM}none${NC}"
    if tunnel_present 2>/dev/null || [[ "$(peers_other_than 0)" -gt 0 || "$(hubs_joined)" -gt 0 ]]; then
        local up=0 u
        for u in frps frpc backhaul-server backhaul-client gre-tunnel; do
            timeout 3 systemctl is-active --quiet "$u" 2>/dev/null && { up=1; break; }
        done
        # no first tunnel: any of the others
        if (( ! up )); then
            [[ -n "$(timeout 3 systemctl list-units --type=service --state=active --plain --no-legend 'frps-[0-9]*' 'frpc-h[0-9]*' 'backhaul-server-[0-9]*' 'backhaul-client-h[0-9]*' 2>/dev/null)" ]] && up=1
        fi
        if (( up )); then UI_TUN="${GREEN}up${NC}"; else UI_TUN="${RED}down${NC}"; fi
    fi
    UI_PANEL="${RED}stopped${NC}"
    UI_URL=""
    if timeout 3 systemctl is-active --quiet gre-panel 2>/dev/null; then
        UI_PANEL="${GREEN}running${NC}"
        UI_URL=$(panel_address)
    fi
    UI_LIC="Free"
    # bounded: a panel binary or systemd that does not answer must not hang
    # the menu before it is drawn (a timeout reads as Free, never as Pro)
    [[ -x "$PANEL_BIN" ]] && timeout 5 "$PANEL_BIN" license check performance </dev/null >/dev/null 2>&1 && UI_LIC="${GREEN}Pro${NC}"
    UI_VER=$(timeout 5 "$PANEL_BIN" --version </dev/null 2>/dev/null | head -n1)
}

# ui_header TITLE [BREADCRUMB]: clears the screen and draws the app bar.
ui_header() {
    ui_status_refresh
    if (( UI_TTY )); then printf '\033[H\033[2J'; else echo; fi
    printf '%b %s%b  %b%s%b\n' "${BOLD}${CYAN}" "HASHEM" "$NC" "$DIM" "Tunnel Manager ${UI_VER}" "$NC"
    printf ' Role: %b%s%b   Tunnel: %b   Panel: %b   License: %b\n' "$BOLD" "$UI_ROLE" "$NC" "$UI_TUN" "$UI_PANEL" "$UI_LIC"
    [[ -n "$UI_URL" ]] && printf ' Panel address: %b%s%b\n' "$CYAN" "$UI_URL" "$NC"
    ui_rule
    printf ' %b%s%b\n\n' "$BOLD" "$1" "$NC"
}

# ui_menu VAR "Title" "INFO" ITEM... -> VAR = the chosen item's key, "0" = back.
# ITEM is "key|Label|Description"; "-|Group" starts a group. INFO (may be "")
# is printed under the title, e.g. the current state of the page.
ui_menu() {
    local __var="$1" title="$2" info="$3"; shift 3
    local -a keys=() labels=() descs=() groups=()
    local it k l d g=""
    for it in "$@"; do
        IFS='|' read -r k l d <<< "$it"
        if [[ "$k" == "-" ]]; then g="$l"; continue; fi
        keys+=("$k"); labels+=("$l"); descs+=("$d"); groups+=("$g"); g=""
    done
    local n=${#keys[@]} sel=${UI_LAST[$title]:-0} i key rest back="Back"
    [[ "$title" == "Main menu" ]] && back="Exit"
    (( sel < n )) || sel=0
    if (( ! UI_TTY )); then
        ui_header "$title"
        [[ -n "$info" ]] && printf '%b\n\n' "$info"
        for ((i = 0; i < n; i++)); do
            [[ -n "${groups[$i]}" ]] && printf ' %b%s%b\n' "$DIM" "${groups[$i]}" "$NC"
            printf '  %3s) %s\n' "${keys[$i]}" "${labels[$i]}"
        done
        printf '    0) %s\n\n' "$back"
        read -r -p "Select: " key || key=0
        key="${key//[[:space:]]/}"
        printf -v "$__var" '%s' "${key:-0}"
        return 0
    fi
    ui_cursor hide
    while true; do
        ui_header "$title"
        [[ -n "$info" ]] && printf '%b\n\n' "$info" | sed 's/^/ /'
        for ((i = 0; i < n; i++)); do
            [[ -n "${groups[$i]}" ]] && printf '  %b%s%b\n' "$DIM" "${groups[$i]}" "$NC"
            if (( i == sel )); then
                printf ' %b%s %2s  %-30s%b\n' "${CYAN}${BOLD}" "$UI_PTR" "${keys[$i]}" "${labels[$i]}" "$NC"
            else
                printf '   %b%2s%b  %s\n' "$DIM" "${keys[$i]}" "$NC" "${labels[$i]}"
            fi
        done
        echo
        [[ -n "${descs[$sel]}" ]] && printf ' %b%s%b\n' "$DIM" "${descs[$sel]}" "$NC"
        printf '\n %b%s move   Enter open   number jump   Esc/q %s%b' "$DIM" "$UI_ARROWS" "${back,,}" "$NC"
        IFS= read -rsn1 key || key=q
        case "$key" in
            $'\e')
                rest=""; IFS= read -rsn2 -t 0.05 rest || true
                case "$rest" in
                    '[A'|'OA') (( sel = (sel - 1 + n) % n )) ;;
                    '[B'|'OB') (( sel = (sel + 1) % n )) ;;
                    '[C'|'OC') break ;;
                    '[D'|'OD'|'') printf -v "$__var" '0'; ui_cursor show; echo; return 0 ;;
                    '[H') sel=0 ;;
                    '[F') sel=$((n - 1)) ;;
                esac
                IFS= read -rsn5 -t 0.01 rest || true # drop the rest of a long sequence
                ;;
            ''|' ') break ;;
            k|K) (( sel = (sel - 1 + n) % n )) ;;
            j|J) (( sel = (sel + 1) % n )) ;;
            q|Q|$'\x7f'|$'\b') printf -v "$__var" '0'; ui_cursor show; echo; return 0 ;;
            [0-9])
                local num="$key" more="" hit=-1
                # a second digit for items 10 and up
                for ((i = 0; i < n; i++)); do [[ "${keys[$i]}" == "$num"? ]] && { IFS= read -rsn1 -t 0.6 more || true; break; }; done
                [[ "$more" =~ ^[0-9]$ ]] && num="$num$more"
                [[ "$num" == "0" ]] && { printf -v "$__var" '0'; ui_cursor show; echo; return 0; }
                for ((i = 0; i < n; i++)); do [[ "${keys[$i]}" == "$num" ]] && hit=$i; done
                if (( hit >= 0 )); then sel=$hit; break; fi
                ;;
        esac
    done
    ui_cursor show
    UI_LAST[$title]=$sel
    printf -v "$__var" '%s' "${keys[$sel]}"
    echo
}

# ui_page TITLE: a clean screen for an action's output.
ui_page() { ui_header "$1"; }

# ui_pause: wait for one key before going back to the menu.
ui_pause() {
    echo
    if (( UI_TTY )); then
        printf ' %bPress any key to go back%b' "$DIM" "$NC"
        IFS= read -rsn1 _ || true
        IFS= read -rsn5 -t 0.01 _ || true
        echo
    else
        read -r -p "Press Enter to go back..." _ || true
    fi
    UI_STATUS_AT=0 # the action may have changed what the header shows
}
pause_prompt() { ui_pause; }

# ui_ask VAR "Prompt" [default]: one line of input, default on Enter.
ui_ask() {
    local __var="$1" __p="$2" __d="${3:-}" __v
    if [[ -n "$__d" ]]; then
        read -r -p " $__p [$__d]: " __v || __v=""
        __v="${__v:-$__d}"
    else
        read -r -p " $__p: " __v || __v=""
    fi
    printf -v "$__var" '%s' "$__v"
}

# ui_confirm "Question": yes only on y / Y.
ui_confirm() {
    local __a
    read -r -p " $1 [y/N]: " __a || __a=""
    [[ "$__a" =~ ^[Yy]$ ]]
}

# ui_run TITLE CMD...: run an action on its own page, then wait for a key.
ui_run() {
    local t="$1"; shift
    ui_page "$t"
    "$@"
    ui_pause
}

ui_onoff() { if [[ "$1" == "1" || "$1" == "true" || "$1" == "on" ]]; then printf '%bon%b' "$GREEN" "$NC"; else printf 'off'; fi; }

# panel_restart_quiet: restart only the panel (tunnels keep running).
panel_restart_quiet() {
    systemctl restart gre-panel 2>/dev/null || true
    echo -e "${GREEN}[OK] Panel restarted. Tunnels were not touched.${NC}"
}

# panel_supports SUBCOMMAND: the installed panel binary knows "gre-panel SUB".
panel_supports() {
    [[ -x "$PANEL_BIN" ]] || return 1
    "$PANEL_BIN" --help 2>/dev/null | grep -q "$1"
}

# ui_pro FEATURE NAME: 0 when Hashem Pro opens FEATURE; otherwise a page that
# offers to activate a key or shows where to buy, and 0 once a key opens it.
ui_pro() {
    local f="$1" name="$2" c k
    [[ -x "$PANEL_BIN" ]] && "$PANEL_BIN" license check "$f" >/dev/null 2>&1 && return 0
    while true; do
        ui_menu c "$name [PRO]" "${name} needs a Hashem Pro license. One license opens every Pro feature: Bagher, Backhaul, Performance, Watchdog, Benchmark, Diagnostics and the path test." \
            "1|Activate a license key|Paste the key from the seller." \
            "2|Buy a license|https://pdnczone.com"
        case "$c" in
            1)
                ui_page "Activate a license"
                ui_ask k "License key"
                [[ -n "$k" ]] && cli_license activate "$k"
                UI_STATUS_AT=0
                if "$PANEL_BIN" license check "$f" >/dev/null 2>&1; then ui_pause; return 0; fi
                ui_pause
                ;;
            2)
                ui_page "Buy a license"
                echo -e " Buy Hashem Pro at ${CYAN}https://pdnczone.com${NC}"
                echo -e " Give the seller this server's machine hash:"
                cli_license machine-id
                ui_pause
                ;;
            *) return 1 ;;
        esac
    done
}

# ---------------------------------------------------------------- Status ----
page_status() {
    ui_page "Status"
    check_status
    echo
    show_panel_url
    ui_pause
}

# ----------------------------------------------------------------- Setup ----
menu_setup() {
    local c b
    while true; do
        ui_menu c "Setup" "Set this server up once; the other side takes the bundle it prints." \
            "-|Iran server" \
            "1|GRE + FRP (recommended)|The Iran server listens; foreign servers connect with a bundle." \
            "2|Backhaul [PRO]|Backhaul, with or without GRE underneath." \
            "3|Bagher [PRO]|Stealth hybrid tunnel over SSH." \
            "-|Foreign server" \
            "4|From a bundle (recommended)|Paste the hsh1_ / bh1_ / gh1_ bundle the Iran server printed." \
            "5|Step by step|Answer each question yourself (bundle or manual values)." \
            "-|Tools" \
            "6|Backhaul tools|Status, logs, bundle, moving old Backhaul tunnels in."
        case "$c" in
            1) ui_run "Setup: Iran server (GRE + FRP)" setup_iran_server ;;
            2) ui_run "Setup: Iran server (Backhaul)" setup_backhaul_iran_interactive ;;
            3) menu_bagher ;;
            4)
                ui_page "Setup: foreign server from a bundle"
                ui_ask b "Paste the bundle (hsh1_... / bh1_... / gh1_...)"
                [[ -n "$b" ]] && cli_setup_foreign --bundle "$b"
                ui_pause
                ;;
            5) ui_run "Setup: foreign server" setup_foreign_server ;;
            6) menu_backhaul ;;
            0) return 0 ;;
        esac
    done
}

# ---------------------------------------------------------------- Tunnel ----
show_iran_bundle() {
    peer_list_pretty
    local IP_IRAN BIND_PORT TOKEN
    IP_IRAN=$(grep -o '"local_public": *"[^"]*"' "${PANEL_CONFIG_DIR}/panel.json" 2>/dev/null | cut -d'"' -f4)
    [[ -z "$IP_IRAN" ]] && IP_IRAN=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    BIND_PORT=$(awk -F'=' '/bindPort/{gsub(/[ "]/,"",$2); print $2}' "${CONFIG_DIR}/frps.toml" 2>/dev/null)
    TOKEN=$(awk -F'=' '/auth\.token/{gsub(/[ "]/,"",$2); print $2}' "${CONFIG_DIR}/frps.toml" 2>/dev/null)
    if [[ -n "$IP_IRAN" && -n "$BIND_PORT" && -n "$TOKEN" ]]; then
        echo -e "\n${GREEN}Bundle for a foreign server:${NC}"
        local GP; GP=$(gre_default_pair) # the tunnel's own pair
        echo -e "${CYAN}$(bundle_make "$IP_IRAN" "$BIND_PORT" "${GP% *}" "${GP#* }" "$TOKEN")${NC}"
    elif [[ -f /etc/backhaul/config.toml || -f /etc/backhaul/server.toml ]]; then
        backhaul_show_bundle
    else
        if [[ "$(peers_other_than 0)" -gt 0 ]]; then
            echo -e "${YELLOW}Each tunnel has its own bundle: hashem peer-token --id N${NC}"
        else
            echo -e "${YELLOW}No Iran-side tunnel here, so there is no bundle to show.${NC}"
        fi
    fi
}

menu_tunnel() {
    local c
    while true; do
        ui_menu c "Tunnel" "" \
            "-|Overview" \
            "1|Status and GRE ping|Services, GRE link, ping to the other side." \
            "2|Peers and bundle|Foreign servers on this Iran server, and the bundle for a new one." \
            "-|Peers (Iran server)" \
            "3|Add a peer|Another foreign server on this Iran server." \
            "4|Edit a peer|Ports, IP, carrier or name." \
            "5|Remove a peer|One foreign server; the others keep running." \
            "-|Link" \
            "6|Carrier|Direct GRE, FOU (UDP) or WSS (TLS) under the tunnel." \
            "7|Route to Iran|Foreign side: dial the Iran server over GRE, its public IP, or auto." \
            "8|Restart tunnel services|GRE, FRP and Backhaul; the panel keeps running." \
            "9|Tear down all tunnels|Removes every tunnel on this server; the panel stays." \
            "-|IPv6" \
            "10|IPv6 GRE Forward|Ports over GRE on IPv6 when IPv4 between the servers carries no data (Pro)."
        case "$c" in
            1) ui_run "Tunnel status" check_status ;;
            2) ui_run "Peers and bundle" show_iran_bundle ;;
            3) ui_run "Add a peer" menu_add_peer ;;
            4) ui_run "Edit a peer" menu_edit_peer ;;
            5) ui_run "Remove a peer" menu_remove_peer ;;
            6) menu_carrier ;;
            7) ui_run "Route to Iran" menu_dial_route ;;
            8) ui_run "Restart tunnel services" restart_all ;;
            9) ui_run "Tear down all tunnels" remove_tunnel ;;
            10) menu_g6fwd ;;
            0) return 0 ;;
        esac
    done
}

# ------------------------------------------------------ IPv6 GRE Forward ----
menu_g6fwd() {
    local c B ID
    while true; do
        ui_menu c "IPv6 GRE Forward" "$(cli_g6fwd status 2>&1)" \
            "1|Status|Links, their services and ports; a manual pdtun tunnel is shown, never changed." \
            "2|Import a bundle|Foreign server: paste the hg6_ bundle the Iran panel made." \
            "3|Start a link|Iran server: check both servers and bring the link up on both." \
            "4|Stop a link|This server only; stop it on the other server too." \
            "-|New links: the panel's Setup, engine IPv6 GRE, on the Iran server (Hashem Pro)."
        case "$c" in
            1) ui_run "IPv6 GRE Forward" cli_g6fwd status ;;
            2)
                ui_page "IPv6 GRE Forward: import a bundle"
                ui_ask B "Bundle (hg6_...)"
                [[ -z "$B" ]] && { ui_pause; continue; }
                ui_run "Import the bundle" cli_g6fwd import "$B"
                ;;
            3|4)
                ui_page "IPv6 GRE Forward"
                ui_ask ID "Link number"
                [[ "$ID" =~ ^[0-9]+$ ]] || { ui_pause; continue; }
                if [[ "$c" == 3 ]]; then ui_run "Start link $ID" cli_g6fwd start "$ID"; else ui_run "Stop link $ID" cli_g6fwd stop "$ID"; fi
                ;;
            0) return 0 ;;
        esac
    done
}

# ---------------------------------------------------------------- Bagher ----
menu_bagher() {
    local c R_IP R_PORT R_PORTS R_POOL m
    while true; do
        ui_menu c "Bagher [PRO]" "$(cli_bagher status 2>&1)" \
            "1|Turn on|Forward ports to the foreign server over SSH (Bagher pool or direct SSH)." \
            "2|Turn off|Stop and remove Bagher." \
            "3|Start|Start the Bagher service." \
            "4|Stop|Stop the Bagher service." \
            "5|Restart|Restart the Bagher service." \
            "6|Logs|Last lines of the Bagher service log." \
            "7|Key for the foreign server|Create the key and print the authorized_keys line." \
            "8|Clear conflicting DNAT rules|Remove old port redirects that block Bagher."
        case "$c" in
            1)
                ui_page "Bagher: turn on"
                ui_ask R_IP "Foreign server IP"
                [[ -z "$R_IP" ]] && { ui_pause; continue; }
                ui_ask R_PORT "Foreign SSH port" "22"
                ui_ask R_PORTS "Ports to forward" "443, 8443"
                ui_ask m "Mode: 1 = Bagher pool [PRO], 2 = direct SSH" "1"
                if [[ "$m" == "2" ]]; then
                    cli_bagher enable --remote-host "$R_IP" --ssh-port "$R_PORT" --ports "$R_PORTS" --mode direct
                else
                    ui_ask R_POOL "Pool size" "5"
                    ui_ask R_UDP "Also forward UDP? (y/N)" "n"
                    if [[ "$R_UDP" =~ ^[Yy] ]]; then
                        cli_bagher enable --remote-host "$R_IP" --ssh-port "$R_PORT" --ports "$R_PORTS" --mode bagher --pool-count "$R_POOL" --udp
                    else
                        cli_bagher enable --remote-host "$R_IP" --ssh-port "$R_PORT" --ports "$R_PORTS" --mode bagher --pool-count "$R_POOL"
                    fi
                fi
                ui_pause
                ;;
            2) ui_run "Bagher: turn off" cli_bagher disable ;;
            3) ui_run "Bagher: start" cli_bagher start ;;
            4) ui_run "Bagher: stop" cli_bagher stop ;;
            5) ui_run "Bagher: restart" cli_bagher restart ;;
            6) ui_run "Bagher: logs" cli_bagher logs ;;
            7) ui_run "Bagher: key" cli_bagher gen-key ;;
            8) ui_run "Bagher: clear DNAT rules" cli_bagher clear-dnat ;;
            0) return 0 ;;
        esac
    done
}
menu_sshfwd() { menu_bagher "$@"; }

# --------------------------------------------------------------- Cluster ----
cluster_cmd() { # the panel owns the cluster
    if [[ -x "$PANEL_BIN" ]]; then
        "$PANEL_BIN" cluster "$@"
    else
        echo -e "${YELLOW}The panel is not installed: the cluster runs in it.${NC}"
        return 1
    fi
}

# cluster_is_spoke: a foreign server (it dials a hub and runs no relay server)
cluster_is_spoke() {
    { systemctl is-enabled --quiet frpc 2>/dev/null || systemctl is-enabled --quiet backhaul-client 2>/dev/null; } &&
        ! compgen -G "/etc/systemd/system/frps*.service" >/dev/null &&
        ! compgen -G "/etc/systemd/system/backhaul-server*.service" >/dev/null
}

