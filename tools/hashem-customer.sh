#!/usr/bin/env bash
# hashem-customer.sh: the foreign end of a tunnel bought from a Hashem seller.
#
# The seller's panel (Customers tab) gives a kit, "hsk1.<...>", for each of
# your foreign servers. On that server run:
#
#   sudo bash hashem-customer.sh install hsk1.XXXX   # set up or update the tunnel
#                                          (--yes: no question, for scripts)
#   sudo bash hashem-customer.sh status              # every tunnel and its state
#   sudo bash hashem-customer.sh remove NAME|all     # take tunnels away
#   bash hashem-customer.sh config hsk1.XXXX         # print the tunnel's config only
#
# The kit says which engine the seller sold: FRP (frpc v0.71.0), Backhaul
# (v0.7.2), Xray (Xray-core v26.3.27, reverse or direct) or Bagher (SSH:
# the seller's server logs in to this one's sshd as a locked-down user and
# frpc v0.71.0 runs through it; install prints a reply code for the
# seller, `reply hsk1.XXXX` prints it again). The installer
# downloads that engine from its official release (sha256 checked) to
# /usr/local/lib/hashem-customer, writes its config to /etc/hashem-customer
# and runs one systemd unit per tunnel (a GRE kit adds a fenced GRE unit,
# hcustgre-*: over it this server takes only the tunnel's replies).
# The kit is data: every value is checked and the config is written here,
# never taken from the kit. Your services keep running on this server; users
# reach them on the same ports on the seller's Iran server. No Hashem panel
# and no license are needed.
set -euo pipefail

FRP_VERSION="0.71.0"
FRP_SHA256_amd64="84f27e39f11169f7adcef8e8b70c9329de17747b1f14dad9fb95eef5682ea716"
FRP_SHA256_arm64="f33c293c275d8fc68c654b6fba8f10b2551d6463d09a9fc9cffb7227eae82266"
BACKHAUL_VERSION="v0.7.2"
BACKHAUL_SHA256_amd64="57bf95c2eabeddb1152d2e94ac42f4310883ce0fb909ee2a57bd53503b2dabbc"
BACKHAUL_SHA256_arm64="9a424c97ff16fc3f682e8314c418790d2b5bf3136e008edbb6cd402ea00999f6"
XRAY_VERSION="v26.3.27"
XRAY_SHA256_amd64="23cd9af937744d97776ee35ecad4972cf4b2109d1e0fe6be9930467608f7c8ae"
XRAY_SHA256_arm64="4d30283ae614e3057f730f67cd088a42be6fdf91f8639d82cb69e48cde80413c"
BIN_DIR="${HASHEM_CUSTOMER_BIN_DIR:-/usr/local/lib/hashem-customer}"
CONF_DIR="${HASHEM_CUSTOMER_CONF_DIR:-/etc/hashem-customer}"
UNIT_DIR="${HASHEM_SYSTEMD_DIR:-/etc/systemd/system}"

die() { echo "[!] $*" >&2; exit 1; }
say() { echo "[*] $*"; }

