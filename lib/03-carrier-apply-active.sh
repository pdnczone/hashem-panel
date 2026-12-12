carrier_apply_active() {
    local IFNAME="${1:-}"
    local ACT=""
    if [[ -n "$IFNAME" && -f "$PEERS_FILE" ]]; then
        ACT=$(python3 -c '
import json, sys
ifname = sys.argv[1]
try:
    with open("'"$PEERS_FILE"'") as f:
        d = json.load(f)
    for p in d.get("peers", []):
        if p.get("gre_if") == ifname and p.get("carrier"):
            print(p["carrier"])
            sys.exit(0)
except Exception:
    pass
' "$IFNAME" 2>/dev/null || true)
    fi
    if [[ -z "$ACT" ]]; then
        ACT=$(carrier_get_active)
    fi
    carrier_apply "$ACT" "$IFNAME"
}

carrier_cycle_next() {
    init_carrier_json
    local NEXT
    NEXT=$(python3 -c '
import json
path = "'"$CARRIER_FILE"'"
try:
    with open(path) as f:
        d = json.load(f)
    cur = d.get("active_carrier", "direct")
    p1 = d.get("fou_port1", 443)
    p2 = d.get("fou_port2", 55555)
    wp = d.get("wss_port", 8443)
    cands = d.get("candidates", ["direct", f"fou:{p1}", f"fou:{p2}", f"wss:{wp}"])
    if cur in cands:
        idx = (cands.index(cur) + 1) % len(cands)
        next_cand = cands[idx]
    else:
        next_cand = cands[0] if cands else "direct"
    print(next_cand)
except Exception:
    print("direct")
' 2>/dev/null || echo "direct")

    carrier_apply "$NEXT" >/dev/null 2>&1
    echo "$NEXT"
}

# ---- setup bundle: one readable string with everything foreign needs ----
# Format: hsh1_<IRAN_PUB>_<FRP_PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TOKEN>[_<PORTS>][_fou<P1>-<P2>]
# Format: bh1_<IRAN_PUB>_<BH_PORT>_<TRANSPORT>_<TOKEN>[_<PORTS>]
# Format: gh1_<IRAN_PUB>_<BH_PORT>_<IRAN_GRE>_<FOREIGN_GRE>_<TRANSPORT>_<TOKEN>[_<PORTS>]
BUNDLE_PREFIX="hsh1_"
BUNDLE_PREFIX_BACKHAUL="bh1_"
BUNDLE_PREFIX_GRE_BACKHAUL="gh1_"

bundle_make() { # $1=iran_pub $2=frp_port $3=iran_gre $4=foreign_gre $5=token [$6="p1 p2"] [$7="p1-p2"] [$8=transport]
    local IRAN_PUB=$1 FRP_PORT=$2 IRAN_GRE=$3 FOREIGN_GRE=$4 TOKEN=$5 PORTS_SP=${6:-} FOU_ARG=${7:-} FRP_TRANS=${8:-}
    local PORTS_DASH=""
    if [[ -n "$PORTS_SP" ]]; then
        PORTS_DASH=$(echo "$PORTS_SP" | xargs | tr ' ' '-')
    fi
    if [[ -z "$FOU_ARG" ]]; then
        local P1 P2
        read -r P1 P2 <<< "$(carrier_get_fou_ports 2>/dev/null || echo '443 55555')"
        FOU_ARG="${P1}-${P2}"
    fi
    local TR_SUFFIX=""
    if [[ -n "$FRP_TRANS" && "$FRP_TRANS" != "tcp" ]]; then
        TR_SUFFIX="_tr-${FRP_TRANS}"
    fi
    if [[ -n "$PORTS_DASH" ]]; then
        echo "${BUNDLE_PREFIX}${IRAN_PUB}_${FRP_PORT}_${IRAN_GRE}_${FOREIGN_GRE}_${TOKEN}_${PORTS_DASH}_fou${FOU_ARG}${TR_SUFFIX}"
    else
        echo "${BUNDLE_PREFIX}${IRAN_PUB}_${FRP_PORT}_${IRAN_GRE}_${FOREIGN_GRE}_${TOKEN}__fou${FOU_ARG}${TR_SUFFIX}"
    fi
}

bundle_make_backhaul() { # $1=iran_pub $2=bh_port $3=transport $4=token [$5="ports"]
    local IRAN_PUB=$1 BH_PORT=$2 TRANSPORT=${3:-tcpmux} TOKEN=$4 PORTS=${5:-}
    TRANSPORT=$(backhaul_bundle_transport "$TRANSPORT")
    local P_STR=""
    if [[ -n "$PORTS" ]]; then
        P_STR=$(echo "$PORTS" | tr ' ' ',' | tr -s ',')
    fi
    if [[ -n "$P_STR" ]]; then
        echo "${BUNDLE_PREFIX_BACKHAUL}${IRAN_PUB}_${BH_PORT}_${TRANSPORT}_${TOKEN}_${P_STR}"
    else
        echo "${BUNDLE_PREFIX_BACKHAUL}${IRAN_PUB}_${BH_PORT}_${TRANSPORT}_${TOKEN}"
    fi
}

bundle_make_gre_backhaul() { # $1=iran_pub $2=bh_port $3=iran_gre $4=foreign_gre $5=transport $6=token [$7="ports"]
    local IRAN_PUB=$1 BH_PORT=$2 IRAN_GRE=$3 FOREIGN_GRE=$4 TRANSPORT=${5:-tcpmux} TOKEN=$6 PORTS=${7:-}
    TRANSPORT=$(backhaul_bundle_transport "$TRANSPORT")
    local P_STR=""
    if [[ -n "$PORTS" ]]; then
        P_STR=$(echo "$PORTS" | tr ' ' ',' | tr -s ',')
    fi
    if [[ -n "$P_STR" ]]; then
        echo "${BUNDLE_PREFIX_GRE_BACKHAUL}${IRAN_PUB}_${BH_PORT}_${IRAN_GRE}_${FOREIGN_GRE}_${TRANSPORT}_${TOKEN}_${P_STR}"
    else
        echo "${BUNDLE_PREFIX_GRE_BACKHAUL}${IRAN_PUB}_${BH_PORT}_${IRAN_GRE}_${FOREIGN_GRE}_${TRANSPORT}_${TOKEN}"
    fi
}

bundle_parse() {
    local IN=$1
    if [[ "$IN" == ${BUNDLE_PREFIX_BACKHAUL}* ]]; then
        B_ENGINE="backhaul"; B_IRAN_PUB=""; B_FRP_PORT=""; B_TRANSPORT="tcpmux"; B_TOKEN=""; B_PORTS=""; B_UDP=0
        local rest=${IN#${BUNDLE_PREFIX_BACKHAUL}}
        local a b c d e
        IFS=_ read -r a b c d e <<<"$rest"
        [[ -n "$a" && -n "$b" && -n "$c" && -n "$d" ]] || return 1
        is_valid_ip_any "$a" || return 1
        is_valid_port "$b" || return 1
        [[ ${#d} -ge 1 && ${#d} -le 128 ]] || return 1
        B_IRAN_PUB="$a"
        B_FRP_PORT="$((10#$b))"
        B_TRANSPORT="${c%%+udp*}"; [[ "$c" == *+udp* ]] && { B_UDP=1; BH_ACCEPT_UDP=1; BH_UDP_PORT=${c##*+udp}; }
        B_TOKEN="$d"
        B_PORTS="${e:-}"
        return 0
    elif [[ "$IN" == ${BUNDLE_PREFIX_GRE_BACKHAUL}* ]]; then
        B_ENGINE="gre-backhaul"; B_IRAN_PUB=""; B_FRP_PORT=""; B_IRAN_GRE=""; B_FOREIGN_GRE=""; B_TRANSPORT="tcpmux"; B_TOKEN=""; B_PORTS=""; B_UDP=0
        local rest=${IN#${BUNDLE_PREFIX_GRE_BACKHAUL}}
        local a b c d e f g
        IFS=_ read -r a b c d e f g <<<"$rest"
        [[ -n "$a" && -n "$b" && -n "$c" && -n "$d" && -n "$e" && -n "$f" ]] || return 1
        is_valid_ip "$a" || return 1
        is_valid_port "$b" || return 1
        is_valid_ip "$c" || return 1
        is_valid_ip "$d" || return 1
        [[ ${#f} -ge 1 && ${#f} -le 128 ]] || return 1
        B_IRAN_PUB="$a"
        B_FRP_PORT="$((10#$b))"
        B_IRAN_GRE="$c"
        B_FOREIGN_GRE="$d"
        B_TRANSPORT="${e%%+udp*}"; [[ "$e" == *+udp* ]] && { B_UDP=1; BH_ACCEPT_UDP=1; BH_UDP_PORT=${e##*+udp}; }
        B_TOKEN="$f"
        B_PORTS="${g:-}"
        return 0
    fi
    B_ENGINE="frp"; B_IRAN_PUB=""; B_FRP_PORT=""; B_IRAN_GRE=""; B_FOREIGN_GRE=""; B_TOKEN=""; B_PORTS=""; B_TRANSPORT="tcp"; B_UDP=0; B_FOU_P1=443; B_FOU_P2=55555
    local rest a b c d e f g h
    [[ "$IN" == ${BUNDLE_PREFIX}* ]] || return 1
    rest=${IN#${BUNDLE_PREFIX}}
    IFS=_ read -r a b c d e f g h <<<"$rest"
    [[ -n "$a" && -n "$b" && -n "$c" && -n "$d" && -n "$e" ]] || return 1
    is_valid_ip "$a" || return 1
    is_valid_port "$b" || return 1
    is_valid_ip "$c" || return 1
    is_valid_ip "$d" || return 1
    [[ ${#e} -ge 1 && ${#e} -le 128 ]] || return 1
    local CLEANED="" p
    if [[ -n "${f:-}" && "$f" != fou* && "$f" != tr-* ]]; then
        for p in $(echo "$f" | tr -- '-,' '  '); do
            is_valid_port "$p" && CLEANED="$CLEANED $((10#$p))"
        done
        CLEANED=$(echo "$CLEANED" | xargs)
        [[ -n "$CLEANED" ]] || return 1
    fi
    local FOU_RAW=""
    for seg in "$f" "$g" "$h"; do
        if [[ "$seg" == tr-* ]]; then
            B_TRANSPORT="${seg#tr-}"
        elif [[ "$seg" == fou* ]]; then
            FOU_RAW="$seg"
        fi
    done
    if [[ -n "$FOU_RAW" ]]; then
        local FP1 FP2
        IFS=- read -r FP1 FP2 <<< "${FOU_RAW#fou}"
        is_valid_port "$FP1" && B_FOU_P1=$((10#$FP1))
        is_valid_port "$FP2" && B_FOU_P2=$((10#$FP2))
    fi
    B_IRAN_PUB=$a; B_FRP_PORT=$((10#$b)); B_IRAN_GRE=$c; B_FOREIGN_GRE=$d; B_TOKEN=$e; B_PORTS=$CLEANED
    return 0
}
prompt_ip() { # $1=varname $2=label $3=default (empty = required)
    local __var=$1 __label=$2 __def=$3 __in
    while true; do
        if [[ -n "$__def" ]]; then
            read -p "$__label [Default: $__def]: " __in
            __in=${__in:-$__def}
        else
            read -p "$__label: " __in
        fi
        if is_valid_ip "$__in"; then printf -v "$__var" '%s' "$__in"; return 0; fi
        echo -e "${RED}[!] Invalid IPv4 address: '${__in}'. Example: 203.0.113.10${NC}"
    done
}

prompt_port() { # $1=varname $2=label $3=default
    local __var=$1 __label=$2 __def=$3 __in
    while true; do
        read -p "$__label [Default: $__def]: " __in
        __in=${__in:-$__def}
        if is_valid_port "$__in"; then printf -v "$__var" '%s' "$((10#$__in))"; return 0; fi
        echo -e "${RED}[!] Invalid port: '${__in}'. Must be 1-65535.${NC}"
    done
}

prompt_required() { # $1=varname $2=label — must be non-empty
    local __var=$1 __label=$2 __in
    while true; do
        read -p "$__label: " __in
        if [[ -n "$__in" ]]; then printf -v "$__var" '%s' "$__in"; return 0; fi
        echo -e "${RED}[!] This field is required and cannot be empty.${NC}"
    done
}

prompt_token() { # $1=varname $2=label $3=default (empty accepts default)
    local __var=$1 __label=$2 __def=$3 __in
    while true; do
        read -p "$__label [Press Enter for: $__def]: " __in
        __in="${__in:-$__def}"
        if [[ "$__in" == *"_"* ]]; then
            echo -e "${RED}[!] Token cannot contain underscores ('_') as it breaks the bundle format.${NC}"
        else
            printf -v "$__var" '%s' "$__in"
            return 0
        fi
    done
}

prompt_ports() { # $1=varname $2=label — at least one valid port
    local __var=$1 __label=$2 __in __ok p
    while true; do
        read -p "$__label (e.g. 443, 2083, 1051-1060): " __in
        __ok=$(expand_ports "$__in")
        if [[ -n "$__ok" ]]; then printf -v "$__var" '%s' "$__ok"; return 0; fi
        echo -e "${RED}[!] Enter at least one valid port (1-65535) or range (1051-1060).${NC}"
    done
}

# validate_setup_common checks non-interactive args with the same rules as
# the prompts above. Prints a clear error per bad field, returns non-zero.
# Inner GRE addresses (gre_pair.go in the panel has the same rules). A tunnel's two ends are the two hosts of one /30.
#   gre_py free                the first free pair: "IRAN FOREIGN"
#   gre_py clash A B [IFACE]   why A/B cannot be used; IFACE's own address and
#                              the tunnel recorded for it do not count. A line that starts with
#                              "warn:" is only a network of this server around the pair.
gre_py() {
    command -v python3 >/dev/null 2>&1 || return 0
    PEERS_F="${PEERS_FILE:-}" HUBS_F="${HUBS_FILE:-}" IRAN_D="$IRAN_GRE_IP" FOREIGN_D="$FOREIGN_GRE_IP" \
        ADDRS=$(ip -o -4 addr show 2>/dev/null | awk '{print $2, $4}') python3 - "$@" <<'PYEOF'
import ipaddress, json, os, sys
net = lambda a: ipaddress.ip_network(a if "/" in a else a + "/30", strict=False)
op, args = sys.argv[1], sys.argv[2:]
skip = args[2] if op == "clash" and len(args) > 2 else ""
used = []  # (network, who, is a tunnel)
own = set()
for line in os.environ.get("ADDRS", "").splitlines():
    f = line.split()
    if len(f) == 2 and skip and f[0].split("@")[0] == skip:
        own.add(f[1].split("/")[0])
    if len(f) != 2 or f[0].split("@")[0] in ("lo", skip):
        continue
    try:
        n = ipaddress.ip_interface(f[1])
    except ValueError:
        continue
    used.append((net(str(n.ip)), f[0].split("@")[0], True))
    if n.network.prefixlen < 30:
        used.append((n.network, f[0].split("@")[0] + " " + str(n.network), False))
for f, key, ends in (("PEERS_F", "peers", ("local_gre", "peer_gre")), ("HUBS_F", "hubs", ("iran_gre", "foreign_gre"))):
    try:
        recs = json.load(open(os.environ[f])).get(key, [])
    except Exception:
        continue
    for r in recs:
        if r.get("gre_if") in (skip, "none", "") and r.get("gre_if") is not None:
            continue
        for e in ends:
            try:
                used.append((net(r.get(e) or ""), r.get("name") or key, True))
            except ValueError:
                pass
def hit(a):
    n = net(a)
    return sorted((u for u in used if u[0].overlaps(n)), key=lambda u: not u[2])
if op == "free":
    c = [(os.environ["IRAN_D"], os.environ["FOREIGN_D"])]
    c += [("10.1%d.0.2" % k, "10.1%d.0.1" % k) for k in range(1, 90)]
    c += [("172.30.%d.2" % k, "172.30.%d.1" % k) for k in range(1, 61)]
    c += [("192.168.%d.2" % k, "192.168.%d.1" % k) for k in range(191, 251)]
    for a, b in c:
        if not hit(a):
            print(a, b)
            break
else:
    a, b = args[0].split("/")[0], args[1].split("/")[0]
    try:
        # the pair a tunnel has now stays allowed, whatever its shape
        if a not in own and (net(a) != net(b) or a == b or not all(0 < int(ipaddress.ip_address(x)) % 4 < 3 for x in (a, b))):
            print("%s and %s are not the two ends of one /30 (as 10.11.0.2 and 10.11.0.1)" % (a, b))
            sys.exit()
    except ValueError:
        sys.exit()
    h = hit(a)
    if h:
        print(("%s/30 is already used by %s" if h[0][2] else "warn:%s/30 is inside this server's network %s") % (net(a).network_address, h[0][1]))
PYEOF
}

# gre_pair_ok A B [IFACE]: refuses a pair another tunnel uses, warns about one
# inside a network of this server.
gre_pair_ok() {
    local why
    why=$(gre_py clash "$@" 2>/dev/null)
    case "$why" in
        "") return 0 ;;
        warn:*) echo -e "${YELLOW}[!] GRE ${why#warn:}: its hosts at these two addresses are not reachable any more.${NC}"; return 0 ;;
    esac
    echo -e "${RED}[!] GRE address: ${why}.${NC}"
    local f; f=$(gre_py free 2>/dev/null)
    [[ -n "$f" ]] && echo -e "${YELLOW}    Free here: --local-gre ${f% *} --peer-gre ${f#* } (Iran side).${NC}"
    return 1
}

# gre_other_end A: the other host of A's /30.
gre_other_end() {
    local a=${1%/*} d
    d=${a##*.}
    [[ "$d" =~ ^[0-9]+$ ]] || return 0
    if (( d % 2 == 0 )); then echo "${a%.*}.$((d - 1))"; else echo "${a%.*}.$((d + 1))"; fi
}

# gre_default_pair: the pair a first tunnel gets when none is given: the one
# it has now, else a free one. Prints "IRAN FOREIGN".
gre_default_pair() {
    local f="" own
    if ip link show "$TUNNEL_NAME" >/dev/null 2>&1; then
        own=$(ip -o -4 addr show 2>/dev/null | awk -v d="$TUNNEL_NAME" '{sub(/@.*/, "", $2)} $2 == d {sub(/\/.*/, "", $4); print $4; exit}')
        # on a server that was the foreign end the same pair, the other way round
        case "$own" in
            "") ;;
            *[13579]) f="$(gre_other_end "$own") $own" ;;
            *) f="$own $(gre_other_end "$own")" ;;
        esac
    else
        f=$(gre_py free 2>/dev/null)
    fi
    echo "${f:-$IRAN_GRE_IP $FOREIGN_GRE_IP}"
}

validate_setup_common() { # $1=local_pub $2=remote_pub $3=frp_port $4=local_gre
    local ok=1
    is_valid_ip "$1" || { echo -e "${RED}[!] Invalid local public IP: '$1'${NC}"; ok=0; }
    is_valid_ip "$2" || { echo -e "${RED}[!] Invalid remote public IP: '$2'${NC}"; ok=0; }
    is_valid_port "$3" || { echo -e "${RED}[!] Invalid FRP port: '$3' (must be 1-65535)${NC}"; ok=0; }
    is_valid_ip "$4" || { echo -e "${RED}[!] Invalid local GRE IP: '$4'${NC}"; ok=0; }
    return $((1 - ok))
}

tunnel_present() {
    ip link show "$TUNNEL_NAME" >/dev/null 2>&1 && return 0
    ip tunnel show 2>/dev/null | grep -q "$TUNNEL_NAME" && return 0
    [[ -f "${CONFIG_DIR}/frps.toml" || -f "${CONFIG_DIR}/frpc.toml" ]] && return 0
    return 1
}

# ---- Dial route (foreign side): how frpc / backhaul-client reaches the Iran hub ----
# The control connection can go over the GRE inner address (default) or straight
# to the hub's public IP (the hub listens on 0.0.0.0). When GRE is blocked on one
# path (ICMP/protocol 47 dropped) the public route keeps FRP alive.
# dial.env keeps: DIAL_MODE=auto|gre|public  DIAL_KIND=frp|backhaul  DIAL_GRE  DIAL_PUBLIC
dial_env_file() { echo "${CONFIG_DIR}/dial.env"; }

dial_env_write() { # $1=mode $2=kind $3=gre_ip $4=public_ip
    mkdir -p "$CONFIG_DIR"
    printf 'DIAL_MODE=%s\nDIAL_KIND=%s\nDIAL_GRE=%s\nDIAL_PUBLIC=%s\n' "$1" "$2" "$3" "$4" > "$(dial_env_file)"
    chmod 600 "$(dial_env_file)" 2>/dev/null || true
    rm -f "${CONFIG_DIR}/dial.streak" "${CONFIG_DIR}/dial.hold"
}

dial_env_get() { # $1=KEY
    local f; f="$(dial_env_file)"
    [[ -f "$f" ]] || return 1
    sed -n "s/^$1=//p" "$f" | head -n1
}

dial_conf_file() { # $1=kind
    if [[ "$1" == "backhaul" ]]; then echo "${BACKHAUL_CONFIG_DIR:-/etc/backhaul}/client.toml"; else echo "${CONFIG_DIR}/frpc.toml"; fi
}

dial_service() { [[ "$1" == "backhaul" ]] && echo backhaul-client || echo frpc; }

dial_current_addr() { # $1=kind -> host currently dialled
    local f; f="$(dial_conf_file "$1")"
    [[ -f "$f" ]] || return 1
    if [[ "$1" == "backhaul" ]]; then
        hostonly "$(sed -n -E 's/^remote_addr[[:space:]]*=[[:space:]]*"([^"]*)".*/\1/p' "$f" | head -n1)"
    else
        sed -n 's/^serverAddr[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$f" | head -n1
    fi
}

dial_current_port() { # $1=kind
    local f; f="$(dial_conf_file "$1")"
    [[ -f "$f" ]] || return 1
    if [[ "$1" == "backhaul" ]]; then
        sed -n -E 's/^remote_addr[[:space:]]*=[[:space:]]*".*:([0-9]+)".*/\1/p' "$f" | head -n1
    else
        sed -n 's/^serverPort[[:space:]]*=[[:space:]]*\([0-9]*\).*/\1/p' "$f" | head -n1
    fi
}

# GRE is "usable" when its inner address answers ping or accepts the control port.
dial_gre_usable() { # $1=gre_ip $2=port
    ping -c 2 -W 2 "$1" >/dev/null 2>&1 && return 0
    [[ "$1" =~ ^[0-9a-fA-F.:]+$ && "$2" =~ ^[0-9]+$ ]] || return 1
    timeout 3 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$1" "$2" >/dev/null 2>&1 && return 0
    return 1
}

dial_pick() { # $1=mode $2=gre_ip $3=public_ip $4=port -> chosen address
    case "$1" in
        gre)    echo "$2" ;;
        public) echo "$3" ;;
        *)      if dial_gre_usable "$2" "$4"; then echo "$2"; else echo "$3"; fi ;;
    esac
}

dial_apply_addr() { # $1=kind $2=addr $3=port
    local f; f="$(dial_conf_file "$1")"
    [[ -f "$f" ]] || return 1
    if [[ "$1" == "backhaul" ]]; then
        sed -i -E "s|^remote_addr[[:space:]]*=.*|remote_addr = \"$(hostport "$2" "$3")\"|" "$f"
    else
        sed -i -E "s|^serverAddr[[:space:]]*=.*|serverAddr = \"$2\"|" "$f"
    fi
}

# Older installs have no dial.env: rebuild it from the live GRE interface + client config.
dial_env_ensure() {
    [[ -f "$(dial_env_file)" ]] && return 0
    local kind="" cur pub inner gre a b c d
    if [[ -f "${CONFIG_DIR}/frpc.toml" ]]; then kind=frp
    elif [[ -f "${BACKHAUL_CONFIG_DIR:-/etc/backhaul}/client.toml" ]]; then kind=backhaul
    else return 1; fi
    cur=$(dial_current_addr "$kind"); [[ -n "$cur" ]] || return 1
    pub=$(ip tunnel show "$TUNNEL_NAME" 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="remote") print $(i+1)}' | head -n1)
    inner=$(ip -4 addr show dev "$TUNNEL_NAME" 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -n1)
    gre=""
    if [[ "$cur" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]]; then
        gre="$cur"
    elif [[ -n "$inner" ]]; then
        IFS=. read -r a b c d <<< "$inner"
        if (( d % 2 == 0 )); then gre="$a.$b.$c.$((d - 1))"; else gre="$a.$b.$c.$((d + 1))"; fi
    fi
    [[ -z "$pub" && "$cur" != "$gre" ]] && pub="$cur"
    [[ -n "$gre" && -n "$pub" ]] || return 1
    dial_env_write auto "$kind" "$gre" "$pub"
}

# dial_reselect [mode]: re-evaluate the route and rewrite the client config.
# Prints "changed:<addr>" / "same:<addr>". Does NOT restart the service.
dial_reselect() {
    dial_env_ensure || return 1
    local mode kind gre pub port cur want
    kind=$(dial_env_get DIAL_KIND); gre=$(dial_env_get DIAL_GRE); pub=$(dial_env_get DIAL_PUBLIC)
    mode="${1:-$(dial_env_get DIAL_MODE)}"; mode="${mode:-auto}"
    port=$(dial_current_port "$kind"); cur=$(dial_current_addr "$kind")
    [[ -n "$kind" && -n "$port" && -n "$cur" ]] || return 1
    # an explicit choice clears the hold; a service restart (no argument) keeps it
    if [[ -n "${1:-}" ]]; then
        rm -f "$(dial_hold_file)"
    elif [[ "$mode" == "auto" && "$cur" == "$pub" ]] && dial_hold_active; then
        echo "same:$cur"; return 0
    fi
    want=$(dial_pick "$mode" "$gre" "$pub" "$port")
    [[ -n "$want" ]] || return 1
    if [[ "$want" == "$cur" ]]; then
        echo "same:$cur"
    else
        dial_apply_addr "$kind" "$want" "$port" || return 1
        echo "changed:$want"
    fi
}

# True when the client already holds an established session to its server
# (TCP, or a connected UDP socket for the udp / kcp / quic transports).
dial_connected() { # $1=addr $2=port
    { ss -Htn state established; ss -Hun state established; } 2>/dev/null | awk -v a="$1:$2" '$4==a {f=1} END {exit !f}'
}

# The client's transport rides UDP (Backhaul udp, FRP kcp / quic).
dial_transport_udp() { # $1=kind
    local f; f="$(dial_conf_file "$1")"
    grep -Eq '^[[:space:]]*(transport|transport\.protocol)[[:space:]]*=[[:space:]]*"(udp|kcp|quic)"' "$f" 2>/dev/null
}

# GRE can carry the client again. TCP transports need the control port to accept
# over GRE: ping alone is not enough, some paths pass ICMP and drop TCP.
dial_gre_back_ok() { # $1=kind $2=gre_ip $3=port
    if dial_transport_udp "$1"; then
        ping -c 3 -W 2 "$2" >/dev/null 2>&1
    else
        [[ "$2" =~ ^[0-9a-fA-F.:]+$ && "$3" =~ ^[0-9]+$ ]] || return 1
        timeout 3 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$2" "$3" >/dev/null 2>&1
    fi
}

# Ticks in a row GRE must answer before the client moves back to it (1 tick = 1 min).
DIAL_BACK_TICKS="${DIAL_BACK_TICKS:-5}"
DIAL_BACK_WAIT="${DIAL_BACK_WAIT:-20}"
# After a failed move back to GRE the client stays on the public IP this long (s).
DIAL_HOLD_SECS="${DIAL_HOLD_SECS:-1800}"
dial_streak_file() { echo "${CONFIG_DIR}/dial.streak"; }
dial_hold_file() { echo "${CONFIG_DIR}/dial.hold"; }
dial_hold_active() {
    local t; t=$(cat "$(dial_hold_file)" 2>/dev/null)
    [[ "$t" =~ ^[0-9]+$ ]] && (( $(date +%s) - t < DIAL_HOLD_SECS ))
}

# Watchdog hook (auto mode only).
#  On GRE: GRE died and the client is not connected -> go public.
#  On the public IP: GRE answered DIAL_BACK_TICKS ticks in a row -> go back to GRE,
#  and return to the public IP if the client cannot connect over GRE.
dial_watch_tick() {
    [[ -f "$(dial_env_file)" ]] || return 0
    [[ "$(dial_env_get DIAL_MODE)" == "auto" ]] || return 0
    local kind gre pub port cur svc n i
    kind=$(dial_env_get DIAL_KIND); gre=$(dial_env_get DIAL_GRE); pub=$(dial_env_get DIAL_PUBLIC)
    port=$(dial_current_port "$kind"); cur=$(dial_current_addr "$kind")
    [[ -n "$port" && -n "$gre" && -n "$pub" && "$gre" != "$pub" ]] || return 0
    svc=$(dial_service "$kind")
    if [[ "$cur" == "$gre" ]]; then
        rm -f "$(dial_streak_file)"
        dial_connected "$cur" "$port" && return 0
        dial_gre_usable "$gre" "$port" && return 0
        dial_apply_addr "$kind" "$pub" "$port" || return 0
        systemctl restart "$svc" >/dev/null 2>&1 || true
        log_msg "tunnel" "WARN" "GRE path to ${gre} dead; ${svc} now dials Iran public ${pub}:${port}" 2>/dev/null || true
        return 0
    fi
    [[ "$cur" == "$pub" ]] || return 0
    dial_hold_active && return 0
    n=0
    if dial_gre_back_ok "$kind" "$gre" "$port"; then
        n=$(cat "$(dial_streak_file)" 2>/dev/null); [[ "$n" =~ ^[0-9]+$ ]] || n=0
        n=$((n + 1))
    fi
    if (( n < DIAL_BACK_TICKS )); then
        echo "$n" > "$(dial_streak_file)" 2>/dev/null || true
        return 0
    fi
    rm -f "$(dial_streak_file)"
    dial_apply_addr "$kind" "$gre" "$port" || return 0
    systemctl restart "$svc" >/dev/null 2>&1 || true
    for ((i = 0; i < DIAL_BACK_WAIT; i++)); do
        dial_connected "$gre" "$port" && break
        sleep 1
    done
    if dial_connected "$gre" "$port"; then
        log_msg "tunnel" "INFO" "GRE path to ${gre} answers again; ${svc} is back on GRE" 2>/dev/null || true
        return 0
    fi
    date +%s > "$(dial_hold_file)" 2>/dev/null || true
    dial_apply_addr "$kind" "$pub" "$port" || return 0
    systemctl restart "$svc" >/dev/null 2>&1 || true
    log_msg "tunnel" "WARN" "GRE to ${gre} answered but ${svc} could not connect over it; staying on public ${pub}:${port}" 2>/dev/null || true
}

