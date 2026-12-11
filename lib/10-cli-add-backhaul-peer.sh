cli_add_backhaul_peer() {
    pro_ok backhaul Backhaul || return 1
    local NAME="" LOCAL_PUB="" REMOTE_PUB="" PORT="" TOKEN="" LOCAL_GRE="" PEER_GRE="" PORTS="" TRANSPORT="" NO_GRE=0 FORCE=0 BUNDLE=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --name) NAME="$2"; shift 2 ;;
            --local-pub) LOCAL_PUB="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --port) PORT="$2"; shift 2 ;;
            --token) TOKEN="$2"; shift 2 ;;
            --local-gre) LOCAL_GRE="$2"; shift 2 ;;
            --peer-gre) PEER_GRE="$2"; shift 2 ;;
            --transport) TRANSPORT="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --no-gre) NO_GRE=1; shift ;;
            --bundle) BUNDLE="$2"; shift 2 ;;
            --udp) BH_ACCEPT_UDP=1; shift ;;
            --udp-port) BH_ACCEPT_UDP=1; BH_UDP_PORT="$2"; shift 2 ;;
            --force) FORCE=1; shift ;;
            -h|--help) echo 'Usage: hashem.sh add-backhaul-peer --remote-pub IP --port P --transport T --token K --ports "443, 10000-10050" [--no-gre] [--udp]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    if [[ -n "$BUNDLE" ]]; then
        bundle_parse "$BUNDLE" || { echo -e "${RED}[!] Bad bundle: $BUNDLE${NC}"; return 1; }
        [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$B_IRAN_PUB
        [[ -z "$PORT" ]] && PORT=$B_FRP_PORT
        [[ -z "$TRANSPORT" ]] && TRANSPORT=$B_TRANSPORT
        [[ -z "$TOKEN" ]] && TOKEN=$B_TOKEN
        [[ -z "$PORTS" ]] && PORTS=$B_PORTS
        if [[ "$B_ENGINE" == "backhaul" ]]; then
            NO_GRE=1
        else
            [[ -z "$LOCAL_GRE" ]] && LOCAL_GRE=$B_IRAN_GRE
            [[ -z "$PEER_GRE" ]] && PEER_GRE=$B_FOREIGN_GRE
        fi
    fi
    TRANSPORT=${TRANSPORT:-tcpmux}
    backhaul_setup_guard "$TRANSPORT" "$PORTS" || return 1
    PORTS=$BH_PORTS_NORM
    LOCAL_PUB=${LOCAL_PUB:-$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')}
    [[ -z "$LOCAL_PUB" ]] && LOCAL_PUB=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    PORT=${PORT:-$(gen_random_port)}
    if [[ "$NO_GRE" -eq 1 ]]; then
        is_valid_ip_any "$LOCAL_PUB" || { echo -e "${RED}[!] Invalid local IP: '$LOCAL_PUB'${NC}"; return 1; }
    else
        is_valid_ip "$LOCAL_PUB" || { echo -e "${RED}[!] GRE needs this server's IPv4 address, got '$LOCAL_PUB'${NC}"; return 1; }
        [[ -z "$REMOTE_PUB" ]] || is_valid_ip "$REMOTE_PUB" || { echo -e "${RED}[!] GRE needs the foreign server's IPv4 address, got '$REMOTE_PUB'${NC}"; return 1; }
    fi
    is_valid_port "$PORT" || { echo -e "${RED}[!] Invalid control port: '$PORT'${NC}"; return 1; }
    if grep -q "\"remote_pub\": *\"${REMOTE_PUB}\"" "$PEERS_FILE" 2>/dev/null; then
        echo -e "${RED}[!] Foreign IP ${REMOTE_PUB} is already used by another tunnel.${NC}"; return 1
    fi
    [[ -n "$TOKEN" ]] || { echo -e "${RED}[!] --token is required.${NC}"; return 1; }
    peer_init; peer_require_py || return 1
    peer_sweep_orphans
    local ID
    ID=$(peer_next_id)
    [[ "$ID" -ge 1 ]] || { echo -e "${RED}[!] Peer table full (max ${MAX_PEERS}).${NC}"; return 1; }

    # Control port check
    if ss -tln 2>/dev/null | grep -q ":${PORT} "; then
        echo -e "${RED}[!] Control port ${PORT} is already in use.${NC}"; return 1
    fi

    [[ -z "$NAME" ]] && NAME="peer-${ID}"
    local FIRST_TUN=1
    tunnel_present && FIRST_TUN=0
    grep -q '"id"' "$PEERS_FILE" 2>/dev/null && FIRST_TUN=0
    [[ "$FIRST_TUN" -eq 1 ]] && { backup_configs "pre_setup_iran" >/dev/null 2>&1 || true; ensure_dependencies_smart; }
    install_backhaul_binaries || return 1
    backhaul_ensure_tls "$TRANSPORT"

    local GRE_IF="none" SVC_NAME="backhaul-server-${ID}" CONF_FILE="/etc/backhaul/server-${ID}.toml"
    local LB_BIND_ADDR="" _lp
    for _lp in $(echo "$PORTS" | tr ',' ' '); do
        lb_port_pooled "${_lp%%=*}" && LB_BIND_ADDR=$(lb_addr_for_svc "$SVC_NAME")
    done
    local ENGINE="backhaul"
    if [[ "$NO_GRE" -eq 1 ]]; then
        ENGINE="backhaul"
        GRE_IF="none"
        backhaul_write_server_conf "$CONF_FILE" "0.0.0.0:${PORT}" "$TRANSPORT" "$TOKEN" "$PORTS"
        setup_backhaul_server_systemd "$SVC_NAME" "$CONF_FILE"
    else
        ENGINE="gre-backhaul"
        is_valid_ip "$LOCAL_GRE" || { echo -e "${RED}[!] Invalid local GRE IP: '$LOCAL_GRE'${NC}"; return 1; }
        is_valid_ip "$PEER_GRE" || { echo -e "${RED}[!] Invalid peer GRE IP: '$PEER_GRE'${NC}"; return 1; }
        gre_pair_ok "$LOCAL_GRE" "$PEER_GRE" || return 1
        if [[ "$ID" -eq 1 && "$FIRST_TUN" -eq 1 ]]; then
            GRE_IF="$TUNNEL_NAME"
            setup_gre_systemd "$LOCAL_PUB" "$REMOTE_PUB" "$LOCAL_GRE" "$PEER_GRE"
        else
            GRE_IF="gre-t${ID}"
            setup_gre_iface "$GRE_IF" "$LOCAL_PUB" "$REMOTE_PUB" "$LOCAL_GRE" "$PEER_GRE"
        fi
        backhaul_write_server_conf "$CONF_FILE" "0.0.0.0:${PORT}" "$TRANSPORT" "$TOKEN" "$PORTS"
        setup_backhaul_server_systemd "$SVC_NAME" "$CONF_FILE"
        sed -i "s/After=network.target/After=network.target ${GRE_IF}.service/" "/etc/systemd/system/${SVC_NAME}.service" 2>/dev/null || true
        systemctl daemon-reload; systemctl restart "$SVC_NAME"
    fi

    sleep 1
    if ! systemctl is-active --quiet "$SVC_NAME"; then
        echo -e "${RED}[!] Error: ${SVC_NAME} failed to start. Its config was ${CONF_FILE}.${NC}"
        peer_add_rollback "$SVC_NAME" "$GRE_IF" "$CONF_FILE"
        return 1
    fi

    if [[ "$FIRST_TUN" -eq 1 ]]; then
        tune_apply >/dev/null 2>&1 || true
        watchdog_timer_ensure >/dev/null 2>&1 || true
        init_watchdog_json >/dev/null 2>&1 || true
    fi
    # Record peer into peers.json
    local NUM_PORTS_JSON
    NUM_PORTS_JSON=$(python3 -c '
import sys, json, re
raw = sys.argv[1]
nums = []
for tok in re.split(r"[, ]+", raw):
    tok = tok.strip()
    if not tok: continue
    if "=" in tok: tok = tok.split("=")[0]
    if "-" in tok:
        parts = tok.split("-")
        try:
            start, end = int(parts[0]), int(parts[1])
            nums.extend(range(start, min(end + 1, start + 100)))
        except: pass
    else:
        try: nums.append(int(tok))
        except: pass
print(json.dumps(nums))
' "$PORTS")

    PEERS_F="$PEERS_FILE" python3 - "$ID" "$NAME" "$LOCAL_PUB" "$REMOTE_PUB" "$PORT" "$TOKEN" "${LOCAL_GRE:-}" "${PEER_GRE:-}" "$NUM_PORTS_JSON" "$GRE_IF" "$SVC_NAME" "$ENGINE" "$TRANSPORT" "$NO_GRE" "$PORTS" <<'PYEOF'
import json, os, sys
f = os.environ["PEERS_F"]
iid, name, lip, rip, fport, tok, lgre, pgre, pjson, gif, svc, eng, trans, nogre, raw_p = sys.argv[1:]
# raw_ports is a list: a string here failed the panel's peers.json decode
raw_list = [x for x in raw_p.replace(",", " ").split() if x]
d = json.load(open(f))
d.setdefault("peers", []).append({
  "id": int(iid), "name": name, "local_pub": lip, "remote_pub": rip,
  "frp_port": int(fport), "token": tok, "local_gre": lgre, "peer_gre": pgre,
  "ports": json.loads(pjson), "gre_if": gif, "frps_svc": svc, "legacy": False,
  "engine": eng, "transport": trans, "no_gre": nogre == "1", "raw_ports": raw_list
})
tmp = f + ".tmp"
json.dump(d, open(tmp, "w"), indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, f)
PYEOF

    echo -e "${GREEN}[OK] Backhaul Peer '${NAME}' (id ${ID}) added [Engine: ${ENGINE}, Transport: ${TRANSPORT}]!${NC}"
    if [[ "$NO_GRE" -eq 1 ]]; then
        echo -e "BUNDLE:$(bundle_make_backhaul "$LOCAL_PUB" "$PORT" "$TRANSPORT" "$TOKEN" "$PORTS")"
    else
        echo -e "BUNDLE:$(bundle_make_gre_backhaul "$LOCAL_PUB" "$PORT" "$LOCAL_GRE" "$PEER_GRE" "$TRANSPORT" "$TOKEN" "$PORTS")"
    fi
}

# edit full configuration of one peer ($1=id, [--name], [--remote-pub], [--carrier], [--ports])
cli_edit_peer() {
    local ID="" NAME="" REMOTE_PUB="" CARRIER="" PORTS="" PROXY_PROTOCOL="" REMOTE6=""
    local FRP_TRANSPORT="" FRP_ENCRYPTION="" FRP_COMPRESSION=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --id) ID="$2"; shift 2 ;;
            --name) NAME="$2"; shift 2 ;;
            --remote-pub) REMOTE_PUB="$2"; shift 2 ;;
            --carrier) CARRIER="$2"; shift 2 ;;
            --remote6) REMOTE6="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            --proxy-protocol) PROXY_PROTOCOL="$2"; shift 2 ;;
            --frp-transport) FRP_TRANSPORT="$2"; shift 2 ;;
            --encrypt) FRP_ENCRYPTION="on"; shift ;;
            --compress) FRP_COMPRESSION="on"; shift ;;
            --frp-encryption) FRP_ENCRYPTION="$2"; shift 2 ;;
            --frp-compression) FRP_COMPRESSION="$2"; shift 2 ;;
            -h|--help) echo 'Usage: hashem.sh edit-peer --id N [--name LABEL] [--remote-pub IP] [--carrier direct|wss:P|6to4|4in6 [--remote6 IP]] [--ports "443, 2083"] [--proxy-protocol off|v1|v2] [--frp-transport tcp|kcp|quic|websocket|wss] [--encrypt] [--compress]'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    [[ "$ID" =~ ^[0-9]+$ ]] || { echo -e "${RED}[!] --id N is required.${NC}"; return 1; }
    if [[ -z "$NAME" && -z "$REMOTE_PUB" && -z "$CARRIER" && -z "$PORTS" && -z "$PROXY_PROTOCOL" && -z "$FRP_TRANSPORT" && -z "$FRP_ENCRYPTION" && -z "$FRP_COMPRESSION" ]]; then
        echo -e "${RED}[!] Nothing to edit — specify at least one parameter.${NC}"
        return 1
    fi

    peer_init; peer_require_py || return 1
    local rec
    rec=$(peer_get "$ID")
    [[ -n "$rec" ]] || { echo -e "${RED}[!] No peer with id $ID.${NC}"; return 1; }

    local CUR_NAME CUR_REMOTE CUR_CARRIER CUR_GIF CUR_SVC
    CUR_NAME=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("name",""))')
    CUR_REMOTE=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("remote_pub",""))')
    CUR_CARRIER=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("carrier","direct"))')
    CUR_GIF=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("gre_if",""))')
    CUR_SVC=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("frps_svc","frps"))')

    # Validate remote public IP if provided
    if [[ -n "$REMOTE_PUB" ]]; then
        if [[ "$CUR_GIF" == "none" ]]; then # Backhaul without GRE: either family
            is_valid_ip_any "$REMOTE_PUB" || { echo -e "${RED}[!] Invalid remote public IP: ${REMOTE_PUB}${NC}"; return 1; }
        else
            is_valid_ip "$REMOTE_PUB" || { echo -e "${RED}[!] Invalid remote public IP: ${REMOTE_PUB} (GRE needs IPv4)${NC}"; return 1; }
        fi
        PEERS_F="$PEERS_FILE" PEER_ID="$ID" NEW_IP="$REMOTE_PUB" python3 <<'PYEOF'
