# GRE links (IPv6 or IPv4)

[فارسی](IPV6_GRE_FORWARD.fa.md)

A kernel GRE tunnel between two servers, next to the tunnels already there. You choose two things when you make one.

**What the servers connect over**

- **IPv6** (`ip6gre`): both servers need a public IPv6. Often the way through when the IPv4 path lets the TCP handshake through but carries no data.
- **IPv4** (`gre`): both servers need a public IPv4, and GRE (protocol 47) must be open between them.

**What runs on the link**

| | Ports | Encrypted | The foreign service sees |
| --- | --- | --- | --- |
| **With FRP** (default) | through FRP with TLS inside the link | yes | `127.0.0.1` |
| **Ports without FRP** | forwarded by the kernel (nftables DNAT) | no | the user's real IP |
| **GRE only** | none: just the interface and its two inner addresses, to route or use as you like | no | - |

A link without FRP says **Not encrypted** on its card: the packets cross the border as they are, so use it for services that encrypt their own traffic. A stopped link can be changed from one to the other with **Edit**. Tunnels moved onto IPv6 with **Swap carrier** are links without FRP. See [Encryption](#encryption-frp--tls).

The link shows like every other tunnel: on the Dashboard (state, latency, speed, the tunnel map), in the Tunnel tab (a card like the other tunnels' cards), on the Cluster page (list and map; it never joins a pool, its ports are its own), in the traffic history and in the Telegram bot.

It is made like every other tunnel: **Setup** on the Iran server, engine **GRE link**, or **New tunnel** on the Nodes page, which makes both ends at once. **GRE link** in the **Add another foreign server** card opens the same form, with the name and ports already typed there. More than one link can be made, each to its own foreign server or on its own ports. The links show and run in the **Tunnel** tab next to the other tunnels. A tunnel of another kind can also be moved onto it with **Swap carrier** when its IPv4 path stops carrying data. See [Swapping a tunnel onto it](#swapping-a-tunnel-onto-it).

It is a **Hashem Pro** feature, on both servers: making, importing, starting, editing and testing a link, and swapping a tunnel onto one, need a license. A link can always be stopped or removed. Without one, an Iran server runs one tunnel and the others are stopped, not removed.

## What each link uses

Every link has its own of each, so it never touches the panel's GRE (10.10.10.x) or another link:

| | Value |
| --- | --- |
| Device | `h6f<ID>` (IPv6: ip6gre, `encaplimit none`, `hoplimit 64`; IPv4: gre, `ttl 64`) |
| GRE key | a free key in 30000–60000 |
| Inner pair | a free /30 in `10.79.0.0/16` (Iran `.1`, foreign `.2`) |
| Routing table, rule priority | `27900 + ID` (foreign side) |
| nftables table | `ip hashem_g6f<ID>` (Iran side) |
| iptables comment | `hashem-g6fwd-<ID>` |
| systemd unit | `hashem-g6fwd-<ID>` (oneshot, comes back after a reboot) |
| Files | `/etc/gre-panel/g6fwd/<ID>/up.sh`, `down.sh` |
| Encrypted: FRP | `hashem-g6frps-<ID>` (Iran) / `hashem-g6frpc-<ID>` (foreign), bound to the link's unit; `frp.toml` in the same folder (root only); frps on `<Iran inner>:7400+ID`; its own copy of frps/frpc in `/usr/local/lib/hashem-g6/` |

**This server's IPv6** is found by trying each public address (static ones first) and taking the first that gets an answer. A server can have two, one of which its provider does not route (a SLAAC address next to the assigned static one), and the kernel may pick that dead one as its source. The panels' own calls and the data tests go out from the link's address. A link made on a dead address moves to the working one when **Start** is pressed again.

The MTU is 1380 by default (1280 to 1452 over IPv6, to 1472 over IPv4); TCP MSS is clamped to MTU − 40.

## Firewall

Only the link's own rules are added and removed. The firewall is never flushed.

- `ip6tables` (or `iptables` for a link over IPv4) `INPUT -p 47 -s <other server's address> -j ACCEPT`.
- `iptables INPUT -i h6f<ID> -j ACCEPT`.
- Iran side, for a FORWARD policy of DROP: `FORWARD -i/-o h6f<ID> -j ACCEPT`.
- Iran side of an encrypted link: `INPUT -p tcp|udp --dport <port> -j ACCEPT` for each user port (frps takes them on this server itself).
- The rules carry the comment `hashem-g6fwd-<ID>`. `down.sh` deletes exactly those, and every cleanup command ends in `|| true`.

Firewalls that are only nftables with a drop policy in their own `inet filter` table are not handled: allow GRE (protocol 47) from the other server there yourself.

## Ports

Like `443, 8443/tcp, 1050/udp+nat, 2000-2002/both, 8080=80/tcp`:

- `/tcp`, `/udp`, `/both` (default `both`).
- `A=B`: port A on the Iran server goes to port B on the foreign server.
- `+nat`, **NAT back** (UDP only). The foreign service then sees the Iran server's inner address instead of the user's, and a service listening on `0.0.0.0` answers into the link. Without it, such a service answers from its public IP and the user gets nothing. TCP always keeps the user's real IP. The foreign side routes replies from its inner address back through the link (`ip rule from 10.79.x.2`).

The SSH port (from `sshd -T` and `sshd_config`) and the panel's ports are never forwarded. A port used by another tunnel or by a service on the Iran server is refused. The live status warns about ports with no service listening on the foreign server.

## Bringing a link up

On the Iran server, open **Setup**, choose **Iran** and the engine **GRE link**, pick what runs on it and IPv6 or IPv4, then enter the ports (a link with **GRE only** has none) (like the other engines: `443, 2083=8443, 10000-10010`). UDP is forwarded too; write `443/tcp` for a port that should be TCP only. The foreign server's address is optional, and this server's address and the MTU are under the advanced part. Setting it up never replaces the tunnels already on the server.

- **A foreign server this panel already reaches over a tunnel** can be picked in **Foreign server**: **Check and Bring Up** does everything on both servers.
- **A new server**: **Check and Make the Bundle** makes a bundle (`hg6_…`). On the foreign server open **Setup**, choose **Foreign** and paste it into the bundle box (or run `hashem g6fwd import <bundle>` there). That side comes up, tells the Iran panel over IPv6, and the Iran side then runs the steps below. It must be confirmed within 5 minutes.

The steps:

1. **Check.** Both servers have a public address of the chosen kind. Real data (64 and 1200 bytes, TCP and UDP) is sent to the other panel's echo test over IPv4 and over IPv6, so you see which path carries data. The ports must be free here.
2. **Foreign side up.** It must be confirmed within 90 s or it takes itself down.
3. **This side up.**
4. **Test.** Ping and data through the link.
5. **Confirm** the foreign side.

If any step fails, both servers are taken down again; SSH and the panel are never touched.

The panels talk over the tunnel's control channel, over IPv6 (`http://[ipv6]:port`) when IPv4 carries nothing. When the foreign server cannot tell the Iran panel that it imported the bundle (the Iran panel's port is not open on IPv6), the link waits on the Iran side: **Edit** it in the Tunnel tab, enter the foreign server's IPv6 and press **Start** within 5 minutes of the import. **Copy Bundle** on a waiting link gives the bundle again.

## Encryption (FRP + TLS)

A link made **With FRP** is encrypted. For a link without it: stop it, pick **With FRP** in **Edit** (or run `hashem g6fwd encrypt <ID> on` on the Iran server) and press **Start**. (`encrypt <ID> off` in the terminal makes it plain again.)

- The Iran server runs frps on the link's inner address only: it cannot be reached from the internet, only from the foreign side of the link. TLS is forced, and its token is made from the link's own.
- The foreign server runs frpc to it through the link. frps takes the user ports on the Iran server; nothing is forwarded in the kernel.
- **The foreign service sees `127.0.0.1`** instead of the user's IP, and must listen on `127.0.0.1` or `0.0.0.0`.
- Start checks that the foreign panel can run FRP (it must run this version; FRP comes with every Hashem install) and counts the link as up only once frpc has logged in through it.
- The watchdog starts FRP again if it stopped. `hashem update` and removing the first tunnel, which kill every `/usr/local/bin/frps`, never cut it: it runs its own copy.

Checked on a real pair of servers: a known text sent through a plain link was readable 2977 times out of 3000 on the GRE device; with encryption, 0 times, and all of it arrived. UDP passes too.

TCP through the link uses **BBR**, set on the link's own routes only (the server's default is left as it is). Cross-border IPv6 paths often lose a few percent of packets in one direction; the default (cubic) then falls to about 1 Mbit/s, BBR keeps its speed.

Each user connection gets its own TCP connection through the link (FRP without `tcpMux`; packing all of them into one connection held the whole link to one connection's speed across a lossy border). The foreign server keeps a warm pool of FRP connections so new user connections never wait for a handshake. The pool sizes itself like the GRE + FRP tunnel's **Auto Pool** (Performance; same switch and rules): 20 to 200, larger when more connections are in use, smaller after quiet minutes, applied only while fewer than 30 user connections are open. Its last decision is in `pool.json` in the link's folder on the foreign server.

## Live status

**Live status** on a link (Tunnel tab) shows the ping through the link, the interface's bytes, errors and drops, the nftables counters per port, and the same for the foreign side. **Test data paths** runs the IPv4/IPv6 and in-link data tests again without changing anything.

## Watch, reboot, address change

- The panel checks every 15 s. A link whose unit stopped is started again.
- `up.sh` waits up to 60 s for its IPv6 address after a reboot.
- Every 2 minutes the panel checks this server's IPv6. When it changed, the link takes the new address and tells the other server.
- `hashem watchdog` reports each link (`hashem g6fwd check`). A tunnel carried by a working link counts as up.
- Autopilot leaves a tunnel carried by a link alone.

## Swapping a tunnel onto it

**Swap carrier** on a tunnel offers **IPv6 GRE link** when both servers have IPv6. The swap does the following:

1. Makes a link bound to that tunnel, with its ports and NAT back on for UDP.
2. Checks it and brings it up as above.
3. Forwards the tunnel's ports over the link.

The tunnel's own carrier keeps running underneath, so going back to it only removes the link. While the link carries the tunnel, the tunnel cannot be swapped to another carrier: go back first. Removing the tunnel removes its link on both servers.

## A tunnel made by hand

If the server already has a hand-made tunnel of this kind (`pdtun`: `/usr/local/sbin/pdtun.sh`, `pdtun.service`, device `pdtun`, table `ip pdtun`), the panel shows it. It never stops, changes or removes it. Its device, key, network, routing table and ports are kept out of every new link.

## Terminal

```
hashem g6fwd status
hashem g6fwd check
hashem g6fwd create [--mode frp|direct|bare] [--family 6|4] [--ports 443,8080=80/tcp] [--name NAME] [--remote IP]   # Iran server
hashem g6fwd import <bundle>
hashem g6fwd start <ID>
hashem g6fwd stop <ID>
hashem g6fwd remove <ID>
hashem g6fwd encrypt <ID> on|off
```

Also in `hashem` → Tunnel menu → **GRE links**. `create`, `import`, `start` and `encrypt` need the license; `status`, `check`, `stop` and `remove` do not.

## Removing

**Remove** takes the link down on both servers: the device, the nftables table, the rule and routes, its own firewall rules, FRP, the unit and its files. `rp_filter` goes back to what it was. **Danger zone → remove everything** removes every link too.

## Peer authentication messages

`peer_auth_rejected` and `rescue_peer_auth_rejected` in the log now say why the request was refused (no secret sent, or the wrong secret), from which IP and path. They are written once per 10 minutes for each IP and path, with a repeat count. The usual causes:

- the other panel still has the Peer Link secret from before this one was renewed, which happens when the last tunnel is removed: paste the new one in **Benchmark → Peer Link** on the other side;
- Rescue used to ask every peer with this server's own secret: it now uses each peer's own token;
- an older panel tries a path this one does not have, then another secret.
