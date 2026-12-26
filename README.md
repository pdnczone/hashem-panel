<div align="center">

<img src="docs/img/logo.svg" alt="Hashem" width="112">

# Hashem Panel

**Tunnels from an Iran server to your foreign servers — built, watched and repaired from one web panel.**

<img src="docs/img/dashboard.png" alt="The Hashem dashboard: an Iran server, five foreign servers and a tunnel to each, with its speed and latency" width="900">

<sub>The dashboard, with sample servers.</sub>

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/pdnczone/hashem-panel/main/install.sh)
```

[![Release](https://img.shields.io/github/v/release/pdnczone/hashem-panel?label=release&color=2563eb)](https://github.com/pdnczone/hashem-panel/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/pdnczone/hashem-panel/total?label=downloads&color=38bdf8)](https://github.com/pdnczone/hashem-panel/releases)
[![Platform](https://img.shields.io/badge/linux-amd64%20%7C%20arm64-3b82f6)](#requirements)
[![License](https://img.shields.io/badge/license-proprietary-1e293b)](LICENSE)

[Quick start](#quick-start) · [Engines](#tunnel-engines) · [Features](#features) · [CLI](#command-line) · [Docs](#documentation) · [فارسی](README.fa.md)

</div>

---

## Why Hashem

- **One install, both sides.** The same panel runs on the Iran server and on every foreign server. Set up the Iran side, copy one setup bundle, paste it on the foreign side.
- **Every way through.** Seven tunnel engines and four GRE wraps, plus a path test that tells you which ones get through *before* you build anything.
- **It keeps itself up.** Health checks on every link, carrier swaps that undo themselves when they fail, a Watchdog, and Autopilot moving a dead tunnel to a carrier that works.
- **Many servers, one place.** A central panel manages all your servers; a node needs only a small core, not a whole panel.

## How it works

```mermaid
flowchart LR
    U([Users]) --> HUB
    subgraph IR["Iran server"]
        HUB["Public ports<br/>frps · Backhaul · Xray"]
        P["Panel :7777"]
    end
    HUB <== "GRE · 6to4 · 4in6 · WSS" ==> A["Foreign server A<br/>FRP over GRE"]
    HUB <-- "Backhaul, no GRE" --> B["Foreign server B"]
    HUB <-- "Xray / SSH" --> C["Foreign server C"]