import json, os, sys
f = os.environ["PEERS_F"]
pid = int(os.environ["PEER_ID"])
new_ip = os.environ["NEW_IP"]
d = json.load(open(f))
for p in d.get("peers", []):
    if p.get("id") != pid and p.get("remote_pub") == new_ip:
        print(f"[!] IP conflict: {new_ip} already used by peer '{p.get('name')}'", file=sys.stderr)
        sys.exit(1)
PYEOF
        if [[ $? -ne 0 ]]; then
            return 1
        fi
    fi

    # Validate carrier if provided
    if [[ -n "$CARRIER" ]]; then
        if [[ "$CARRIER" != "direct" && "$CARRIER" != fou:* && "$CARRIER" != wss:* && "$CARRIER" != "fou" && "$CARRIER" != "wss" && "$CARRIER" != 6to4 && "$CARRIER" != 4in6 ]]; then
            echo -e "${RED}[!] Invalid carrier mode: ${CARRIER} (must be direct, wss:PORT, 6to4 or 4in6)${NC}"
            return 1
        fi
    fi
    if [[ -n "$REMOTE6" ]]; then
        is_valid_ip6 "$REMOTE6" || { echo -e "${RED}[!] Invalid --remote6: ${REMOTE6}${NC}"; return 1; }
        gre6_set "$CUR_GIF" REMOTE6 "$REMOTE6"
    fi

    # Validate ports if provided
    local CLEANED=""
    if [[ -n "$PORTS" ]]; then
        local p
        for p in $(echo "$PORTS" | tr ',' ' '); do
            is_valid_port "$p" && CLEANED="$CLEANED $((10#$p))"
        done
        CLEANED=$(echo "$CLEANED" | xargs)
        [[ -n "$CLEANED" ]] || { echo -e "${RED}[!] --ports needs at least one valid port (1-65535).${NC}"; return 1; }

        local USED entry CONFLICT=""
        USED=$(peer_ports_used)
        for p in $CLEANED; do
            for entry in $USED; do
                local port_owner="${entry#*:}" port_num="${entry%%:*}"
                if [[ "$port_num" == "$p" ]] && [[ "$port_owner" != "$CUR_NAME" ]]; then
                    CONFLICT="$CONFLICT $p (used by peer '${port_owner}')"
                fi
            done
        done
        if [[ -n "$CONFLICT" ]]; then
            echo -e "${RED}[!] Port conflict — already claimed by another tunnel:${CONFLICT}${NC}"
            return 1
        fi
    fi

    # 1. Apply Remote IP update if changed
    if [[ -n "$REMOTE_PUB" && "$REMOTE_PUB" != "$CUR_REMOTE" ]]; then
        echo -e "${CYAN}[*] Updating GRE remote endpoint: ${CUR_REMOTE} -> ${REMOTE_PUB}...${NC}"
        if ip link show "$CUR_GIF" >/dev/null 2>&1; then
            ip tunnel change "$CUR_GIF" remote "$REMOTE_PUB" >/dev/null 2>&1 || {
                ip link set dev "$CUR_GIF" down >/dev/null 2>&1 || true
                ip tunnel change "$CUR_GIF" remote "$REMOTE_PUB" >/dev/null 2>&1 || true
                ip link set dev "$CUR_GIF" up >/dev/null 2>&1 || true
            }
        fi
        local SVC_FILE="/etc/systemd/system/${CUR_GIF}.service"
        if [[ -f "$SVC_FILE" ]]; then
            sed -i -E "s/remote [0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/remote ${REMOTE_PUB}/g" "$SVC_FILE"
            systemctl daemon-reload >/dev/null 2>&1 || true
            systemctl restart "${CUR_GIF}.service" >/dev/null 2>&1 || true
        fi
        if ! ping -c 1 -W 2 "$REMOTE_PUB" >/dev/null 2>&1; then
            echo -e "${YELLOW}[WARN] New remote IP ${REMOTE_PUB} did not reply to ping (peer may be offline or firewalling ICMP).${NC}"
        fi
    fi

    # 2. Apply Carrier update if changed
    if [[ -n "$CARRIER" && "$CARRIER" != "$CUR_CARRIER" ]]; then
        echo -e "${CYAN}[*] Applying carrier mode ${CARRIER} to interface ${CUR_GIF}...${NC}"
        carrier_apply "$CARRIER" "$CUR_GIF"
    fi

    # 3. Apply Ports update if changed
    if [[ -n "$CLEANED" ]]; then
        # FRP proxies live in frpc.toml on the foreign server; frps only
        # accepts them, and [[proxies]] in frps-N.toml breaks it. So the Iran
        # side just records the ports (peers.json, step 4) and opens the firewall.
        echo -e "${YELLOW}[i] Ports saved for ${CUR_SVC}. Apply them on the foreign server too (re-run its setup with the updated bundle).${NC}"
        for p in $CLEANED; do
            hashem_ufw_allow "${p}/tcp" "${p}/udp"
        done
    fi

    # 4. Update peers.json
    PEERS_F="$PEERS_FILE" PEER_ID="$ID" NEW_NAME="$NAME" NEW_REMOTE="$REMOTE_PUB" NEW_CARRIER="$CARRIER" NEW_PORTS="$CLEANED" NEW_PP="$PROXY_PROTOCOL" NEW_TRANS="$FRP_TRANSPORT" NEW_ENC="$FRP_ENCRYPTION" NEW_COMP="$FRP_COMPRESSION" python3 <<'PYEOF'
