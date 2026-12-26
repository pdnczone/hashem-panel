# Sarab

[فارسی](SARAB.fa.md) · [Engine guide](ENGINES.md)

Sarab is Hashem's own tunnel. The Linux kernel itself carries each packet: no program runs between the user and the service, nothing is copied to a program and back, and there is no connection of its own between the two servers that could slow everybody down when it loses a packet.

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
- To change ports, open Setup → Sarab on Iran (or `hashem sarab ports 443,8443`), and paste the new bundle on the foreign server. Do this on both: the two ends must have the same settings.
- `hashem sarab stop` and `start` turn it off and on. `hashem sarab remove` on **each** server deletes it.
- Performance holds two settings. **Window of one connection** is the room the foreign server gives the upload of each connection, so the distance does not hold it back (16 MB). **Keep the last lane unhidden** leaves a way for a network that lets only plain traffic through.

## Good to know

- One single download on one connection is limited by the user's own device and distance, as on the bare line. On our two servers it was slower than through Backhaul or FRP. Apps that open several connections get nearly the full speed. With many at once the CPU of the Iran server sets the limit: 60 downloads together got about 720 Mbps on our server with one core.
- Nothing appears in `ps`, and `ss` shows no connection between the servers: the programs are in the kernel, under `/sys/fs/bpf/sarab`.
- A restart of the foreign server closes the open connections; users connect again at once. A restart of the panel closes nothing.
- Path Test, Benchmark and Autopilot do not try Sarab. Errors are E-SB-01 to E-SB-05 in [error codes](ERROR_CODES.md).