# kit_decode KIT: sets K_ENGINE K_NAME K_SERVER K_PORT K_TRANSPORT K_TOKEN
# K_UDP K_PORTS (and for Xray K_UUID K_PBK K_SID K_SNI K_PATH K_KCPPW), each
# checked against a strict pattern (the kit is pasted, never trusted).
kit_decode() {
    local kit=$1 body line key val
    [[ "$kit" =~ ^hsk1\.[A-Za-z0-9_-]{20,4000}$ ]] || die "not a Hashem kit (it starts with hsk1.): copy it again from the seller"
    body=${kit#hsk1.}
    body=$(printf '%s' "$body" | tr '_-' '/+')
    while (( ${#body} % 4 )); do body="${body}="; done
    body=$(printf '%s' "$body" | base64 -d 2>/dev/null) || die "the kit is damaged: copy it again"
    K_V="" K_NAME="" K_SERVER="" K_PORT="" K_TRANSPORT="" K_TOKEN="" K_UDP="" K_PORTS="" K_ENGINE=""
    K_UUID="" K_PBK="" K_SID="" K_SNI="" K_PATH="" K_KCPPW="" K_PK="" K_SSHPUB=""
    K_GPUB="" K_GIN="" K_GOUT=""
    while IFS= read -r line; do
        [[ -z "$line" ]] && continue
        key=${line%%=*}
        val=${line#*=}
        case "$key" in
            v) K_V=$val ;;
            name) K_NAME=$val ;;
            server) K_SERVER=$val ;;
            port) K_PORT=$val ;;
            transport) K_TRANSPORT=$val ;;
            token) K_TOKEN=$val ;;
            udp) K_UDP=$val ;;
            ports) K_PORTS=$val ;;
            engine) K_ENGINE=$val ;;
            uuid) K_UUID=$val ;;
            pbk) K_PBK=$val ;;
            sid) K_SID=$val ;;
            sni) K_SNI=$val ;;
            path) K_PATH=$val ;;
            kcppw) K_KCPPW=$val ;;
            pk) K_PK=$val ;;
            sshpub) K_SSHPUB=$val ;;
            gpub) K_GPUB=$val ;;
            gin) K_GIN=$val ;;
            gout) K_GOUT=$val ;;
        esac
    done <<< "$body"
    case "$K_V" in
        1) K_ENGINE=frp ;;  # kits from before Backhaul and Xray
        2|3) ;;
        *) die "this kit needs a newer hashem-customer.sh (kit version ${K_V:-?})" ;;
    esac
    [[ "$K_ENGINE" =~ ^(frp|backhaul|xray|xray-direct|bagher)$ ]] || die "kit: bad engine"
    [[ "$K_NAME" =~ ^hsell-[0-9]{1,6}-[0-9]{1,4}$ ]] || die "kit: bad name"
    [[ "$K_SERVER" =~ ^[A-Za-z0-9]([A-Za-z0-9.:-]{0,251}[A-Za-z0-9])?$ ]] || die "kit: bad server address"
    valid_port "$K_PORT" || die "kit: bad control port"
    case "$K_ENGINE" in
        frp) [[ "$K_TRANSPORT" =~ ^(tcp|kcp|quic|websocket)$ ]] || die "kit: bad transport" ;;
        backhaul) [[ "$K_TRANSPORT" =~ ^(tcp|tcpmux|ws|wsmux|wss|wssmux)$ ]] || die "kit: bad transport" ;;
        bagher) [[ "$K_TRANSPORT" == ssh ]] || die "kit: bad transport"
            [[ "$K_SSHPUB" =~ ^AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$ ]] || die "kit: bad SSH key" ;;
        xray|xray-direct) [[ "$K_TRANSPORT" =~ ^(reality|xhttp|grpc|kcp)$ ]] || die "kit: bad transport"
            [[ "$K_UUID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || die "kit: bad uuid"
            if [[ "$K_TRANSPORT" == kcp ]]; then
                [[ "$K_KCPPW" =~ ^[0-9a-f]{8,64}$ ]] || die "kit: bad mKCP password"
            else
                [[ "$K_PBK" =~ ^[A-Za-z0-9_-]{43}$ ]] || die "kit: bad Reality key"
                [[ "$K_SID" =~ ^[0-9a-f]{0,16}$ ]] || die "kit: bad Reality short id"
                [[ "$K_SNI" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$ ]] || die "kit: bad SNI"
                [[ "$K_ENGINE" != xray-direct || "$K_PK" =~ ^[A-Za-z0-9_-]{43}$ ]] || die "kit: bad Reality private key"
            fi
            case "$K_TRANSPORT" in
                xhttp) [[ "$K_PATH" =~ ^/[A-Za-z0-9]{1,32}$ ]] || die "kit: bad path" ;;
                grpc) [[ "$K_PATH" =~ ^[A-Za-z0-9]{1,32}$ ]] || die "kit: bad service name" ;;
            esac ;;
    esac
    [[ "$K_TOKEN" =~ ^[A-Za-z0-9]{16,64}$ ]] || die "kit: bad token"
    [[ "$K_UDP" =~ ^[01]$ ]] || die "kit: bad udp flag"
    [[ "$K_PORTS" =~ ^[0-9]{1,5}(,[0-9]{1,5}){0,63}$ ]] || die "kit: bad port list"
    local p
    for p in ${K_PORTS//,/ }; do
        valid_port "$p" || die "kit: bad port $p"
        [[ "$p" != "$K_PORT" ]] || die "kit: port $p is also the control port"
    done
    [[ "$K_ENGINE" != backhaul || "$K_UDP" == 0 || "$K_TRANSPORT" == tcp ]] || die "kit: Backhaul carries UDP on tcp only"
    if [[ "$K_ENGINE" == xray-direct && "$K_TRANSPORT" != kcp ]]; then
        public_name "$K_SNI" || die "kit: the SNI must be a public domain name"
        resolve_sni
    fi
    # K_DIAL: where the tunnel connects (inside GRE: the seller's inner address)
    K_DIAL=$K_SERVER
    if [[ "$K_V" == 3 || -n "$K_GPUB$K_GIN$K_GOUT" ]]; then
        [[ "$K_V" == 3 ]] || die "kit: bad version"
        [[ "$K_ENGINE" =~ ^(frp|backhaul)$ ]] || die "kit: GRE wraps FRP and Backhaul only"
        [[ "$K_GPUB" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] && public_addr "$K_GPUB" || die "kit: bad GRE address"
        gre_valid_pair "$K_GIN" "$K_GOUT" || die "kit: bad GRE inner addresses"
        K_DIAL=$K_GIN
    fi
}

# gre_u ADDR: a dotted IPv4 address as a number (fails on a bad one).
gre_u() {
    local o1 o2 o3 o4
    [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
    IFS=. read -r o1 o2 o3 o4 <<< "$1"
    (( o1 <= 255 && o2 <= 255 && o3 <= 255 && o4 <= 255 )) || return 1
    echo $(( (10#$o1 << 24) | (10#$o2 << 16) | (10#$o3 << 8) | 10#$o4 ))
}

# gre_valid_pair IN OUT: the seller's .1 and this server's .2 of one /30 in
# 10.231.0.0/16 (the seller's pool).
gre_valid_pair() {
    local a b
    a=$(gre_u "$1") && b=$(gre_u "$2") || return 1
    (( (a >> 16) == (10 << 8 | 231) && (a & 3) == 1 && b == a + 1 ))
}

# public_name NAME: a dotted public domain (as the panel's custPublicName).
public_name() {
    local n=${1,,} tld
    [[ "$n" == *.* && ! "$n" =~ ^[0-9.]+$ ]] || return 1
    tld=${n##*.}
    [[ "$tld" =~ ^[a-z]{2,}$ ]] || return 1
    case "$tld" in localhost|local|internal|lan|home|corp|intranet|arpa|test|invalid|example) return 1 ;; esac
    [[ "${n%%.*}" != localhost ]]
}

# public_addr ADDR: not loopback, private, link-local, CGNAT, multicast or
# another special range.
public_addr() {
    local a=${1,,} o1 o2 o3 o4
    if [[ "$a" == *:* ]]; then
        # an IPv4-mapped answer is refused whatever it maps: a public one
        # could be this server's own address in another form
        [[ ! "$a" =~ ^(::[0-9a-f.:]*$|f[cd]|fe[89a-f]|ff|2001:db8:|2002:|64:ff9b:) ]]
        return
    fi
    [[ "$a" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
    IFS=. read -r o1 o2 o3 o4 <<< "$a"
    : "$o4"
    (( o1 == 0 || o1 == 10 || o1 == 127 || o1 >= 224 )) && return 1
    (( o1 == 169 && o2 == 254 )) && return 1
    (( o1 == 172 && o2 >= 16 && o2 <= 31 )) && return 1
    (( o1 == 192 && o2 == 168 )) && return 1
    (( o1 == 100 && o2 >= 64 && o2 <= 127 )) && return 1
    (( o1 == 192 && o2 == 0 && o3 == 0 )) && return 1
    (( o1 == 198 && (o2 == 18 || o2 == 19) )) && return 1
    return 0
}

# sni_addrs NAME: the SNI's addresses, each public and none this server's
# own; on a bad one it prints that one and fails.
sni_addrs() {
    local a ips own
    ips=$(getent ahosts "$1" 2>/dev/null | awk '!seen[$1]++ { print $1 }') || true
    own=$(ip -o addr show 2>/dev/null | awk '{ split($4, a, "/"); print a[1] }') || true
    for a in $ips; do
        if ! public_addr "$a" || grep -qixF -- "$a" <<< "$own"; then
            echo "$a"
            return 1
        fi
    done
    echo "$ips"
}

# pick_target ADDRS: the first IPv4 (else IPv6) address, as host:443.
pick_target() {
    local a any=""
    for a in $1; do
        [[ "$a" == *:* ]] || { echo "$a:443"; return; }
        [[ -n "$any" ]] || any=$a
    done
    echo "[$any]:443"
}

# resolve_sni: SNI_TARGET, where Reality hands the handshakes it does not
# recognise (anyone's who connects to the tunnel's port). The kit names the
# SNI, so it must not lead to this server or its network: every answer must
# be public, and the address is pinned (a later DNS answer cannot move it
# there; `retarget` follows the site to its new public address).
SNI_TARGET=""
resolve_sni() {
    local ips
    if ! ips=$(sni_addrs "$K_SNI"); then
        die "the SNI ${K_SNI} points at ${ips}, an address of this server or its network: anyone could reach it through the tunnel's port. Ask the seller for another SNI."
    fi
    [[ -n "$ips" ]] || die "the SNI ${K_SNI} does not resolve on this server: check its DNS, or ask the seller for another SNI"
    SNI_TARGET=$(pick_target "$ips")
}

# cmd_retarget UNIT: an Xray direct tunnel's pinned Reality target follows
# its site (a CDN moves names between addresses): when the pinned address
# is no longer one of the SNI's, the first public one replaces it. Prints
# "changed" then. A failed or non-public answer keeps the pinned address.
cmd_retarget() {
    local conf="$CONF_DIR/$1.json" text sni cur host ips new
    [[ -f "$conf" ]] || return 0
    text=$(cat "$conf")
    [[ "$text" =~ \"target\":\ \"([^\"]+)\",\ \"xver\":\ 0,\ \"serverNames\":\ \[\"([^\"]+)\"\] ]] || return 0
    cur=${BASH_REMATCH[1]} sni=${BASH_REMATCH[2]}
    public_name "$sni" || return 0
    if ! ips=$(sni_addrs "$sni") || [[ -z "$ips" ]]; then
        echo "[!] $1: the SNI $sni has no usable address now; keeping $cur" >&2
        return 0
    fi
    host=${cur%:443}
    host=${host#[}
    host=${host%]}
    grep -qixF -- "$host" <<< "$ips" && return 0
    new=$(pick_target "$ips")
    text=${text//"\"target\": \"$cur\""/"\"target\": \"$new\""}
    (umask 077 && printf '%s\n' "$text" > "$conf.new")
    mv -f "$conf.new" "$conf"
    echo changed
}

# cmd_retarget_all: every Xray direct tunnel (the hourly timer), restarted
# when its target moved.
cmd_retarget_all() {
    local f u
    for f in "$UNIT_DIR"/hcust-*.service; do
        [[ -e "$f" ]] || continue
        u=$(basename "${f%.service}")
        if [[ "$(cmd_retarget "$u")" == changed ]]; then
            say "$u: the SNI moved; restarting"
            systemctl restart "$u.service" || true
        fi
    done
}

RETARGET=hashem-customer-retarget

# retarget_timer: the hourly check, once an Xray direct tunnel needs it.
retarget_timer() {
    [[ -e "$UNIT_DIR/$RETARGET.timer" ]] && return 0
    printf '[Unit]\nDescription=Hashem: Xray direct tunnels follow their SNI\n\n[Service]\nType=oneshot\nExecStart=/bin/bash %s/hashem-customer.sh retarget-all\n' "$BIN_DIR" > "$UNIT_DIR/$RETARGET.service"
    printf '[Unit]\nDescription=Hashem: Xray direct tunnels follow their SNI\n\n[Timer]\nOnBootSec=10min\nOnUnitActiveSec=1h\nRandomizedDelaySec=5min\n\n[Install]\nWantedBy=timers.target\n' > "$UNIT_DIR/$RETARGET.timer"
    systemctl daemon-reload
    systemctl enable --now "$RETARGET.timer" >/dev/null 2>&1 || true
}

valid_port() { [[ "$1" =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 )); }

# unit_name: one per seller server and sold link (the kit's name), so
# tunnels bought from two sellers never share a name (the hash of the exact
# address keeps a.b.c and a-b-c, or two long names, apart), and a new kit
# for the same link (another control port) replaces the old tunnel.
unit_name() {
    local s h
    s=$(printf '%s' "$K_SERVER" | tr -c 'A-Za-z0-9' '-' | tr -s '-' | cut -c1-40)
    s=${s%-}
    h=$(printf '%s' "$K_SERVER" | sha256sum | cut -c1-6)
    echo "hcust-${s#-}-${h}-${K_NAME#hsell-}"
}

# confirm: the kit decides which local ports become public on the seller's
# server. Say which, warn about services bound to this server only, and ask.
confirm() {
    local p ans local_only=""
    local protos=TCP
    [[ "$K_UDP" == 1 ]] && protos="TCP and UDP"
    say "This tunnel publishes ${protos} port(s) ${K_PORTS//,/, } of this server on ${K_SERVER}."
    [[ "$K_ENGINE" != xray-direct ]] || say "The seller's server connects to port ${K_PORT} of this server: let it through your firewall."
    [[ "$K_ENGINE" != bagher ]] || say "The seller's server logs in to this server's sshd as the user ${SSH_USER} (made for it: no password, no shell), which may only listen on the tunnel's port ${K_PORT} on 127.0.0.1 (sshd's rules for it are in ${SSHD_DROPIN})."
    [[ -z "$K_GPUB" ]] || say "The tunnel runs inside a GRE tunnel to ${K_GPUB} (interface $(gre_if "$(unit_name)"), ${K_GOUT}/30): over it this server takes only the tunnel's replies (and ICMP errors for them) from ${K_GIN}."
    [[ "$K_ENGINE" != backhaul ]] || say "Backhaul lets the seller's server choose what this server connects to: a firewall fence keeps the tunnel to ${K_SERVER}:${K_PORT} and 127.0.0.1 on these ports."
    if command -v ss >/dev/null 2>&1; then
        for p in ${K_PORTS//,/ }; do
            if ss -Hltn "sport = :$p" 2>/dev/null | awk '{print $4}' | grep -qE '^(127\.|\[::1\]|::1)'; then
                if ! ss -Hltn "sport = :$p" 2>/dev/null | awk '{print $4}' | grep -qvE '^(127\.|\[::1\]|::1)'; then
                    local_only="$local_only $p"
                fi
            fi
        done
    fi
    [[ -z "$local_only" ]] || echo "[!] Port(s)${local_only} are open on this server only (127.0.0.1): the tunnel makes them reachable from the internet." >&2
    [[ "$ASSUME_YES" == 1 ]] && return 0
    if [[ -r /dev/tty ]] && { : < /dev/tty; } 2>/dev/null; then
        read -r -p "Continue? (y/N): " ans < /dev/tty || ans=""
        [[ "$ans" =~ ^[Yy]$ ]] || die "aborted: nothing was changed"
    fi
}

frpc_config() {
    local p addr=$K_DIAL proto=$K_TRANSPORT
    # Bagher: frps is on the seller's server, reached through 127.0.0.1 here
    [[ "$K_ENGINE" == bagher ]] && addr=127.0.0.1 proto=tcp
    echo "# Hashem: tunnel to ${K_SERVER} (${K_NAME}). Written by hashem-customer.sh."
    printf 'serverAddr = "%s"\nserverPort = %s\n' "$addr" "$K_PORT"
    printf 'auth.method = "token"\nauth.token = "%s"\n' "$K_TOKEN"
    printf 'loginFailExit = false\n'
    printf 'transport.protocol = "%s"\ntransport.tcpMux = true\ntransport.poolCount = 10\n' "$proto"
    printf 'transport.heartbeatInterval = 30\ntransport.heartbeatTimeout = 90\n'
    printf 'log.to = "console"\nlog.level = "info"\n'
    for p in ${K_PORTS//,/ }; do
        printf '\n[[proxies]]\nname = "tcp-%s"\ntype = "tcp"\nlocalIP = "127.0.0.1"\nlocalPort = %s\nremotePort = %s\n' "$p" "$p" "$p"
        if [[ "$K_UDP" == 1 ]]; then
            printf '\n[[proxies]]\nname = "udp-%s"\ntype = "udp"\nlocalIP = "127.0.0.1"\nlocalPort = %s\nremotePort = %s\n' "$p" "$p" "$p"
        fi
    done
}

backhaul_config() {
    echo "# Hashem: tunnel to ${K_SERVER} (${K_NAME}). Written by hashem-customer.sh."
    echo "[client]"
    if [[ "$K_DIAL" == *:* ]]; then
        printf 'remote_addr = "[%s]:%s"\n' "$K_DIAL" "$K_PORT"
    else
        printf 'remote_addr = "%s:%s"\n' "$K_DIAL" "$K_PORT"
    fi
    printf 'transport = "%s"\ntoken = "%s"\n' "$K_TRANSPORT" "$K_TOKEN"
    printf 'connection_pool = 8\nnodelay = true\nretry_interval = 3\nkeepalive_period = 75\n'
    printf 'sniffer = false\nweb_port = 0\nsniffer_log = ""\nlog_level = "info"\nskip_optz = true\n'
}

# xray_stream: the link's streamSettings on this (dialing) end, as the
# seller's panel builds them (panel/xray_config.go, xrayStream).
xray_stream() {
    local sock='"sockopt": {"customSockopt": [{"level": "6", "network": "tcp", "opt": "25", "system": "linux", "type": "int", "value": "16384"}], "tcpKeepAliveIdle": 10, "tcpKeepAliveInterval": 5, "tcpUserTimeout": 25000}'
    local reality
    reality=$(printf '"security": "reality", "realitySettings": {"fingerprint": "chrome", "password": "%s", "serverName": "%s", "shortId": "%s"}' "$K_PBK" "$K_SNI" "$K_SID")
    case "$K_TRANSPORT" in
        reality) printf '{"network": "raw", %s, %s}' "$reality" "$sock" ;;
        xhttp) printf '{"network": "xhttp", %s, "xhttpSettings": {"mode": "auto", "path": "%s"}, %s}' "$reality" "$K_PATH" "$sock" ;;
        grpc) printf '{"network": "grpc", %s, "grpcSettings": {"serviceName": "%s"}, %s}' "$reality" "$K_PATH" "$sock" ;;
        kcp) printf '{"network": "kcp", "security": "none", "kcpSettings": {"congestion": true, "downlinkCapacity": 100, "mtu": 1350, "tti": 20, "uplinkCapacity": 20}, "finalmask": {"udp": [{"type": "mkcp-aes128gcm", "settings": {"password": "%s"}}]}}' "$K_KCPPW" ;;
    esac
}

# xray_config: the foreign end of a reverse link. It dials the seller's
# server and hands the connections that come back only to this server's own
# 127.0.0.1 on the sold ports; everything else goes to the blackhole.
# No Vision ("flow") on a reverse link: it carries Xray's mux, which Vision
# can break (see flow() in panel/xray_config.go).
xray_config() {
    local stream vnext tag i net=tcp
    stream=$(xray_stream)
    [[ "$K_UDP" == 1 ]] && net="tcp,udp"
    vnext=$(printf '{"address": "%s", "port": %s, "id": "%s", "encryption": "none", "reverse": {"tag": "from-iran"}}' "$K_SERVER" "$K_PORT" "$K_UUID")
    printf '{\n  "log": {"access": "none", "loglevel": "warning"},\n  "inbounds": null,\n  "outbounds": [\n'
    printf '    {"protocol": "blackhole", "tag": "block"},\n'
    for i in 1 2 3 4; do
        tag=tunnel
        (( i > 1 )) && tag="tunnel-$i"
        printf '    {"tag": "%s", "protocol": "vless", "settings": %s, "streamSettings": %s},\n' "$tag" "$vnext" "$stream"
    done
    printf '    {"protocol": "freedom", "tag": "direct"},\n'
    printf '    {"protocol": "blackhole", "tag": "probe", "settings": {"response": {"type": "http"}}}\n  ],\n'
    printf '  "routing": {"domainStrategy": "AsIs", "rules": [\n'
    printf '    {"inboundTag": ["from-iran"], "domain": ["full:probe.hashem"], "outboundTag": "probe"},\n'
    printf '    {"inboundTag": ["from-iran"], "ip": ["127.0.0.1"], "port": "%s", "network": "%s", "outboundTag": "direct"},\n' "$K_PORTS" "$net"
    printf '    {"inboundTag": ["from-iran"], "outboundTag": "block"}\n  ]}\n}\n'
}

# xray_direct_stream: the server end's streamSettings (xrayStream, server).
xray_direct_stream() {
    local mux='"sockopt": {"customSockopt": [{"level": "6", "network": "tcp", "opt": "25", "system": "linux", "type": "int", "value": "16384"}]}'
    local reality
    reality=$(printf '"security": "reality", "realitySettings": {"target": "%s", "xver": 0, "serverNames": ["%s"], "privateKey": "%s", "shortIds": ["%s"]}' "$SNI_TARGET" "$K_SNI" "$K_PK" "$K_SID")
    case "$K_TRANSPORT" in
        reality) printf '{"network": "raw", %s}' "$reality" ;;
        xhttp) printf '{"network": "xhttp", %s, "xhttpSettings": {"mode": "auto", "path": "%s"}, %s}' "$reality" "$K_PATH" "$mux" ;;
        grpc) printf '{"network": "grpc", %s, "grpcSettings": {"serviceName": "%s"}, %s}' "$reality" "$K_PATH" "$mux" ;;
        kcp) printf '{"network": "kcp", "security": "none", "kcpSettings": {"congestion": true, "downlinkCapacity": 100, "mtu": 1350, "tti": 20, "uplinkCapacity": 20}, "finalmask": {"udp": [{"type": "mkcp-aes128gcm", "settings": {"password": "%s"}}]}}' "$K_KCPPW" ;;
    esac
}

# xray_direct_config: the foreign end of a direct link. The seller's server
# dials this VLESS inbound; connections go only to this server's own
# 127.0.0.1 on the sold ports, everything else to the blackhole.
xray_direct_config() {
    local flow="" net=tcp policy=""
    [[ "$K_TRANSPORT" == reality ]] && flow=', "flow": "xtls-rprx-vision"'
    [[ "$K_UDP" == 1 ]] && net="tcp,udp"
    [[ "$K_TRANSPORT" != kcp ]] && policy=',
  "policy": {"levels": {"0": {"handshake": 150}}}'
    printf '{\n  "log": {"access": "none", "loglevel": "warning"},\n'
    printf '  "inbounds": [{"tag": "tunnel", "listen": "0.0.0.0", "port": %s, "protocol": "vless", "settings": {"clients": [{"id": "%s", "email": "hashem@link"%s}], "decryption": "none"}, "streamSettings": %s}],\n' \
        "$K_PORT" "$K_UUID" "$flow" "$(xray_direct_stream)"
    printf '  "outbounds": [\n    {"protocol": "blackhole", "tag": "block"},\n    {"protocol": "freedom", "tag": "direct"},\n'
    printf '    {"protocol": "blackhole", "tag": "probe", "settings": {"response": {"type": "http"}}}\n  ],\n'
    printf '  "routing": {"domainStrategy": "AsIs", "rules": [\n'
    printf '    {"inboundTag": ["tunnel"], "domain": ["full:probe.hashem"], "outboundTag": "probe"},\n'
    printf '    {"inboundTag": ["tunnel"], "ip": ["127.0.0.1"], "port": "%s", "network": "%s", "outboundTag": "direct"},\n' "$K_PORTS" "$net"
    printf '    {"inboundTag": ["tunnel"], "outboundTag": "block"}\n  ]}%s\n}\n' "$policy"
}

# engine_config: this tunnel's config for its engine.
engine_config() {
    case "$K_ENGINE" in
        backhaul) backhaul_config ;;
        xray) xray_config ;;
        xray-direct) xray_direct_config ;;
        *) frpc_config ;;
    esac
}