import json, os
f = os.environ["PEERS_F"]
pid = int(os.environ["PEER_ID"])
name = os.environ.get("NEW_NAME")
rip = os.environ.get("NEW_REMOTE")
car = os.environ.get("NEW_CARRIER")
pstr = os.environ.get("NEW_PORTS")
pp = os.environ.get("NEW_PP")
ft = os.environ.get("NEW_TRANS")
enc = os.environ.get("NEW_ENC")
comp = os.environ.get("NEW_COMP")
d = json.load(open(f))
for p in d.get("peers", []):
    if p.get("id") == pid:
        if name:
            p["name"] = name
        if rip:
            p["remote_pub"] = rip
        if car:
            p["carrier"] = car
        if pstr:
            p["ports"] = [int(x) for x in pstr.split()]
        if pp:
            p["proxy_protocol"] = pp
        if ft:
            p["frp_transport"] = ft
        if enc in ("on", "true", "1"):
            p["use_encryption"] = True
        elif enc in ("off", "false", "0"):
            p["use_encryption"] = False
        if comp in ("on", "true", "1"):
            p["use_compression"] = True
        elif comp in ("off", "false", "0"):
            p["use_compression"] = False
tmp = f + ".tmp"
json.dump(d, open(tmp, "w"), indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, f)
PYEOF

    local FINAL_NAME="${NAME:-$CUR_NAME}"
    echo -e "${GREEN}[OK] Peer '${FINAL_NAME}' (id ${ID}) updated successfully.${NC}"
}