```

The **Iran server** owns the public ports users connect to. Each **foreign server** runs your services (an Xray panel, for example) and is linked to the Iran server by a tunnel. Add more foreign servers from the **Setup** tab, or put several behind one port with the cluster.

## Tunnel engines

| Engine | How it travels | Pick it when |
| --- | --- | --- |
| **GRE + FRP** | FRP over a GRE link (tcp, kcp, quic, websocket, wss) | The default: the most options, and free |
| **Backhaul** | With or without GRE (tcpmux, ws, wss, udp, …) | GRE is blocked, or you want Backhaul's transports |
| **Xray** | VLESS with Reality, XHTTP, gRPC, mKCP or a CDN | The path has to look like ordinary HTTPS |
| **Bagher** | FRP inside a pool of SSH connections | Only SSH gets through |
| **Spoof** | A spoofed-source pipe with WireGuard on top | The firewall only lets whitelisted source IPs in |
| **GRE link** | A GRE tunnel over IPv6 or IPv4: with FRP and TLS inside, with ports only, or empty | IPv4 between the servers carries no data but IPv6 does, or you want a bare GRE tunnel ([guide](docs/IPV6_GRE_FORWARD.md)) |
| **Raket** | Encrypted KCP inside raw TCP packets, next to the tunnel you already have | You want a second path without GRE, for TCP and UDP ([guide](docs/RAKET.md)) |
| **Sarab** | The Linux kernel carries each user connection on its own, over four or more lanes | You want high speed over several connections with little CPU, on Linux 6.6 or newer ([guide](docs/SARAB.md)) |

The GRE link itself can travel four ways: **Direct** (protocol 47), **WSS** (TLS on a web port), **6to4** (protocol 41) and **4in6** (over IPv6). Not sure which engine fits? The **Boutique** page compares them. Not sure what gets through? The **path test** checks every transport between two servers before you commit to one. Details: [Choosing a tunnel](docs/ENGINES.md).

## Features

**Reliability**
- **One health model** for the dashboard, the header, the Nodes map and every card, with each link's latency, and alerts by webhook or Telegram when a tunnel changes state.
- **Carrier swap** from either server: both ends switch together, and both go back if the new carrier does not connect within 45 seconds.
- **Autopilot** (Pro): a tunnel that stays down is path-tested and moved to the fastest carrier that gets through, on both servers, within the limits you set. [Guide](docs/AUTOPILOT.md)
- **Watchdog** that restarts only what is really broken, and leaves working tunnels alone.
- **L2TP pass-through:** L2TP/IPsec users reach a foreign server through the Iran server, over a GRE tunnel and with their own address kept.
- **Telegram bot** (Pro): status, restarts, the watchdog, Autopilot, customers, backups, updates and any panel API request from a private Telegram chat, for the accounts you pair. [Guide](docs/TELEGRAM_BOT.md)

**Many servers**

<img src="docs/img/nodes.png" alt="The Nodes page: two Iran servers and four foreign ones, with the tunnels between them" width="820">

- **Nodes:** add a server with one line or over SSH, open any server's pages from the central, build a tunnel between two servers from one page, and update, back up and get alerts for all of them in one place. [Guide](docs/NODES.md)
- **Node core:** a node can run `hashem-node`, the same program without the web page; switch a server between core and full panel at any time.
- **Nodes map:** every server in its column, tunnels drawn as bands between them, with each tunnel's carrier and live CPU, RAM, disk and traffic.
- **Cluster:** several foreign servers behind one Iran port (failover, balance, sticky, lowest latency, least connections), Iran servers backing each other up, a foreign server serving several Iran hubs, and DNS failover. It also compares the servers' clocks and counts how much each Iran server carried, with an optional monthly limit. [Guide](docs/CLUSTER.md)

**Insight**
- **Path test and Benchmark:** every transport and carrier measured and scored, with the best one applied in a click; also between any two servers from the Nodes page.
- **Diagnostics** (Pro): reachability that tells a filtered port from a filtered IP, clock drift between the servers, a hop-by-hop route, a stability test with a chart, every forwarded port tested, and a scheduled history.
- **Customers** (Pro): sell tunnels with plans by days, volume and speed; a customer's tunnels stop when the plan ends. [Guide](docs/CUSTOMERS.md)

**Operations and security**
- **Updates you can undo:** stable and dev channels, SHA-256 verified downloads, automatic rollback after a bad start, and FRP moved to the pinned version on update.
- **Encrypted backups**, performance tuning sized to the server's RAM, and Quick Repair.
- **A hardened panel:** argon2id passwords, CSRF protection, optional 2FA, an audit log, and a web terminal that is off by default.
- **Everything from SSH too:** `hashem` opens a terminal app with the same menus as the panel.

## Quick start

Run the install command above on **both** servers, then:

<img src="docs/img/setup.png" alt="The Setup page: pick the side, the engine and the ports" width="820">

1. **Iran server:** choose `1`, pick the tunnel and the ports, and copy the bundle it prints (`hsh1_…`).
2. **Foreign server:** choose `2` and paste the bundle.
3. **Open the panel** at the address printed at the end (`http://<server-ip>:7777/<secret>`).

Lost the address? `hashem show-panel-url`. New password: `hashem reset-password`. Already have a central panel? Its **Nodes** page gives one line that installs the node core on a new server and joins it. To read the installer first, or pin it to a release's `checksums.txt`, see [Installing safely](docs/OPERATIONS.md#installing-safely).

> [!IMPORTANT]
> By default the panel serves plain HTTP on a long random path. Before exposing it, add TLS with `hashem tls issue <domain>` or put it behind a reverse proxy ([Secure deployment](docs/DEPLOYMENT.md)).

## Command line

| Command | What it does |
| --- | --- |
| `hashem` | The terminal app, with the same menus as the panel |
| `hashem status` · `hashem logs` · `hashem restart` | Tunnel state, logs, restart |
| `hashem doctor [fix]` | Latency, jitter, MTU and speed checks; `fix` runs Quick Repair |
| `hashem carrier status\|next` · `hashem autopilot on\|off` | Carrier failover and Autopilot |
| `hashem update` · `hashem update-channel stable\|dev` | Update the script, the panel and FRP |
| `hashem backup now` · `hashem backup restore <file>` | Encrypted backups |
| `hashem tls issue <domain>` · `hashem settings` | HTTPS and panel settings |
| `hashem node-join <code>` · `hashem panel status\|install\|remove` | Join a central; switch between node core and panel |
| `hashem join-hub --bundle …` · `hashem cluster status` | Cluster: serve several Iran hubs, pools |

