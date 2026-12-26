# raket on Hashem Pro

[فارسی](RAKET.fa.md) · [Engine guide](ENGINES.md) · [Upstream v1.0.0-alpha.21](https://github.com/hanselime/paqet/tree/v1.0.0-alpha.21)

Iran runs a client and exposes the forwarded ports. The foreign server receives raw TCP packets carrying encrypted KCP and connects to services on its own loopback address. One IPv4 link per host can run alongside an existing tunnel. It uses no GRE interface.

## Before setup

Use the matching panel and CLI on both Linux servers with Pro active, root, systemd, Python 3, iproute2, ping, iptables, flock and an Ethernet interface with a reachable neighbor. The pinned [MIT-licensed core](https://github.com/hanselime/paqet/blob/v1.0.0-alpha.21/LICENSE) is static on Linux amd64, arm64 and ARMv7 (arm32). No separate libpcap runtime is needed. Hashem checks the archive SHA256 even through a mirror.

Use a dedicated foreign TCP port from 1024 to 32767 outside the host's ephemeral range. At the provider firewall allow it from Iran's actual egress IPv4 only. Packet capture can see traffic before host filtering. NAT, asymmetric routes and stateful filters can break raw packets. The client listens on **all IPv4 interfaces**. Restrict its test port to trusted sources before starting. Keep the bundle private. It contains the 256-bit random secret used with AES-128-GCM. Hashem offers no cipher override.

## Set up both ends

In Setup on Iran choose **raket**, enter both public IPv4 addresses, control port `9999`, and mapping `18443=18444`; it carries TCP and UDP. Copy the `rk1_` bundle. On the other server choose Foreign, paste the bundle and apply. The Tunnel card controls this link. Logs → raket shows its local journal.

Alternatively, replace the two IP placeholders and run on Iran first.

```bash
sudo hashem raket iran FOREIGN_IP 9999 18443=18444 both IRAN_IP
```

On the foreign server run the following and paste the complete line starting with `rk1_` at the hidden prompt.

```bash
sudo hashem raket foreign
```

Use `tcp`, `udp` or `both` for the whole list. Up to 128 comma-separated entries are accepted. `443,8443=443` sends both Iran ports to foreign port 443. Avoid a destination equal to the control port. Omitting the last IP uses the local route source, which can be wrong behind NAT.

## Verify the path

Choose unused ports. On the foreign server start this temporary loopback echo service and leave the terminal open.

```bash
python3 -u - <<'PY'
import socketserver, threading
class TCP(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.sendall(self.request.recv(1024))
class UDP(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        sock.sendto(data, self.client_address)
addr = ('127.0.0.1', 18444)
tcp = socketserver.ThreadingTCPServer(addr, TCP)
threading.Thread(target=tcp.serve_forever, daemon=True).start()
socketserver.UDPServer(addr, UDP).serve_forever()
PY
```

Run the following on Iran. Expect both `TCP OK` and `UDP OK`. Stop the echo service with Ctrl+C afterward.

```bash
python3 - <<'PY'
import socket
for name, kind in [('TCP', socket.SOCK_STREAM), ('UDP', socket.SOCK_DGRAM)]:
    with socket.socket(socket.AF_INET, kind) as s:
        s.settimeout(8)
        s.connect(('127.0.0.1', 18443))
        s.sendall(b'P')
        if s.recv(16) != b'P':
            raise SystemExit(name + ' failed')
        print(name, 'OK')
PY
```

## Operations and limits

- Run `sudo hashem raket status` or `sudo hashem raket logs` on either host. `sudo hashem raket bundle` retrieves the secret on Iran. Keep backups private.
- `sudo hashem raket stop` disables startup and pauses recovery. `sudo hashem raket start` enables it again. Each start refreshes the interface, source IP and next-hop MAC with `ip route get` and `ip neigh`. Only the foreign side adds two raw NOTRACK rules and one mangle OUTPUT RST drop, matched by interface, addresses and control port. Check with `sudo iptables-save | grep hashem-raket`. Expect three entries while running and zero after stop.
- Run `sudo hashem raket remove` on **each** host to delete the link and its private files. To rotate a leaked key, remove and recreate both sides. A tunnel reset in Danger Zone also removes the local link.
- Watchdog and the card check the local systemd service. Repeat the echo test after a reboot to verify delivery. The raw port has no conventional TCP listener. Path Test and Autopilot do not switch this independent link.
- This is an alpha release. Users share the transport. Loss can slow concurrent streams. The upstream UDP worker has a 4096-byte read buffer, a bounded 64-packet queue and a 60-second idle timeout. Test representative loads before production. See [error codes](ERROR_CODES.md) E-RK-01 through E-RK-05.
