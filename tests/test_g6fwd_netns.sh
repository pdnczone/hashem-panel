#!/usr/bin/env bash
# tests/test_g6fwd_netns.sh — IPv6 GRE Forward with the real kernel.
#
# Three namespaces, documentation addresses only:
#
#   g6cl (a user, 203.0.113.50) --IPv4-- g6ir (Iran, 203.0.113.10)
#   g6ir --veth-- g6fo (foreign): IPv6 2001:db8:1::10 / ::20, and IPv4
#        198.51.100.10 / .20 on which only the TCP handshake passes (every
#        TCP packet with data and all UDP are dropped), as on the real servers
#
# The scripts are the panel's own (written by panel.test, see
# TestG6NetnsScripts). On the foreign side every service listens on 0.0.0.0.
# Checked:
#   1. the IPv4 path really is broken (handshake passes, data does not)
#   2. TCP 443 through the link, 1200 bytes and 256 KiB both ways (MSS), and
#      the service sees the user's real address
#   3. UDP 1050 with NAT back: answered; the service sees the Iran inner address
#   4. UDP 2083 without NAT back: the service on 0.0.0.0 answers from its own
#      IPv4 and the user gets nothing (why NAT back exists)
#   5. 8080 -> 80 on the foreign server (a mapped port)
#   6. the nft counters count, the device has no errors
#   7. down.sh removes the device, the rules, the policy route and the
#      firewall rules, and a second run (nothing left) still succeeds
#
# Needs root, ip, nft, iptables, ip6tables, python3, the ip6_gre module and
# panel.test (PANEL_TEST, built with GOOS=linux go test -c). Skips otherwise.
set -u
set +m
cd "$(dirname "$0")/.." || exit 1
PANEL_TEST=${PANEL_TEST:-/tmp/panel.test}
[[ $(id -u) -eq 0 ]] || { echo "SKIP test_g6fwd_netns (needs root)"; exit 0; }
[[ -x $PANEL_TEST ]] || { echo "SKIP test_g6fwd_netns ($PANEL_TEST missing)"; exit 0; }
for c in ip nft iptables ip6tables python3; do
    command -v "$c" >/dev/null 2>&1 || { echo "SKIP test_g6fwd_netns ($c missing)"; exit 0; }
done
modprobe ip6_gre 2>/dev/null || { echo "SKIP test_g6fwd_netns (no ip6_gre module)"; exit 0; }

CL=g6cl IR=g6ir FO=g6fo
TMP=$(mktemp -d /tmp/g6-lab.XXXXXX)
pids=()
fail=0
cleanup() {
    local p
    for p in "${pids[@]:-}"; do [[ -n $p ]] && { kill -9 "$p"; wait "$p"; } 2>/dev/null; done
    for n in $CL $IR $FO; do ip netns del "$n" 2>/dev/null; done
    rm -rf "$TMP"
}
trap cleanup EXIT
ok() { echo "  ok   $*"; }
bad() { echo "  FAIL $*"; fail=1; }

for n in $CL $IR $FO; do ip netns del "$n" 2>/dev/null; ip netns add "$n"; ip -n "$n" link set lo up; done
ip link add c0 netns $CL type veth peer name c1 netns $IR
ip link add i0 netns $IR type veth peer name f0 netns $FO
ip -n $CL addr add 203.0.113.50/24 dev c0
ip -n $IR addr add 203.0.113.10/24 dev c1
ip -n $IR addr add 2001:db8:1::10/64 dev i0 nodad
ip -n $FO addr add 2001:db8:1::20/64 dev f0 nodad
ip -n $IR addr add 198.51.100.10/24 dev i0
ip -n $FO addr add 198.51.100.20/24 dev f0
for l in "$CL c0" "$IR c1" "$IR i0" "$FO f0"; do set -- $l; ip -n "$1" link set "$2" up; done
ip -n $CL route add default via 203.0.113.10
ip -n $FO route add default via 198.51.100.10 # the foreign server's own way out (IPv4)
ip netns exec $IR sysctl -qw net.ipv4.ip_forward=1
# the broken IPv4 path: TCP handshakes pass, nothing with data, no UDP
ip netns exec $FO nft -f - <<'NFT'
table inet brokenv4 {
  chain c {
    type filter hook prerouting priority -300; policy accept;
    iifname "f0" ip protocol tcp ip saddr 198.51.100.10 meta length > 60 tcp flags & (syn|rst) == 0 drop
    iifname "f0" ip protocol udp ip saddr 198.51.100.10 drop
  }
}
NFT
sleep 1