`hashem --help` lists every command. Reference: [Operations](docs/OPERATIONS.md).

## Requirements

- Linux with systemd on `amd64` or `arm64` (developed on Ubuntu), and root on both servers. The installer adds missing packages.
- Both servers can reach GitHub or `pdnczone.com`, for install and updates. A server that cannot reach GitHub (often the Iran one) installs with `bash <(curl -fsSL https://pdnczone.com/dl/hashem/install.sh)`; updates and the tunnel cores then come through the same mirror by themselves.
- Between the servers, open whatever your tunnel uses:

| Tunnel or wrap | Open |
| --- | --- |
| Direct GRE · 4in6 | IP protocol 47 (over IPv4 · over IPv6) |
| 6to4 | IP protocol 41 |
| WSS wrap | TCP `8443` (default) |
| FRP · Backhaul · Xray | The control port you choose (UDP too for kcp, quic and udp) |
| Panel | TCP `7777`, or `7443` once HTTPS is on |

## Hashem Pro

Free: the panel, updates and one tunnel. With no license an Iran server runs one tunnel; any others on it are stopped, not removed, and start again with a license. A **Pro license** unlocks more tunnels, Backhaul, Xray, Bagher, Raket, Sarab, Spoof, GRE links, limits, customers, the cluster, Autopilot, the path test, diagnostics, performance tuning, the Watchdog, the benchmark and the Telegram bot; every Pro key opens every one of these, including later ones. **Configs and direct download** come only with a lifetime license. When a license ends, its tunnels stop until a new one is activated. Licenses: [pdnczone.com](https://pdnczone.com). What the panel sends to check a license, free installs included: [License service](docs/LICENSE_SERVICE.md).

## Documentation

| | |
| --- | --- |
| **Start** | [Choosing a tunnel](docs/ENGINES.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Secure deployment](docs/DEPLOYMENT.md) |
| **Guides** | [Nodes](docs/NODES.md) · [Direct download](docs/DIRECT_DOWNLOAD.md) · [Autopilot](docs/AUTOPILOT.md) · [Telegram bot](docs/TELEGRAM_BOT.md) · [Cluster](docs/CLUSTER.md) · [Cluster tutorial](docs/CLUSTER_TUTORIAL.md) · [Customers](docs/CUSTOMERS.md) · [Xray tunnel](docs/XRAY_TUNNEL.md) · [IPv6](docs/IPV6.md) · [GRE links](docs/IPV6_GRE_FORWARD.md) · [Raket](docs/RAKET.md) · [Sarab](docs/SARAB.md) · [FRP transports](docs/FRP_TUNNELS_GUIDE.md) |
| **Reference** | [Operations: health model, updates, CLI, uninstall](docs/OPERATIONS.md) · [HTTP API](docs/API.md) · [Error codes](docs/ERROR_CODES.md) · [License service](docs/LICENSE_SERVICE.md) · [NX Panel addon](docs/NX_ADDON.md) · [Changelog](CHANGELOG.md) |
| **Project** | [Report a bug or ask for a feature](https://github.com/pdnczone/hashem-panel/issues/new/choose) · [Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) |

Persian versions exist for this README and for the Nodes, Autopilot, Telegram bot, cluster, customers, IPv6, GRE links, Xray, Raket, Sarab and operations guides.

## Feedback and license

Found a bug, or missing something? [Open an issue](https://github.com/pdnczone/hashem-panel/issues/new/choose). Report vulnerabilities privately ([SECURITY.md](SECURITY.md)). The public repository holds the installer, the `hashem` script, the guides and the releases.

Hashem is made by **[pdnczone](https://github.com/pdnczone)**. © pdnczone, all rights reserved (see [LICENSE](LICENSE)): copying, modifying or redistributing the source needs the author's permission. Versions released before 2026-12-11 remain available under the [GNU AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html) to anyone who already has them. The Pro features need a license from the author.
