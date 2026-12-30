# Sarab

[فارسی](SARAB.fa.md) · [Engine guide](ENGINES.md)

Sarab is Hashem's own tunnel. The Linux kernel itself carries each packet, and no connection between the two servers is shared by all users, so one lost packet does not slow everybody down. On Iran a small relay (Split TCP, on for new tunnels) ends each user's connection there and opens one of its own abroad, so a lossy user line does not hold the long way back. The kernel moves the data; it is never copied into the relay.

- **Each user connection travels on its own.** Four together get nearly the full speed of the line.
- **Four lanes for each port** (eight if you want). Each connection takes one. With IPv6 on both servers, connections start on the IPv4 half and the IPv6 half is the reserve. When a lane stops answering, its connections move to another one and stay open.
- **The service sees the real IP of each user**, without the PROXY protocol.
- **Changing ports or settings does not cut open connections**, and neither does an update of the panel.
- The start of each connection is hidden with a key that only your two servers have. After that your own traffic goes as it is, so carry something encrypted (TLS, Reality…) in it.

It needs Hashem Pro, like Raket, and runs beside the other tunnels: one link on each server.

## Before setup

- **Linux 6.6 or newer on both servers**: Ubuntu 24.04, Debian 13. The panel says so when a server is older.
- **A public IPv4 on both servers.** IPv6 on both is optional, and makes the link harder to cut. NAT in front of the foreign server is fine when it maps every port.
- **The service on the foreign server must listen on all addresses** (`0.0.0.0` or `::`), not only on `127.0.0.1`: it receives the user's own packets. Hashem says which ports do not answer.
- **The provider's firewall** of the foreign server (a "security group" at some) must let in the ports Sarab uses between the servers, from the Iran server's address. `hashem sarab ports-abroad` on either server prints them. The server's own iptables is taken care of.

## Set up both ends

On Iran: Setup → **Sarab**, enter the foreign server's IPv4 (and its IPv6 if it has one) and the ports, such as `443, 8080=80`. Copy the `sb1_` bundle, choose Foreign on the other server and paste it. Between two servers of the Nodes page, choose Sarab in "New tunnel" and both ends are made for you.

Or in the terminal, on Iran first:

```bash
sudo hashem sarab iran FOREIGN_IP 443,8080=80
```

Then on the foreign server, pasting the bundle when asked:

```bash
sudo hashem sarab foreign
```

UDP comes along on the same ports. If another program already uses a port's UDP, it keeps it and Sarab carries the TCP. Four lanes carry up to 32 ports, eight lanes up to 16.

## Afterwards

- The Tunnel page shows the open connections, how many lanes are in use, and how many connections moved. `hashem sarab status` shows each lane.
- `hashem sarab history [HOURS]` shows, hour by hour, how much was sent, how much had to be sent again and the delay: to the users, and between the two servers. The panel writes it down every minute, on the server only and without addresses. The doctor says so when one of them makes Sarab slow.
- To change ports, open Setup → Sarab on Iran (or `hashem sarab ports 443,8443`), and paste the new bundle on the foreign server. Do this on both: the two ends must have the same settings.
- `hashem sarab stop` and `start` turn it off and on. `hashem sarab remove` on **each** server deletes it.
- Performance holds two settings. **Window of one connection** is the room the foreign server gives the upload of each connection, so the distance does not hold it back (16 MB). **Keep the last lane unhidden** leaves a way for a network that lets only plain traffic through.

## Rotating lane ports

Keep both panels up to date before rotating. Existing plans and bundles keep their original ports. Rotation is optional and requires a Pro license. Use the panel binary directly on Iran or send the corresponding authenticated POST action to `/api/sarab`.

1. Run `sudo /usr/local/bin/gre-panel sarab rotate` on Iran (action `rotate`). Iran now accepts both generations and still sends on the old ports. Keep the returned bundle private.
2. Run `hashem sarab ports-abroad` on Iran and allow both sets of ports in the provider firewall. Apply the bundle with `sudo hashem sarab foreign` abroad. The foreign server now accepts both sets and sends on the new ports.
3. After confirming that the foreign server has applied the bundle and traffic is returning, run `sudo /usr/local/bin/gre-panel sarab finish-rotate` on Iran (action `finish-rotate`). Apply this final bundle abroad too. You can now retire the old firewall entries.

The transition stays open until you finish it. Complete it before editing service settings or starting another rotation. If the first bundle is lost, `hashem sarab bundle` returns the current one. Finishing before the foreign peer has switched can interrupt traffic.

## Reliability and host settings

- Two consecutive windows of 1,024 TCP data segments with at least a quarter retransmitted each can put a lane aside for 90 seconds. ACKs do not cancel this timer. At most one lane per adjacent pair can be set aside. A flow with three further retries can move, with a 15-second cooldown for loss-driven moves. These are loss estimates, not bandwidth measurements.
- UDP needs three unanswered sends spanning over a second to trigger a move. A gap over a second starts a new observation period.
- Each service has 32,768 flow names. Iran checks 16 candidates. If none are available, the oldest candidate idle over five minutes for TCP or one minute for UDP may be reclaimed. This can interrupt a dormant session under pressure. The panel sweeps expired entries every minute on both hosts: a minute after a TCP connection has closed, after an hour of TCP silence, or three minutes of UDP silence.
- On foreign startup and reload, Sarab tries to raise the host conntrack limit to at least 262,144 entries and 65,536 buckets. It never lowers them and leaves the timeouts alone. These host-wide runtime changes are reapplied on startup without writing sysctl configuration files or bypassing stateful firewall rules.

- **A service that users also reach directly on the same port** (upload through Iran, download straight from abroad) is safe: a direct connection that gets the same user port as a tunnel connection keeps it, and the tunnel takes another.
- **Memory in Iran:** the relay leaves the room of each connection to the kernel, gives less once the server's TCP memory is half full, and ends a user who has answered nothing for a minute (15 seconds when memory is short). One full TCP memory slows down every program of the server, not only Sarab.
- **Reload:** `systemctl reload hashem-sarab` starts the new program, hands it the ports and lets the old one finish its open connections. Bad settings leave the running one alone.

## Good to know

- One single download on one connection is limited by the user's own device and distance, as on the bare line. On our two servers it was slower than through Backhaul or FRP. Apps that open several connections get nearly the full speed. With many at once the CPU of the Iran server sets the limit: 60 downloads together got about 720 Mbps on our server with one core.
- The programs are in the kernel, under `/sys/fs/bpf/sarab`. With Split TCP, Iran also runs one `gre-panel sarab run`.
- A restart of either server, or `restart` instead of `reload` of the service in Iran, closes the open connections; users connect again at once. A restart of the panel closes nothing.
- Path Test, Benchmark and Autopilot do not try Sarab. Errors are E-SB-01 to E-SB-05 in [error codes](ERROR_CODES.md).