# edit forwarded ports of one peer ($1=id, --ports "443, 2083")
cli_edit_peer_ports() {
    local ID="" PORTS=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --id) ID="$2"; shift 2 ;;
            --ports) PORTS="$2"; shift 2 ;;
            -h|--help) echo 'Usage: hashem.sh edit-peer-ports --id N --ports "443, 2083"'; return 0 ;;
            *) echo -e "${RED}[!] Unknown flag: $1${NC}"; return 1 ;;
        esac
    done
    cli_edit_peer --id "$ID" --ports "$PORTS"
}


# readable peer table for the menu
peer_list_pretty() {
    peer_init; peer_require_py || return 1
    PEERS_F="$PEERS_FILE" python3 <<'PYEOF'
import json, os, subprocess
try:
    peers = json.load(open(os.environ["PEERS_F"])).get("peers", [])
except Exception as e:
    print(f"[!] cannot read peers registry: {e}"); raise SystemExit(1)
if not peers:
    print("[*] No peer tunnels yet. Use 'Add peer tunnel' to connect a foreign server.")
    raise SystemExit(0)
tun = subprocess.run(["ip", "tunnel", "show"], capture_output=True, text=True).stdout
for p in sorted(peers, key=lambda x: x["id"]):
    gre = "up" if p.get("gre_if", "") in tun else "down"
    try:
        frp = subprocess.run(["systemctl", "is-active", p.get("frps_svc", "")],
                             capture_output=True, text=True).stdout.strip()
    except Exception:
        frp = "?"
    print(f"#{p['id']} {p['name']}: {p['remote_pub']} (GRE {p['local_gre']} peer {p['peer_gre']}, {p['gre_if']} {gre}) "
          f"| {p['frps_svc']} :{p['frp_port']} {frp} | ports: {','.join(map(str, p.get('ports', [])))}")
PYEOF
}