conf_ext() { if [[ "$K_ENGINE" == xray || "$K_ENGINE" == xray-direct ]]; then echo json; else echo toml; fi; }

# ---- Bagher: the seller's server logs in to this sshd ----
# A system user of its own (no password, no shell). sshd's own rules for it
# (a Match block) allow nothing but listening (-R): no local forwarding, no
# Unix sockets, no command, agent, X11 or tunnel. The key line further limits
# it to 127.0.0.1 at the tunnel's port. The keys file is root's, outside the
# user's home: the user cannot change it.
SSH_USER="${HASHEM_CUSTOMER_SSH_USER:-hcust}"
SSH_HOME="${HASHEM_CUSTOMER_SSH_HOME:-/var/lib/hashem-customer/$SSH_USER}"
KEYS_FILE="${HASHEM_CUSTOMER_AUTH_KEYS:-/etc/ssh/hashem-$SSH_USER.keys}"
SSHD_DROPIN="${HASHEM_SSHD_DROPIN:-/etc/ssh/sshd_config.d/hashem-customer.conf}"

# bagher_auth_line UNIT: the authorized_keys line (the unit name is its comment).
bagher_auth_line() {
    printf 'command="/bin/false",restrict,port-forwarding,permitlisten="127.0.0.1:%s",permitopen="127.0.0.1:%s" ssh-ed25519 %s %s\n' "$K_PORT" "$K_PORT" "$K_SSHPUB" "$1"
}

