panel_tls_issue() { # $1=domain [$2=email, "-" = none] — Let's Encrypt for the panel
    local DOMAIN=${1:-} EMAIL=${2:-}
    [[ -z "$DOMAIN" ]] && read -r -p "Panel domain (e.g. panel.example.com, must point to this server): " DOMAIN
    [[ -z "$DOMAIN" ]] && { echo -e "${RED}[!] Domain is required.${NC}"; return 1; }
    # Clean domain from scheme or port
    DOMAIN=$(echo "$DOMAIN" | sed -e 's|^[^/]*//||' -e 's|/.*$||' -e 's|:.*$||' | tr '[:upper:]' '[:lower:]')
    [[ -z "$EMAIL" && -t 0 ]] && read -r -p "Email for expiry notices [Enter to skip]: " EMAIL
    [[ "$EMAIL" == "-" ]] && EMAIL=""
    # The panel binary installs certbot, opens the firewall, checks DNS and
    # port 80, and names the certificate after the domain (Settings tab code).
    if panel_supports "tls \["; then
        "$PANEL_BIN" tls issue "$DOMAIN" ${EMAIL:+"$EMAIL"} || return 1
        panel_restart_quiet
        return 0
    fi

    # Pre-flight 1: Port 80 check
    if ss -tulpn 2>/dev/null | grep -q ":80 " || lsof -i :80 >/dev/null 2>&1; then
        echo -e "${YELLOW}[!] Warning: Port 80 is currently occupied. If using Nginx/Caddy, consider reverse proxying to panel port.${NC}"
    fi

    # Pre-flight 2: DNS check
    if command -v getent >/dev/null 2>&1; then
        local RESOLVED_IP
        RESOLVED_IP=$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | head -n1)
        if [[ -z "$RESOLVED_IP" ]]; then
            echo -e "${RED}[!] DNS resolution failed for ${DOMAIN}. Please verify DNS records before proceeding.${NC}"
            return 1
        fi
    fi

    if ! command -v certbot >/dev/null 2>&1; then
        echo -e "${CYAN}[*] Installing certbot...${NC}"
        { apt-get update -qq && apt-get install -y -qq certbot; } || dnf install -y certbot || yum install -y certbot \
            || { echo -e "${RED}[!] certbot install failed.${NC}"; return 1; }
    fi
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
        ufw allow 80/tcp >/dev/null 2>&1 || true
    fi

    # Atomic backup of previous certs
    mkdir -p /etc/gre-panel/tls
    [[ -f /etc/gre-panel/tls/server.crt ]] && cp -f /etc/gre-panel/tls/server.crt /etc/gre-panel/tls/server.crt.bak
    [[ -f /etc/gre-panel/tls/server.key ]] && cp -f /etc/gre-panel/tls/server.key /etc/gre-panel/tls/server.key.bak
    [[ -f /etc/gre-panel/tls/meta.json ]] && cp -f /etc/gre-panel/tls/meta.json /etc/gre-panel/tls/meta.json.bak

    echo -e "${CYAN}[*] Issuing Let's Encrypt certificate for ${DOMAIN}...${NC}"
    local ARGS=(certonly --standalone --non-interactive --agree-tos --preferred-challenges http --http-01-port 80 --cert-name "$DOMAIN" -d "$DOMAIN")
    if [[ -n "$EMAIL" ]]; then ARGS+=(-m "$EMAIL"); else ARGS+=(--register-unsafely-without-email); fi
    if ! certbot "${ARGS[@]}"; then
        echo -e "${RED}[!] certbot failed — check DNS and port 80 accessibility.${NC}"
        # Rollback
        [[ -f /etc/gre-panel/tls/server.crt.bak ]] && mv -f /etc/gre-panel/tls/server.crt.bak /etc/gre-panel/tls/server.crt
        [[ -f /etc/gre-panel/tls/server.key.bak ]] && mv -f /etc/gre-panel/tls/server.key.bak /etc/gre-panel/tls/server.key
        [[ -f /etc/gre-panel/tls/meta.json.bak ]] && mv -f /etc/gre-panel/tls/meta.json.bak /etc/gre-panel/tls/meta.json
        echo -e "${YELLOW}[*] Previous panel configuration kept intact. Tunnels unaffected.${NC}"
        return 1
    fi

    cp "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" /etc/gre-panel/tls/server.crt
    cp "/etc/letsencrypt/live/${DOMAIN}/privkey.pem" /etc/gre-panel/tls/server.key
    chmod 600 /etc/gre-panel/tls/server.key
    echo "{\"domain\":\"$DOMAIN\",\"issued_at\":\"$(date '+%F %T')\"}" > /etc/gre-panel/tls/meta.json
    rm -f /etc/gre-panel/tls/*.bak

    # Reload only gre-panel (NEVER touch tunnel services)
    systemctl restart gre-panel 2>/dev/null || true
    sleep 2
    local PORT BASE TPORT
    PORT=$(grep -o '"port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); PORT=${PORT:-7777}
    BASE=$(grep -o '"base_path": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4)
    TPORT=$(grep -o '"tls_port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); TPORT=${TPORT:-7443}
    echo -e "${GREEN}[OK] HTTPS ready: ${CYAN}https://${DOMAIN}:${TPORT}/${BASE}${NC}"
    echo -e "${GREEN}    HTTP still works: ${CYAN}http://<this-server-ip>:${PORT}/${BASE}${NC}"
    echo -e "${GREEN}    Tunnel infrastructure continues running without interruption.${NC}"
}

panel_tls_remove() {
    if panel_supports "tls \["; then
        "$PANEL_BIN" tls remove || return 1
        panel_restart_quiet
        return 0
    fi
    echo -e "${CYAN}[*] Removing custom domain and HTTPS certificates...${NC}"
    rm -f /etc/gre-panel/tls/server.crt /etc/gre-panel/tls/server.key /etc/gre-panel/tls/meta.json /etc/gre-panel/tls/*.bak
    systemctl restart gre-panel 2>/dev/null || true
    local PORT BASE
    PORT=$(grep -o '"port": *[0-9]*' /etc/gre-panel/panel.json 2>/dev/null | grep -o '[0-9]*'); PORT=${PORT:-7777}
    BASE=$(grep -o '"base_path": *"[^"]*"' /etc/gre-panel/panel.json 2>/dev/null | cut -d'"' -f4)
    echo -e "${GREEN}[OK] Domain removed. Panel reverted to HTTP: ${CYAN}http://<this-server-ip>:${PORT}/${BASE}${NC}"
    echo -e "${GREEN}    Active tunnels remain fully operational.${NC}"
}

# panel_tls_renew: renew the panel certificate the way it was made.
panel_tls_renew() {
    if panel_supports "tls \["; then
        "$PANEL_BIN" tls renew || return 1
        panel_restart_quiet
        return 0
    fi
    local D
    D=$(grep -o '"domain": *"[^"]*"' /etc/gre-panel/tls/meta.json 2>/dev/null | cut -d'"' -f4)
    [[ -n "$D" ]] || { echo -e "${RED}[!] No certificate to renew.${NC}"; return 1; }
    certbot renew --cert-name "$D" --non-interactive || return 1
    cp -f "/etc/letsencrypt/live/${D}/fullchain.pem" /etc/gre-panel/tls/server.crt
    cp -f "/etc/letsencrypt/live/${D}/privkey.pem" /etc/gre-panel/tls/server.key
    chmod 600 /etc/gre-panel/tls/server.key
    panel_restart_quiet
}

panel_tls_status() {
    if panel_supports "tls \["; then "$PANEL_BIN" tls status; return; fi
    if [[ -f /etc/gre-panel/tls/server.crt ]]; then
        openssl x509 -in /etc/gre-panel/tls/server.crt -noout -subject -enddate 2>/dev/null
    else
        echo "HTTPS: off (no certificate)"
    fi
}

gen_token32() { # 32-char alphanumeric secret (FRP auth token)
    tr -dc A-Za-z0-9 </dev/urandom | head -c 32 2>/dev/null || openssl rand -hex 16
}

gen_random_port() { # random port 20000-60000 for FRP
    if command -v shuf >/dev/null 2>&1; then
        shuf -i 20000-60000 -n 1
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c 'import random; print(random.randint(20000, 60000))'
    else
        awk 'BEGIN{srand(); print int(20000 + rand() * 40001)}'
    fi
}

# ---- Carrier & Multi-Protocol Failover (Direct GRE <-> FOU UDP) ----
init_carrier_json() {
    mkdir -p "$PANEL_CONFIG_DIR"
    if [[ ! -f "$CARRIER_FILE" ]]; then
        cat << 'EOF' > "$CARRIER_FILE"
{
  "mode": "direct",
  "active_carrier": "direct",
  "fou_port1": 443,
  "fou_port2": 55555,
  "wss_port": 8443,
  "candidates": [
    "direct",
    "wss:8443"
  ],
  "last_switch": "",
  "switch_count": 0
}
EOF
        chmod 600 "$CARRIER_FILE" 2>/dev/null || true
    fi
}

carrier_get_mode() {
    init_carrier_json
    python3 -c '
import json
try:
    with open("'"$CARRIER_FILE"'") as f:
        d = json.load(f)
        m = d.get("mode", "direct")
        if m == "auto":
            d["mode"] = "direct"
            with open("'"$CARRIER_FILE"'.tmp", "w") as ftmp:
                json.dump(d, ftmp, indent=2)
            import os
            os.replace("'"$CARRIER_FILE"'.tmp", "'"$CARRIER_FILE"'")
            print("direct")
        else:
            print(m)
except Exception:
    print("direct")
' 2>/dev/null || echo "direct"
}

carrier_get_active() {
    init_carrier_json
    python3 -c '
import json
try:
    with open("'"$CARRIER_FILE"'") as f:
        print(json.load(f).get("active_carrier", "direct"))
except Exception:
    print("direct")
' 2>/dev/null || echo "direct"
}

carrier_get_fou_ports() {
    init_carrier_json
    python3 -c '
import json
try:
    with open("'"$CARRIER_FILE"'") as f:
        d = json.load(f)
        p1 = d.get("fou_port1", 443)
        p2 = d.get("fou_port2", 55555)
        print(f"{p1} {p2}")
except Exception:
    print("443 55555")
' 2>/dev/null || echo "443 55555"
}

carrier_set_mode() {
    local M="$1"
    [[ "$M" == "auto" ]] && M="direct"
    [[ "$M" == "direct" || "$M" == fou:* || "$M" == wss* || "$M" == 6to4 || "$M" == 4in6 ]] || return 1
    init_carrier_json
    python3 -c '
import json, sys
p = "'"$CARRIER_FILE"'"
try:
    with open(p) as f:
        d = json.load(f)
except Exception:
    d = {}
d["mode"] = sys.argv[1]
with open(p + ".tmp", "w") as f:
    json.dump(d, f, indent=2)
import os
os.replace(p + ".tmp", p)
os.chmod(p, 0o600)
' "$M" 2>/dev/null || true
}

carrier_set_fou_ports() {
    local P1=$1 P2=$2
    is_valid_port "$P1" || return 1
    is_valid_port "$P2" || return 1
    init_carrier_json
    python3 -c '
import json, sys
p = "'"$CARRIER_FILE"'"
p1 = int(sys.argv[1])
p2 = int(sys.argv[2])
try:
    with open(p) as f:
        d = json.load(f)
except Exception:
    d = {}
wp = d.get("wss_port", 8443)
d["fou_port1"] = p1
d["fou_port2"] = p2
d["candidates"] = ["direct", f"wss:{wp}"]
with open(p + ".tmp", "w") as f:
    json.dump(d, f, indent=2)
import os
os.replace(p + ".tmp", p)
os.chmod(p, 0o600)
' "$P1" "$P2" 2>/dev/null || true
}

carrier_init_kernel() {
    modprobe fou >/dev/null 2>&1 || true
    modprobe ip_gre >/dev/null 2>&1 || true
    local P1 P2
    read -r P1 P2 <<< "$(carrier_get_fou_ports)"
    if is_valid_port "$P1"; then
        ip fou add port "$P1" ipproto 47 >/dev/null 2>&1 || true
        iptables -C INPUT -p udp --dport "$P1" -j ACCEPT >/dev/null 2>&1 || \
            iptables -I INPUT 1 -p udp --dport "$P1" -j ACCEPT >/dev/null 2>&1 || true
        if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
            ufw allow "$P1"/udp >/dev/null 2>&1 || true
        fi
    fi
    if is_valid_port "$P2" && [[ "$P2" != "$P1" ]]; then
        ip fou add port "$P2" ipproto 47 >/dev/null 2>&1 || true
        iptables -C INPUT -p udp --dport "$P2" -j ACCEPT >/dev/null 2>&1 || \
            iptables -I INPUT 1 -p udp --dport "$P2" -j ACCEPT >/dev/null 2>&1 || true
        if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
            ufw allow "$P2"/udp >/dev/null 2>&1 || true
        fi
    fi
    local WP=8443
    if [[ -f "$CARRIER_FILE" ]] && command -v python3 >/dev/null 2>&1; then
        WP=$(python3 -c "import json; print(json.load(open('$CARRIER_FILE')).get('wss_port', 8443))" 2>/dev/null || echo 8443)
    fi
    iptables -C INPUT -p tcp --dport "$WP" -j ACCEPT >/dev/null 2>&1 || \
        iptables -I INPUT 1 -p tcp --dport "$WP" -j ACCEPT >/dev/null 2>&1 || true
    # WSS can come in over IPv6 too
    ip6tables -C INPUT -p tcp --dport "$WP" -j ACCEPT >/dev/null 2>&1 || \
        ip6tables -I INPUT 1 -p tcp --dport "$WP" -j ACCEPT >/dev/null 2>&1 || true
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
        ufw allow "$WP"/tcp >/dev/null 2>&1 || true
    fi
    ip fou add port 19998 ipproto 47 >/dev/null 2>&1 || true
}

# Path MTU. When Diagnostics finds that 1380-byte packets do not cross the
# tunnel, the panel saves the largest size that does in $PANEL_CONFIG_DIR/gre_mtu.
# Everything that sets the GRE MTU or the MSS clamp goes through these, so a
# restart, a carrier switch or Optimize does not put 1380 back.
gre_path_mtu() {
    local v=""
    [[ -r "$PANEL_CONFIG_DIR/gre_mtu" ]] && v=$(tr -dc '0-9' < "$PANEL_CONFIG_DIR/gre_mtu" 2>/dev/null)
    if [[ -n "$v" ]] && (( v >= 1200 && v < 1380 )); then echo "$v"; fi
}

# gre_mtu_for DEFAULT: the MTU an interface gets, never above the path MTU.
gre_mtu_for() {
    local p; p=$(gre_path_mtu)
    if [[ -n "$p" ]] && (( p < $1 )); then echo "$p"; else echo "$1"; fi
}

gre_mss() {
    local p; p=$(gre_path_mtu)
    if [[ -n "$p" ]]; then echo $(( p - 40 )); else echo 1340; fi
}

# mss_clamp_set CHAIN [match...]: one fixed clamp at gre_mss. The 1340 rule
# from before a path MTU was saved goes, since the larger clamp would win.
mss_clamp_set() {
    local chain="$1"; shift
    local mss; mss=$(gre_mss)
    if [[ "$mss" != "1340" ]]; then
        while iptables -t mangle -D "$chain" -p tcp --tcp-flags SYN,RST SYN "$@" -j TCPMSS --set-mss 1340 >/dev/null 2>&1; do :; done
    fi
    iptables -t mangle -C "$chain" -p tcp --tcp-flags SYN,RST SYN "$@" -j TCPMSS --set-mss "$mss" >/dev/null 2>&1 || \
        iptables -t mangle -A "$chain" -p tcp --tcp-flags SYN,RST SYN "$@" -j TCPMSS --set-mss "$mss" >/dev/null 2>&1 || true
    # Copies of the rule (a saved ruleset restored at boot next to ours, or
    # two runs at once) are removed until one is left. They are counted in
    # the rule listing, so the last one is never deleted.
    local line n
    line="-A ${chain}${*:+ $*} -p tcp -m tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss ${mss}"
    n=$(iptables -t mangle -S "$chain" 2>/dev/null | grep -cxF -- "$line")
    [[ "$n" =~ ^[0-9]+$ ]] || n=0
    while (( n > 1 )); do
        iptables -t mangle -D "$chain" -p tcp --tcp-flags SYN,RST SYN "$@" -j TCPMSS --set-mss "$mss" >/dev/null 2>&1 || break
        n=$(( n - 1 ))
    done
}

# mss_clamp_drop CHAIN [match...]: remove our fixed clamp, whichever size.
mss_clamp_drop() {
    local chain="$1"; shift
    local m
    for m in 1340 $(gre_mss); do
        iptables -t mangle -D "$chain" -p tcp --tcp-flags SYN,RST SYN "$@" -j TCPMSS --set-mss "$m" >/dev/null 2>&1 || true
    done
}

# ---- 6to4 / 4in6: the GRE device rides on IPv6 ----
# 6to4: a sit tunnel (IP protocol 41) between the servers' IPv4 addresses
# carries a private IPv6 /64, and an ip6gre device on it keeps the tunnel's
# name and inner IPv4. 4in6: the ip6gre device runs between the servers'
# public IPv6 addresses. FRP, Backhaul, the inner /30, the MTU keeper and the
# counters see the same interface either way. Each tunnel's ends are kept in
# $PANEL_CONFIG_DIR/gre6/IF.env (REMOTE4, LOCAL4, REMOTE6, LOCAL6), since an
# ip6gre device no longer shows its IPv4 ends.
gre6_env_file() { echo "$PANEL_CONFIG_DIR/gre6/$1.env"; }

gre6_get() { # IF KEY
    local f; f=$(gre6_env_file "$1")
    [[ -r "$f" ]] || return 0
    sed -n "s/^$2=//p" "$f" | head -n1
}

gre6_set() { # IF KEY VALUE
    local f; f=$(gre6_env_file "$1")
    mkdir -p "$(dirname "$f")"
    { grep -v "^$2=" "$f" 2>/dev/null; echo "$2=$3"; } > "$f.tmp" && mv "$f.tmp" "$f"
    chmod 600 "$f" 2>/dev/null || true
}

gre6_sit_name() { local n="hs6-$1"; echo "${n:0:15}"; }

# gre_dev_kind IF: gre, ip6gre, sit or empty (a sit prints its proto first:
# "sit ip6ip remote ...")
gre_dev_kind() {
    ip -d -o link show dev "$1" 2>/dev/null | grep -oE ' (ip6gre|gre|sit) ([a-z0-9]+ )?remote ' | head -n1 | awk '{print $1}'
}

# gre_dev_ends IF: "REMOTE LOCAL" of a tunnel device
gre_dev_ends() {
    ip -d -o link show dev "$1" 2>/dev/null | awk '{for (i = 1; i < NF; i++) {if ($i == "remote") r = $(i + 1); if ($i == "local") l = $(i + 1)}} END {print r, l}'
}

# gre6_ula INNER: "LOCAL REMOTE", the sit's private IPv6 ends. They come from
# the tunnel's inner /30 (10.10.10.2 and .1 -> fd68:6173:a0a:a00::2 and ::1),
# so both servers pick the same /64 without exchanging anything.
gre6_ula() {
    local a b c d base peer
    IFS=. read -r a b c d <<<"${1%/*}"
    [[ -n "$d" ]] || return 1
    base=$((d & ~3))
    if ((d == base + 1)); then peer=$((base + 2)); else peer=$((base + 1)); fi
    printf 'fd68:6173:%x:%x::%x fd68:6173:%x:%x::%x\n' $((a * 256 + b)) $((c * 256 + base)) "$d" $((a * 256 + b)) $((c * 256 + base)) "$peer"
}

# gre6_firewall TARGET IF: let the carrier's packets in from the other server
gre6_firewall() {
    local r
    if [[ "$1" == 6to4 ]]; then
        r=$(gre6_get "$2" REMOTE4)
        [[ -n "$r" ]] && { iptables -C INPUT -p 41 -s "$r" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p 41 -s "$r" -j ACCEPT 2>/dev/null; }
    elif [[ "$1" == 4in6 ]]; then
        r=$(gre6_get "$2" REMOTE6)
        [[ -n "$r" ]] && command -v ip6tables >/dev/null 2>&1 && \
            { ip6tables -C INPUT -p 47 -s "$r" -j ACCEPT 2>/dev/null || ip6tables -I INPUT 1 -p 47 -s "$r" -j ACCEPT 2>/dev/null; }
    fi
    true
}

# gre6_rebuild IF TARGET INNER: delete IF and create it again as the device
# TARGET needs: ip6gre over a sit (6to4), ip6gre over IPv6 (4in6), or a plain
# gre (any other carrier, which then sets its own encap). The routes on IF
# come back afterwards; the caller restores the inner address and MTU.
# pick_local6 R6: this server's IPv6 address that gets an answer from R6.
# A provider may route only one of two addresses (the static one, not a SLAAC
# one next to it) while the kernel picks the dead one as the source, so each
# is tried, static ones first; else the route's source towards R6.
pick_local6() {
    local r6=$1 a addrs all
    all=$(ip -6 -o addr show scope global 2>/dev/null | grep -vE ' (temporary|deprecated|tentative|dadfailed)')
    addrs=$( { grep -v ' dynamic' <<<"$all"; grep ' dynamic' <<<"$all"; } \
        | awk '{for(i=1;i<=NF;i++) if($i=="inet6"){split($(i+1),a,"/"); print a[1]}}' | grep -viE '^(fe80|f[cd])')
    if [[ $(wc -w <<<"$addrs") -gt 1 ]]; then
        for a in $addrs; do
            ping -6 -n -c 2 -i 0.3 -W 2 -I "$a" "$r6" >/dev/null 2>&1 && { echo "$a"; return 0; }
        done
    fi
    ip -6 route get "$r6" 2>/dev/null | sed -n 's/.* src \([0-9a-fA-F:]*\).*/\1/p' | head -n1
}