setup_iran_server() {
    echo -e "\n${YELLOW}====================================================${NC}"
    echo -e "${YELLOW}       STEP 1: CONFIGURING IRAN SERVER (GRE + FRPS)  ${NC}"
    echo -e "${YELLOW}====================================================${NC}"

    MY_PUBLIC_IP=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    [[ -z "$MY_PUBLIC_IP" ]] && MY_PUBLIC_IP=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)
    prompt_ip IP_IRAN "Enter IRAN Server Public IP" "$MY_PUBLIC_IP"
    prompt_ip IP_FOREIGN "Enter FOREIGN Server Public IP" ""

    prompt_port BIND_PORT "Enter FRP Bind Port" "$(gen_random_port)"
    BIND_PORT=$(ensure_port_available "$BIND_PORT" "FRP Bind Port" 0) || return 1

    AUTO_TOKEN=$(gen_token32)
    prompt_token TOKEN "Enter Secret Auth Token" "$AUTO_TOKEN"

    # single source of truth: GRE + frps + panel all happen inside
    local GP; GP=$(gre_default_pair)
    setup_iran_server_noninteractive "$IP_IRAN" "$IP_FOREIGN" "$BIND_PORT" "$TOKEN" "${GP% *}" "${GP#* }"
}

# interactive wrapper for cli_add_peer: prompts for one more foreign server.
menu_add_peer() {
    echo -e "\n${YELLOW}=== Add Peer Tunnel (connect ANOTHER foreign server to this Iran) ===${NC}"
    peer_init
    USED=$(peer_ports_used 2>/dev/null)
    [[ -n "$USED" ]] && echo -e "${CYAN}Already claimed reverse ports: ${USED}${NC}"
    local MYIP
    MYIP=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    local NAME IP_FOREIGN PORT CPORT TOKEN LGRE PGRE PPORTS
    read -p "Peer name (e.g. germany-1) [Enter for auto]: " NAME
    prompt_ip LOCAL_IRAN "Enter IRAN Server Public IP" "$MYIP"
    prompt_ip IP_FOREIGN "Enter FOREIGN Server Public IP" ""
    # suggest next free control port + GRE pair
    local NEXT_ID SU_FP SU_LG SU_PG
    NEXT_ID=$(peer_next_id 2>/dev/null || echo 2)
    SU_FP=$(gen_random_port)
    SU_LG=$(gre_py free 2>/dev/null); SU_PG=${SU_LG#* }; SU_LG=${SU_LG% *}
    [[ -n "$SU_LG" ]] || { SU_LG="10.1${NEXT_ID}.0.2"; SU_PG="10.1${NEXT_ID}.0.1"; }
    prompt_port CPORT "Enter FRP Control Port (unique per peer)" "$SU_FP"
    AUTO_TOKEN=$(gen_token32)
    prompt_token TOKEN "Peer token (each peer gets its own)" "$AUTO_TOKEN"
    prompt_ip LGRE "Local GRE IP (unique per peer)" "$SU_LG"
    prompt_ip PGRE "Peer GRE IP" "$SU_PG"
    prompt_ports PPORTS "Ports to Reverse-Tunnel"
    cli_add_peer --name "$NAME" --local-pub "$LOCAL_IRAN" --remote-pub "$IP_FOREIGN" \
        --frp-port "$CPORT" --token "$TOKEN" --local-gre "$LGRE" --peer-gre "$PGRE" --ports "$PPORTS"
    echo -e "\n${GREEN}=== On the FOREIGN server, run this script option 2 with: ===${NC}"
    echo -e "IRAN Public IP: ${CYAN}${LOCAL_IRAN}${NC} | Port: ${CYAN}${CPORT}${NC} | Token: ${CYAN}${TOKEN}${NC}"
    echo -e "GRE: local ${CYAN}${PGRE}${NC} peer ${CYAN}${LGRE}${NC} | Ports: ${CYAN}${PPORTS}${NC}"
}

menu_remove_peer() {
    echo -e "\n${YELLOW}=== Remove Peer Tunnel ===${NC}"
    peer_list_pretty || return 1
    local ID
    read -p "Peer id to remove: " ID
    cli_remove_peer --id "$ID"
}

menu_edit_peer() {
    echo -e "\n${YELLOW}=== Edit Peer Tunnel Configuration ===${NC}"
    peer_list_pretty || return 1
    local ID
    read -p "Peer id to edit: " ID
    [[ "$ID" =~ ^[0-9]+$ ]] || { echo -e "${RED}[!] Invalid Peer ID.${NC}"; return 1; }

    peer_init; peer_require_py || return 1
    local rec
    rec=$(peer_get "$ID")
    [[ -n "$rec" ]] || { echo -e "${RED}[!] No peer with id $ID.${NC}"; return 1; }

    local CUR_NAME CUR_REMOTE CUR_CARRIER CUR_PORTS
    CUR_NAME=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("name",""))')
    CUR_REMOTE=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("remote_pub",""))')
    CUR_CARRIER=$(echo "$rec" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("carrier","direct"))')
    CUR_PORTS=$(echo "$rec" | python3 -c 'import json,sys; print(", ".join(str(x) for x in json.load(sys.stdin).get("ports",[])))')

    echo -e "\n${CYAN}Editing Peer #${ID} (${CUR_NAME}):${NC}"
    echo -e "Press Enter on any field to keep its current value."

    local NEW_NAME NEW_REMOTE CAR_OPT NEW_CARRIER="" NEW_PORTS
    read -p "Name [${CUR_NAME}]: " NEW_NAME
    read -p "Remote Public IP [${CUR_REMOTE}]: " NEW_REMOTE
    echo -e "Carrier options: 1) Direct GRE  2) WSS:8443  3) 6to4  4) 4in6  (Enter to keep '${CUR_CARRIER}')"
    read -p "Select carrier [1-4]: " CAR_OPT
    local NEW_R6=""
    case "$CAR_OPT" in
        1) NEW_CARRIER="direct" ;;
        2) NEW_CARRIER="wss:8443" ;;
        3) NEW_CARRIER="6to4" ;;
        4) NEW_CARRIER="4in6"
           read -p "IPv6 of the other server (Enter to keep the saved one): " NEW_R6 ;;
        *) NEW_CARRIER="" ;;
    esac
    read -p "Forwarded ports (comma-separated) [${CUR_PORTS}]: " NEW_PORTS

    local ARGS=(--id "$ID")
    [[ -n "$NEW_NAME" ]] && ARGS+=(--name "$NEW_NAME")
    [[ -n "$NEW_REMOTE" ]] && ARGS+=(--remote-pub "$NEW_REMOTE")
    [[ -n "$NEW_CARRIER" ]] && ARGS+=(--carrier "$NEW_CARRIER")
    [[ -n "$NEW_R6" ]] && ARGS+=(--remote6 "$NEW_R6")
    [[ -n "$NEW_PORTS" ]] && ARGS+=(--ports "$NEW_PORTS")

    cli_edit_peer "${ARGS[@]}"
}