# sshd_rules: sshd's Match block for the user.
sshd_rules() {
    cat <<EOF
# Hashem: the seller's servers log in as ${SSH_USER} for Bagher tunnels. Written by hashem-customer.sh.
Match User ${SSH_USER}
    AuthorizedKeysFile ${KEYS_FILE}
    AllowTcpForwarding remote
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    PermitTunnel no
    PermitOpen none
    GatewayPorts no
    ForceCommand /bin/false
Match all
EOF
}

sshd_reload() { systemctl try-reload-or-restart ssh.service sshd.service >/dev/null 2>&1 || true; }

# bagher_sshd: the Match block in place, and sshd seen applying it.
bagher_sshd() {
    local d cur out
    d=$(dirname "$SSHD_DROPIN")
    [[ -d "$d" ]] || die "sshd has no $d (OpenSSH older than 8.2?): a Bagher tunnel needs it. Nothing was changed for sshd."
    cur=$(cat "$SSHD_DROPIN" 2>/dev/null || true)
    if [[ "$cur" != "$(sshd_rules)" ]]; then
        sshd_rules > "$SSHD_DROPIN.new"
        chmod 644 "$SSHD_DROPIN.new"
        mv -f "$SSHD_DROPIN.new" "$SSHD_DROPIN"
        if ! sshd -t >/dev/null 2>&1; then
            if [[ -n "$cur" ]]; then printf '%s\n' "$cur" > "$SSHD_DROPIN"; else rm -f "$SSHD_DROPIN"; fi
            die "sshd refuses its config with the Hashem rules (sshd -t): nothing was changed for sshd"
        fi
        sshd_reload
    fi
    # as sshd sees the seller's server (a Match Address/Host may apply)
    local addr
    addr=$(getent ahostsv4 "$K_SERVER" 2>/dev/null | awk '{ print $1; exit }' || true)
    [[ "$addr" =~ ^[0-9.]+$ ]] || addr=192.0.2.1
    out=$(sshd -T -C "user=$SSH_USER,host=$K_SERVER,addr=$addr" 2>/dev/null || true)
    if ! grep -qix "allowtcpforwarding remote" <<< "$out" || ! grep -qix "allowstreamlocalforwarding no" <<< "$out" \
        || ! grep -qixF "authorizedkeysfile $KEYS_FILE" <<< "$out"; then
        if [[ -n "$cur" ]]; then printf '%s\n' "$cur" > "$SSHD_DROPIN"; else rm -f "$SSHD_DROPIN"; fi
        sshd_reload
        die "sshd does not apply ${SSHD_DROPIN} (its /etc/ssh/sshd_config needs 'Include ${d}/*.conf' near the top, before any Match): nothing was changed for sshd"
    fi
}

# bagher_user: the user, made once; '*' (no password) rather than a locked
# account, which sshd refuses even for keys when PAM is off. A user of that
# name that this script did not make is left alone.
bagher_user() {
    local ent nologin
    ent=$(getent passwd "$SSH_USER" || true)
    if [[ -z "$ent" ]]; then
        nologin=$(command -v nologin || echo /usr/sbin/nologin)
        mkdir -p "$(dirname "$SSH_HOME")"
        useradd --system --create-home --home-dir "$SSH_HOME" --shell "$nologin" "$SSH_USER" \
            || die "cannot create the user $SSH_USER"
        usermod -p '*' "$SSH_USER" >/dev/null 2>&1 || true
    else
        local home shell
        home=$(cut -d: -f6 <<< "$ent")
        shell=$(cut -d: -f7 <<< "$ent")
        [[ "$home" == "$SSH_HOME" && "$shell" =~ (nologin|/false)$ ]] \
            || die "this server already has a user $SSH_USER that is not the tunnels' (home $home, shell $shell): nothing was changed"
    fi
    if sshd -T 2>/dev/null | grep -qiE '^(allowusers|allowgroups) '; then
        echo "[!] sshd has AllowUsers/AllowGroups: add $SSH_USER there, or the seller's server cannot log in." >&2
    fi
}

# bagher_authorize UNIT: its line in the keys file (replacing an older one).
bagher_authorize() {
    touch "$KEYS_FILE"
    bagher_unauthorize "$1"
    bagher_auth_line "$1" >> "$KEYS_FILE"
    chmod 644 "$KEYS_FILE"
}

# bagher_unauthorize UNIT: its line goes.
bagher_unauthorize() {
    local tmp
    [[ -f "$KEYS_FILE" ]] || return 0
    tmp=$(mktemp "$KEYS_FILE.XXXXXX")
    awk -v u="$1" '$NF != u' "$KEYS_FILE" > "$tmp"  # the line whose comment is exactly UNIT
    cat "$tmp" > "$KEYS_FILE"
    rm -f "$tmp"
}

# bagher_port_free: nothing but sshd (an earlier session of this tunnel)
# listens on the tunnel's port here: the key may open that port, so it must
# not be another service's.
bagher_port_free() {
    local out
    command -v ss >/dev/null 2>&1 || return 0
    out=$(ss -Hltnp "sport = :$K_PORT" 2>/dev/null || true)
    [[ -z "$(grep -vE 'users:\(\("sshd(-session)?",' <<< "$out" || true)" ]]
}

# reply_code UNIT: what the seller pastes back: sshd's port, the user and
# this server's host keys, so the seller's server trusts exactly them.
reply_code() {
    local port body f
    port=${HASHEM_SSH_PORT:-}
    [[ -n "$port" ]] || port=$(sshd -T 2>/dev/null | awk '$1 == "port" { print $2; exit }' || true)
    valid_port "${port:-}" || port=22
    body=$(printf 'v=1\nname=%s\nport=%s\nuser=%s\n' "$K_NAME" "$port" "$SSH_USER")
    for f in "${HASHEM_SSH_DIR:-/etc/ssh}"/ssh_host_*_key.pub; do
        [[ -f "$f" ]] || continue
        body+=$'\n'"key=$(awk '{ print $1, $2; exit }' "$f")"
    done
    [[ "$body" == *key=* ]] || die "no SSH host keys in ${HASHEM_SSH_DIR:-/etc/ssh}: is sshd installed?"
    printf 'hsr1.%s\n' "$(printf '%s\n' "$body" | base64 -w0 | tr '+/' '-_' | tr -d '=')"
}

frp_arch() {
    case "$(uname -m)" in
        x86_64|amd64) echo amd64 ;;
        aarch64|arm64) echo arm64 ;;
        *) die "this server's CPU ($(uname -m)) is not supported: use amd64 or arm64" ;;
    esac
}

# install_frpc: the pinned frpc, downloaded once (HASHEM_FRP_TARBALL: a local
# copy of the same release archive, still sha256 checked).
install_frpc() {
    local arch want tmp tgz got
    if [[ -x "$BIN_DIR/frpc" ]] && "$BIN_DIR/frpc" -v 2>/dev/null | grep -qx "$FRP_VERSION"; then
        return 0
    fi
    arch=$(frp_arch)
    eval "want=\${FRP_SHA256_${arch}}"
    tmp=$(mktemp -d)
    tgz="$tmp/frp.tgz"
    if [[ -n "${HASHEM_FRP_TARBALL:-}" ]]; then
        cp "$HASHEM_FRP_TARBALL" "$tgz"
    else
        say "Downloading FRP v${FRP_VERSION} (${arch})..."
        command -v curl >/dev/null 2>&1 || die "curl is needed: apt-get install -y curl"
        curl -fsSL --retry 3 --connect-timeout 15 -o "$tgz" \
            "https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/frp_${FRP_VERSION}_linux_${arch}.tar.gz" \
            || die "cannot download FRP from GitHub: check this server's internet access"
    fi
    got=$(sha256sum "$tgz" | awk '{print $1}')
    [[ "$got" == "$want" ]] || { rm -rf "$tmp"; die "the FRP download does not match its checksum (got $got): not installed"; }
    tar -xzf "$tgz" -C "$tmp" --strip-components=1 "frp_${FRP_VERSION}_linux_${arch}/frpc" || { rm -rf "$tmp"; die "cannot unpack FRP"; }
    mkdir -p "$BIN_DIR"
    install -m 0755 "$tmp/frpc" "$BIN_DIR/frpc.new"
    mv -f "$BIN_DIR/frpc.new" "$BIN_DIR/frpc"
    rm -rf "$tmp"
}