# the panel's scripts
G6_NETNS_OUT=$TMP "$PANEL_TEST" -test.run '^TestG6NetnsScripts$' -test.count=1 >/dev/null || { echo "FAIL: scripts not written"; exit 1; }
IRDIR=$(cat "$TMP/iran.dir") FODIR=$(cat "$TMP/foreign.dir")

# services on the foreign server, all on 0.0.0.0
cat > "$TMP/srv.py" <<'PY'
import socket, sys, threading
def tcp(port, tag):
    if tag == "plain":  # the path test: both families
        s = socket.socket(socket.AF_INET6); s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("::", port))
    else:
        s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("0.0.0.0", port))
    s.listen(16)
    while True:
        c, a = s.accept()
        def h(c=c, a=a):
            c.sendall((tag + " " + a[0] + "\n").encode())
            while True:
                d = c.recv(65536)
                if not d: break
                c.sendall(d)
            c.close()
        threading.Thread(target=h, daemon=True).start()
def udp(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("0.0.0.0", port))
    while True:
        d, a = s.recvfrom(4096)
        try: s.sendto(a[0].encode() + b" " + d, a)
        except OSError: pass
for p, t in ((443, "tcp443"), (80, "tcp80"), (5555, "plain")):
    threading.Thread(target=tcp, args=(p, t), daemon=True).start()
for p in (1050, 2083):
    threading.Thread(target=udp, args=(p,), daemon=True).start()
threading.Event().wait()
PY
ip netns exec $FO python3 "$TMP/srv.py" & pids+=($!)
sleep 1

cat > "$TMP/cli.py" <<'PY'
import socket, sys
kind, host, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
size = int(sys.argv[4]) if len(sys.argv) > 4 else 1200
data = bytes((i * 7) % 251 for i in range(size))
try:
    if kind == "tcp":
        c = socket.create_connection((host, port), timeout=4)
        f = c.makefile("rb")  # the greeting ends with the caller's address
        hello = f.readline().decode().strip()
        c.sendall(data)
        got = b""
        while len(got) < size:
            b = f.read1(65536)
            if not b: break
            got += b
        print("OK" if got == data else "SHORT %d" % len(got), hello)
    elif kind == "tcpraw":  # no greeting: write data and wait for any answer
        c = socket.create_connection((host, port), timeout=4)
        c.sendall(data); print("OK", c.recv(100)[:20])
    else:
        c = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); c.settimeout(2)
        c.connect((host, port))
        for _ in range(3):
            c.send(data)
            try:
                r = c.recv(4096)
                seen, _, body = r.partition(b" ")
                print("OK" if body == data else "BAD", seen.decode()); break
            except socket.timeout:
                continue
        else:
            print("NOREPLY")
except Exception as e:
    print("ERR", type(e).__name__, e)
PY
cli() { ip netns exec "$1" python3 "$TMP/cli.py" "${@:2}"; }

echo "1. the IPv4 path between the servers"
r=$(cli $IR tcp 198.51.100.20 5555 1200)
[[ $r == ERR* || $r == SHORT* ]] && ok "IPv4 TCP data does not pass ($r)" || bad "IPv4 TCP should be broken: $r"
r=$(cli $IR tcp 2001:db8:1::20 5555 1200)
[[ $r == OK* ]] && ok "IPv6 TCP data passes" || bad "IPv6 TCP: $r"

echo "bring the link up (foreign first, then Iran)"
ip netns exec $FO sh "$FODIR/up.sh" || bad "foreign up.sh"
ip netns exec $IR sh "$IRDIR/up.sh" || bad "iran up.sh"
ip netns exec $IR ping -c 2 -W 2 -I h6f1 10.79.0.2 >/dev/null && ok "inner ping 10.79.0.1 -> 10.79.0.2" || bad "inner ping"