setup_foreign_server() {
    foreign_first_allowed || return 1
    echo -e "\n${YELLOW}====================================================${NC}"
    echo -e "${YELLOW}   STEP 2: CONFIGURING FOREIGN SERVER (GRE + FRPC)  ${NC}"
    echo -e "${YELLOW}====================================================${NC}"
    MY_PUBLIC_IP=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/ {for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
    [[ -z "$MY_PUBLIC_IP" ]] && MY_PUBLIC_IP=$(curl -4 -sSL --max-time 5 https://api.ipify.org 2>/dev/null)

    echo -e "Do you have a Setup Bundle from the Iran server? (${CYAN}hsh1_...${NC})"
    read -p "Enter Setup Bundle [Press Enter to configure manually]: " BUNDLE_IN
    local SERVER_PORT TOKEN INPUT_PORTS BUNDLE_USED=0 LOCAL_GRE_SET="$FOREIGN_GRE_IP" PEER_GRE_SET="$IRAN_GRE_IP"
    local IP_FOREIGN="" IP_IRAN=""
    
    if [[ -n "$BUNDLE_IN" ]]; then
        if bundle_parse "$BUNDLE_IN"; then
            echo ""
            cli_bundle_inspect "$BUNDLE_IN"
            read -p "Apply this bundle configuration? [Y/n]: " CONFIRM_APPLY
            if [[ "$CONFIRM_APPLY" =~ ^[Nn]$ ]]; then
                echo -e "${YELLOW}[*] Bundle application cancelled by user. Returning to menu.${NC}"
                return 0
            fi
            BUNDLE_USED=1
            prompt_ip IP_FOREIGN "Enter FOREIGN Server Public IP" "$MY_PUBLIC_IP"
            if [[ "$B_ENGINE" == "backhaul" ]]; then
                setup_backhaul_foreign_server_noninteractive "$IP_FOREIGN" "$B_IRAN_PUB" "$B_FRP_PORT" "$B_TOKEN" "$B_TRANSPORT"
                return $?
            elif [[ "$B_ENGINE" == "gre-backhaul" ]]; then
                setup_gre_backhaul_foreign_server_noninteractive "$IP_FOREIGN" "$B_IRAN_PUB" "$B_FRP_PORT" "$B_TOKEN" "$B_FOREIGN_GRE" "$B_IRAN_GRE" "$B_TRANSPORT"
                return $?
            fi
            IP_IRAN=$B_IRAN_PUB
            SERVER_PORT=$B_FRP_PORT
            TOKEN=$B_TOKEN
            LOCAL_GRE_SET=$B_FOREIGN_GRE
            PEER_GRE_SET=$B_IRAN_GRE
            INPUT_PORTS=$(echo "$B_PORTS" | tr ' ' ',')
            carrier_set_fou_ports "$B_FOU_P1" "$B_FOU_P2" 2>/dev/null || true
            carrier_init_kernel 2>/dev/null || true
            if [[ -z "$INPUT_PORTS" ]]; then
                prompt_ports INPUT_PORTS "Enter Ports to Reverse-Tunnel"
            fi
        else
            echo -e "${RED}[!] Invalid bundle format. Falling back to manual input.${NC}"
        fi
    fi

    if [[ "$BUNDLE_USED" -ne 1 ]]; then
        prompt_ip IP_FOREIGN "Enter FOREIGN Server Public IP" "$MY_PUBLIC_IP"
        prompt_ip IP_IRAN "Enter IRAN Server Public IP" ""
        prompt_port SERVER_PORT "Enter FRP Server Port (from Iran server)" "$(gen_random_port)"
        prompt_required TOKEN "Enter Secret Auth Token"
        prompt_ports INPUT_PORTS "Enter Ports to Reverse-Tunnel"
    fi

    PORTS_CLEANED=$(echo "$INPUT_PORTS" | tr ',' ' ')

    # single source of truth: GRE + ping + frpc + panel all happen inside
    _setup_foreign_full "$IP_FOREIGN" "$IP_IRAN" "$SERVER_PORT" "$TOKEN" "$LOCAL_GRE_SET" "$PEER_GRE_SET" "$PORTS_CLEANED"
}