# fetch_pinned URL WANT_SHA OUT [LOCAL]: download URL to OUT (or copy LOCAL,
# a local copy of the same release file) and check its sha256.
fetch_pinned() {
    local url=$1 want=$2 out=$3 local_copy=${4:-} got
    if [[ -n "$local_copy" ]]; then
        cp "$local_copy" "$out" || die "cannot read $local_copy"
    else
        command -v curl >/dev/null 2>&1 || die "curl is needed: apt-get install -y curl"
        curl -fsSL --retry 3 --connect-timeout 15 -o "$out" "$url" \
            || die "cannot download $url: check this server's internet access"
    fi
    got=$(sha256sum "$out" | awk '{print $1}')
    [[ "$got" == "$want" ]] || { rm -f "$out"; die "the download does not match its checksum (got $got): not installed"; }
}

# install_backhaul: the pinned Backhaul (HASHEM_BACKHAUL_TARBALL: a local
# copy of the release archive, still sha256 checked). A stamp file says which
# release the copy is.
install_backhaul() {
    local arch want tmp
    [[ -x "$BIN_DIR/backhaul" && "$(cat "$BIN_DIR/backhaul.version" 2>/dev/null)" == "$BACKHAUL_VERSION" ]] && return 0
    arch=$(frp_arch)
    eval "want=\${BACKHAUL_SHA256_${arch}}"
    tmp=$(mktemp -d)
    say "Downloading Backhaul ${BACKHAUL_VERSION} (${arch})..."
    ( fetch_pinned "https://github.com/Musixal/Backhaul/releases/download/${BACKHAUL_VERSION}/backhaul_linux_${arch}.tar.gz" \
        "$want" "$tmp/bh.tgz" "${HASHEM_BACKHAUL_TARBALL:-}" ) || { rm -rf "$tmp"; exit 1; }
    tar -xzf "$tmp/bh.tgz" -C "$tmp" backhaul || { rm -rf "$tmp"; die "cannot unpack Backhaul"; }
    mkdir -p "$BIN_DIR"
    install -m 0755 "$tmp/backhaul" "$BIN_DIR/backhaul.new"
    mv -f "$BIN_DIR/backhaul.new" "$BIN_DIR/backhaul"
    echo "$BACKHAUL_VERSION" > "$BIN_DIR/backhaul.version"
    rm -rf "$tmp"
}

# xray_unzip ZIP DIR: unzip, else python3, else install unzip and retry.
xray_unzip() {
    unzip -oq "$1" xray -d "$2" 2>/dev/null && [[ -f "$2/xray" ]] && return 0
    python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extract("xray", sys.argv[2])' "$1" "$2" 2>/dev/null \
        && [[ -f "$2/xray" ]] && return 0
    if command -v apt-get >/dev/null 2>&1; then
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unzip >/dev/null 2>&1 || true
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y -q unzip >/dev/null 2>&1 || true
    fi
    unzip -oq "$1" xray -d "$2" 2>/dev/null && [[ -f "$2/xray" ]]
}

# install_xray: the pinned Xray-core (HASHEM_XRAY_ZIP: a local copy of the
# release archive, still sha256 checked).
install_xray() {
    local arch zarch want tmp
    [[ -x "$BIN_DIR/xray" && "$(cat "$BIN_DIR/xray.version" 2>/dev/null)" == "$XRAY_VERSION" ]] && return 0
    arch=$(frp_arch)
    zarch=64
    [[ "$arch" == arm64 ]] && zarch=arm64-v8a
    eval "want=\${XRAY_SHA256_${arch}}"
    tmp=$(mktemp -d)
    say "Downloading Xray-core ${XRAY_VERSION} (${arch})..."
    ( fetch_pinned "https://github.com/XTLS/Xray-core/releases/download/${XRAY_VERSION}/Xray-linux-${zarch}.zip" \
        "$want" "$tmp/xray.zip" "${HASHEM_XRAY_ZIP:-}" ) || { rm -rf "$tmp"; exit 1; }
    mkdir -p "$tmp/x"
    xray_unzip "$tmp/xray.zip" "$tmp/x" || { rm -rf "$tmp"; die "cannot unpack Xray-core (install unzip or python3)"; }
    mkdir -p "$BIN_DIR"
    install -m 0755 "$tmp/x/xray" "$BIN_DIR/xray.new"
    mv -f "$BIN_DIR/xray.new" "$BIN_DIR/xray"
    echo "$XRAY_VERSION" > "$BIN_DIR/xray.version"
    rm -rf "$tmp"
}

install_engine() {
    case "$K_ENGINE" in
        backhaul) install_backhaul ;;
        xray|xray-direct) install_xray ;;
        *) install_frpc ;;
    esac
}

# unit_exec: the ExecStart of a tunnel (and the environment it needs).
unit_exec() {
    local conf=$1
    case "$K_ENGINE" in
        backhaul) echo "ExecStart=${BIN_DIR}/backhaul -c ${conf}" ;;
        xray|xray-direct) printf 'Environment=GODEBUG=multipathtcp=0\nExecStart=%s/xray run -c %s\n' "$BIN_DIR" "$conf" ;;
        *) echo "ExecStart=${BIN_DIR}/frpc -c ${conf}" ;;
    esac
}

# unit_guard UNIT: the Backhaul fence's ExecStartPre/ExecStopPost ("+": as
# root outside the sandbox, still in the unit's cgroup).
unit_guard() {
    if [[ "$K_ENGINE" == xray-direct && "$K_TRANSPORT" != kcp ]]; then
        printf 'ExecStartPre=+/bin/bash %s/hashem-customer.sh retarget %s\n' "$BIN_DIR" "$1"
        return 0
    fi
    [[ "$K_ENGINE" == backhaul ]] || return 0
    printf 'ExecStartPre=+/bin/bash %s/hashem-customer.sh guard %s\nExecStopPost=+/bin/bash %s/hashem-customer.sh unguard %s\n' "$BIN_DIR" "$1" "$BIN_DIR" "$1"
}

# connected UNIT: the tunnel reached the seller's server.
connected() {
    case "$K_ENGINE" in
        frp|bagher) journalctl -u "$1.service" --since "-30s" --no-pager -q 2>/dev/null | grep -q "login to server success" ;;
        xray-direct) [[ "$K_TRANSPORT" == kcp ]] && return 0
           ss -Htn state established "( sport = :${K_PORT} )" 2>/dev/null | grep -q . ;;
        *) [[ "$K_TRANSPORT" == kcp ]] && return 0  # mKCP: UDP, no session to see
           ss -Htn state established "( dport = :${K_PORT} )" 2>/dev/null | grep -q . ;;
    esac
}

# ---- the Backhaul fence ----
# A Backhaul server sends its client the address to connect to for each
# user ("443=10.0.0.5:22" would reach this server's network). FRP and Xray
# decide that on this end; for Backhaul a firewall chain on the tunnel's
# cgroup allows only the seller's control port, 127.0.0.1 on the sold ports
# and the system's DNS servers, and rejects the rest. The unit adds it
# before each start (guard) and removes it after each stop (unguard).

# id_file: what the token dedupe and the fence read later (<unit>.id).
id_file() {
    printf 'token=%s\nengine=%s\nserver=%s\nport=%s\nports=%s\nudp=%s\ntransport=%s\n' "$K_TOKEN" "$K_ENGINE" "$K_SERVER" "$K_PORT" "$K_PORTS" "$K_UDP" "$K_TRANSPORT"
    [[ -z "$K_GPUB" ]] || printf 'gpub=%s\ngin=%s\ngout=%s\n' "$K_GPUB" "$K_GIN" "$K_GOUT"
}

guard_chain() { printf 'HC%s' "$(printf '%s' "$1" | sha256sum | cut -c1-10)"; }

guard_unit_ok() { [[ "$1" =~ ^hcust-[A-Za-z0-9-]{1,90}$ ]] || die "bad tunnel name: $1"; }

# guard_read UNIT: K_SERVER K_PORT K_PORTS K_UDP from <unit>.id, checked again.
guard_read() {
    local line key val
    K_SERVER="" K_PORT="" K_PORTS="" K_UDP="" K_GPUB="" K_GIN="" K_GOUT="" K_ENGINE="" K_TRANSPORT=""
    [[ -f "$CONF_DIR/$1.id" ]] || die "no $CONF_DIR/$1.id: install the tunnel again"
    while IFS= read -r line; do
        key=${line%%=*} val=${line#*=}
        case "$key" in
            server) K_SERVER=$val ;; port) K_PORT=$val ;; ports) K_PORTS=$val ;; udp) K_UDP=$val ;;
            gpub) K_GPUB=$val ;; gin) K_GIN=$val ;; gout) K_GOUT=$val ;;
            engine) K_ENGINE=$val ;; transport) K_TRANSPORT=$val ;;
        esac
    done < "$CONF_DIR/$1.id"
    [[ "$K_SERVER" =~ ^[A-Za-z0-9]([A-Za-z0-9.:-]{0,251}[A-Za-z0-9])?$ ]] || die "$1.id: bad server"
    valid_port "$K_PORT" || die "$1.id: bad port"
    [[ "$K_PORTS" =~ ^[0-9]{1,5}(,[0-9]{1,5}){0,63}$ ]] || die "$1.id: bad ports"
    [[ "$K_UDP" =~ ^[01]$ ]] || die "$1.id: bad udp"
    [[ -z "$K_ENGINE" || "$K_ENGINE" =~ ^(frp|backhaul|xray|xray-direct|bagher)$ ]] || die "$1.id: bad engine"
    [[ "$K_TRANSPORT" =~ ^[a-z]{0,10}$ ]] || die "$1.id: bad transport"
    if [[ -n "$K_GPUB$K_GIN$K_GOUT" ]]; then
        [[ "$K_ENGINE" =~ ^(frp|backhaul)$ ]] || die "$1.id: GRE wraps FRP and Backhaul only"
        [[ "$K_GPUB" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] && public_addr "$K_GPUB" || die "$1.id: bad GRE address"
        gre_valid_pair "$K_GIN" "$K_GOUT" || die "$1.id: bad GRE inner addresses"
    fi
}