echo "2. TCP 443"
r=$(cli $CL tcp 203.0.113.10 443 1200)
[[ $r == "OK tcp443 203.0.113.50" ]] && ok "1200 bytes both ways, the service sees the user 203.0.113.50" || bad "tcp 443: $r"
r=$(cli $CL tcp 203.0.113.10 443 262144)
[[ $r == OK* ]] && ok "256 KiB both ways (MSS clamp)" || bad "tcp 443 bulk: $r"

echo "3. UDP 1050 with NAT back"
r=$(cli $CL udp 203.0.113.10 1050 1200)
[[ $r == "OK 10.79.0.1" ]] && ok "answered; the service sees the Iran inner address 10.79.0.1" || bad "udp 1050: $r"

echo "4. UDP 2083 without NAT back (service on 0.0.0.0)"
r=$(cli $CL udp 203.0.113.10 2083 200)
[[ $r == NOREPLY ]] && ok "no answer reaches the user, as expected without NAT back" || bad "udp 2083 should get no answer: $r"

echo "5. mapped port 8080 -> 80"
r=$(cli $CL tcp 203.0.113.10 8080 1200)
[[ $r == "OK tcp80 203.0.113.50" ]] && ok "8080 reaches the foreign 80" || bad "8080: $r"

echo "6. counters"
c=$(ip netns exec $IR nft list table ip hashem_g6f1 | grep -o 'packets [0-9]*' | awk '{s+=$2} END {print s+0}')
[[ $c -gt 0 ]] && ok "nft counted $c packets" || bad "nft counters stay 0"
e=$(ip -n $IR -s -j link show h6f1 | python3 -c 'import json,sys; s=json.load(sys.stdin)[0]["stats64"]; print(s["rx"]["errors"]+s["tx"]["errors"])')
[[ $e -eq 0 ]] && ok "no interface errors" || bad "interface errors: $e"
ip netns exec $IR iptables -S FORWARD | grep -q 'hashem-g6fwd-1' && ok "FORWARD accept rule present" || bad "no FORWARD rule"
ip netns exec $FO ip6tables -S INPUT | grep -q 'hashem-g6fwd-2' && ok "GRE from the Iran IPv6 allowed" || bad "no ip6tables rule"

echo "7. down"
ip netns exec $IR iptables -I FORWARD 1 -s 192.0.2.99 -j DROP -m comment --comment admin-own # the admin's own rule stays
ip netns exec $IR sh "$IRDIR/down.sh" || bad "iran down.sh"
ip netns exec $FO sh "$FODIR/down.sh" || bad "foreign down.sh"
ip -n $IR link show h6f1 >/dev/null 2>&1 && bad "iran device left" || ok "iran device gone"
ip -n $FO link show h6f2 >/dev/null 2>&1 && bad "foreign device left" || ok "foreign device gone"
ip netns exec $IR nft list table ip hashem_g6f1 >/dev/null 2>&1 && bad "nft table left" || ok "nft table gone"
ip -n $FO rule | grep -q 10.79.0.2 && bad "ip rule left" || ok "ip rule gone"
ip netns exec $IR iptables -S | grep -q hashem-g6fwd && bad "iptables rules left" || ok "own iptables rules gone"
ip netns exec $IR iptables -S FORWARD | grep -q admin-own && ok "the admin's own rule kept" || bad "the admin's rule was removed"
ip netns exec $FO ip6tables -S | grep -q hashem-g6fwd && bad "ip6tables rules left" || ok "own ip6tables rules gone"
ip netns exec $IR sh "$IRDIR/down.sh" && ip netns exec $FO sh "$FODIR/down.sh" && ok "down.sh again, nothing left: exit 0" || bad "second down.sh failed"
r=$(cli $CL tcp 203.0.113.10 443 64)
[[ $r == ERR* ]] && ok "port 443 no longer forwarded" || bad "still forwarded: $r"

[[ $fail -eq 0 ]] && echo "PASS test_g6fwd_netns" || { echo "FAIL test_g6fwd_netns"; exit 1; }