gre6_rebuild() {
    local dev=$1 target=$2 inner=$3 kind r4 l4 r6 l6 sit ul ur routes
    kind=$(gre_dev_kind "$dev")
    if [[ "$kind" == gre ]]; then # remember the IPv4 ends before the device goes
        read -r r4 l4 <<<"$(gre_dev_ends "$dev")"
        [[ -n "$r4" && "$r4" != any ]] && gre6_set "$dev" REMOTE4 "$r4"
        [[ -n "$l4" && "$l4" != any ]] && gre6_set "$dev" LOCAL4 "$l4"
    fi
    r4=$(gre6_get "$dev" REMOTE4); l4=$(gre6_get "$dev" LOCAL4)
    r6=$(gre6_get "$dev" REMOTE6); l6=$(gre6_get "$dev" LOCAL6)
    sit=$(gre6_sit_name "$dev")
    case "$target" in
        6to4) [[ -n "$r4" ]] || { echo "6to4: the IPv4 address of the other server is unknown" >&2; return 1; }
              read -r ul ur <<<"$(gre6_ula "$inner")"
              [[ -n "$ur" ]] || { echo "6to4: no inner IPv4 on $dev" >&2; return 1; } ;;
        4in6) [[ -n "$r6" ]] || { echo "4in6: the IPv6 address of the other server is unknown" >&2; return 1; }
              # an ip6gre without a local address cannot send (the kernel
              # gives it no xmit capability): take the route's source
              [[ -n "$l6" ]] || l6=$(pick_local6 "$r6")
              [[ -n "$l6" ]] || { echo "4in6: this server has no IPv6 route to $r6" >&2; return 1; } ;;
        *)    [[ -n "$r4" ]] || { echo "$target: the IPv4 address of the other server is unknown" >&2; return 1; } ;;
    esac
    [[ "$target" == 6to4 || "$target" == 4in6 ]] && { [[ -d /proc/sys/net/ipv6 ]] || { echo "$target: IPv6 is disabled in this kernel" >&2; return 1; }; }
    routes=$(ip -4 route show dev "$dev" 2>/dev/null | grep -v ' proto kernel ')
    ip link del "$dev" >/dev/null 2>&1 || ip tunnel del "$dev" >/dev/null 2>&1 || true
    ip link del "$sit" >/dev/null 2>&1 || true
    local rc=0
    case "$target" in
        6to4)
            modprobe sit >/dev/null 2>&1; modprobe ip6_gre >/dev/null 2>&1
            if ip link add "$sit" type sit ${l4:+local "$l4"} remote "$r4" ttl 255; then
                sysctl -qw "net.ipv6.conf.$sit.disable_ipv6=0" >/dev/null 2>&1 || true
                ip link set "$sit" up mtu 1480
                ip -6 addr add "$ul/64" dev "$sit" nodad 2>/dev/null || true
                ip link add "$dev" type ip6gre local "$ul" remote "$ur" hoplimit 255 encaplimit none || rc=1
            else
                rc=1
            fi
            ;;
        4in6)
            modprobe ip6_gre >/dev/null 2>&1
            ip link add "$dev" type ip6gre ${l6:+local "$l6"} remote "$r6" hoplimit 255 encaplimit none || rc=1
            ;;
        *)
            ip link add "$dev" type gre ${l4:+local "$l4"} remote "$r4" ttl 255 2>/dev/null || \
                ip link add "$dev" type gre remote "$r4" ttl 255 || rc=1
            ;;
    esac
    if ((rc)); then # never leave the tunnel without its device: plain GRE again
        ip link del "$sit" >/dev/null 2>&1 || true
        ip link del "$dev" >/dev/null 2>&1 || true
        [[ -n "$r4" ]] && ip link add "$dev" type gre ${l4:+local "$l4"} remote "$r4" ttl 255 2>/dev/null
    fi
    ip link set "$dev" up
    [[ -n "$inner" ]] && ip addr replace "$inner" dev "$dev" 2>/dev/null
    local r
    while read -r r; do
        [[ -n "$r" ]] && ip route replace $r dev "$dev" 2>/dev/null
    done <<<"$routes"
    ((rc)) && return 1
    gre6_firewall "$target" "$dev"
    return 0
}