guard_supported() {
    command -v iptables >/dev/null 2>&1 || return 1
    iptables -m cgroup -h 2>/dev/null | grep -q -- '--path' || return 1
    if command -v ip6tables >/dev/null 2>&1; then
        ip6tables -m cgroup -h 2>/dev/null | grep -q -- '--path' || return 1
    fi
    [[ -n "$(guard_cgroup)" ]]
}

# guard_cgroup: this process's cgroup v2 path (the unit's, in ExecStartPre).
guard_cgroup() {
    if [[ -n "${HASHEM_CUSTOMER_CGROUP:-}" ]]; then echo "$HASHEM_CUSTOMER_CGROUP"; return; fi
    awk -F: '$1 == "0" && $3 != "/" { print $3; exit }' /proc/self/cgroup 2>/dev/null
}

cmd_unguard() {
    local unit=$1 chain ipt rule args
    guard_unit_ok "$unit"
    chain=$(guard_chain "$unit")
    for ipt in iptables ip6tables; do
        command -v "$ipt" >/dev/null 2>&1 || continue
        while IFS= read -r rule; do
            [[ -n "$rule" ]] || continue
            read -ra args <<< "${rule/-A OUTPUT/-D OUTPUT}"  # the hook's own words, as -S prints them
            "$ipt" -w 5 "${args[@]}" >/dev/null 2>&1 || true
        done < <("$ipt" -w 5 -S OUTPUT 2>/dev/null | grep -E -- "^-A OUTPUT .* -j ${chain}\$" || true)
        "$ipt" -w 5 -F "$chain" >/dev/null 2>&1 || true
        "$ipt" -w 5 -X "$chain" >/dev/null 2>&1 || true
    done
}