carrier_apply() {
    local TARGET="$1"
    local SPECIFIC_IF="${2:-}"
    [[ -z "$TARGET" ]] && TARGET="direct"
    carrier_init_kernel

    local IFS_TO_APPLY=()
    if [[ -n "$SPECIFIC_IF" ]]; then
        IFS_TO_APPLY+=("$SPECIFIC_IF")
    else
        local dev
        for dev in $( (ip -o link show type gre; ip -o link show type ip6gre) 2>/dev/null | awk -F': ' '{print $2}' | cut -d'@' -f1); do
            # hpt0: the panel's path test, never a tunnel (keyed GRE, removed after the test);
            # hcg*/hcc*: a GRE sold to a customer / bought from a seller (plain GRE at both ends)
            [[ "$dev" == "gre0" || "$dev" == "gretap0" || "$dev" == "ip6gre0" || "$dev" == hpt* || "$dev" == hcg* || "$dev" == hcc* ]] && continue
            IFS_TO_APPLY+=("$dev")
        done
        if [[ ${#IFS_TO_APPLY[@]} -eq 0 ]]; then
            IFS_TO_APPLY+=("$TUNNEL_NAME")
        fi
    fi

    local ANY_APPLIED=0
    for dev in "${IFS_TO_APPLY[@]}"; do
        if ip link show "$dev" >/dev/null 2>&1; then
            # Record current IPv4 address so it can NEVER be lost when toggling state
            local DEV_IP=""
            DEV_IP=$(ip -o -4 addr show dev "$dev" 2>/dev/null | awk '{print $4}' | head -1)
            if [[ -z "$DEV_IP" ]]; then
                if [[ "$dev" == "$TUNNEL_NAME" ]]; then
                    # the address its unit sets, else the default
                    DEV_IP=$(grep -o "addr replace [0-9.]*/30" "/etc/systemd/system/${dev}.service" 2>/dev/null | awk '{print $3; exit}')
                    if [[ -n "$DEV_IP" ]]; then
                        :
                    elif [[ -f "/etc/frp/frps.toml" ]]; then
                        DEV_IP="10.10.10.2/30"
                    elif [[ -f "/etc/frp/frpc.toml" ]]; then
                        DEV_IP="10.10.10.1/30"
                    fi
                fi
            fi

            local TARGET_MTU=1380
            [[ "$TARGET" == wss* ]] && TARGET_MTU=1360
            TARGET_MTU=$(gre_mtu_for "$TARGET_MTU")

            local CHANGED=0
            # 6to4 / 4in6, or back from them: another kind of device
            if [[ "$TARGET" == 6to4 || "$TARGET" == 4in6 || "$(gre_dev_kind "$dev")" == ip6gre ]]; then
                if gre6_rebuild "$dev" "$TARGET" "$DEV_IP"; then
                    [[ "$TARGET" == 6to4 || "$TARGET" == 4in6 ]] && CHANGED=1
                    ANY_APPLIED=1
                elif [[ "$TARGET" == 6to4 || "$TARGET" == 4in6 ]]; then
                    return 1
                fi
            fi
            if [[ "$TARGET" == 6to4 || "$TARGET" == 4in6 ]]; then
                :
            elif [[ "$TARGET" == "direct" ]]; then
                iptables -t nat -D OUTPUT -p udp --dport 19999 -j DNAT --to-destination 127.0.0.1:19999 >/dev/null 2>&1 || true
                if ip link set dev "$dev" type gre encap none >/dev/null 2>&1; then
                    CHANGED=1
                else
                    ip link set dev "$dev" down >/dev/null 2>&1 || true
                    if ip link set dev "$dev" type gre encap none >/dev/null 2>&1; then
                        CHANGED=1
                    fi
                fi
                ANY_APPLIED=1
            elif [[ "$TARGET" == fou:* ]]; then
                iptables -t nat -D OUTPUT -p udp --dport 19999 -j DNAT --to-destination 127.0.0.1:19999 >/dev/null 2>&1 || true
                local DPORT="${TARGET#fou:}"
                if is_valid_port "$DPORT"; then
                    ip fou add port "$DPORT" ipproto 47 >/dev/null 2>&1 || true
                    if ip link set dev "$dev" type gre encap fou encap-sport auto encap-dport "$DPORT" >/dev/null 2>&1; then
                        CHANGED=1
                    else
                        ip link set dev "$dev" down >/dev/null 2>&1 || true
                        if ip link set dev "$dev" type gre encap fou encap-sport auto encap-dport "$DPORT" >/dev/null 2>&1; then
                            CHANGED=1
                        fi
                    fi
                    ANY_APPLIED=1
                fi
            elif [[ "$TARGET" == wss* ]]; then
                local WPORT="8443"
                [[ "$TARGET" == wss:* ]] && WPORT="${TARGET#wss:}"
                is_valid_port "$WPORT" || WPORT="8443"
                iptables -C INPUT -p tcp --dport "$WPORT" -j ACCEPT >/dev/null 2>&1 || \
                    iptables -I INPUT 1 -p tcp --dport "$WPORT" -j ACCEPT >/dev/null 2>&1 || true
                ip6tables -C INPUT -p tcp --dport "$WPORT" -j ACCEPT >/dev/null 2>&1 || \
                    ip6tables -I INPUT 1 -p tcp --dport "$WPORT" -j ACCEPT >/dev/null 2>&1 || true
                if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
                    ufw allow "$WPORT"/tcp >/dev/null 2>&1 || true
                fi
                ip fou add port 19998 ipproto 47 >/dev/null 2>&1 || true
                iptables -t nat -C OUTPUT -p udp --dport 19999 -j DNAT --to-destination 127.0.0.1:19999 >/dev/null 2>&1 || \
                    iptables -t nat -A OUTPUT -p udp --dport 19999 -j DNAT --to-destination 127.0.0.1:19999 >/dev/null 2>&1 || true
                if ip link set dev "$dev" type gre encap fou encap-sport auto encap-dport 19999 >/dev/null 2>&1; then
                    CHANGED=1
                else
                    ip link set dev "$dev" down >/dev/null 2>&1 || true
                    if ip link set dev "$dev" type gre encap fou encap-sport auto encap-dport 19999 >/dev/null 2>&1; then
                        CHANGED=1
                    fi
                fi
                ANY_APPLIED=1
            fi

            # If dynamic changelink is unsupported by this kernel, re-instantiate cleanly in-place
            if [[ "$CHANGED" -eq 0 ]]; then
                local REMOTE_PUB LOCAL_PUB
                REMOTE_PUB=$(ip tunnel show "$dev" 2>/dev/null | awk '/remote/ {for(i=1;i<=NF;i++) if($i=="remote") print $(i+1)}' | head -1)
                LOCAL_PUB=$(ip tunnel show "$dev" 2>/dev/null | awk '/local/ {for(i=1;i<=NF;i++) if($i=="local") print $(i+1)}' | head -1)
                if [[ -n "$REMOTE_PUB" ]]; then
                    ip tunnel del "$dev" >/dev/null 2>&1 || ip link del "$dev" >/dev/null 2>&1 || true
                    local LOCAL_OPTS=""
                    [[ -n "$LOCAL_PUB" && "$LOCAL_PUB" != "any" ]] && LOCAL_OPTS="local $LOCAL_PUB"
                    if [[ "$TARGET" == "direct" ]]; then
                        ip link add name "$dev" type gre $LOCAL_OPTS remote "$REMOTE_PUB" ttl 255 >/dev/null 2>&1 || true
                    elif [[ "$TARGET" == fou:* ]]; then
                        local DPORT="${TARGET#fou:}"
                        ip link add name "$dev" type gre $LOCAL_OPTS remote "$REMOTE_PUB" ttl 255 encap fou encap-sport auto encap-dport "$DPORT" >/dev/null 2>&1 || true
                    elif [[ "$TARGET" == wss* ]]; then
                        ip link add name "$dev" type gre $LOCAL_OPTS remote "$REMOTE_PUB" ttl 255 encap fou encap-sport auto encap-dport 19999 >/dev/null 2>&1 || true
                    fi
                    # Fallback safeguard: if encap creation failed, re-create as direct GRE so tunnel is never left broken
                    if ! ip link show "$dev" >/dev/null 2>&1; then
                        ip link add name "$dev" type gre $LOCAL_OPTS remote "$REMOTE_PUB" ttl 255 >/dev/null 2>&1 || \
                        ip tunnel add "$dev" mode gre $LOCAL_OPTS remote "$REMOTE_PUB" ttl 255 >/dev/null 2>&1 || true
                    fi
                    ANY_APPLIED=1
                fi
            fi

            # Always bring interface up with proper MTU and restore inner IPv4 address
            ip link set dev "$dev" up mtu "$TARGET_MTU" >/dev/null 2>&1 || true
            if [[ -n "$DEV_IP" ]]; then
                if ! ip -o -4 addr show dev "$dev" 2>/dev/null | grep -qF "${DEV_IP%/*}"; then
                    ip addr add "$DEV_IP" dev "$dev" >/dev/null 2>&1 || true
                fi
            fi
            mss_clamp_set POSTROUTING
        fi
    done

    python3 -c '
import json, time, sys
p = "'"$CARRIER_FILE"'"
try:
    with open(p) as f:
        d = json.load(f)
except Exception:
    d = {}
d["active_carrier"] = sys.argv[1]
d["last_switch"] = time.strftime("%Y-%m-%d %H:%M:%S")
d["switch_count"] = int(d.get("switch_count", 0)) + 1
with open(p + ".tmp", "w") as f:
    json.dump(d, f, indent=2)
import os
os.replace(p + ".tmp", p)
os.chmod(p, 0o600)
' "$TARGET" 2>/dev/null || true

    if [[ $ANY_APPLIED -eq 1 ]]; then
        return 0
    fi
    # Don't call systemctl restart recursively if invoked from a systemd service hook
    if [[ -z "${SYSTEMD_EXEC_PID:-}" && -z "${INVOCATION_ID:-}" && -n "${IFS_TO_APPLY[0]:-}" ]]; then
        systemctl restart "${IFS_TO_APPLY[0]}.service" >/dev/null 2>&1 || true
    fi
    return 0
}