cmd_guard() {
    local unit=$1 chain cg ipt ip p ns fam ips v4="" v6=""
    guard_unit_ok "$unit"
    guard_read "$unit"
    chain=$(guard_chain "$unit")
    cg=$(guard_cgroup)
    [[ -n "$cg" ]] || die "no cgroup v2 path for the Backhaul fence: not started"
    command -v iptables >/dev/null 2>&1 || die "iptables is needed for the Backhaul fence: not started"
    if [[ -n "$K_GIN" ]]; then
        ips=$K_GIN  # inside GRE: the seller's inner address only
    else
        ips=$(getent ahosts "$K_SERVER" 2>/dev/null | awk '{print $1}' | sort -u)
    fi
    [[ -n "$ips" ]] || die "cannot resolve ${K_SERVER}: not started (it is retried)"
    for ip in $ips; do
        if [[ "$ip" == *:* ]]; then v6="$v6 $ip"; else v4="$v4 $ip"; fi
    done
    cmd_unguard "$unit"
    for ipt in iptables ip6tables; do
        if ! command -v "$ipt" >/dev/null 2>&1; then
            [[ "$ipt" == ip6tables ]] && continue
            die "$ipt is missing"
        fi
        fam=$v4
        [[ "$ipt" == ip6tables ]] && fam=$v6
        "$ipt" -w 5 -N "$chain" || die "$ipt: cannot make the fence chain"
        if [[ "$ipt" == iptables ]]; then
            for p in ${K_PORTS//,/ }; do
                "$ipt" -w 5 -A "$chain" -o lo -d 127.0.0.1 -p tcp --dport "$p" -j RETURN
                [[ "$K_UDP" == 1 ]] && "$ipt" -w 5 -A "$chain" -o lo -d 127.0.0.1 -p udp --dport "$p" -j RETURN
            done
        fi
        for ip in $fam; do
            "$ipt" -w 5 -A "$chain" -d "$ip" -p tcp --dport "$K_PORT" -j RETURN
        done
        # inside GRE the tunnel's packets leave again as GRE (they keep the
        # socket, so this fence sees them): to the seller's address only
        [[ -n "$K_GPUB" && "$ipt" == iptables ]] && "$ipt" -w 5 -A "$chain" -d "$K_GPUB" -p gre -j RETURN
        # the resolvers in resolv.conf, for a seller's address that is a name
        # shellcheck disable=SC2013  # one address per line, no spaces
        for ns in $(awk '$1 == "nameserver" { print $2 }' "${HASHEM_RESOLV_CONF:-/etc/resolv.conf}" 2>/dev/null); do
            if [[ ( "$ns" == *:* && "$ipt" == ip6tables ) || ( "$ns" != *:* && "$ipt" == iptables ) ]] && [[ "$ns" =~ ^[0-9A-Fa-f.:]+$ ]]; then
                "$ipt" -w 5 -A "$chain" -d "$ns" -p udp --dport 53 -j RETURN
                "$ipt" -w 5 -A "$chain" -d "$ns" -p tcp --dport 53 -j RETURN
            fi
        done
        "$ipt" -w 5 -A "$chain" -j REJECT
        "$ipt" -w 5 -I OUTPUT 1 -m cgroup --path "$cg" -j "$chain" || die "$ipt: cannot hook the fence (cgroup match): not started"
    done
}

# ---- GRE ----
# A GRE kit wraps the tunnel in plain GRE to the seller's public IPv4 (as
# the seller's end: no key, MTU 1380); the tunnel dials the seller's inner
# address. Its own unit (hcustgre-*, which the tunnel unit requires) makes
# the interface and its fence, in raw PREROUTING (before any filter rule
# could accept): over GRE this server takes only the seller's inner address
# from the tunnel's control port (the replies to the tunnel) and ICMP;
# nothing is forwarded from or to it, IPv6 is off on it, and reverse-path
# filtering is strict; after conntrack (mangle) only flows this server
# opened pass. A timer checks the fence every minute and makes the
# GRE again when something removed or outranked it.

GRE_CHECK=hashem-customer-gre
gre_unit() { echo "hcustgre-${1#hcust-}"; }
# hcc: not the seller panel's hcg (a server can sell and buy: the panel's
# fence drops what comes in on hcg+)
gre_if() { printf 'hcc%s' "$(printf '%s' "$1" | sha256sum | cut -c1-8)"; }
gre_chain() { printf 'HG%s' "$(printf '%s' "$1" | sha256sum | cut -c1-10)"; }

# gre_hooks IF CHAIN: the rules that hang the fence off the built-in chains,
# one per line: command, table, chain, the rule's words. raw (before
# conntrack) takes only the seller's inner address from the tunnel's port;
# mangle (after conntrack) only what belongs to a flow this server opened:
# a SYN from that port to one of this server's services is no reply.
gre_hooks() {
    printf 'iptables raw PREROUTING -i %s -j %s\n' "$1" "$2"
    printf 'iptables mangle PREROUTING -i %s -m conntrack ! --ctstate RELATED,ESTABLISHED -j DROP\n' "$1"
    printf 'iptables filter FORWARD -i %s -j DROP\niptables filter FORWARD -o %s -j DROP\n' "$1" "$1"
    printf 'ip6tables filter INPUT -i %s -j DROP\nip6tables filter FORWARD -i %s -j DROP\nip6tables filter FORWARD -o %s -j DROP\n' "$1" "$1" "$1"
}

# gre_rules CHAIN: the raw fence, as `iptables -S` prints it (K_* from the id file).
gre_rules() {
    printf -- '-A %s -s %s/32 -d %s/32 -p tcp -m tcp --sport %s -j RETURN\n' "$1" "$K_GIN" "$K_GOUT" "$K_PORT"
    if [[ "$K_ENGINE" == frp && "$K_TRANSPORT" =~ ^(kcp|quic)$ ]]; then
        printf -- '-A %s -s %s/32 -d %s/32 -p udp -m udp --sport %s -j RETURN\n' "$1" "$K_GIN" "$K_GOUT" "$K_PORT"
    fi
    printf -- '-A %s -s %s/32 -d %s/32 -p icmp -j RETURN\n-A %s -j DROP\n' "$1" "$K_GIN" "$K_GOUT" "$1"
}

# gre_overlap [IF]: the /30 of K_GIN is used on this server (an address in
# it, or a route but the default one covering any of it), IF's own aside.
gre_overlap() {
    local net dst dev a b bits mask
    net=$(( $(gre_u "$K_GIN") & ~3 ))
    while read -r dst dev; do
        [[ "$dst" == default || ( -n "${1:-}" && "$dev" == "$1" ) ]] && continue
        bits=${dst#*/}; [[ "$dst" == */* ]] || bits=32
        a=$(gre_u "${dst%/*}") || continue
        (( bits >= 0 && bits <= 32 )) || continue
        b=$(( bits < 30 ? bits : 30 ))
        mask=$(( b == 0 ? 0 : (0xffffffff << (32 - b)) & 0xffffffff ))
        (( (a & mask) == (net & mask) )) && return 0
    done < <(ip -4 route show table all 2>/dev/null | awk '$1 !~ /^(broadcast|local|unreachable|prohibit|blackhole|multicast)$/ { d = ""; for (i = 2; i < NF; i++) if ($i == "dev") d = $(i + 1); print $1, d }'
             ip -4 -o addr show 2>/dev/null | awk '{ print $4, $2 }')
    return 1
}

cmd_gre_down() {
    local unit=$1 ifn chain ipt tbl ch rest
    guard_unit_ok "$unit"
    ifn=$(gre_if "$unit") chain=$(gre_chain "$unit")
    ip link del dev "$ifn" >/dev/null 2>&1 || true
    ip link del dev "hcg${ifn#hcc}" >/dev/null 2>&1 || true  # the name of an early build
    while read -r ipt tbl ch rest; do
        command -v "$ipt" >/dev/null 2>&1 || continue
        # shellcheck disable=SC2086  # the hook's words (a crash between two -I may have left two)
        for _ in 1 2 3; do "$ipt" -w 5 -t "$tbl" -D "$ch" $rest >/dev/null 2>&1 || break; done
    done < <(gre_hooks "$ifn" "$chain")
    iptables -w 5 -t raw -F "$chain" >/dev/null 2>&1 || true
    iptables -w 5 -t raw -X "$chain" >/dev/null 2>&1 || true
}

cmd_gre_up() {
    local unit=$1 ifn chain ipt tbl ch rest p6 line
    guard_unit_ok "$unit"
    guard_read "$unit"
    [[ -n "$K_GPUB" ]] || die "$unit is not a GRE tunnel"
    command -v iptables >/dev/null 2>&1 || die "iptables is needed for the GRE fence: not started"
    ifn=$(gre_if "$unit") chain=$(gre_chain "$unit")
    cmd_gre_down "$unit"
    gre_overlap && die "${K_GIN}/30 is already used on this server (an address or a route): ask the seller to save the link again for another one"
    modprobe ip_gre >/dev/null 2>&1 || true
    ip link add "$ifn" type gre remote "$K_GPUB" ttl 255 || die "cannot make the GRE interface to ${K_GPUB}"
    p6=/proc/sys/net/ipv6/conf/$ifn/disable_ipv6
    if [[ -e "$p6" ]]; then
        echo 1 > "$p6" 2>/dev/null || true
        [[ "$(cat "$p6" 2>/dev/null)" == 1 ]] || { cmd_gre_down "$unit"; die "cannot turn IPv6 off on ${ifn}: not started"; }
    fi
    echo 1 > "/proc/sys/net/ipv4/conf/$ifn/rp_filter" 2>/dev/null || true
    # the fence before the interface comes up
    iptables -w 5 -t raw -N "$chain" || { cmd_gre_down "$unit"; die "iptables: cannot make the GRE fence"; }
    while read -r line; do
        # shellcheck disable=SC2086  # the rule's words, made here
        iptables -w 5 -t raw ${line} || { cmd_gre_down "$unit"; die "iptables: cannot fill the GRE fence"; }
    done < <(gre_rules "$chain")
    while read -r ipt tbl ch rest; do
        if ! command -v "$ipt" >/dev/null 2>&1; then
            [[ "$ipt" == ip6tables ]] && continue
            cmd_gre_down "$unit"; die "$ipt is missing"
        fi
        # shellcheck disable=SC2086  # the hook's words
        "$ipt" -w 5 -t "$tbl" -I "$ch" 1 $rest || [[ "$ipt" == ip6tables && -n "${p6:-}" && -e "$p6" ]] || { cmd_gre_down "$unit"; die "$ipt: cannot hook the GRE fence"; }
    done < <(gre_hooks "$ifn" "$chain")
    ip addr add "${K_GOUT}/30" dev "$ifn" || { cmd_gre_down "$unit"; die "cannot address ${ifn}"; }
    ip link set dev "$ifn" mtu 1380 up || { cmd_gre_down "$unit"; die "cannot bring ${ifn} up"; }
}

# gre_first TABLE IF RULE: RULE is in the table's PREROUTING, and only the
# GRE tunnels' own hooks come before it.
gre_first() {
    local line
    while read -r line; do
        [[ "$line" == "$3" ]] && return 0
        # other GRE tunnels' hooks, and the seller panel's (it only drops on hcg+)
        [[ "$line" =~ ^-A\ PREROUTING\ -i\ hcc[0-9a-f]{8}\ (-j\ HG[0-9a-f]{10}|-m\ conntrack\ !\ --ctstate\ [A-Z,]+\ -j\ DROP)$ || "$line" == "-A PREROUTING -j HASHEM_CUST_GRE" ]] || return 1
    done < <(iptables -w 5 -t "$1" -S PREROUTING 2>/dev/null | grep '^-A ')
    return 1
}

# gre_fenced UNIT: the GRE is up and fenced: the raw fence is exactly
# gre_rules and hooked before every other rule, the mangle drop too, the
# forward drops are there and IPv6 is off.
gre_fenced() {
    local unit=$1 ifn chain p6
    guard_read "$unit"
    ifn=$(gre_if "$unit") chain=$(gre_chain "$unit")
    ip link show dev "$ifn" 2>/dev/null | grep -q ',UP' || return 1
    [[ "$(iptables -w 5 -t raw -S "$chain" 2>/dev/null | grep '^-A ')" == "$(gre_rules "$chain")" ]] || return 1
    gre_first raw "$ifn" "-A PREROUTING -i $ifn -j $chain" || return 1
    gre_first mangle "$ifn" "-A PREROUTING -i $ifn -m conntrack ! --ctstate RELATED,ESTABLISHED -j DROP" || return 1
    iptables -w 5 -C FORWARD -i "$ifn" -j DROP >/dev/null 2>&1 && iptables -w 5 -C FORWARD -o "$ifn" -j DROP >/dev/null 2>&1 || return 1
    p6=/proc/sys/net/ipv6/conf/$ifn/disable_ipv6
    [[ ! -e "$p6" || "$(cat "$p6" 2>/dev/null)" == 1 ]]
}

# cmd_gre_check_all: every running GRE fenced, or made again (gre-up takes
# it down first: on a failure it stays down).
cmd_gre_check_all() {
    local f g u
    for f in "$UNIT_DIR"/hcustgre-*.service; do
        [[ -e "$f" ]] || continue
        g=${f##*/}; g=${g%.service}
        u="hcust-${g#hcustgre-}"
        guard_unit_ok "$u"
        systemctl is-active --quiet "$g.service" 2>/dev/null || continue
        ( gre_fenced "$u" ) && continue
        echo "[!] $u: the GRE fence was changed: making it again" >&2
        ( cmd_gre_up "$u" ) || echo "[!] $u: the GRE stays down" >&2
    done
}

# gre_timer: the minute check, once a GRE tunnel needs it.
gre_timer() {
    [[ -e "$UNIT_DIR/$GRE_CHECK.timer" ]] && return 0
    printf '[Unit]\nDescription=Hashem: GRE tunnels keep their fence\n\n[Service]\nType=oneshot\nExecStart=/bin/bash %s/hashem-customer.sh gre-check-all\n' "$BIN_DIR" > "$UNIT_DIR/$GRE_CHECK.service"
    printf '[Unit]\nDescription=Hashem: GRE tunnels keep their fence\n\n[Timer]\nOnBootSec=1min\nOnUnitActiveSec=1min\n\n[Install]\nWantedBy=timers.target\n' > "$UNIT_DIR/$GRE_CHECK.timer"
    systemctl daemon-reload
    systemctl enable --now "$GRE_CHECK.timer" >/dev/null 2>&1 || true
}

# gre_unit_file UNIT: the GRE's own unit.
gre_unit_file() {
    cat <<EOF
[Unit]
Description=Hashem GRE to ${K_GPUB} for $1
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/bash ${BIN_DIR}/hashem-customer.sh gre-up $1
ExecStop=/bin/bash ${BIN_DIR}/hashem-customer.sh gre-down $1

[Install]
WantedBy=multi-user.target
EOF
}

# gre_remove UNIT: the tunnel's GRE unit and interface go.
gre_remove() {
    local g
    g=$(gre_unit "$1")
    if [[ -e "${UNIT_DIR:?}/${g:?}.service" ]]; then
        systemctl disable --now "$g.service" >/dev/null 2>&1 || true
        rm -f "${UNIT_DIR:?}/${g:?}.service"
    fi
    cmd_gre_down "$1" 2>/dev/null || true
}

need_root() { [[ $(id -u) -eq 0 ]] || die "run it as root (sudo bash $0 $*)"; }

cmd_install() {
    need_root install
    command -v systemctl >/dev/null 2>&1 || die "systemd is needed"
    kit_decode "$1"
    local unit conf p f u missing=""
    unit=$(unit_name)
    if [[ "$K_ENGINE" == bagher ]] && ! command -v sshd >/dev/null 2>&1 && [[ ! -x /usr/sbin/sshd ]]; then
        die "a Bagher tunnel needs sshd (apt-get install -y openssh-server): nothing was changed"
    fi
    if [[ "$K_ENGINE" == bagher ]] && ! bagher_port_free; then
        die "port ${K_PORT} is already in use on this server: ask the seller for another control port. Nothing was changed."
    fi
    if [[ "$K_ENGINE" == backhaul ]] && ! guard_supported; then
        die "this server cannot fence a Backhaul tunnel (it needs iptables with the cgroup match and cgroup v2): nothing was changed. Ask the seller for an FRP or Xray link instead."
    fi
    if [[ -n "$K_GPUB" ]]; then
        command -v ip >/dev/null 2>&1 && command -v iptables >/dev/null 2>&1 || die "a GRE tunnel needs ip and iptables: nothing was changed"
        iptables -t raw -S PREROUTING >/dev/null 2>&1 || die "a GRE tunnel needs iptables' raw table: nothing was changed"
        iptables -m conntrack -h >/dev/null 2>&1 || die "a GRE tunnel needs iptables' conntrack match: nothing was changed"
        gre_overlap "$(gre_if "$unit")" && die "${K_GIN}/30 is already used on this server (an address or a route): ask the seller to save the link again for another one. Nothing was changed."
    fi
    [[ -f "$0" ]] || die "run the downloaded file (bash hashem-customer.sh ...), not a pipe"
    confirm
    if [[ "$K_ENGINE" == bagher ]]; then
        bagher_user
        bagher_sshd
    fi
    conf="$CONF_DIR/${unit}.$(conf_ext)"
    install_engine
    install -m 0755 "$0" "$BIN_DIR/hashem-customer.sh.new" && mv -f "$BIN_DIR/hashem-customer.sh.new" "$BIN_DIR/hashem-customer.sh"
    # an older tunnel for this same link goes: the seller moved its control
    # port or address, or changed the engine. Same link = same token (never
    # shared between links): in <unit>.id, or in an FRP config from before.
    for f in "$UNIT_DIR"/hcust-*.service; do
        [[ -e "$f" ]] || continue
        u=$(basename "${f%.service}")
        if ! grep -qxF "token=${K_TOKEN}" "$CONF_DIR/$u.id" 2>/dev/null \
            && ! grep -qF "auth.token = \"${K_TOKEN}\"" "$CONF_DIR/$u.toml" 2>/dev/null; then
            continue
        fi
        if [[ "$u" == "$unit" ]]; then
            rm -f "$CONF_DIR/$u".{toml,json}  # the same tunnel: only its old config (the engine may change)
            continue
        fi
        systemctl disable --now "${f##*/}" >/dev/null 2>&1 || true
        bagher_unauthorize "$u"
        gre_remove "$u"
        rm -f "$f" "$CONF_DIR/$u".{toml,json,id}
    done
    mkdir -p "$CONF_DIR"
    chmod 700 "$CONF_DIR"
    (umask 077 && engine_config > "$conf.new" && id_file > "$CONF_DIR/${unit}.id")
    mv -f "$conf.new" "$conf"
    if [[ "$K_ENGINE" == bagher ]]; then
        bagher_authorize "$unit"
    else
        bagher_unauthorize "$unit"  # the same link, moved off Bagher
    fi
    local gre_deps=""
    if [[ -n "$K_GPUB" ]]; then
        gre_unit_file "$unit" > "$UNIT_DIR/$(gre_unit "$unit").service"
        gre_deps="Requires=$(gre_unit "$unit").service
After=$(gre_unit "$unit").service"
    else
        gre_remove "$unit"  # the same link, out of GRE now
    fi
    cat > "$UNIT_DIR/${unit}.service" <<EOF
[Unit]
Description=Hashem tunnel to ${K_SERVER} (${K_NAME})
After=network-online.target
Wants=network-online.target
${gre_deps}

[Service]
Type=simple
$(unit_guard "$unit")
$(unit_exec "$conf")
Restart=always
RestartSec=3
LimitNOFILE=1048576
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictNamespaces=true
LockPersonality=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    [[ "$K_ENGINE" != xray-direct || "$K_TRANSPORT" == kcp ]] || retarget_timer
    if [[ -n "$K_GPUB" ]]; then
        gre_timer
        systemctl enable "$(gre_unit "$unit").service" >/dev/null 2>&1
        systemctl restart "$(gre_unit "$unit").service" || die "the GRE to ${K_GPUB} did not come up: journalctl -u $(gre_unit "$unit")"
    fi
    systemctl enable "${unit}.service" >/dev/null 2>&1
    systemctl restart "${unit}.service"
    if [[ "$K_ENGINE" == bagher ]]; then
        say "Tunnel ${unit} is ready. Send the seller this reply code; the tunnel connects once they paste it:"
        echo
        reply_code
        echo
        return 0
    fi
    say "Tunnel ${unit}: connecting to ${K_SERVER}:${K_PORT} (${K_ENGINE}, ${K_TRANSPORT})..."
    local ok=""
    for _ in $(seq 20); do
        if connected "$unit"; then
            ok=1
            break
        fi
        sleep 1
    done
    if [[ -n "$ok" ]]; then
        say "Connected. Users reach ports ${K_PORTS//,/, } on ${K_SERVER}."
    else
        echo "[!] Not connected yet: the seller's server may not be reachable on port ${K_PORT}. Check with: journalctl -u ${unit} -n 30" >&2
    fi
    if command -v ss >/dev/null 2>&1; then
        for p in ${K_PORTS//,/ }; do
            ss -Hltn "sport = :$p" 2>/dev/null | grep -q . || missing="$missing $p"
        done
        [[ -z "$missing" ]] || echo "[!] Nothing listens on TCP port(s)${missing} on this server yet: start your service there." >&2
    fi
}

cmd_remove() {
    need_root remove
    local what=${1:-} f u n=0
    [[ -n "$what" ]] || die "remove what? a tunnel name from 'status', or all"
    [[ "$what" == all || "$what" =~ ^hcust-[A-Za-z0-9-]{1,60}$ ]] || die "bad tunnel name: $what"
    for f in "$UNIT_DIR"/hcust-*.service; do
        [[ -e "$f" ]] || continue
        u=${f##*/}
        u=${u%.service}
        [[ "$what" == all || "$what" == "$u" ]] || continue
        systemctl disable --now "${u}.service" >/dev/null 2>&1 || true
        cmd_unguard "$u" 2>/dev/null || true
        bagher_unauthorize "$u"
        gre_remove "$u"
        rm -f "$f" "$CONF_DIR/${u}".{toml,json,id}
        say "Removed $u"
        n=$((n + 1))
    done
    systemctl daemon-reload >/dev/null 2>&1 || true
    (( n > 0 )) || die "no tunnel named $what"
    if ! compgen -G "$UNIT_DIR/hcust-*.service" >/dev/null; then
        systemctl disable --now "$RETARGET.timer" "$GRE_CHECK.timer" >/dev/null 2>&1 || true
        rm -f "$UNIT_DIR/$RETARGET".{service,timer} "$UNIT_DIR/$GRE_CHECK".{service,timer}
        systemctl daemon-reload >/dev/null 2>&1 || true
        rm -rf "$BIN_DIR"
        rmdir "$CONF_DIR" 2>/dev/null || true
    fi
}

cmd_status() {
    local f u any=""
    for f in "$UNIT_DIR"/hcust-*.service; do
        [[ -e "$f" ]] || continue
        any=1
        u=${f##*/}
        u=${u%.service}
        printf '%-48s %s\n' "$u" "$(systemctl is-active "${u}.service" 2>/dev/null || true)"
    done
    [[ -n "$any" ]] || echo "No Hashem tunnels on this server."
}

ASSUME_YES=0
args=()
for a in "$@"; do
    if [[ "$a" == "--yes" || "$a" == "-y" ]]; then ASSUME_YES=1; else args+=("$a"); fi
done
set -- "${args[@]+"${args[@]}"}"
case "${1:-}" in
    install) [[ $# -eq 2 ]] || die "usage: $0 install hsk1.XXXX [--yes]"; cmd_install "$2" ;;
    config) [[ $# -eq 2 ]] || die "usage: $0 config hsk1.XXXX"; kit_decode "$2"; engine_config ;;
    remove) cmd_remove "${2:-}" ;;
    status) cmd_status ;;
    guard) [[ $# -eq 2 ]] || die "usage: $0 guard UNIT"; need_root guard; cmd_guard "$2" ;;
    unguard) [[ $# -eq 2 ]] || die "usage: $0 unguard UNIT"; need_root unguard; cmd_unguard "$2" ;;
    idfile) [[ $# -eq 2 ]] || die "usage: $0 idfile hsk1.XXXX"; kit_decode "$2"; id_file ;;
    reply) [[ $# -eq 2 ]] || die "usage: $0 reply hsk1.XXXX"; kit_decode "$2"; [[ "$K_ENGINE" == bagher ]] || die "only a Bagher kit has a reply code"; reply_code ;;
    sshdrules) sshd_rules ;;
    gre-up) [[ $# -eq 2 ]] || die "usage: $0 gre-up UNIT"; need_root gre-up; cmd_gre_up "$2" ;;
    gre-down) [[ $# -eq 2 ]] || die "usage: $0 gre-down UNIT"; need_root gre-down; cmd_gre_down "$2" ;;
    gre-check-all) need_root gre-check-all; cmd_gre_check_all ;;
    gre-check) [[ $# -eq 2 ]] || die "usage: $0 gre-check UNIT"; need_root gre-check; guard_unit_ok "$2"; gre_fenced "$2" || die "$2: the GRE is not fenced as made" ;;
    retarget) [[ $# -eq 2 && "$2" =~ ^hcust-[A-Za-z0-9-]{1,80}$ ]] || die "usage: $0 retarget UNIT"; need_root retarget; cmd_retarget "$2" >/dev/null ;;
    retarget-all) need_root retarget-all; cmd_retarget_all ;;
    authline) [[ $# -eq 2 ]] || die "usage: $0 authline hsk1.XXXX"; kit_decode "$2"; [[ "$K_ENGINE" == bagher ]] || die "not a Bagher kit"; bagher_auth_line "$(unit_name)" ;;
    *) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
