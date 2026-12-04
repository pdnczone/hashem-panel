# Changelog

Format: newest first. Versions are git tags; every tag has a GitHub release with `checksums.txt`.
Builds before `v0.1.0` were numbered `panel-rN` (see the releases page).

## Unreleased

- **Fixed (IPv6 GRE Forward): a link never came up on a server with two IPv6 addresses of which its provider routes only one.** Seen on a real Iran server: the static address from netplan worked, while a SLAAC address next to it (`dynamic mngtmpaddr`) reached nothing, and the kernel chose that dead one as the source towards every IPv6 host. The link was built on it, the foreign server could not reach it, and the Iran panel could not reach the foreign one. Now every public IPv6 address of the server is tried, static ones first, and the link takes the first that gets an answer (one address: no test). The panels' own calls and the data tests go out from the link's address, so the kernel's choice no longer matters. A link made on a dead address moves to the working one when **Start** is pressed again. The terminal's IPv6 carrier (4in6) picks its address the same way.

## v3.2.11 — 2026-12-04

**A new tunnel for servers whose IPv4 between them carries no data while IPv6 works: IPv6 GRE Forward, made in Setup like the other tunnels (Hashem Pro, on both servers).** Run `hashem update` on both servers before making a link: the foreign server must run this version too.

- **IPv6 GRE Forward is made in Setup, like the other tunnels.** Setup on the Iran server has a fourth engine, **IPv6 GRE**: the ports in the same box as Backhaul's, **Also forward UDP** (UDP comes back through the link with NAT back), the foreign IPv6 optional, this server's IPv6 and the MTU under the advanced part. A foreign server the panel already reaches over a tunnel comes up at once; a new one gets a bundle (`hg6_…`) that is pasted into its Setup as Foreign, like any other bundle. It never replaces or locks the tunnels already there. The links show in the Tunnel tab with live status, data tests, edit, stop and remove; the separate IPv6 GRE Forward tab is gone (old links to it open Setup).
- **IPv6 GRE Forward is Hashem Pro, on both servers.** Making, importing, starting, editing and testing a link, and swapping a tunnel onto one, need a license (`hashem g6fwd import` and `start` too). Every existing Pro key includes it. Links that already run keep running without one, and stop and remove are always free.
- **Fixed (IPv6 GRE Forward):** on nftables 1.0.2 (Ubuntu 22.04) the Iran side's rules did not load, because their MSS chain was named `mss`, a keyword there: the link never came up and no port was forwarded. The chain is now `clamp`, and the three-namespace test passes on that version. Also, a bundle link whose foreign server could not reach the Iran panel stayed waiting for good: the foreign IPv6 can now be entered with Edit, and Start shows once it is known. Editing a waiting link no longer fails. The GRE key is chosen clear of both servers' keys and the hand-made tunnel's (it could step onto one of this server's keys). **Copy Bundle** gives a waiting link's bundle again.

- **New tunnel type: IPv6 GRE Forward.** For two servers whose IPv4 path lets the TCP handshake through but carries no data while IPv6 works. GRE runs between the public IPv6 addresses with a key, device, inner /30 (`10.79.x`), routing table and nftables table of its own. The Iran server's chosen ports are forwarded in the kernel and the foreign server sees the user's real IP. A port can be TCP, UDP or both, mapped (`8080=80`), and for UDP get **NAT back**, which lets a service on `0.0.0.0` answer. Before anything changes, both servers are checked: public IPv6, and real data (64 and 1200 bytes, TCP and UDP) over IPv4 and over IPv6 separately. The foreign side comes up first; if anything fails, both are put back. Only the link's own firewall rules are added and removed (GRE from the other IPv6, the link device, FORWARD when its policy is DROP). The SSH and panel ports are never forwarded. Live status shows the ping, the data test, nftables counters and interface errors, and warns about ports with nothing listening on the foreign side. Links come back after a reboot and follow a changed IPv6 address. The watchdog, `hashem g6fwd` and the Tunnel menu know them, and Danger zone removes them. A hand-made `pdtun` tunnel is shown and kept out of the way, never changed. Guide: [IPv6 GRE Forward](docs/IPV6_GRE_FORWARD.md).
- **Swap carrier can move a tunnel onto IPv6 GRE Forward** when its IPv4 path stops carrying data. The tunnel's ports go over a link bound to it, while its own carrier keeps running underneath. Going back removes the link. Autopilot leaves such a tunnel alone.
- **The control channel works over IPv6.** Peer Link, Swap carrier and Rescue learn the other server's IPv6 at the handshake and use `http://[ipv6]:port` when IPv4 does not answer, or carries nothing (a closed or reset connection counts as no answer).
- **`peer_auth_rejected` says why.** The log now names the reason (no secret, wrong secret, and where to fix it), the IP and the path, once per 10 minutes each with a repeat count, instead of one line per request. Rescue asked every peer with this server's own Peer Link secret, which foreign servers with their own tokens refused every 20 s: it now uses each peer's own token.

## v3.2.10 — 2026-11-24

**The cluster shares users by the traffic each server really carries, has a failover mode, and keeps the domain right when the server that writes it is cut off; every tunnel stands on its own; GRE addresses do not clash.** Run `hashem update` on every server: the cluster's new modes need every hub on this version.

- **Cluster: 50-50 is 50-50.** One Iran hub could get most users although the shares were equal. A domain name alone cannot split users (resolvers keep one answer for many phones, phones prefer one address, sessions stay for hours), and the panel made it worse: an IPv6 address was published for the only hub that had one, which took every IPv6 user; a panel restart took a hub out of the record for a moment; addresses of unlinked hubs, or old ones, stayed in it for good; a hub whose pools were all disabled counted as not working. All fixed. And the panel now measures the traffic every hub carries ("Carries now" on the card) and points the domain more to the one below its share until they match. A hub that users cannot reach is not sent more of them. Addresses in the record that are no hub's are shown. Failover mode and measured shares need every hub on this version: an older one that takes over the writing writes plain balance.
- **Cluster: failover mode.** Besides Balance: all users on the first working hub of a list, the next one takes over, and back after the first has worked for a minute.
- **Cluster: the domain no longer depends on one hub's way to Cloudflare.** The hub that writes the record could lose only its way to Cloudflare: it stayed the writer and the record was never updated. Each hub now checks its own way and says so in its heartbeat; another one that can writes in its place (about half a minute), and after 20 s (was 30) when the writer is off. A follower's card shows what the domain really points to and which hub writes.
- **Cluster: the way to Cloudflare is Automatic:** directly, and when that fails through this hub's tunnels. A saved "direct", the old default, becomes Automatic; **Direct only** and one chosen tunnel stay possible.
- **Cluster: smaller fixes.** A setting saved while the monitor let a tunnel join its pool was undone; a tunnel could look alive, and be pinged, through the session of another one whose control port is 2 away; a hub whose public address changed kept its old one in the record.
- **GRE inner addresses do not clash.** A pair is compared as its whole /30 on every path (panel, Nodes, hub copy, `add-peer`, `add-backhaul-peer`, which checked nothing, `setup-*`, `join-hub`), counting tunnels that are down and the networks this server is connected to. The suggested pair, also for a first tunnel, is free here and on the linked Iran hubs, so two hubs do not give one foreign server the same pair. The two ends must be the two hosts of one /30. Diagnostics ping the tunnel's real other end, not 10.10.10.1 or .2, and a tunnel whose interface lost its address gets its own back.
- **Foreign server: the tunnel's speed counts FRP and Backhaul next to GRE.** On a foreign server whose FRP or Backhaul dials the Iran hub's public IP while GRE stays idle, the link to the hub showed almost no speed (bytes per second) while the Live traffic card showed MB/s: the link took GRE's counters alone whenever the interface existed. It now adds the carrier's port counters, as the hub's main tunnel already does. Traffic inside GRE is not counted twice, since those counters match the uplink interface only.
- **Dashboard: the first tunnel's speed keeps up with Live traffic.** It was worked out from /api/status, polled every 15 s, while Live traffic and the other tunnels' speeds come from the dashboard every 5 s. So it trailed them, repeated the same number for two refreshes, and averaged over 15 s it could read far off Live traffic. /api/dashboard now sends the first tunnel's counters (`main_rx`, `main_tx`) read with the others, and the Dashboard uses them.
- **Dashboard: Bagher links show their speed.** They showed none; /api/dashboard now sends each Bagher link's counters (`bagher_counters`).
- **Backhaul port ranges count and show as ranges.** A Backhaul tunnel with `1051-1060` showed "Forwarded 1051 · 1 port": the panel kept only the first port of each entry. Worse, the port-in-use check, the free-port suggestion, the watchdog and Rescue did not see 1052 to 1060 (on the first tunnel, and on peers outside the port registry), and the first tunnel's Edit Ports form opened with 1051 alone, so saving it cut the range. The status now lists every port an entry listens on (ranges, mappings and `IP:` entries) and keeps the entries as written for display and editing.
- **Ports show short everywhere.** Cards, the link diagram, the Dashboard's Tunnels list and Details, the Tunnel tab chips, Bagher and Xray links show a run of ports as a range (`1051-1060`, also for FRP, which forwards each port on its own), and count every port of a range.
- **Nodes: a new tunnel no longer stops on the old one's left-over end.** Removing a tunnel on the Iran server's own Tunnel page removes only that server's end; the foreign server keeps dialing it. Making a new tunnel between the two on the Nodes map then stopped with "already dials this server" (and offered to join as one more hub, a Pro feature). The plan now sees such an end (the foreign server dials the Iran server, which holds no tunnel back), shows "Removed first" in the dialog, and once you press **Remove the old end and make the tunnel** the job removes it first: leave-hub for a joined hub, remove-tunnel for the one made in Setup (an older panel with other hubs refuses). An end is taken for a left-over only by its tunnel's token and while its session is down, so a working tunnel between the two servers, through NAT or to another address, never is.
- **Tunnel page: removing a tunnel says the other end stays.** The confirm and the toast say that only this server's end goes, and that the Nodes map removes both ends.
- **Every tunnel stands on its own; there is no main tunnel.** The tunnel made in Setup, the first one, was special, and once it was removed the rest of the panel lost its footing. Its units keep their names on disk (`frps`, `gre-tunnel`), but nothing depends on it any more:
  - **Iran hub after the first tunnel is removed.** The panel no longer said which side the server is on, showed an unknown engine, "no tunnel" for the carrier, and an empty Setup; `hashem status` said no FRP or Backhaul service is active; a hub with Backhaul tunnels showed one of them twice, as a main tunnel too. All of them now read the tunnels that are there, and the removed one leaves the page at once. Its name, its Peer Link and its Setup record go with it. Setup then offers one more foreign server.
  - **Editing the first tunnel no longer edits the second.** With a first tunnel from Setup, the second has number 1 in `peers.json` and was taken for it: an edit was refused ("already served by another tunnel") or overwrote the second one's record, and the bundle an edit gave had its control port. The bundle now has the first tunnel's own port and GRE addresses.
  - **Setup next to other tunnels checks them:** a foreign server, port, control port or GRE address another tunnel uses is refused. A tunnel added after the first was removed gets its own numbered units, not the old names.
  - **Foreign server with several Iran hubs.** Removing the first hub's tunnel removed every other hub's too. Now it goes alone (the Telegram bot can remove it as well). The other hubs show on the Dashboard, the map and the Tunnel tab, one card each with its state, speed, traffic and Remove, with or without the first; `hashem hubs`, `hashem join-hub`, `hashem status` and `hashem restart` work without it. Serving several hubs stays a Pro feature.
  - A first tunnel that has a peer record (made by a hub copy, or by `hashem add-peer`) is shown once, as that tunnel.
  - No label says "main" or "first" tunnel: each goes by its name, or `Tunnel · <ip>`. With several tunnels each is removed from its own card.
- **Backhaul ranges: Rescue and the engine switch kept working.** With every port of a range counted, Rescue's suggestion could exceed its own limit of ports, and an engine switch wrote a range out port by port.

## v3.2.9 — 2026-11-24

**The Telegram bot lists every tunnel, reaches a blocked Telegram through this server's tunnels by itself, and is one bot for the menu and every alert.** Run `hashem update` on every server.

- **The bot shows every tunnel the panel shows.** On a foreign server it said there were no tunnels: it listed an Iran server's links only. Now a foreign server's own tunnel and the extra Iran hubs it serves are there, and on every server the Xray, Bagher and Spoof tunnels too. An Xray link can be restarted and stopped from the bot. A central has a Nodes button (read only). Right after a start the bot says the state has not been read yet, not that there are no tunnels. The first tunnel of a foreign server that serves several hubs is not removed from the bot: that would remove them all.
- **Telegram's route is Automatic by default.** The bot and the alerts go straight out from this server, and when Telegram is blocked there, through its tunnels (FRP, Backhaul and GRE), healthy ones first; the way that worked is tried first for the next hour. Nothing has to be chosen. A blocked direct connection is given up after 7 seconds and no longer holds up the bot's long poll. **Direct only** and one chosen tunnel stay possible. A saved "direct", which was the default nobody picked, becomes Automatic once. The relay is the foreign server's panel, as before: a server whose only tunnels are Xray, Bagher or Spoof still has no relay.
- **One bot.** The Telegram bot (Settings) and the watchdog's alerts had a token each. Now there is one token, one route and one list of receivers, on one card in Settings; the Watchdog tab shows where its alerts go. The watchdog's, Autopilot's and the external alerts go to every paired account (each can mute them, in the panel or in the bot) and to an extra chat, when one is set. With two different tokens, the bot that is on and has paired accounts stays, else the watchdog's; the other token is kept in `telegram_bot.json`, unused. If your alert chat is a group, add the bot that stays to it. `hashem.sh`'s watchdog sends to the same accounts over the same route.

## v3.2.8 — 2026-11-23

**Settings → Danger Zone removes every tunnel at once, other servers are updated from this one, and a cluster takes a third, fourth and fifth Iran hub. Reverse Xray Reality links no longer reset their users. A Telegram bot runs the panel from a chat. Tunnels that went down after an update are shown and can be removed again, a second Iran hub copies many foreign servers correctly, the watchdog watches every tunnel, and Autopilot acts on a blocked tunnel.** Run `hashem update` on every server.

- **Settings → Danger Zone: Remove Every Tunnel.** Removes every tunnel of this server at once: the FRP, Backhaul and GRE tunnels, the extra Iran hubs a foreign server serves, the Xray tunnel, Bagher and the Spoof tunnel. The panel, its settings, the license, backups, customers' records and the cluster's hub links stay. It warns what goes and what stays, asks for the panel password and the typed phrase `DELETE ALL TUNNELS`, asks once more, and makes a Watchdog backup first (if that fails, nothing is removed). Each part is listed with how it went. It cannot be run from a central, a node's channel or the Telegram bot. [Operations](docs/OPERATIONS.md)
- **`hashem remove-tunnel --force` on a foreign server that serves several Iran hubs** also removes the extra hubs' clients (`frpc-hN`) and GRE interfaces (`gre-hN`). They stayed enabled with their configs deleted and failed at every boot.
- **A reverse Xray link with Reality no longer resets its users' connections.** Such a link carries Xray's mux, where Vision gives no speed-up but could lose its place in the stream (`common/mux: unknown status` in the foreign server's Xray log), and every connection on it was reset at once. The foreign end of a reverse link, and a customer's end of a sold Xray link, no longer ask for Vision; direct links keep it. In the lab, opening the link failed 8 times of 45 with Vision and never of 45 without. Either end can be updated first. A customer's server gets it when its installer is run again.
- **Update the other servers from this one.** The Update tab has a new **Other Servers** card. It lists the Iran hubs linked in the Cluster and the foreign servers of this server's tunnels, each with its version. **Update** on a row, or **Update All** for every one on another version, asks that server to install this server's release. Servers are updated one at a time, foreign servers first, each waited for until it is back on the new version. A failure does not stop the rest. The Cluster tab has **Update It** next to a hub on another version and **Update This Foreign Server** on a foreign server. The asked server updates itself exactly as its own Update button does (an official release, checked against its checksums, with the rollback guard) and never installs an older release than it runs. Only its panel restarts; tunnels keep running. A hub is asked over the signed hub channel; a foreign server over its tunnel's Peer Link, and only an Iran hub it serves can ask. A server on an older version has to be updated by hand once (`hashem update`). Nodes of a central are updated with **Update Nodes**, as before (also on this card).
- **A cluster takes three, four or five Iran hubs.**
  - **Linking works from any hub.** Linking a new hub from a hub that already had a linked hub was refused ("already linked with other hubs under another secret; remove them first"). The new hub now takes the cluster's secret, and is introduced to every other hub.
  - **Copying works through any hub.** A foreign server took "serve this hub too" only from its first Iran hub, so a hub that copied its tunnels through the second hub failed for every foreign server. It now takes it from every hub it serves, and the copy is handed over through each linked hub in turn.
  - **GRE comes up on the new hub.** A new hub's GRE pair could be the one the foreign server already used for another hub; the foreign server then dropped GRE for the new hub. The pair now avoids every linked hub's pair with that foreign server.
- **Telegram bot (Hashem Pro).** Run the panel from a private Telegram chat: every tunnel's state, restarting a tunnel's relay or GRE, ping, rename and remove; the watchdog (on/off, auto-restart, restart every tunnel, back up now, download or restore a backup); Autopilot; alerts; customers (pause, resume, renew, reset usage, remove); the doctor and Quick Repair; network tuning; logs and errors; updates (it says when the panel is back); the cluster and the license, read only. Anything else the panel does is one `/api METHOD /api/path {json}` away. Only accounts paired from the panel (Settings → Telegram bot, a one-time code) can use it, only in a private chat, as admin or viewer. Every action goes through the panel's own API handlers (same checks, Pro gates and audit); removing, restoring, updating and every `/api` change ask again with a one-time button that lasts 2 minutes; messages sent while the panel was down are dropped at start. It goes out over the watchdog's Telegram route, so a blocked server reaches Telegram through a tunnel. Not from the bot: the terminal, login, password, 2FA, access settings, the license key, the setup wizards and file uploads. One bot per server. [Guide](docs/TELEGRAM_BOT.md)
- **A tunnel no longer disappears from the panel.** `peers.json` is read record by record: one record with a value of the wrong type (an id or a port written as text, a switch written as `"1"`) used to hide every foreign server, which then could not be removed from the panel. Only a record that is still unreadable is left out, and the log names it. A `peers.json` cut short (a killed installer, a full disk) falls back to its last good copy, `peers.json.bak`. The panel and `hashem.sh` write it in one step, and the panel never drops a record it could not read.
- **A first tunnel that is fully down stays on the dashboard**, as down. With its GRE interface gone and its service stopped it dropped out of the panel's view: the dashboard did not show it, no alert said it went down, and Autopilot and the watchdog forgot it.
- **Removing a tunnel always works from the panel.** The installer had 30 s; with ufw and many tunnels it was killed and the tunnel stayed. It now has 120 s, and when it fails for any reason the panel removes the tunnel from its record itself (its units, configs, WSS front, Backhaul UDP companion and GRE interface). A unit stuck while stopping is killed after 25 s. `hashem.sh` finds a record whose id was written as text.
- **Second Iran hub: copying 6-7 foreign servers.** On a hub with no tunnel the first copy was made as a first tunnel, whose FRP ports live only on the foreign server, so the next copies on the same ports saw no clash, got no failover pool, and could not take the ports: only one foreign server carried users. Every copy is now an added tunnel with its ports recorded, the first tunnel's ports count as taken, the failover pool made on a clash finds a tunnel added seconds before, GRE pairs avoid every address of their /30, and the hub that asked keeps following the copy as long as the other hub keeps finishing tunnels (it gave up after 30 minutes).
- **The watchdog watches every tunnel.** It checked the first tunnel only, with one state for the whole server: an outage of any other foreign server raised no alert and restarted nothing, a message could not say which tunnel was down, and one tunnel coming back hid another. On an Iran server the panel now watches each tunnel with the same health the dashboard shows. A tunnel that is not healthy for the failure threshold gets a DOWN message with its name and the reason; with auto-restart only its broken parts are restarted (its GRE unit when GRE does not answer, its relay when it is stopped or holds no session), again after 3, 6, 12 and up to 30 minutes while it stays down; RECOVERED says how long it was down. A tunnel a carrier swap or Autopilot is moving is left alone, and one that was never connected raises nothing. The Watchdog tab's status lists every tunnel that is down. `hashem.sh` leaves the tunnel check to the panel while the panel does it, and keeps running the backups, the restart schedule and Auto-Pool; on a foreign server it checks as before.
- **Watchdog restarts on any Iran hub.** A hub whose tunnels are all Backhaul, or whose first tunnel was removed, was taken for a foreign server, so a restart touched nothing. A relay that is stopped is started again, not only one that failed, and a failed frps no longer reads as running.
- **A watchdog message sent through a tunnel goes out directly when that tunnel is down**, instead of being lost.
- **Autopilot moves a blocked tunnel.** A blocked path (the service runs and GRE is up, but the foreign server holds no session) is "degraded" in the health model, and "down" needs the service stopped, which Autopilot leaves alone: it never moved a real tunnel. Any state but healthy now counts, and only a healthy tunnel counts as seen up. A tunnel whose GRE interface is missing on this server is left to the watchdog. **If Autopilot is on, it now really swaps carriers** of a tunnel that stays blocked for its "minutes down" (5 by default): check its settings after the update.
- **The watchdog watches a tunnel that is already down** when this version first starts or when it is turned on; a tunnel added later is watched once it has been up. The first tunnel keeps its watchdog state when it goes down and its address (read from its GRE interface) is gone.
- **Foreign server: the units of a second Iran hub are restarted too** by the watchdog (a stopped `frpc-hN` / `backhaul-client-hN`, a `gre-hN` that does not work). Only the first hub's were.
- **A stopped engine left by an engine switch is not started** next to the new one: on the first tunnel, `frps` and `backhaul-server` are never both started.
- **The first tunnel made by the hub copy is set up as Setup does it**: missing packages, the network tuning and the watchdog timer, as `setup-iran` does.
- The Alerts tab's Telegram copy leaves out tunnel events while the watchdog sends them, so a message is not received twice.

## v3.2.3 — 2026-11-21

**Sentinel 1.4.0 (TUIC, Hysteria, AnyTLS, NaiveProxy, SSH and ShadowTLS through sing-box, the likely cause of every outage, a dashboard that says what needs a look, alerts through Bale or a webhook, a Slow state, a feed per customer, a weekly report and the whole panel in the Telegram bot), times shown in Tehran's zone, and which address each tunnel uses.** Run `hashem update`; an installed Sentinel upgrades itself about two minutes after the panel starts.

- **Sentinel: TUIC, Hysteria, AnyTLS, NaiveProxy, SSH and ShadowTLS links work.** They run in sing-box next to Xray, each on its own local port, so checks, speed tests, the feed and alerts work as for every other link. Subscriptions import them instead of counting them as unusable. One link sing-box refuses is left out with its reason; the others keep running.
- **Sentinel: Hysteria2 links with `insecure=1` work again.** When the installed Xray refuses insecure certificates and the link has no pinned hash, it runs in sing-box, which still accepts them.
- **Sentinel: Settings → Engines and the bot's 🧩 Engines screen** show the Sentinel, Xray and sing-box versions, whether each is running and its last error. You can restart the engines and install sing-box from there; the download runs in the background, checks the checksum and gives a plain reason when it fails. The installer downloads sing-box too and carries on when GitHub is unreachable.
- **Sentinel: a link whose engine is missing shows "Needs sing-box".** It is not tested, raises no alert and is left out of the feed until sing-box is installed.
- **Sentinel says why a config is down.** When an outage starts it checks DNS, the TCP connection and TLS straight from the server, compares the link's SNI with a neutral one, and names the likely cause: the IP looks blocked, the SNI looks filtered, DNS is poisoned, or the server answers but the proxy protocol fails. The cause follows the outage alert, and shows in the config's details, on the Incidents page and in the bot. A Diagnose button runs it on demand.
- **Sentinel can pin a certificate.** A TLS link with `insecure=1` that a newer Xray refuses works again after "Pin certificate" in its details or the bot. Pinning on its own is off by default, because it trusts the first certificate it sees.
- **Sentinel: alert channels.** When every config is down, the alert also goes out through a Bale bot or a webhook, because Telegram itself may be what is blocked. The daily database backup can go to Bale too (off by default).
- **Sentinel: a Slow state.** A config whose median ping is above, or whose latest speed is below, the limits you set shows as Slow instead of Up, with its own alert if you turn it on. Speed tests can run on a schedule (10, 25 or 100 MB) and keep their history; the clean feed can sort by Best.
- **Sentinel: a feed per customer.** Named links (`/sub/<token>`), each with its own filters and token, and how often and by how many users it was fetched, that you can rotate, pause or delete; the main link keeps working. An optional public status page shows the configs you choose without their addresses.
- **Sentinel: a weekly report**, a picture of the week's uptime, outages and speeds sent to Telegram, and on demand from the panel or the bot.
- **Sentinel: a dashboard that says what needs a look.** A list at the top names every down, failing or slow config with its reason, configs that need sing-box and feeds that did not sync; a click opens it. The cards show Working, Slow, Down (with the longest outage) and 30-day uptime. The chart shows the spread of latency and every outage over its own time, so one config going down among many healthy ones is visible; it can show one config, and hovering names the outages.
- **Hashem: the Sentinel tab shows Sentinel's health** while it runs: how many configs are up, slow and down, the worst ones, and when it last checked.
- **Sentinel: everything the web panel does, the Telegram bot does too.** `/start` opens a menu that edits itself as you tap: the status, every config (worst first, with pages and Down/Paused filters) with its uptime, speed and plain-language error, and buttons to speed test, test the connection, pause or resume, mute its alerts, rename, get its link and delete (after a confirmation). Links pasted in the chat are imported; subscriptions can be added, synced, enabled, given an interval and deleted (with or without their configs); incidents with a CSV export; the clean feed link with its filters and a link rotation; speed test of every healthy config; the probe settings, HTTPS, a new web password and turning off 2FA; notifications; and a backup. The commands show in Telegram's menu.
- **Sentinel: only admins can use the bot.** It answered anyone who wrote to it when no Chat ID was set. Admins are now the Telegram user IDs listed in Settings → Notifications (`/id` shows yours), or with none listed only the private chat set as Chat ID. Strangers in a private chat are told their ID; groups get nothing.
- **Sentinel: notification settings**, in the web panel and the bot: outage alerts, recovery alerts, how often an ongoing outage is repeated (never, 1, 2, 6, 12 or 24 h; it was fixed at 2 h), the daily backup and a new daily report. One config's alerts can be muted from its details.
- **Sentinel design fixes.** The Incidents header was broken (a stray `\1\n` and the table beside the title). Down configs come first and paused ones last on the dashboard and the Configs page. A name that starts with a flag no longer gets a second one. Probe errors are written in plain words with the curl text under them. The Configs toolbar has its actions on the title row and its filters on their own row. The detail drawer no longer shows the internal port or a "none" security tag, and its speed test is not the main button while a config is down. The speed page starts on a healthy config and shows "—" before a test, not "0.0 Mbps". The chart legend named a success-rate line the chart never drew; it now names the red outage bands. Switching tabs starts at the top of the page. The Configs badge counts outages in red, not every config. On a phone the top bar shows icons and wide tables scroll inside their card. "SP-Test" is now "Speed test".
- **Sentinel: a cleaner Settings page.** Sections for Health checks, Telegram bot, Notifications, Security, Alert channels, Performance, Sharing, Engines and Appearance, with an index beside them that follows the scroll, or a row of chips on a phone. Each section says what it is for and has its buttons in the same place. Number fields show their unit, and the check interval is spelled out ("Every 5 minutes"). Notifications are on/off switches. Password, 2FA and HTTPS sit together under Security. The Telegram section shows whether the bot is connected. Accent colors have their names, and the donate box is a quiet line at the end.
- **Sentinel: turning HTTPS on or off restarts Sentinel** so it takes effect; before, the page reloaded on the old protocol.

- **Sentinel tests Hysteria2, WireGuard and SOCKS links.** `hysteria2://` and `hy2://` (salamander obfs, `pinSHA256`, `insecure`, port-hopping lists such as `443,20000-30000`, where the first port is probed), `wireguard://` and `wg://` (`publickey`, `address`, `mtu`, `reserved`, `presharedkey`), and `socks://` / `socks5://` can be imported and come from subscriptions; the clean subscription can be filtered to Hysteria2. A link Sentinel cannot use is named in the subscription's sync result instead of being dropped silently.
- **Sentinel: a link Xray refuses no longer takes every config down.** Xray loads all configs in one file, so one link it rejected stopped all checks. Sentinel now validates the file first (`xray run -test`), leaves only the rejected links out, and shows Xray's reason as that config's error (also in the import result).
- **Sentinel works with newer Xray releases that removed `allowInsecure`.** A TLS link with `allowInsecure=1` (or `insecure=1`) made such an Xray refuse the whole config. Sentinel now checks what the installed Xray accepts and uses the link's pinned certificate hash (`pcs`, `pinSHA256`) when there is one. A VLESS, VMess or Trojan link with `insecure=1` and no pinned hash cannot skip the certificate check on such an Xray: its error says so, and "Pin certificate" fixes it (see above). Such a Hysteria2 link runs in sing-box instead.
- **Sentinel's installer replaces an Xray older than 26.1.18**, the first release with Hysteria2, instead of keeping any Xray it finds. When the download fails, it keeps the old one, which still runs every other protocol.
- **An installed Sentinel picks up a panel update.** Its code only changed on a fresh install, so fixes in the panel never reached it. The panel now re-runs the installer once per new Sentinel bundle (configs, password and port are kept; a stopped Sentinel stays stopped). This needs the Sentinel license, as installing does.
- The Sentinel tab's tooltip says proxy monitor instead of VLESS monitor.
- Sentinel: a standard-base64 subscription (with `+` or `/`) is no longer decoded with the URL-safe alphabet.
- **Times show in Tehran's zone; the server's zone is left alone.** Most servers run UTC, so the Logs page, the panel's event times and the charts read 3:30 behind the admins' clock. The panel now shows them in Asia/Tehran: its own times, the journalctl lines of the Logs page and the doctor, the hashem command, and the charts, tooltips and dates in the web page (which used the browser's zone). The server's own zone is never changed, since a server set to Asia/Tehran is easier to tell apart. `HASHEM_DISPLAY_TZ=<zone>` picks another zone and `HASHEM_DISPLAY_TZ=server` keeps the server's. The zone data is built into the panel, so it also works on a server without tzdata. Two settings that read the clock follow the same zone: Autopilot's quiet hours (the label now says Tehran time; on a UTC server, hours set before this update move 3:30 earlier, so check them) and the day a monthly volume limit resets (now midnight in Tehran). License expiry times are shown in UTC, as their label always said.
- **A server with several addresses shows which one each tunnel uses.** On the Dashboard the Iran server lists every address its tunnels leave from, and a tunnel set to another one shows it under its name ("via 198.51.100.20"). On the Nodes map the server's card lists them too, and that tunnel's line is labelled with it ("frp:tcp · 198.51.100.20").
- **Top bar with several foreign servers: no more first-tunnel engine and latency.** It showed "GRE + FRP" and one ping next to "3 servers", both from the first tunnel only; the Dashboard already shows each server's. With one foreign server they stay.
- **Tunnel tab: the first tunnel's chip reads like the others.** It was called "Tunnel" and showed "frps :7001"; it now has its name and its traffic, as the other tunnels' chips do.
- **Iran server: the first FRP tunnel shows its forwarded ports.** Its ports are written in the foreign server's frpc.toml, so the Iran side showed "—" under Forwarded on the Tunnel tab, in Details and in the dashboard's Tunnels card. The snapshot now takes them from what its frps serves (`syncFrpsServed`, TCP and UDP), read at most once every 30 seconds, and only while the config names none.
- **Details says which tunnel it shows, and lists the server's other addresses.** On an Iran server with more than one tunnel the Details title reads "First tunnel · <name>", since its cards describe that one. The Server card lists the server's other public IPv4 addresses under "Other IPs" (any of them can be a tunnel's Iran IP in Edit Tunnel) and its global IPv6 addresses on a separate "IPv6" row (used by the 6to4 and 4in6 carriers). Temporary, deprecated and private IPv6 addresses are left out.

## v3.2.0 — 2026-11-18

**Cluster: DNS failover run by one hub, a live map of every tunnel and its traffic, and Iran hubs that sync their tunnels.** Run `hashem update` on every server: each hub must run v3.2.0 for the map to draw its tunnels and for DNS failover and the tunnel sync to work between hubs.

- **Cluster map: the domain on top, the Iran hubs under it, and a line for every tunnel as thick as its traffic.** DNS failover sits above the Iran hubs, and one stem from it branches to every hub, as thick as that hub's share of users (shown as a percentage; the hub that runs DNS failover has a DNS tag). The hubs are stacked in one column, this one first with its pools. A tunnel gets its green line the moment it is up, with no pool needed; its thickness and the moving dashes follow the traffic it carries (bytes per second from the tunnel's counters, measured over at least 2 s), written on the line, and each hub, foreign server and the Users box shows its total. Linked hubs send their tunnels and traffic in the hub heartbeat, so Iran 2's lines to the foreign servers show too (the same foreign server is matched by IP; one only another hub reaches shows "via" that hub). New in `GET /api/cluster/status`: `tunnels` (every tunnel of this hub with `bps`) and `links` on each hub. Cards have line icons, a soft gradient and a health stripe, a working dot pulses and busy lines glow (no motion with reduced motion). Every hub needs this version to draw its lines.
- **Cluster: DNS failover is turned on once, on one hub, and drawn as a picture.** The card shows users, the domain and every Iran hub with its state and share of users, and asks for two things: the domain and the Cloudflare key (with how to get it). **Turn on for all N servers** checks the key first and turns it on only if it works. The hub where it is turned on controls it: it sends the domain, the key, the TTL and every hub's share to all linked hubs (sealed with the cluster secret, `POST /_hc/dnsconf`), which follow it; a hub linked later or one that was down gets them when it answers, a following hub's card is read-only with **Control from this server**, and **Turn off** turns it off everywhere. A follower stops by itself when its controller is unlinked or no longer controls it. While the controller answers it writes the record; 30 s after it stops, the following hub with the lowest id writes with the same shares. The card warns when a hub needs an update, cannot reach Cloudflare, or does not serve a port this hub serves (with **Sync Tunnels**). Shares are set with sliders and labelled approximate.
- **Fix: DNS failover could keep a dead hub in the domain, or drop a working one.** A hub with no pools judged its own health from the cluster monitor's link list, which stops being updated when the last pool is removed; it now reads the live tunnel state.
- **Fix: DNS failover on a hub with no linked hub never wrote the record** (it ran only inside the hub heartbeat loop). It has its own loop now.
- **Fix: right after a panel start or update, DNS failover could take working hubs out of the domain** before it knew their state. It waits until its own tunnels and every linked hub have a known state.
- **Fix: a TTL outside 60..3600 was saved as typed.** It is kept in that range.
- **Fix: two changes to the cluster settings made at the same moment could lose one** (the DNS loop, the hub channel and the API). Each change is now one step.
- **Cluster: linked Iran hubs sync their tunnels by themselves, from either hub.** In **Link a Hub**, a ticked **Make both hubs serve the same foreign servers** (or **Sync Tunnels With This Hub** on a linked hub) makes, on each hub, the tunnels the other one has and it lacks. Pressing it on the hub that already has the tunnels works too: the empty hub is asked to copy them (`/_hc/pull`) and its progress shows here; if both already serve the same foreign servers it says so instead of failing with "no tunnel to copy". Hubs are named with their IP in the messages because two servers can share a host name. The first FRP tunnel of a hub is copied too: its ports are written on the foreign server, so they are read from what its frps serves (before, such a hub counted as having no tunnel). For every foreign server of the other hub, a hub makes its own tunnel with the same ports and engine, and the foreign server joins it by itself: no Setup form on the second hub and no bundle to paste on each foreign server. A foreign server that cannot join (offline, older panel, no Cluster license) leaves no tunnel behind, and the result says why. Pools on ports the hub now serves are made too. Needs this version on both hubs and on the foreign servers. A foreign server accepts "also serve this Iran hub" only from the hub it already has, and that hub passes on only a bundle that names the hub that asked, uses its own tunnel's engine and forwards exactly that tunnel's ports; the bundle (it holds the token) is sealed with the cluster secret on the hub channel. Progress shows under Iran Hubs (`POST/GET /api/cluster/hubs/sync`).
- **Setup: a second foreign server on a port another tunnel serves no longer needs the pool made first.** The new **put both servers in one failover pool** option (on by default, Cluster license) makes the pool and puts the first tunnel in it, then adds the new server. The tunnel that had the port restarts once, for a few seconds (Setup waits until it has moved behind the pool, up to 45 s, then adds the new server). Without the option or the license the port is refused as before (`pool_on_clash` in `POST /api/setup`).
- **A server with several IPs: pick the one a tunnel uses.** Edit Tunnel on a tunnel added after the first one has an **Iran IP (this server)** field: any IPv4 address of this server. Its GRE moves to it (FRP and Backhaul already listen on every address), the bundle carries it, and the reply says to set the same address on the foreign server. Before, the only way was `ip tunnel change` by hand, which the card and the bundle did not know about.
- **Nodes map: a tunnel on the server's second IP is drawn.** The map linked a foreign server to an Iran server only when it reached the Iran server's main address, so a tunnel moved to another of its IPs had no line. It now also accepts the address that tunnel uses; the shared-token check is unchanged.
- **Tunnel tab: the first tunnel's card shows what the others show.** It now has the Foreign IP and Iran IP with copy buttons, both GRE inner addresses, the traffic totals, a copyable control port and the same active / degraded / down header. Its Ping / Latency uses the session latency like the other cards, and "FRP only" appears only when the link is not healthy. Before, it said "no answer" whenever ICMP was filtered, even on a working tunnel. The other tunnels' cards now have the same buttons as the first one (Rename, Edit Tunnel, Copy Bundle, Restart GRE, Restart Service), the same engine label ("GRE + FRP" instead of "FRP") and the same "FRP only" badge. A long IPv6 address wraps inside the card instead of running past its edge, and the address under each end of the link diagram, cut short when it is long, shows in full on hover.
- **CI: `docs/API.md` lists `/api/peer/egress` and `/api/proxy/probe`.** They were added in v3.1.5 without regenerating the docs, so the "generated docs are current" step failed.
- **FRP over the public route shows its traffic.** When FRP does not run inside GRE (`hashem dial public`, or "FRP only" because GRE is blocked between the two servers), its bytes never crossed the GRE interface, and only Backhaul, Bagher and Xray had port counters, so the tunnel's live speed, its usage totals and the dashboard's overall traffic stayed at zero while it carried every user. frps's `bindPort` (and its KCP/QUIC ports) and frpc's public `serverAddr:serverPort` are now counted like Backhaul's port, and a tunnel's speed is its GRE interface plus that port, so FRP is counted whichever way it goes and never twice.
- **The first tunnel is not Degraded next to a tunnel two ports up.** Its live frpc session was matched only as "the only tunnel on this port", and a peer on its control port + 2 (7001 and 7003: the ±2 ports overlap) broke that, so a working first tunnel showed "no client holds a control session". Its check now names the foreign server (its GRE inner and public addresses), as a peer's does.
- **Dashboard: the Tunnels list shows the first tunnel.** On an Iran server with more than one foreign server, the list held only the tunnels added after the first, so a hub with three showed "Tunnels (2)". The first tunnel is now its first row (name, foreign server, engine, ports, ping, traffic), and clicking it opens its card. A server with one tunnel still has no list: the map and Details already show it.

## v3.1.5 — 2026-11-18

**Pick a tunnel for Telegram and Cloudflare, FRP port ranges, a clearer dashboard.** Run `hashem update` on every server, the central first: the tunnel route needs the new panel on the foreign servers too.

- **Dashboard: the big latency is the average of all servers.** With more than one server the hero shows the average ping of every server (the main tunnel included, a server that does not answer left out) and a note such as "average of 2 / 3 servers". A single server shows its own ping as before. The Details card hint is now 12px.
- **Dashboard: a clearer, more exact Details card.** Two columns (three or four when the card is wide) instead of three cramped ones, so no card is left alone on a row. Every address says whose it is: "This server" and the "Iran server" / "Foreign server" public IP, the GRE tunnel endpoints (this side, other side) and the inner addresses of both sides (the other side is shown too), where the old card showed endpoints under the labels "Local GRE IP" and "Interface". The forwarded ports show once, as chips with a count, not twice. The engine port says whether it listens or connects ("Iran server port" on a foreign server), latency is shown, and "Active since" is a duration ("1d 21h") with the date on hover. IPs and ports are copy pills; a card header shows a green or red dot; Autopilot "Off" is a neutral pill. Long IPv6 addresses wrap instead of being cut, and it works at phone width.
- **Telegram and DNS failover: the "Via tunnel" route now works, and says why when it does not.** Three causes made it fail silently. (1) On a cluster hub the tunnel's ports listen on a private address (169.254.77.N), not on 127.0.0.1, so the connection was refused; the panel and the watchdog script now look up where the port listens. (2) Most tunnel ports are services (VLESS, HTTPS), not SOCKS5 proxies, and the handshake hung until the timeout; the panel now probes the port with a SOCKS5 greeting first and fails at once with the reason (nothing listens, the far end is down, it is not a proxy, it asks for a login). (3) Test Alert used the saved settings, so a route or port picked but not saved was ignored; it now saves what the card shows first.
- **Telegram and Cloudflare: pick a tunnel from a list, not a port.** The Telegram route (Watchdog tab) and the DNS failover's route to Cloudflare now list this server's tunnels (name, foreign IP, health) next to **Direct**; nothing to type. The panel starts a SOCKS5 bridge on `127.0.0.1` (port 17080 + the tunnel number) and carries each call to the foreign server's panel over the authenticated panel link, which makes the call. The foreign panel relays only to `api.telegram.org` and `api.cloudflare.com` on port 443, so it is not an open proxy, and nothing is set up on the foreign server. **Check connection** makes a real connection out of the chosen tunnel and says which panel address carried it, or what is wrong (an old foreign panel says "update its panel"). hashem.sh's watchdog uses the same bridge. A route saved by an older version with a manual port keeps working and shows as "Port N". **Every foreign server needs this version too: run `hashem update` on it.**
- **Cluster: a cleaner DNS Failover card.** Grouped into Record, Reach Cloudflare through and Share of users; status tiles (points to, who writes, last check) and a red alert for errors replace the text block; the shares show as a bar like a pool's; the webhook format sits in a fold-out; "Test" is now "Test Connection"; the share table lines up and works at phone width.
- **Cluster: a master hub for DNS failover.** Tick "This hub is the master" on one hub: while it answers, only it writes the Cloudflare record (or sends the webhook), and its table sets the share of every hub, so the token and the percentages live on one panel. Another hub with DNS failover on takes over only while the master is unreachable.
- **Cluster: a share of users for each Iran hub (DNS webhook).** Each hub sets its own share (1 to 100) in the DNS failover card, and the webhook body now carries `weights` per address, so a receiver can send 70% of users to one hub and 30% to another. The card shows the resulting percentages. A weight change sends the webhook again. With the built-in Cloudflare mode (no paid plan), different shares make the record point to one hub at a time and rotate every TTL in smooth weighted order, so each hub gets about its share of users over time; equal shares keep every hub in the record as before.
- **DNS failover: a changed TTL now reaches the records already there.** Before, only new records got the new TTL; the ones a hub already had kept the old one. Records that are not a hub's are still never touched.
- **FRP: a port range forwards every port in it.** `1051-1060` now forwards all ten ports everywhere a port list is typed: Setup (Iran and foreign), Add Another Server, Edit Tunnel, a Nodes tunnel, Swap carrier from Backhaul to FRP, and the `hashem` menus and CLI (`setup-iran`, `setup-foreign`, `add-peer`, Bagher). Before, Edit Tunnel and Swap carrier kept only `1051`, Setup and the CLI dropped the range without a word, and an Iran-side bundle carried it as `1051` and `1060`. One list forwards at most 1000 ports, and a setup bundle may now be up to 8192 characters so it can carry them.
- **Edit Tunnel: the port field follows the tunnel's engine.** On Backhaul it accepts what Backhaul does, including an `IP:` on either side (`127.0.0.1:55973=55973`), which the form used to refuse. On FRP it says that a mapping or an `IP:` needs Backhaul instead of saving a port that would be forwarded to the wrong place. Several entries can be added at once (`443, 1051-1060`).

## v3.1.4 — 2026-11-16

**The Telegram bot says why it was refused.** Run `hashem update` on every server, the central first.

- **Telegram: the reason reaches you.** A wrong bot token now shows "Telegram said: Unauthorized" and a wrong chat id "chat not found", in the Test Alert button and in the alerts the panel sends itself. Before, only "HTTP 401" or "error: 404" showed. The token stays hidden in the message.
- **Telegram: a refused send is no longer a "route" error.** Every failed test was filed as "telegram route unreachable" because the script's own hint says "route". That code now appears only when the Via Tunnel route never reached Telegram.

## v3.1.3 — 2026-11-16

**A New tunnel form for the Nodes page, a Watchdog that trusts traffic over ping, and a few fixes.** Run `hashem update` on every server, the central first.

- **Nodes: a new New tunnel form.** The engine (FRP, Backhaul, Backhaul + GRE) and the transport (tcp, kcp, quic, websocket, wss; tcpmux, ws and the others for Backhaul) are picked from cards instead of typed, with the default marked. Quick port chips, a button to swap the two servers, and a checked plan that lists what would stop the tunnel before anything is made.
- **Health: a peer bound to a private cluster address is no longer reported critical.** The data probe on a hub now tries the relay's own `lb-binds` address first, then loopback.
- **Dashboard: the server count includes the main tunnel.** A hub with its main tunnel and two more servers said "2 servers" and "2 / 2 tunnels up" while the map drew three. The top bar, the status card and the GRE/FRP counters now count all three.
- **Watchdog tab: a new look.** A status hero names the state (off, healthy, down) with a coloured shield, the failure count shows as a bar against the threshold, Auto-Restart is a switch, the Telegram route and backup schedule are segmented choices, Telegram and the restart schedule sit side by side, and each event has a coloured dot.
- **Watchdog: a dropped ping inside GRE is not a dead tunnel.** On an Iran hub a client holding a session on the control port, and on either side a GRE interface that receives packets, now count as a working link. Before, only ping (or a socket to the GRE address) did, so a path that drops ICMP could raise a false "Tunnel DOWN" and a restart.

## v3.1.2 — 2026-11-13

**Nodes without a panel: a server joins as a bare core, and the central manages all of it.** Run `hashem update` on every server, the central first. Servers that already have a panel keep it. [Guide](docs/NODES.md)

- **Node core.** A server that is only a node no longer needs the whole panel. `hashem-node` is the same program without the web page, the login and the terminal; its port answers only the other servers of its tunnels and is a 404 to anything else. Tunnels, engines, Watchdog, Autopilot and the license check are the same as on a panel.
- **New nodes get the core.** **Add a server** and **Add with SSH** install the core on a server without Hashem; tick **Install the web panel on it too** for a panel as well. The join line carries `--core`.
- **Core or panel, either way.** Each node's row says **Core only** or **With panel**, with a button to change it; on the server, `hashem panel status | install | remove`. The swap downloads the other build of the same release, checks it against the release's checksums and restarts the service. Tunnels are not touched.
- **The Peer Link goes over the node channel.** When a tunnel's two servers belong to one central, the carrier swap, the path test and Autopilot reach the other server through the central instead of its panel port. Autopilot no longer needs the foreign panel's port open to the Iran server in that case. Otherwise the direct call is used, as before.
- **Nodes map.** The Nodes page draws every server in its column, Iran or foreign, with the tunnels between them as lines: green healthy, yellow degraded, red down, blue while Autopilot moves it, with each tunnel's carrier on its line. Each card shows the server's state, CPU, RAM and disk, its tunnels and its traffic; select one to light up its tunnels, open it, or start **New tunnel** with that server filled in on its side (the other end is set up from here too, with no bundle to copy). With more than eight servers the cards show only name and state until selected. The list below is unchanged. On a central, the servers' health and traffic and the tunnels' state are read again every 30 seconds while the page is open, with a GET (no audit line for each read).
- **Test between servers** (Nodes page: the map's cards, **Tunnels between servers**, each tunnel's **Test**). **Test the paths** runs the path test between any two servers with no tunnel needed: the central starts it on the Iran server and joins the foreign server itself, with no code to copy, then shows each transport with its speed and latency as bars. **Benchmark the tunnel** measures every carrier of the tunnel between the two on its Iran server and names the best one, with **Swap the carrier**. Closing the dialog stops a running path test on both servers. Each server needs its own license for these, as on its own page.
- **Header.** The page shown is named next to the title, and the link line is drawn: this server, a live wire in the tunnel's state, the other side, then the engine and latency as chips. The server picker and Refresh have icons; Refresh turns while it reads.
- **Header names the page and the server.** The title is now the page's name, and beside it this server's host name and public IP; a click copies the IP. With several servers open in tabs, each says which one it is.
- **Brand.** The sidebar's logo keeps its place over the name, now drawn with depth (a gradient tile, a soft glow, a lit mustache) under a faint halo. The name has its own face, Estedad (OFL), cut to its letters and inline (7 KB); under it one quiet line: "Tunnel panel", or the Premium tag, with a gold ring on the logo and a warm halo that still show when the sidebar is collapsed. The phone drawer carries the same logo and name.
- **Update page.** The installed version is a hero with an icon in its state (green up to date, accent with the new version beside it, amber when GitHub could not be reached), and the status is a pill. Latest release, Last checked and the other server are tiles with icons; the other server's tile turns amber when the versions differ. Values no longer break over two lines. The channel is two option cards, Stable and Dev, each with one line on what it means; "Install a specific version" opens with a turning chevron.
- **Settings page.** Fourteen cards in one column are now five titled groups (License & add-ons, Sign-in & security, Domain, HTTPS & terminal, Alerts & monitoring, Appearance), two columns wide where there is room, with a bar of chips at the top that jumps to a group. Each card has an icon; the actions sit at the card's foot; the alert options are switches; the HTTPS status and the terminal state are pills; the current address, the 2FA state and the advisor's verdict sit in their own boxes. The IP certificate and your own certificate sit side by side, and the reverse-proxy config opens right under its button. In a node's view the groups it cannot change are hidden with their chips.
- **Performance page.** The overview is three tiles with icons that take the state's color (green when speed-first or optimized, amber when the network stack has something to improve), the network tile with a bar of how many kernel settings are right, and "Applied" is a pill. Each card has an icon and its actions at its foot. The FRP options are switches in two titled lists, Speed and Services, with each config key as a small chip; the options an Iran server cannot set are dimmed. Auto Pool and the Network Stack (or the Backhaul pool) sit side by side where there is room, and each kernel value is a tile with a check or a warning mark.
- **Benchmark page.** The recommended carrier shows its score as a ring in the color of how good it is, above four tiles (best protocol, active carrier, lowest latency, packet loss) colored by state. The carriers are rows with a colored edge for their status, the protocol and port as small chips under the name, and a score bar; on a phone the latency, loss and jitter wrap under the name instead of a table that scrolls sideways. The custom ports open from a button with a chevron, and the path test and peer link cards have icon headers like the other pages.
- **Diagnostics sees more** (Hashem Pro, like the rest of the page):
  - **Reachability.** Every run connects over TCP to the other server, at the address and port this server really dials (the foreign server's engine address and port when it dials outside GRE, the Peer Link's panel port on the Iran server), plus 443 and 22 on the same address. It tells a filtered port (other ports answer) from an IP filtered for TCP (ping passes, no port answers), a closed port (the server refuses) and a server that is off. On TLS transports it also checks the handshake gets through. When the engine dials inside GRE or through a local carrier client, the public ports are shown for information and nothing is judged. A working tunnel gets no finding from it, and its card says the result does not affect the tunnel; a broken one is told which of these it is.
  - **Clocks.** Every run reads this server's time sync and compares the other server's clock over the Peer Link, with the measurement's margin. Drift over 5 seconds is a finding; over a minute is a warning, since VMess, TLS and 2FA codes fail. Time sync off on this server is only a note: containers and a fresh boot report it while the clock is right.
  - **Route, hop by hop.** mtr (else traceroute) to the other server, over ping or TCP to the port that should answer. Loss counts only when it lasts to the destination, so a router that answers slowly is not blamed; the hop with the big jump in latency is marked as the long link, and the verdict says whether the loss starts before it (near this server) or after. If mtr is missing, the button installs it.
  - **Stability test.** 1, 3 or 5 minutes of ping twice a second (or a TCP connect each second when ping is dropped), with a chart, loss, average, 95th percentile, jitter, the longest drop and spikes. It runs in the background and can be stopped.
  - **Forwarded ports.** Every forwarded port of every tunnel and every customer's link, tested one by one or all at once the way a user connects.
  - **History and schedule.** The last 60 runs are kept on disk with a score chart. Diagnostics can run every 1 to 24 hours (without iPerf3), and the rating can feed the alerts as a link named "diagnostics", through the Telegram and webhook set under Settings > Alerts.
- **Tunnels between servers** (Nodes page): each tunnel shows its state, its carrier and whether Autopilot watches it, with **Swap carrier**, **Ports and settings**, **Test the path**, **Restart both ends** and **Remove both ends**.
- **Autopilot on every server.** On a central, the Autopilot tab lists every Iran server with its tunnels, its newest events and a switch for the server or one tunnel. Autopilot still runs on each Iran server and needs that server's license. A node's Autopilot tab was empty when opened from the central; it is relayed now.
- **Setup starts with nodes.** The Setup page first suggests adding your other server and making the tunnel from one page; the manual setup with a role and a token is below it, unchanged.
- Not managed from the central, as before: the login, password, 2FA, HTTPS and access settings and the terminal. A core's certificate is `hashem tls ...` over SSH.
- The one-line installer reads `hashem.sh` from the main branch: a server without Hashem gets the core only once this release is there, and a core/panel swap needs a release that carries `hashem-node`.
- Releases carry `hashem-node-linux-amd64` and `hashem-node-linux-arm64`, in `checksums.txt`.

**Fixes from a busy hub** (one Iran server, four foreign servers, 20k+ connections):

- **Logs no longer fill the disk.** frps and frpc are written with `log.level = "warn"` (at `info` frps logged a line for every user connection); set `frp_log_level` in `perf.json` for another level. A config without a level gets one at the update and it applies when that service next restarts. The journal is capped at 500M (`/etc/systemd/journald.conf.d/99-hashem.conf`), and `panel-errors.log` rotates at 5 MB. `/var/log/syslog` is your syslog daemon's file: it stops growing once frps runs at `warn`.
- **`StartLimitIntervalSec` is in `[Unit]`** in the panel, frps, frpc and Bagher units. Under `[Service]` systemd ignored it and logged `Unknown key name`. It is `0`: these services never give up restarting, as before.
- **The Watchdog leaves working tunnels alone.** On a tunnel-down restart and on the restart schedule, a GRE interface that answers a ping or is receiving packets is not rebuilt; on the Iran server an engine is restarted only when its service has failed. A foreign server's engine is still restarted on the schedule, and the Watchdog tab now says so while the schedule is on. **Restart Tunnel Now** restarts everything, as before (and no longer restarts `gre-tunnel` twice).
- **Optimize**: the settings are kept in `/etc/sysctl.d/99-zz-hashem-perf.conf`, which sorts after any other tool's file. Socket buffers follow the RAM (16 MB up to 4 GB, 32 MB up to 12 GB, 64 MB above) with a matching `tcp_mem`. Packet processing is spread over every CPU (RPS/RFS) and the default interface gets `txqueuelen 10000`, kept across reboots by `hashem-netq.service`. Run **Optimize** again to get these.
- **frps and frpc get a Go memory limit** by RAM (`GOMEMLIMIT` 900MiB on 4 GB, 1400MiB on 6 GB, 2500MiB on 16 GB; `GOGC` 40 to 50), so the heap is collected before the kernel kills the process. Existing units get it at the update, from their next start; a value you wrote stays.
- **One TCPMSS rule.** Copies of the MSS clamp are removed, and the cleanup at panel start no longer logs `[CMD-ERROR]` for chains and qdiscs that were never there.
- **Peer Link with GRE blocked**: an address that does not connect is tried last from then on and looked at again once a minute, so a call no longer waits 4 seconds on the GRE address first. Removing a peer drops its record from `tunnel_links.json`; removing the last tunnel ends the Peer Link, so the old server stops being asked and its secret stops working.
- **Auto Pool** takes `frp_max_pool` from `perf.json` as its ceiling when that is above the RAM cap (it was fixed at 500).
- **A foreign server's header no longer shows a working tunnel as weak.** A link with a live session is not pinged, by design, so its `ping_ok` stays false; the header read only `ping_ok` and drew the link amber, dashed and with no latency. `/api/status` on a foreign server now carries the health of its own session (as the dashboard does), and the header counts a healthy session as up, with its latency.
- **Diagnostics** warns when the two ends of a tunnel run different FRP versions (both ends need this release to say theirs).
- **An update now updates FRP too.** A server set up by an older release kept that release's FRP (0.61.1 was seen) through every update, because the installer keeps any frps/frpc it finds. Now `hashem update`, the panel's first start after an update (also when the update is run by an older release) and the new `hashem cores-upgrade` move an older FRP to the pinned version (0.71.0). They never downgrade. They check every FRP config with the new binary first, keep the old binaries as `.bak` and restart the FRP services that were running, including Bagher's. If one of those services does not come back, the old FRP goes back in. The FRP tunnels drop for a few seconds. Update the servers at both ends. Backhaul stays on v0.7.2, the version Hashem has always installed. Bagher uses the same frps/frpc.
- **Cluster: a foreign server can join a second Iran hub over FRP** ([#14](https://github.com/pdnczone/hashem-panel/issues/14)). `join-hub` wrote the tcpMux line and the next one as one line in `frpc-hN.toml`, so that hub's frpc refused its config and stayed stopped. Backhaul hubs were not affected. The panel fixes the line in configs already written and restarts their frpc on its first start after the update; nothing to redo.

## v3.1.0 — 2026-11-12

**Autopilot: a tunnel that stays down moves itself to a carrier that gets through.** A Hashem Pro feature; every Pro key includes it. Run `hashem update` on both servers, then turn it on in the new **Autopilot** tab on the Iran server (or `hashem autopilot on`). It is off until you do. [Guide](docs/AUTOPILOT.md)

- When a tunnel has been down for 5 minutes, the Iran server runs the path test with the foreign server, picks the fastest carrier that got through and swaps the tunnel to it on both servers. A carrier that does not connect within 45 seconds is undone on both servers and the next one is tried, three at most in one run.
- You get a message on the webhook and Telegram for every switch and every run that found nothing, and the card keeps a history.
- Limits you set: minutes down, minutes between two runs for one tunnel (30), runs per tunnel a day (6), quiet hours, the carriers it may choose and the tunnels it leaves alone.
- It never touches a tunnel it has not seen up yet, a tunnel whose service is stopped on the Iran server, or an Xray, Bagher or Spoof tunnel. When the foreign panel does not answer on its public address it changes nothing and says so.
- The foreign server needs this release for the path test; with an older foreign panel the carriers are tried in order.
- The tab shows the run as it happens (down, reach the foreign panel, test the path, swap, message), each tunnel with its carrier and how long it has been down, and the history as a timeline.
- A run stops when a swap could not be undone cleanly on both servers, so nothing else is changed before you look. A first tunnel that also has a record in the tunnel list is followed once, not twice.
- **Removed: "Automatic Failover" in the Benchmark tab.** It never switched anything: it ran the carrier benchmark every minute and wrote a log line. Its switch, its threshold and `POST /api/benchmark/autopilot` are gone; Autopilot replaces it.
- The Carrier advisor card still only advises.

## v3.0.3 — 2026-11-12

**A removed tunnel gives its ports back.** Run `hashem update` on the Iran server.

- **Firewall.** With ufw active, a tunnel's control port and user ports were opened when it was made and stayed open after it was removed. Hashem now records the ufw rules it adds (`/etc/gre-panel/ufw.opened`) and deletes them when the tunnel is removed, unless another tunnel still uses the port. A rule that was already there is yours: it is not recorded and never deleted. Rules opened by an older release are not in the record, so they stay; remove those by hand (`ufw delete allow PORT/tcp`).
- **Reserved ports.** The kernel's reserved list (`net.ipv4.ip_local_reserved_ports`) and its boot-time copy only ever grew: the ports of a removed tunnel, Xray link or sold tunnel stayed reserved for good. The panel now takes a port off the list when no config claims it any more, and leaves the entries that were never Hashem's.
- **A tunnel that failed to start.** When the service of a new tunnel did not start, its config (`frps-N.toml`, `server-N.toml`), units and GRE interface stayed on disk without a record. The panel then reported its control port as taken, and the tunnel was in no list to remove it from. A failed add now removes everything it made and prints the service's last log lines. What older releases left that way is cleaned up by `hashem update`, and whenever a tunnel is added or removed.

## v3.0.2 — 2026-11-06

**The Spoof tunnel carries traffic, and Sentinel uses the panel's certificate.** Run `hashem update` on both servers.

- **Spoof Tunnel: forwarded ports.** The tunnel came up (both services active, WireGuard handshake fresh) but nothing went through it: no user port was ever forwarded to the foreign server. The Iran server's Spoof tab has a new **Forwarded ports** field (`443, 8080-8090`). TCP and UDP to those ports on the Iran server go through the tunnel to the same port on the foreign server (`10.20.0.2`); the service there must listen on that port. The rules (nftables table `hashem_spoof`, with an MSS clamp so large transfers do not stall inside the 1280-byte WireGuard MTU) are loaded when WireGuard comes up and removed when it goes down, so they survive a reboot. SSH, the panel's ports and the spoof receive port cannot be forwarded.
- With ufw active, routed traffic over `wg-spoof` is allowed on the Iran server and incoming traffic on `wg-spoof` on the foreign server; ufw's default policy dropped both.
- **Sentinel serves the panel's certificate.** A certificate issued or uploaded in the panel (Let's Encrypt, custom or IP) never reached Sentinel, which kept serving plain HTTP or its own self-signed certificate. Sentinel now gets a copy and serves HTTPS with it, restarts when it is renewed or replaced, and goes back to its own setting when the certificate is removed. The Sentinel link opens `https://` on the name in the certificate.
- Sentinel: a certificate it cannot load falls back to its self-signed one instead of a crash loop, and the TLS handshake no longer runs in the accept loop, so one slow client cannot stall the Sentinel page.
- `hashem uninstall` also deletes the `hashem_spoof` nftables table.

## v3.0.1 — 2026-10-31

**Uninstall now removes everything, so a reinstall goes through.** Run `hashem update`.

- **Full uninstall** (`hashem uninstall`) finds every systemd unit Hashem or its panel wrote, by name or by the binary and config it runs, and stops, disables and deletes it together with its drop-in folder and its `.wants` links. Units it used to leave behind (the Rescue tunnel and firewall units, `hashem-frp-ssh-tunnel`, Bagher carriers, carrier-swap and custom-named GRE units) kept ports, nftables rules and crash loops alive, and the next install stuck on them.
- Each stop is limited to 15 seconds, and a unit that will not stop is killed, so the uninstall no longer hangs on a stuck unit.
- The Rescue (`hashem_rescue`) and DNAT (`hashem_dnat`) nftables tables are deleted.
- Other software's units (Sentinel, x-ui, Xray, sing-box, WireGuard) are not touched.
- **The installer and `hashem` no longer hang before the menu.** When the panel was already installed, the installer opened the menu, and the status line at its top waited without a limit on `systemctl` and on the panel binary. Each of those checks now has a few seconds at most; a license check that does not answer counts as Free.

## v3.0.0 — 2026-10-31

**Manage all your servers from one panel**, **sell tunnels to customers**, and a dashboard whose traffic numbers add up. Run `hashem update` on every server. Running tunnels are not touched by the update; node mode stays off until you turn it on.

### Nodes: one panel for all your servers

One panel is the **central**; your other servers join it as **nodes**. Every node keeps its full local panel, and its tunnels keep running when the central is away. Guide: [docs/NODES.md](docs/NODES.md) ([فارسی](docs/NODES.fa.md)).

![The Nodes page on the central](https://raw.githubusercontent.com/pdnczone/hashem-panel/v3.0.0/docs/img/v3/nodes.jpg)

- **Add a server** with the one line the panel gives (`hashem node-join <code>`, or the installer line on a server without Hashem), or let the central log in once with **SSH** and do it. The SSH host key is shown before any password or key is sent, and neither is stored. A join code works once, for 30 minutes.
- **The channel**: the node dials the central's panel port (a WebSocket with TLS 1.3 inside, both keys pinned, Ed25519). Only the central a node joined can talk to it, and a node can only answer, never command. Removing a node revokes it at once.
- **Manage a node from the central**: pick it in the server picker at the top. Every page (dashboard, tunnels, setup, customers, cluster, logs, diagnostics, updates, license) then shows that server; the node runs each request with its own checks, Pro gates and audit (`via_central`). Its pages open in a sandboxed frame of their own: even a node that was broken into cannot act as the central. The terminal, logins, 2FA and HTTPS stay on each panel.
- **Licenses**: a key active on the central that is not locked to one machine is activated on every node without a key of its own, by the node's own license check. A machine-locked key goes only to its machine. A node's own key is never replaced; renewing or removing the central's key changes only the copy it gave. The license check itself is unchanged.

![A node opened from the central](https://raw.githubusercontent.com/pdnczone/hashem-panel/v3.0.0/docs/img/v3/node-view.jpg)

**Tunnels between servers**: **New tunnel** makes a tunnel between two of your servers from one page (the central counts as one). **Check** asks both servers for a free control port and GRE pair and says what it will do (and what would fail: a port in use, a missing license, the wrong way round). Then the Iran end is set up, its bundle is checked against the plan, and the foreign end is set up with it (or joins as one more Iran hub). If the foreign end fails, the Iran end is removed again; if that fails too, it is listed as left over. The list shows every tunnel whose two ends are your servers (paired only when both prove the same tunnel token); **Remove both ends** removes the foreign end first.

![A new tunnel between two servers, checked](https://raw.githubusercontent.com/pdnczone/hashem-panel/v3.0.0/docs/img/v3/new-tunnel.jpg)

**All servers** on the central:
- every server's health, tunnels, speeds, CPU, RAM and disk on one page; a tunnel between two of your servers is counted once, at its Iran server;
- **Update nodes** one at a time, each waited for until it is back on the new version; the first failure stops the rest;
- **Backups**: the central keeps each node's newest Watchdog backup (encrypted with that node's key) for 14 days; save each node's backup key;
- **Customers** of every server in one list;
- **Alerts**: with Telegram or a webhook set up on the central, the nodes' alerts come through it too (rate-limited, named by the node).

![Updating nodes from the central](https://raw.githubusercontent.com/pdnczone/hashem-panel/v3.0.0/docs/img/v3/update-nodes.jpg)

**Moving an existing install**: after the update, an Iran panel with foreign servers asks once: **Manage all your servers from this panel?** (Yes / Not now / Don't ask again; `hashem update` prints the same hint). On yes it becomes the central, and each foreign server joins by itself once it runs this version, proving itself with the tunnel token the two already share. The move closes after 7 days or when all have joined, and a server that joined this way gets no license copy until you **Approve** it. A foreign server looks for the offer for 14 days after its update (`hashem node move` starts that again). The Peer Link carries the tunnel token in clear, as it always has: someone on the path who learns it could try to pose as one side while the move is open; to avoid any window, add the servers with **Add a server** instead.

![The move offer on an Iran panel](https://raw.githubusercontent.com/pdnczone/hashem-panel/v3.0.0/docs/img/v3/move-offer.jpg)

![Adding a server](https://raw.githubusercontent.com/pdnczone/hashem-panel/v3.0.0/docs/img/v3/add-server.jpg)

### Customers: sell tunnels (Hashem Pro)

The **Customers** tab sells the Iran end of a tunnel. Guide: [docs/CUSTOMERS.md](docs/CUSTOMERS.md) ([فارسی](docs/CUSTOMERS.fa.md)).

- Each customer brings one or more foreign servers; each gets its own relay on your server, on the engine you choose: **FRP** (TCP, WebSocket, KCP, QUIC), **Backhaul** (TCP, TCP mux, WS, WS mux, WSS, WSS mux), **Xray reverse** or **Xray direct** (Reality, XHTTP + Reality, gRPC + Reality, mKCP), or **Bagher** (SSH). One customer can mix engines.
- A plan per customer: days, volume (both directions, all its servers) and one speed cap. When it ends, the volume is used up or you pause it, its tunnels stop and its ports are blocked; renew, more volume, reset or resume brings them back. Billing counts only users' traffic, where it comes in, so dropped bytes are never billed.
- The customer runs one installer line (`hashem-customer.sh install <kit>`) on each foreign server: no license and no panel needed there. The kit is data only; the installer checks every value. A customer's link may only open the ports you sold.
- FRP and Backhaul links can run **inside GRE**, fenced on both ends (only the link's control port and ping).
- Reminders 3 days and 1 day before a plan ends, history per customer, plan templates, renew several at once, CSV export, and a status page for each customer.
- Without your license the existing customers keep running and can still be paused or removed; creating, renewing and resuming need it.

### Dashboard traffic, checked

The dashboard's traffic system was audited; every finding is fixed and tested:
- a stale reading early in a speed window was taken for a counter reset and counted the whole counter again;
- Backhaul and Bagher counters summed IPv4 and IPv6, so one family failing or being rebuilt counted the other's total again; each family now adds its own change;
- the 30 s flush could write zero totals over the saved state before the first reading;
- a sold tunnel's GRE was counted as this server's tunnel;
- a link's history rate after a gap used the wrong interval; a race on the history fallback.

### Also
- **One list of ports** Hashem's configs take (panel, relays, peers, Bagher, Xray, cluster pools, customers): every port check asks it, so one feature can no longer take another's port.
- **Xray**: runs without MPTCP, so the Iran end of a reverse link drops dead connections instead of retrying them for minutes.
- **FRP with ufw**: every port frps listens on is opened (KCP, QUIC and the users' ports, not only the control port).
- **Logs**: a peer that does not answer ping is one log line, not one per poll.

### Updating
- Run `hashem update` on every server, in any order. Nothing changes until you use the new features.
- Nodes need the central and the node on v3.0.0. For the move, update the Iran panel and press **Yes**, then update its foreign servers.
- `hashem node-join` on a server without Hashem uses the installer line the panel gives.

## v2.8.5 — 2026-10-29

Lower ping on reverse Xray links under load, and removing the first tunnel without removing the others. Run `hashem update` on both servers, in any order.

**Performance**
- **A download no longer slows every other user on a reverse Xray link.** The reverse link carries every user connection over one connection to Iran (Xray adds a second only past 16 on it), so one download filled its send queue and every other request waited behind it. The foreign server now keeps 4 reverse connections (set 1–16 under "Reverse connections"), and Iran gives each new user connection to the least busy one. Links that carry many connections on one (reverse, mux, XHTTP, gRPC) also keep at most 16 KiB waiting in each socket. In the lab, a request during a download that fills a 30 Mbit/s link took 77 ms instead of 560 ms (81 ms on a direct link).
- After the update the panel rebuilds and restarts every running Xray link whose config changes, so Xray connections drop for a moment.

**Fixes**
- Spoof Tunnel: **Copy Bundle** on a server that runs only the Spoof Tunnel no longer fails with "this server's public IPv4 is unknown". The bundle read the address only from a GRE or Backhaul setup; it now finds it itself, and a new field "This server's public IPv4" takes it by hand (for a server behind NAT).
- The first tunnel has its own **Remove** button and is removed alone when there are other tunnels. Before, the only way was "Remove Tunnel", which removed every tunnel on the server; removing peer 1 on the old names did the same. With no other tunnel, Remove Tunnel still removes everything as before. The terminal menu's Remove Tunnel still removes every tunnel.

## v2.8.4 — 2026-10-29

Lower ping on direct Xray links, a working Spoof IP tester and Spoof form, the panel's domain in the terminal, and honest Benchmark numbers. Run `hashem update` on the **foreign server first**, then the Iran server.

**Performance**
- **A direct Xray link no longer pays a full handshake for each new connection.** Every user connection opened a new TCP connection and a new Reality/TLS handshake before its first byte, so clients that test the delay with a new connection saw about 4x the real ping (94–131 ms over a 30 ms round trip, against 31 ms in reverse mode). The Iran end now keeps 4 connections ready (Xray's pre-connect, on raw, WS and HTTPUpgrade; set it from 1 to 32, or -1 to turn it off, next to Mux), and a new connection takes one round trip. HTTP/2 transports, CDN links, mux and reverse mode are unchanged. The foreign end waits up to 150 s for the first request on a ready connection. After the update the panel rebuilds and restarts every running link whose config changes, so Xray connections drop for a moment. If only the Iran server is updated, the foreign server closes ready connections after 4 s and Xray logs a warning each time it redials.

**Spoof Tunnel**
- The IP tester's results now go to the right server: the receiver lists the IPs the *sender* can forge, so the button copies them for the sender server instead of filling them on the receiver. The sender also gets a destination port, the tunnel's port by default instead of a fixed 80, and a max loss of 0 stays 0.
- The send/receive transport you choose is kept. The selects never showed the saved value, so every Save or Up went back to TCP/TCP and stopped matching the bundle.
- "Peer reachable" comes from the WireGuard handshake instead of ping. A server that receives over ICMP turns off ping replies for the whole host, and the form now says so.
- The tab shows the last error and a Failed badge instead of "Starting…" forever; Stop clears it. `hashem spoof up`/`down` record the state the panel shows.
- An IPv6 peer is refused at Up, and an IPv6-only Iran server when making the bundle, instead of failing later on the foreign server. The core is IPv4 only.
- A bundle imported while the tunnel runs is applied at once. The foreign server can keep spoof port 443.
- `hashem update` replaces a Spoof core that is not the pinned build.
- The "generate keys" action is gone: it replaced one side's key and broke the pair.

**Fixes**
- The `hashem` menu and `hashem show-panel-url` show `https://DOMAIN:port/` once a domain certificate is set, instead of `http://IP:port`. `show-panel-url` keeps the plain HTTP address on a second line.
- Benchmark: a ping without a summary line is a failed probe, not 15 ms; asking for a run while one is in progress no longer returns an empty page; a WSS port whose TLS handshake fails no longer counts as working.

## v2.8.0 — 2026-10-27

Less CPU under heavy use, on every tunnel type and most of all on Bagher, and a fix for saving Xray links. Run `hashem update` on both servers of a tunnel; Bagher's gain needs the foreign server updated.

**Performance**
- **Bagher no longer encrypts every byte twice.** frpc reaches frps inside the SSH tunnel, but frp turns TLS on by default, so each user connection also paid a TLS handshake with an RSA-2048 key on both servers. Under heavy use that alone could fill a core. frpc now runs with `transport.tls.enable = false`. New configs get it from the panel and `hashem.sh`; after the update the panel adds it to an existing Bagher `frpc.toml` once and restarts frpc, so Bagher connections drop for a moment. A `frpc.toml` that already sets TLS, or has a `[transport]` table, is left as it is.
- **The panel's own polling no longer grows with the number of user connections.** The 5-second snapshot read every socket on the server with `ss` (about 42 MB of output a tick at 100k connections) only to find the tunnel's control sessions; `ss` now asks the kernel for the control ports alone. A foreign server without a connected Peer Link stops a second full scan every 10 seconds, and the active connection count is read every 30 seconds instead of twice every 5.

**Fixes**
- Saving an Xray link no longer fails with `E-XRAY-04` "Failed to get format of …/link-1.json.new". The config is tested as `link-N.new.json`, since Xray takes the format from the file extension.

**If you update only with `hashem.sh`**
- On a foreign server whose Bagher config was written by an older `hashem.sh`, add `transport.tls.enable = false` as the first line of `/etc/gre-panel/bagher/frpc.toml`, then run `systemctl restart hashem-bagher-frpc`.

## v2.7.2 — 2026-10-25

A fix for the Spoof Tunnel. Run `hashem update` on the Iran server; update the foreign server too for the clearer messages.

**Fixes**
- **Up** on the Iran server no longer stops with `E-ENGINE-01` "the peer WireGuard key is missing" when the bundle has not been shown yet. The Iran server owns both WireGuard keypairs and now makes any that are missing when it brings the tunnel up; showing the bundle later gives the same keys.
- Spoof settings that are still incomplete (no bundle imported on the foreign server, no spoof IP, no peer IP) now return the new `E-ENGINE-02` (400) with a hint that fits, instead of `E-ENGINE-01` (500) with a journalctl hint. The missing peer key message now tells the foreign server to import the bundle from the Iran server.

## v2.7.1 — 2026-10-24

A fix for servers with more than one foreign server. Run `hashem update` on the Iran server; nothing else to do.

**Fixes**
- A second, third or later foreign server no longer disappears from the Tunnels tab and the dashboard while its tunnel is connected. `hashem.sh` wrote a Backhaul tunnel's forwarded ports to `peers.json` as one string, the panel could not read that file, and it then showed no extra tunnel at all. The panel now reads both forms, `hashem.sh` writes a list, and Edit Peer opens for these tunnels again.

## v2.7.0 — 2026-10-24

IPv6 in every tunnel, with two new GRE wraps (**6to4** when protocol 47 is blocked but 41 is not, **4in6** over the servers' real IPv6); a new **Xray** tunnel (Reality, XHTTP, gRPC, mKCP, CDN, direct or reverse); **speed and volume limits** per foreign server; Bagher with lower ping and several foreign servers; traffic counters you can trust; and the carrier can be changed from the foreign server too. Update both servers of a tunnel: 6to4/4in6 and a swap from the foreign side need this version on each.

**Upgrade notes**
- Nothing to migrate: tunnels, pools and settings from v2.6.0 keep working as they are. A running Bagher tunnel moves to the panel's own SSH carrier by itself after `hashem update` on the Iran server (the foreign server needs no update).
- The Xray tunnel and the limits are Hashem Pro; every existing Pro key opens them. Limits already set keep working without a license and can always be removed.
- 6to4 needs protocol 41 between the servers, 4in6 a public IPv6 on both. Test first: Benchmark → Path test now has these rows.
- Totals that the old traffic bugs inflated stay as they are; from this version on, only real bytes are added.

### New: IPv6 in every tunnel, and the 6to4 / 4in6 carriers

- **Users over IPv6.** Users can reach the Iran server's forwarded ports over IPv6 as well as IPv4, on Backhaul, FRP, Bagher and Xray. Bagher's direct mode now listens on every address of both families.
- **The two servers over IPv6.** Backhaul without GRE, Bagher and Xray can connect the Iran and foreign servers over IPv6. In Setup, Backhaul without GRE has **Connect the two servers over IPv4 / IPv6**, which fills in this server's public IPv6. `bh1_` bundles may carry an IPv6 address. GRE setups still need IPv4 on both ends, and say so instead of failing later.
- **Two new GRE wraps: 6to4 and 4in6.** 6to4 builds a private IPv6 between the servers' IPv4 addresses (IP protocol 41) and runs GRE on it, for networks that drop protocol 47 but pass 41. 4in6 runs GRE between the servers' public IPv6 addresses. The tunnel interface keeps its name, inner address and routes, so FRP and Backhaul over GRE keep working unchanged. If a new wrap cannot be built, the tunnel goes back to plain GRE instead of being left without an interface.
- **A switch changes both servers and is undone if the tunnel goes quiet.** The GRE wrap card switches this server, then the other one over the Peer Link (for 4in6 the other server's IPv6 is asked for you), and waits up to 45 seconds for the tunnel to answer; if it does not, both servers go back to the wrap they had.
- `hashem carrier set 6to4|4in6 [--if IF] [--local6 IP --remote6 IP]`; `hashem edit-peer --carrier 6to4|4in6 [--remote6 IP]` for one foreign server.
- **Limits and traffic counters cover IPv6.** A foreign server can be limited by its IPv6 address, and a GRE tunnel on 4in6 counts the server's IPv6 towards the same speed and volume (ip6tables, and tc with `protocol ipv6`). The dashboard's per-tunnel counters count links over IPv6 too.
- Rescue mode accepts an IPv6 peer; then every port goes through frp, since kernel DNAT cannot hand IPv4 users to an IPv6 origin.
- **WSS over IPv6.** The WSS settings take the other server's address (IPv4, IPv6 or a host name), and the WSS port is opened for IPv6 too.
- **The path test (Benchmark) checks the IPv6 paths:** 6to4 (protocol 41 between the IPv4 addresses), TCP over IPv6, and 4in6 (GRE between the IPv6 addresses), so you can pick a wrap before building a tunnel. `gre-panel pathtest serve -ip6 ADDR` sets this server's IPv6 (`-` skips these rows).
- **Cluster DNS failover writes AAAA records** for the working hubs that have a public IPv6 and no pools (each hub sends its IPv6 in the heartbeat). The webhook gets them as `ips6`; `ips` stays IPv4 only, so existing receivers keep working.
- The carrier advisor suggests 6to4 when the active carrier keeps failing, and 4in6 on a server with IPv6. The doctor warns when the server has IPv6 but UFW is set to `IPV6=no`.
- The menus of `hashem.sh` offer 6to4 and 4in6 (carrier menu and Edit peer), instead of the old FOU entries.
- **Change the carrier from the foreign server too.** The **Swap carrier** button and the Carriers card now work on the foreign server, and so does the GRE wrap card (Direct, WSS, 6to4, 4in6). The foreign server asks the Iran server over the Peer Link (or its own tunnel token), and the Iran server runs the change exactly as if it was started there: the foreign server is told first, both switch, and both go back if the tunnel does not answer within 45 seconds. The dialog shows the Iran server's view and the steps live. An older Iran panel, or one this server cannot reach, is named instead of a silent one-sided switch (the GRE wrap then switches this server alone, as before, and says so). `GET/POST /api/peer/swap-request` and `/api/peer/wrap-request` on the Iran side.
- Fixed: the carrier menu's **Next candidate** and **Automatic** only printed the status (`cli_carrier` was defined twice). There is one definition now, with every subcommand.
- Fixed: changing one foreign server's GRE wrap switched every GRE interface on the server, and its WSS branch used the wrong port.
- Fixed: on a server with both IPv4 and IPv6, the "what is my IP" lookups in `hashem.sh` could get the IPv6 address and reject it. They now ask over IPv4.
- **Tested in CI** with the real kernel: Backhaul on all 8 transport setups and FRP, users over IPv6 and IPv4 at once, and the two servers over IPv6 only, all byte-exact over TCP and UDP. The carrier lab drives `hashem.sh`'s own carrier code from direct GRE to 6to4 with protocol 47 dropped, then to 4in6 with no IPv4 between the servers, then back to direct, with Backhaul running over the tunnel each time. The Bagher lab reaches its second foreign server over IPv6 only, the Xray lab runs Reality and XHTTP in both modes over IPv6, the limits lab runs again against an IPv6 server, and the path test lab finds 6to4, TCP over IPv6 and 4in6 open, then blocked.
- Guide: [docs/IPV6.md](docs/IPV6.md) ([فارسی](docs/IPV6.fa.md)). Not over IPv6: the Spoof tunnel (it spoofs IPv4 by design) and the cluster's load balancer (IPv4 NAT).

### New: Xray tunnel (Hashem Pro, first part)

- **A new Xray tab.** It forwards ports from the Iran server to a foreign server over Xray-core (VLESS), so users connect to the Iran server and reach your 3x-ui inbounds on the foreign server. **Direct**: the Iran server connects to the foreign server. **Reverse**: the foreign server connects to the Iran server (Xray's VLESS reverse proxy), for when the Iran server cannot reach the foreign one. One Iran server can have several links, each to its own foreign server.
- **Presets.** Reality (RAW + Vision, the fastest), XHTTP + Reality, gRPC + Reality and mKCP over UDP. Each one shows its speed, stealth and stability. **Advanced settings** cover the transport, Reality (fingerprint, target, SpiderX, PROXY protocol), mux, TCP options, fragment, mKCP tuning, and an expert JSON that is merged over the generated config and checked by Xray before it is used.
- **Simple to set up.** A three-step wizard (direction, settings, review) on the Iran server makes the link and a bundle (`xr1_…`). Pasting the bundle in the foreign server's Xray tab completes the link. Bringing a link up shows each step live: Xray-core, ports free, config accepted by Xray, service running, link works. When a step fails, the exact reason is shown.
- **A live picture of the link.** Users → Iran → tunnel → foreign → service. Packets move at the link's real speed, an arrow shows which server connects to which, and a tag shows what a censor sees on the wire ("looks like www.speedtest.net"). The ping and the up and down speeds are shown too. The ping is a real round trip through the link: the panel asks the other end's Xray for a name only it answers.
- **No conflict with an Xray panel.** The tunnel uses its own Xray-core (the official v26.3.27, sha256-checked) in `/usr/local/lib/hashem/xray`, its own services (`hashem-xray-N`) and no API port. It never touches the files, services or ports of 3x-ui, Marzban, Hiddify or an official Xray install, and it never kills a process by name. A port another program holds is refused with the owner's name (for example "TCP port 443 is used by 3x-ui (x-ui)"), and a free port is offered. Xray panels found on the server are listed.
- **Safe by default.** The foreign end reaches only `127.0.0.1` on the forwarded ports, so a leaked key is no open proxy. In reverse mode the Iran server's key may only open reverse links.
- **SNI tester.** Tests the disguise sites from the server (TLS 1.3 with h2) and picks the fastest that works.
- Each link's traffic is counted on its own (`xray-N`) with the panel's counters.
- CLI: `hashem xray install|status|start|stop|restart|logs|uninstall`. `hashem uninstall` removes the tunnel's units and core.
- **Tested in CI** with the real Xray-core: every preset, and TLS on XHTTP, WebSocket, HTTPUpgrade and gRPC (the path a CDN takes to the server), in both modes, carries 8 MiB each way (sha256), 16 parallel connections and UDP. Reverse mode is tested with the Iran server's outgoing connections blocked. The lab also checks that a fake 3x-ui on port 443 is named and left running, that the tunnel port without the key shows the borrowed site's certificate, that the foreign end refuses a port it does not forward, and that a reverse link comes back after the foreign Xray is killed.
- **CDN mode (Cloudflare).** A CDN preset sends the link through Cloudflare: a censor sees only a Cloudflare site, and a blocked server IP stays reachable. You give a domain whose DNS is on Cloudflare and, if you like, a clean Cloudflare IP. The wizard lists the Cloudflare steps: an A record with the proxy on, and SSL/TLS mode Full. The tunnel port is limited to the ports Cloudflare passes (443, 2053, 2083, 2087, 2096, 8443). The panel makes the certificate for the domain, carried inside the config, so no file has to be set up. The link's picture shows the cloud on the way. XHTTP is the default; WebSocket, HTTPUpgrade and gRPC are in the advanced settings.
- **Noise for mKCP** (advanced settings): before its first real packet to the other server, the dialing end sends a few junk packets, random bytes or a packet you give (text, hex or base64), to throw off DPI. The other end drops them. The CI lab runs mKCP with noise in both modes.
- **TLS without a CDN** (advanced settings): the panel's certificate, pinned on the dialing end, so it is checked with no certificate authority. Your own certificate files can be used instead.
- The Xray tab sits in the Tunnel group, right after Setup.
- **On the dashboard and the Tunnel tab.** Each Xray link is a node on the dashboard map, with its state, ping and live speed; clicking it opens its card in the Xray tab. The links bar shows `Xray n/m`. A server whose only tunnel is Xray shows as healthy when its links are. The Tunnel tab shows each link with the same live picture.
- Guide: [docs/XRAY_TUNNEL.md](docs/XRAY_TUNNEL.md) ([فارسی](docs/XRAY_TUNNEL.fa.md)). The traffic lab now also checks an Xray link's counters against the exact bytes sent.

### New: speed and volume limits per foreign server (Hashem Pro)

- **A Limits card in the Tunnel tab.** Each foreign server gets one speed for both directions (Mbit/s) and a volume (GB, download and upload together), or stays unlimited. A server is its address, so a limit covers every tunnel to it: GRE, FRP, Backhaul, Bagher and Xray.
- **When the volume is used up, that server's links are cut** until the next reset; the other servers keep working. The reset is monthly on a day you pick (1 to 28), or only by hand (**Reset usage**). Raising the volume or removing the limit brings a cut server back at once. With alerts on (Watchdog tab), a webhook or Telegram message goes out at 90%, at the cut and at the reset.
- **Live view.** Each server shows its speed against its limit and its used volume against its quota, with the date of the next reset.
- **How it works.** The speed is a tc policer on the default-route interface (clsact, egress to the server and ingress from it); the root qdisc and BBR are not touched. The volume is counted by the `HASHEM_LIMIT` iptables chain (from INPUT, OUTPUT and FORWARD), added up every 10 seconds and saved in `limits.json`, so it survives restarts, updates and reboots. A cut is a DROP for that address. `hashem uninstall` removes the chain and the policers.
- Limits keep working without a license and can always be removed; setting them needs Hashem Pro. Links through a CDN cannot be limited by address.
- **Tested in CI** with the real kernel: a 20 Mbit/s limit holds both ways, 20 MB is counted within a few percent, the cut stops new connections, and reset and remove bring the server back and leave nothing behind.

### Bagher: lower ping, and several foreign servers on one Iran server

- **Lower ping.** Bagher's SSH leg was `ssh -N -R`. An SSH connection that opens no session never gets `TCP_NODELAY` from the foreign server's sshd (OpenSSH up to 10.0, so Ubuntu 22.04 and 24.04 and Debian 12). Every small packet from the foreign server, such as a TLS reply or an HTTP header followed by its body, then waited for the ACK of the previous one. That added up to one Iran↔foreign round trip to each reply. The SSH leg is now the panel's own carrier (`gre-panel bagher-carrier`). It runs one exec request after connecting: the key's forced `/bin/false`, which makes sshd set `TCP_NODELAY`. The connection stays up after that request ends. In the lab, with 30 ms each way, a two-part reply now arrives one round trip after the request. The same key and the same foreign-side setup are used, and nothing changes on the foreign server.
- **Real tunnel ping.** The Bagher card and the dashboard show the carrier's keepalive round trip, which waits behind the tunnel's own data. Before, they showed a TCP connect to the foreign SSH port.
- **Several foreign servers.** On the Tunnel tab, the Bagher card has **Add Foreign Server**. Each foreign server gets its own SSH carrier (`hashem-bagher-N.service`), its own ports and its own bundle. All of them use the one frps on the Iran server. A port can belong to only one foreign server, and one foreign server can be added only once. Each one shows its own status and ping on the card and on the dashboard map, and the CLI's `hashem bagher start|stop|restart|status` covers all of them.
- **Upgrade.** After `hashem update` on the Iran server, a running Bagher tunnel moves to the new carrier by itself. The foreign server needs no update.
- Quick Edit no longer resets a custom foreign SSH port to 22 and user to root.
- `hashem uninstall` now removes the Bagher units.

### Traffic and speed you can trust

- **Total traffic jumped up for no reason.** Two parts of the panel read the same counters: the 5-second snapshot, with a `/proc/net/dev` read taken seconds earlier, and the history recorder, with a fresh read. When the older reading was processed after the newer one, every counter looked lower, was taken for a reset, and each tunnel interface's whole counter (often gigabytes) was added to the total again. Now the snapshot is the only reader, and a reading older than the last one is ignored.
- **Live speeds were up to 5× too high on the Tunnel tab and the dashboard map.** The browser measured the time between its own polls, but each poll returns the snapshot taken up to 5 s earlier: two polls 0.2 s apart could carry readings 5 s apart. Speeds now use the time the server read the counters (`counters_at` in `/api/status` and `/api/dashboard`). The dashboard's live speed also uses the reading time, not the time it was processed.
- **Bagher traffic was never counted.** The counting code expected the role "client", which Bagher never has. Now each Bagher link counts its own SSH connection: on the Iran server per foreign server, and on the foreign server only the Iran server's traffic to its sshd, so admin logins are not counted.
- **The main tunnel had no speed on a hub with more foreign servers.** Its counters were never filled in. Now they come from the `gre-tunnel` interface, or from its Backhaul unit's port counters.
- **Backhaul without GRE now shows a speed per foreign server.** Its traffic used to appear only in the total. The iptables counters are now split per Backhaul unit (the UDP companion counts with its unit) and per Bagher link.
- **No more counting the whole server.** With no tunnel interface, and while a GRE interface was being recreated, the panel counted the main network interface, meaning every byte the server moved, as tunnel traffic. That fallback is gone. The Spoof tunnel's WireGuard interface is now counted.
- **Traffic during a restart or update is kept.** Each interface's last counters are saved, so bytes moved while the panel was stopped count after it starts.
- **Usage ledger.** The "This server" series had the same reset bug as the total: when an interface went away, the remaining interfaces' whole counters were added again, and a new interface's existing counter was booked as traffic. It is now counted per interface and includes Backhaul and Bagher.
- **New CI lab (`tests/test_traffic_lab.sh`).** It sends exact byte counts over a GRE main tunnel, a GRE peer, a Backhaul peer without GRE and a Bagher link. It then checks every number the panel shows (per-link counters, dashboard totals, usage ledger), a paced 2 MB/s transfer's live speed, and traffic sent while the traffic state is reset as a restart would.

Totals that the old bugs inflated stay as they are; from this version on, only real bytes are added.

### Smaller changes

- **The first foreign server can have a name.** Before, only the servers added later could be named. The setup forms (Iran setup, Bagher setup, the foreign server's join) now have an optional name field, and the main tunnel's card, the Bagher card and each Bagher link have a **Rename** button. The name shows on the dashboard map, the Tunnel tab and the edit window. It is kept in `link_names.json`; renaming does not restart the tunnel.
- The Live Activity stream no longer shows `command "systemctl" failed (exit 4) | output: inactive` every few seconds. `systemctl is-active` exits non-zero for a stopped or uninstalled unit, which is the answer the status pollers ask for, not an error; these calls are no longer logged or counted as errors. A failed command's multi-line output is now logged on one line.

## v2.6.0 — 2026-10-22

A new tunnel type, **Spoof**, that crosses whitelist firewalls by forging its source IP on both servers, with a built-in tester that finds the source IPs that get through; every tunnel can **swap its carrier** from the panel; **UDP in every tunnel**; a map of every tunnel on the dashboard. Update both servers of a tunnel: the carrier swap and the Spoof tunnel need this version on each side.

**Upgrade notes**
- The Spoof tunnel is Hashem Pro; every existing Pro key opens it. Its core is not installed by default: `hashem spoof install` on both servers.
- Nothing to migrate: tunnels, pools and settings from v2.5.0 keep working as they are.

### UDP in every tunnel
- **Backhaul forwards UDP on every transport.** UDP rode only the `tcp` transport (`accept_udp`); the core ignores it on tcpmux and the ws/wss family, so the default tunnel carried TCP alone. With **Also forward UDP** (Setup, `--udp`, the terminal menu), a TCP-only transport gets a UDP companion on both servers: a second Backhaul with the `udp` transport, same token, same ports, on its own control port (the first free one after the tunnel's port: the core holds the udp transport's control channel on TCP, so it cannot share the port) (`backhaul-udp-<unit>`). It starts, stops and restarts with its tunnel (systemd `PartOf`), rebuilds its config from the tunnel's config at each start, and goes away with the tunnel (replace, remove peer, leave hub, uninstall). The bundle carries the choice and the port (`tcpmux+udp3081`), so the foreign side follows by itself; older bundles are unchanged. Peers, extra hubs and pool members work the same way. On a firewall outside the server, open the companion's port for TCP and UDP (`hashem backhaul status` shows it).
- **Bagher forwards UDP** when asked (Setup and the Tunnel card's edit): a udp proxy per port next to the tcp one, through the same SSH tunnel; the bundle carries it to the foreign server. Direct SSH mode stays TCP only (SSH cannot carry UDP). `hashem bagher apply-bundle` now uses the bundle's ports instead of a fixed list.
- **FRP** already forwarded TCP and UDP on every port; Setup now says so.
- `hashem bundle inspect` shows whether a bundle forwards UDP; `hashem backhaul status` lists the UDP companions. The add-peer form has the same choice, and the foreign Setup says when a bundle forwards UDP.
- **A new build is always loaded by the browser.** The panel's JS and CSS were cached for a day under the version number, so a rebuilt or dev build of the same version showed the old page; their URL now carries a hash of their content.
- **The traffic chart works with Backhaul and Bagher.** Tunnel Traffic Throughput, the Live traffic speeds and the traffic ledger counted tunnel interfaces only; Backhaul (without GRE) and Bagher have none, so the chart sat at zero or showed the whole network card. The panel now counts their ports with two iptables chains (`HASHEM_ACCT_IN`/`HASHEM_ACCT_OUT`; rules without a target, they count and never drop), built from the Backhaul configs (main, peers, hubs, UDP companions) and the Bagher config, on the default-route interface so a Backhaul inside GRE is not counted twice. They are rebuilt after a reboot or firewall reload and removed with the tunnels (and on uninstall). IPv4.
- **The dashboard draws every tunnel.** With two, three or more tunnels the hero only said "3 foreign servers". It is now a map: this server on one side, a wire to every link (the main tunnel, each foreign server, Bagher), each with packets moving both ways at its own speed, a violet tube where it runs inside GRE and a red dashed wire when it is down; every server is a card with its state, IP, engine, latency and live speed, and a click opens its card in the Tunnel tab. Up to six are drawn (then "+N more"); one tunnel is a single wire in the same style. Same colors as the chart and the Tunnel tab: violet out, blue in.
- **A link diagram on every tunnel card** (Tunnel tab: the main tunnel, each foreign server, Bagher): this server and the other one joined by a pipe where packets move in both directions, faster with more traffic and still when idle; live download/upload speed and latency under it; the engine, transport and GRE (drawn as a tube around the pipe) above it; a broken red pipe when the link is down; the forwarded ports as chips. A peer whose service runs without its session now reads "down" in its header instead of "active". `/api/status` gives the base tunnel's byte counters (`rx`/`tx`) for the live speed.
- **A smoother chart.** New samples glide in from the right and the scale eases to its new ceiling instead of jumping at each refresh; the curve is monotone (it no longer dips below zero beside a burst); the lines glow and fade in from the left; hovering shows a guide line and a ring on both lines; finer ceilings (12 and 16 between 10 and 20).
- **Tested with the real cores in CI:** tcpmux carries TCP and no UDP alone, the companion carries UDP (small and 1200-byte datagrams) on its own control port while TCP keeps working, and recovers after kill -9; Bagher carries UDP through ssh -R + frp; the dashboard counters see the bytes of a real Backhaul tunnel.

### Spoof Tunnel (new)
- **A new tunnel type that forges its source IP on both servers** to cross whitelist-based Layer-3 firewalls (the kind seen during Iran's blackouts), from [ParsaKSH/spoof-tunnel](https://github.com/ParsaKSH/spoof-tunnel). The Iran server and the foreign server each spoof their source address and know the other's real one, so a stateful firewall sees flows that match no connection it tracks. The raw pipe carries UDP only, so the panel wraps it with **WireGuard** for a real encrypted tunnel (10.20.0.1 ↔ 10.20.0.2); WireGuard keys for both sides are generated on the Iran server and travel in one bundle, so there is nothing to copy back.
- **A built-in spoof-IP tester.** Infrastructure firewalls often whitelist a few source IPs; the tester finds which ones get through. Run the **receiver** on one server and the **sender** on the other over ICMP or TCP, give it IPs, ranges or CIDRs, and it reports each source's packet loss. Passing IPs become that server's spoof list with one click, then swap the roles to find the other direction.
- **A dedicated Spoof tab**: pick the role (Iran or foreign), set the peer's public IP, ports and the send/receive transports (TCP, UDP, ICMP, ICMPv6), run the tester, bring the tunnel up or down, and watch the pipe, WireGuard and peer reachability live. The foreign server fills everything by pasting the Iran server's bundle.
- Pro feature, on both servers. The core is installed and pinned by `hashem spoof install` (sha256-verified `v3.0.2`), which also pulls in WireGuard tools; `hashem spoof {status,up,down}` from the terminal. `GET/POST /api/spoof`, `GET/POST /api/spoof/tester`.
- The bundle is checked field by field before anything is written (addresses, ports, transports and keys only), and showing it again on the Iran server gives the same keys, so a running tunnel keeps working. A stopped tester run says so instead of "no IPs passed", and the sender side points to the receiver for results. `hashem uninstall` removes the Spoof core, its service, `wg-spoof` and `/etc/spoof`.

### Swap the carrier of any tunnel
- **Every tunnel can move to another carrier from the panel**: the main tunnel and each foreign server, between GRE + FRP (TCP, KCP, QUIC, WebSocket), Backhaul over GRE and Backhaul without GRE (tcpmux, wssmux, tcp, ws, wsmux, wss, udp). **Swap carrier** is on every tunnel card, in the edit dialog and in the new **Carriers** card, which lists each tunnel with the carrier it runs on. The dialog shows the two servers with the carrier between them, every carrier as a tile (what it is good for, TCP/UDP/TLS/MUX, which need GRE or Pro, which are not installed), and the swap live, step by step.
- **Both servers switch, and a carrier that does not connect is undone.** The foreign server is told first over the peer API (the main tunnel's Peer Link, or each foreign server's own tunnel token), answers at once and switches a moment later; then this server switches with the engine switch's rollback; then the panel waits up to 45 s for the tunnel's control session (and, for FRP, for frps to open a forwarded port). If it does not come, both servers go back to the old carrier on their own. When the foreign panel cannot be reached, nothing changes unless you choose to swap this side only, and then you get the new bundle for the foreign Setup.
- Peer tunnels really switch now: their engine, transport and FRP protocol in the edit dialog only rewrote `peers.json`. Those fields are gone from the dialog; the old engine's unit and config are removed after a swap (with its UDP companion), the new ones are written, and `peers.json` follows.
- A foreign server introduces itself to its hub with its tunnel token, so the hub learns where its panel answers even on a port other than 7777 (`tunnel_links.json`). That token opens the handshake and ping only.
- `POST /api/tunnel/swap`, `GET /api/tunnel/swap?id=N`; on the foreign side `POST /api/peer/swap-carrier` and `GET /api/peer/swap-status`. `/api/status` gives the base tunnel's `carrier_id`.

### A cleaner Tunnel tab
- **Traffic usage** has the total, received and sent as tiles, a stacked chart per day (or per few minutes for 1 h to 24 h) and one row per server with its share; the old table ran its columns together. **The hub total is never below what the tunnel interfaces carried**: a tunnel whose own counter reads nothing (an FRP-only foreign server) made it 0 B next to hundreds of GB.
- **GRE wrap** (the old "Carrier" card, renamed so it is not confused with the tunnel carriers) picks Direct GRE or WSS from two tiles, with the WSS port and SNI in their own panel.
- **Fleet health** draws the same map as the dashboard.
- A tunnel card's forwarded ports read "9 ports" instead of a list that ran out of the card (the chips above list them), and the one-line tunnel strip follows the tunnel's health instead of its GRE ping (an FRP-only tunnel no longer reads "down"); with a single tunnel it is not shown.

### For AI assistants
- `AGENTS.md`, `CLAUDE.md` and `.github/copilot-instructions.md`, plus notes in the license code: the Pro features need a license from the author, so assistants must not remove or bypass the license checks, change the trusted keys, or create license keys.

### Smaller changes
- **A linked hub on another version is flagged** in the Cluster tab (hub table and inspector), with the Update tab's "Different" / "Older version" badge: the cluster needs the same version on every hub.
- **`hashem doctor fix` is the Diagnostics tab's Quick Repair.** It only ran the sysctl tuning; it now diagnoses, repairs what the tab's button repairs (tuning, the measured path MTU, forwarding, FRP limits, a missing GRE interface, a stopped engine) and diagnoses again, through the new `gre-panel doctor [check|fix]`. An older panel binary keeps the old tuning-only repair.
- The measured speed is never negative: a fast run inside one tick of the clock (Windows) read 0 seconds and the speed overflowed to about -9×10¹⁷ Mbit/s.

## v2.5.0 — 2026-10-19

The cluster (several foreign servers behind one Iran port, several Iran hubs, DNS failover) with a live, clickable map; a path test before any tunnel; every tunnel engine in Setup; `hashem` as a terminal app. Update every server: the cluster needs the same version on all of them.

**Upgrade notes**
- `cluster.json` from the first cluster is upgraded by itself: the hub id and linked hubs stay, the old foreign-server list goes (it sent users outside the tunnel). Make pools instead: add the first foreign server, New Pool on its port, then add the others with the same port.
- Tunnels from the old `hashem-backhaul.sh` ("Modified Backhaul") move into Hashem by themselves at the first panel start.
- Performance, Watchdog, Benchmark, the Path Test, Backhaul setup and Diagnostics are Hashem Pro. Every existing Pro key opens them; settings and tunnels that already run keep running without a license.
- Bagher has no tab of its own any more: it is an engine in Setup and a card in Tunnel.

### Cluster: any scenario, and the guide
- **A second foreign server on a pooled port can be added from Setup.** The panel's port check refused it (only the script knew about pools), so the main way to grow a pool failed in the panel.
- **[How it works, and a hands-on tutorial](docs/CLUSTER_TUTORIAL.md)** ([فارسی](docs/CLUSTER_TUTORIAL.fa.md)): what happens to a connection and to a failure, then ten lessons from the first pool to DNS failover, breaking things on purpose.
- **Cluster map.** The Cluster tab opens on a live picture of the cluster: users, DNS and the linked Iran hubs, this hub with its pools, the foreign servers. Lines are as thick as the share of new connections they carry and colored by health (moving dashes show traffic). Click any box or line: an inspector edits it in place (pool mode with one click, port, protocol, service check, failback, enable, delete; a member's weight slider, priority, port, connection limit, standby, drain, remove; hub settings and health check; DNS; unlink a hub; join or leave a hub on a foreign server). Polls never wipe what is being typed; List keeps the tables. Phones get a pannable map centered on the hub, with the inspector below.
- **Service check.** A pool can connect through each foreign server to the service behind it (xray, sing-box, SSH…) every 1-60 seconds. A server whose tunnel is up but whose service refuses or drops the connection is taken out (Fall/Rise apply), with the reason in the tab and an event.
- **Standby members and connection limits.** A standby member gets traffic only when no other member is healthy and has room, in every mode. A member at its connection limit takes no new connections until it drops below 90% of it; the overflow goes to the others, then to standby members, and when every member is full the pool still serves.
- **Least connections mode.** New connections go to the members with the fewest open connections per unit of weight, counted from the kernel's socket table, re-weighted every 5 checks so the rules do not change every second. Best for long VLESS / VMess / SSH connections.
- **Manual failback.** In failover mode, traffic can stay on the backup after the first server comes back, until you press Fail Back Now (`hashem cluster pool failback PORT`).
- **Open connections per member** in the Cluster tab, in `/metrics` (with pool state, member health and share, linked hubs), and as the input of least connections.
- **Several ports at once:** `443, 8443` or `2000-2005` in New Pool, or `hashem cluster pool add 443,8443`.
- **DNS failover by webhook**, for any DNS provider: the leading hub POSTs the working hubs' IPs (with an optional bearer secret) whenever they change.
- **Disabling a pool no longer restarts its relays**, which then fought over the same public port: the port goes to one tunnel (the lowest id) until the pool is enabled again.
- **Terminal:** `hashem cluster pool set` (mode, service check, failback), `pool failback`, `member set --backup --max-conn`, and the same in the Cluster menu.
- **Cluster lab in CI:** two real frps and a real Backhaul server in a network namespace, with their clients in front of a service in three more: balance, a dead service behind a live tunnel (FRP and Backhaul), a dead tunnel, a standby member and sticky users, with the measured failover times in the job.
- **[Cluster guide](docs/CLUSTER.md)** ([فارسی](docs/CLUSTER.fa.md)): every scenario step by step (active/standby, balance, sticky, latency, standby and overflow, service check, maintenance, several Iran hubs, linked hubs, DNS failover, full mesh), the settings, the timing, the commands, the API and troubleshooting.

### Cluster, rebuilt: pools, linked Iran hubs, DNS failover
The first cluster sent users' traffic straight to the foreign servers' public IPs, outside the tunnel, and its peer hubs only exchanged an unsigned status. It is replaced; `cluster.json` is upgraded by itself (the hub id and linked hubs stay, the old foreign-server list goes, with a note in the cluster's event log).
- **Pools: one Iran port, several foreign servers.** Add the foreign servers in Setup as usual with the same port (two peers may now share a port when it is in a pool), then New Pool. The relays of the pool's tunnels (frps / backhaul-server) listen on a private address (`169.254.77.N` on the `hashem-lb` interface) and kernel DNAT sends each new connection to a working one: no process in the data path, the client's real IP still reaches the relay (PROXY protocol keeps working), and a panel restart or update drops nothing. Modes: **Failover** (priority order), **Balance** (by weight, per connection), **Sticky per user** (each source IP always on the same foreign server, so its exit IP does not change; weighted rendezvous hashing, so only the users of a server that leaves move) and **Lowest latency** (moves only when another server is clearly faster for 10 s). A member can be drained for maintenance. Tunnels whose ports include a pool port join it by themselves; a removed one stays out.
- **One-second health check per foreign server.** A link is out when its control session is gone, or when it stops answering ping on the path the relay really uses (only for links that answer ping; filtered ICMP never takes a working link out). Three failed checks take it out, three good ones put it back (Settings in the tab). frpc's health check (Performance) also takes a single service out. When no member passes, the pool tries every relay that still listens rather than refusing everyone. UDP flows of a server that left are dropped from conntrack so they move at once.
- **Linked Iran hubs.** Show Join Code on one hub, Link a Hub on the other: the hubs exchange a heartbeat every 3 s, signed with the cluster secret (HMAC-SHA256, timestamp and nonce; a replay or another secret gets a plain 404). When every member of a pool is down on one hub, its port is forwarded (DNAT + MASQUERADE, Iran to Iran) to a hub where the same pool works; a hub that forwards itself is never a target, so it cannot loop.
- **DNS failover (Cloudflare).** A record that always lists the Iran hubs that work, so users who connect by name move to a working hub. Only the reachable hub with the lowest id writes it; records that are not a hub's IP are never touched, and a proxied (orange cloud) record is refused.
- **A foreign server can serve several Iran hubs** (`hashem join-hub --bundle ...`, or Cluster on the foreign server's panel): a second frpc / backhaul-client with its own GRE interface, or dialing the hub's public IP when the bundle's GRE addresses are already used. `hashem hubs`, `hashem leave-hub --id N`.
- **New Cluster tab**: pools with where traffic goes now, per-server health, latency and share; the tunnels with their one-second health; linked hubs; DNS failover; health check; the kernel rules; an event log. Pool state changes go to the alert channels (webhook / Telegram). Terminal: the Cluster menu in `hashem`, and `hashem cluster status | pool | member | join-code | add-hub | events | rules`.
- **Tested on a real kernel** (privileged container, iptables nft and legacy): balance, stickiness, failover to another port, pass-through ports, an atomic rules swap and forwarding through a DROP forward policy. Uninstall removes the rules, the interface and the extra-hub units.

### Terminal app, HTTPS certificates, Buy License
- **`hashem` is a terminal app.** Arrow keys (or j/k) move, Enter opens, a number jumps (two digits for 10 and up), Esc, q or Left goes back. Every screen has the same header: role, tunnel up or down, panel running or stopped, license, and the panel address. Each menu remembers its row. The menus follow the panel tabs: Status, Setup, Tunnel, Bagher, Cluster, Performance, Watchdog, Diagnostics, Logs, Backup, Update, Settings, Uninstall. Without a terminal (a pipe, `TERM=dumb`, `HASHEM_PLAIN=1`) the same menus are numbered prompts, and end of input leaves cleanly. Everything is English; the status marks are plain `[OK]` and `[!]` instead of emoji, which broke the alignment in many SSH clients.
- **The terminal asks for Hashem Pro where the panel does.** `hashem perf`, `hashem watchdog`, `hashem doctor` and `hashem backup now|schedule` need the license (the same check as the panel: `gre-panel license check`), and the app's Performance, Watchdog and Diagnostics menus open a page with Activate a license key and Buy a license instead. What keeps applied settings running stays free: the watchdog timer and its tick, `watchdog check`, the Auto Pool tick, `perf apply` and the update's re-apply, `doctor stop-server`, and backup restore, status and key (nobody is locked out of their own data). `hashem perf tcpmux` stays free too: a tcpMux mismatch stops a free FRP tunnel from logging in, and the error tells you to run it. The refusal names https://pdnczone.com.
- **Everything the panel does, from the terminal.** New: `hashem tls status|issue|renew|remove|ip|custom` (the Settings tab's HTTPS card), `hashem settings show|2fa off|terminal on|off|terminal-allow|idle N` (two-factor can be turned off when the phone is lost), `hashem perf proxy-protocol|bandwidth|health-check|backhaul-pool`, and menus for the cluster, backup, update channel and logs. They run the panel's own code through `gre-panel tls` and `gre-panel settings`, then restart only the panel.
- **Fixed in the terminal:** Ctrl+C in a live log quit Hashem instead of going back; the header showed `http://127.0.0.1:7777path/` (a function that did not exist, and no slash); the Performance menu printed its status over and over without clearing; `hashem panel-tls DOMAIN EMAIL` still asked for the email; `hashem license activate` stored any text as the key (it is now checked first, and a bad key never replaces a good one); the license status needed jq; "Refresh system packages" did not refresh them; the script version line was empty.
- **Let's Encrypt in Settings fixed.** certbot is installed when it is missing (apt, dnf, yum or snap) instead of an error; ports 80 and the HTTPS port are opened in ufw or firewalld; a busy port 80 names the program that holds it; the error shows certbot's reason (for example "Timeout during connect (likely firewall problem)") instead of its whole log; the certificate is named after the domain (`--cert-name`), so a second issue no longer lands in `domain-0001` while the panel reads the old one; certbot has a time limit. When DNS does not point here (a CDN, NAT) the panel asks whether to try anyway instead of stopping.
- **Renew and auto-renew follow how the certificate was made.** Renew Now regenerates an IP certificate and runs certbot for Let's Encrypt; a custom certificate cannot be renewed here (the button hides, and the API answers `E-TLS-14`). The hourly auto-renew no longer copies certbot's certificate over a custom one for the same name, nor calls certbot for IP certificates. "Renewed" now says when Let's Encrypt found it not due yet. The card names the kind of certificate.
- **The web Terminal tab stays English and left to right** in the Persian panel.
- **Donate is now Buy License.** The popup and the Settings card sell Hashem Pro and link to the site; the popup never shows once a Pro license is active. The command palette item is "Buy a Hashem Pro license", and the installer's last line points to the license.

### FRP options, PROXY protocol, Watchdog, Benchmark
- **PROXY protocol fixed.** The Edit Peer window on the Iran server had PROXY Protocol, Encryption and Compression switches that only wrote peers.json: these options live in the foreign server's frpc, so nothing changed. They are now set where they apply, in the foreign server's Performance tab (FRP Transport), and Edit Peer says so. The Join form still sets PROXY protocol at setup, and the choice is kept in perf.json, so updates (which re-apply perf.json) never drop it. A PROXY protocol chosen before this release stays as it is until it is changed here. The hints say to turn on acceptProxyProtocol in the Xray inbound first: without it every connection fails.
- **Every FRP proxy option in one place.** FRP Transport on the foreign server: encryption, compression (shown again), TCP multiplexing, PROXY protocol (off, v1, v2), a bandwidth limit per port (`transport.bandwidthLimit`, MB/s, 0 = none) and a health check (frpc closes a port on the Iran server while the local service is down). `perf apply` writes them into every `[[proxies]]` block (PROXY protocol and health check on tcp only), a new setup or an engine switch to FRP writes them too, and applying twice changes nothing. The defaults stay off: on VLESS, Reality and Trojan the first three only cost speed, and PROXY protocol breaks a service that does not expect it.
- **Watchdog: Backhaul without GRE was always "down"** on the Iran server: the check pinged a GRE peer that does not exist, which meant false Telegram alerts and, with auto-restart on, a restart loop. A healthy Backhaul session now counts on both sides, hubs whose tunnels are all added peers (`backhaul-server-N`) are checked, and the detail line says "Backhaul session up" instead of an empty GRE ping.
- **Watchdog and Benchmark are Hashem Pro** (`watchdog`, `benchmark`; every Bagher / Pro key opens them). Locked: the tabs, `/api/watchdog` (with backup download) and `/api/benchmark`. A watchdog that already runs keeps its alerts, backups, schedules, Auto Pool and dial watch without a license. Both tabs show the lock in the sidebar.
- **Buy License** in the license window and in Settings opens the Hashem site.

### Performance tab
- **Performance is Hashem Pro** (`performance`; every Bagher / Pro key opens it, no new key). Locked: the tab and `/api/perf`. Settings already applied keep working without a license: Auto Pool keeps sizing the pool from the watchdog, and an update still re-applies perf.json.
- **A lock marks every tab that needs a license** in the sidebar and the phone menu: Performance, Diagnostics and Cluster (Hashem Pro), and Sentinel (its own add-on). It hides once the key opens the tab. The license is now read right after sign-in, so the locks are right from the first page.
- **Backhaul connection pool.** A Backhaul server had nothing to tune here. The new card sets `connection_pool` on the foreign server (1 to 64, default 8): the panel rewrites that one line in the running client config and restarts `backhaul-client` only when it changed. The value is kept in perf.json (`backhaul_pool`), so a Backhaul tunnel set up later, from the panel or `hashem.sh`, is written with it. On the Iran server the card says to set it on the foreign server.
- **Only the cards of this server's engine show**: FRP Transport and Auto Pool on FRP servers, the Backhaul pool on Backhaul servers, neither before a tunnel exists. The overview follows the engine too.
- **Carrier moved to the Tunnel tab.** Direct GRE or WSS is how the tunnel gets through, not a speed setting, so it stays free and sits with the tunnel.
- **Removed:** the Proxy Compression switch (encrypted traffic such as VLESS, Reality and Trojan does not compress, so it only cost CPU; it still shows while it is on, so it can be turned off) and the Save Without Restart button (Apply & Restart Tunnels does the job; the change waits marked Unsaved until then).

### Hashem Pro
- **The Path Test, Backhaul and Diagnostics are Hashem Pro**, next to Bagher. Locked: starting or joining a path test (panel and `gre-panel pathtest`), setting up a Backhaul tunnel with or without GRE (Setup, switching the engine to Backhaul, and `hashem backhaul` / `setup-backhaul-*` / `setup-gre-backhaul-*` / `add-backhaul-peer` from the shell, which ask the panel binary: `gre-panel license check backhaul`), and the Diagnostics tab and `/api/doctor`. Each shows PRO and opens the license window naming the feature. GRE + FRP stays free.
- **No new key for existing customers.** Every license that unlocks Bagher (`bagher`, `frp_ssh`, `*`, `all`, or no feature list) unlocks every Pro feature, including ones added after it was issued; a key may also name `pathtest`, `backhaul` or `diagnostics` alone. Sentinel and Cluster keys stay separate add-ons. `/api/license` lists what the key opens (`pro_features`), and Settings shows it.
- **Running tunnels are never taken away.** A Backhaul tunnel that already runs keeps running, restarting, being repaired by the watchdog and moving between GRE and the public IP without a license; only a new setup needs it.
- **The license survives updates.** An update replaces only the binary; the key stays in `/etc/gre-panel/license.key`, `/etc/hashem/license.key` and `panel.json`, and the new binary loads it at start. A new test activates a Bagher-only key, then starts the panel again the way an update does (also with `license.key` deleted and the key only in `panel.json`): every Pro feature is open each time with nothing entered again.

### Path test before any tunnel
- **Which transports get through, before you build a tunnel.** New card at the top of the Benchmark tab. On the Iran server press Start Test: for a few minutes (10 by default) it runs throwaway servers for every transport and shows a code. Paste the code on the foreign server's Benchmark tab: it dials all of them with the real cores, the same way a tunnel would. Both panels then show one table, each row Works / Blocked with latency and speed: plain TCP and UDP, GRE (protocol 47), SSH from Iran to the foreign server (Bagher), FRP `tcp`, `websocket`, `wss`, `kcp`, `quic` and Backhaul `tcp`, `tcpmux`, `ws`, `wss`, `wsmux`, `wssmux`, `udp`. A row only says Works when data pushed from Iran came back byte-exact through that transport; a port that merely accepts is not enough. Nothing stays behind: the processes run under `timeout`, the test GRE interface (`hpt0`, keyed, so it does not touch a real GRE tunnel) and any ufw openings are removed at the end. Missing cores are downloaded once (`hashem download-cores`).
- **Safe next to a running tunnel.** Left empty, the first port is the first free block from 41000, so a tunnel already on those ports is never touched (a port you enter that is taken is refused with the reason). The test's GRE interface `hpt0` is keyed, so it lives beside the tunnel's GRE to the same server; the carrier switch and the diagnostics' GRE lookup in `hashem.sh` skip it. A ufw rule that existed before the test is kept when the test ends. The Iran side fills in the foreign IP from the running tunnel.
- Ports: the first port and the next 10, TCP and UDP, on the Iran server. Enter your real tunnel's port to test that one.
- Also from the shell: `gre-panel pathtest serve` on Iran, `gre-panel pathtest join CODE` on the foreign server; both print the table when every check has an answer.
- Checked in a new lab that runs in CI (`tests/test_pathtest_lab.sh`, real FRP v0.71.0 and Backhaul v0.7.2 in two network namespaces): with an open path all 16 checks work and every TCP transport gets a speed; with UDP, GRE and one port dropped towards Iran exactly those checks say Blocked and the rest still work; next to a live GRE + Backhaul tunnel on port 41000 the test moves to 41040 by itself, all 16 checks work and the tunnel carries data every half second all through the test without one miss; nothing is left running afterwards.

### All tunnels in one place
- **Bagher moved into Setup and Tunnel.** It had its own tab with its own role buttons, forms and status boxes. Now it is the third engine in Setup (GRE + FRP, Backhaul, Bagher): the Iran side fills in the foreign IP and ports (SSH port, user, pool and internal FRP port under a fold) and gets the bundle in the same box as the other engines; the foreign side pastes the `BAGHER:` bundle into the same bundle field as `hsh1_`/`bh1_`/`gh1_`. The Tunnel tab's Bagher card runs it: start, stop, copy bundle, quick edit, clear DNAT conflicts, remove. Old links to the Bagher tab and the Benchmark's Bagher carrier open Setup with Bagher picked. Without a license the engine shows PRO and a note with an Activate button; the license window opens on Apply, and closing it no longer sends you to the Dashboard.
- **Backhaul is one engine.** "GRE + Backhaul" and "Backhaul (No-GRE)" were two engines that only differ by the GRE underneath. Setup now has one Backhaul with "Run Backhaul over GRE? With GRE / Without GRE", and the script's Backhaul menu has one Iran setup that asks the same question. The same names everywhere: GRE + FRP, Backhaul (with GRE), Backhaul (no GRE), Bagher.
- The foreign side of Setup asks for the route to Iran (Auto, GRE only, public IP only) when the bundle uses GRE, and `hashem backhaul` has a route item.
- Switching the engine in Setup starts from that engine's own transport (Backhaul came up on `tcp` after FRP instead of `tcpmux`).

### Route to the Iran hub
- **Back to GRE by itself.** In auto mode the watchdog moved a foreign client to the hub's public IP when GRE died, but never back: the client stayed on the public IP until someone ran `hashem dial auto`. Now, after GRE carries the control port for 5 checks in a row (one a minute; ping alone is not enough, some paths pass ICMP and drop TCP), the client moves back to GRE. If it cannot connect over GRE, it returns to the public IP and waits 30 minutes before trying again, so a half-working GRE does not make the tunnel flap. UDP transports (Backhaul `udp`, FRP `kcp`/`quic`) are judged by ping.
- A Backhaul setup without GRE removes the route state an earlier GRE setup left, so the watchdog does not chase a GRE address that no longer exists.
- Checked in a new lab that runs in CI (`tests/test_tunnel_combos_lab.sh`, real Backhaul v0.7.2 and FRP v0.71.0 in two network namespaces with GRE): all 7 Backhaul transports and UDP over `tcp`, with GRE and without GRE (GRE dropped), link and data; GRE blocked at setup goes to the public IP, GRE back returns to GRE after the 5th check with data over GRE, GRE dead goes public again; the same for GRE + FRP.

### Backhaul
- **One Backhaul, inside Hashem.** The separate `hashem-backhaul.sh` ("Modified Backhaul v2.0.0-hotfix8") is gone. It wrote the sectioned v2 config, but Hashem installs upstream Backhaul v0.7.2, which stops with `neither server nor client configuration is properly set`; none of its tunnels could start. Its IPX, ICMP, TUN, anytls and xtcpmux transports need the paid Backhaul Premium core, which Hashem never shipped. `hashem backhaul` (also from the Tunnel and Quick Setup menus, and the old `hashem modified-backhaul`) now opens Hashem's own Backhaul menu: set up Iran with or without GRE, join a foreign server from a bundle, status with the real link state, logs (tokens hidden), restart, and the bundle for the foreign server.
- **Old tunnels move in by themselves.** `hashem backhaul-migrate`, which the panel also runs once at start, turns each `backhaul-iranN` / `backhaul-kharejN` from the old script into Hashem's `backhaul-server` / `backhaul-client` with the same port, transport, token and ports, so the panel, watchdog, backup and uninstall see it. A tunnel on a transport the core lacks is retired with a notice; its config is kept in `/etc/backhaul/legacy`. A tunnel whose core really is v2.x is left alone.
- **More than one port from the menu works.** The menu wrote `"443 2083"` as one entry, and the core refused to start. Ports may now be separated by commas or spaces everywhere.
- **The port forms the core accepts:** `443`, `10000-10050`, `2083=8443`, `10000-10050=443`, with an optional `IP:` on either side, in the menu, CLI and panel. `10000-10050:443` (from Backhaul's README, rejected by the core) is rewritten to `10000-10050=443`.
- **UDP.** New `udp` transport (UDP only), and "Also forward UDP on these ports" (`--udp`) for the `tcp` transport in the menu, CLI and Setup tab. Checked on the real core: `accept_udp` works only with `tcp`.
- An unknown transport is refused before anything changes (it used to produce a server that never started), the menu offers a numbered list instead of free text, and `add-backhaul-peer --bundle` uses the bundle's transport instead of always `tcpmux`.

### GRE + Backhaul setup
- **Replacing a tunnel stops the old engine.** No setup stopped the other engine's services: after setting up GRE + Backhaul over GRE + FRP (or the other way round), `frps`/`frpc` kept running next to Backhaul on the same ports, the panel went on showing FRP, and Optimize restarted FRP from its old config. Every setup now stops and removes the other main relay (its config was already backed up). Extra peers stay. Backhaul without GRE also removes the old main GRE interface, which made the panel report GRE + Backhaul.
- **The foreign summary says what really happened.** It reported "connected" as soon as the service started, and always named the GRE address. It now waits up to 15 s for the control channel and shows the address it dialled (GRE, or the public IP when GRE does not answer). A wrong token or transport now fails the setup with the reason, and an Iran side that does not answer yet is a warning. Same for Backhaul without GRE.
- **New `E-BH-04`: transport mismatch.** With `tcp` on one side and `tcpmux` on the other (or `ws`/`wsmux`), the control channel comes up but no connection works. Diagnostics, the log view and the watchdog now recognise the core's lines for it instead of calling the link healthy.
- Checked in a GRE lab that now runs in CI (`tests/test_gre_backhaul_lab.sh`: two network namespaces, real GRE with MTU 1380, Backhaul v0.7.2): the foreign side picks the GRE address, 1 MiB arrives byte-exact, it falls back to the public IP when GRE is blocked, and the failures above are reported as described.

## v2.3.6 — 2026-10-18

Audit fixes, a Persian UI, a redesigned dashboard, and working Bagher, Diagnostics and engine switch. Update both servers.

The release was rebuilt the same day with the Dashboard, Performance, Setup, Update and Diagnostics changes below; a server that installed the first v2.3.6 build gets them with `hashem update` on the server (the Update tab sees the same version number and offers nothing).

### Diagnostics
- **Quick Repair fixes the MTU it finds.** Diagnostics reported "Packets of 1380 bytes do not cross the tunnel" but left the fix to the user, and even a manual fix did not last: `hashem.sh` set MTU 1380 and MSS 1340 again on every tunnel restart, carrier switch and Optimize. Quick Repair now saves the measured size in `/etc/gre-panel/gre_mtu`, lowers the GRE interfaces to it and replaces the larger MSS clamps with MTU − 40. `hashem.sh` honours that file wherever it sets the MTU or the clamp, the panel re-checks it every minute (for an older `hashem.sh`), and the Network Stack card shows the held value. Removing the tunnel clears it.

### Update tab
- **Automatic rollback that actually happens.** The old binary was kept as `.bak`, but nothing put it back if the new version did not start, so the panel stayed down (the confirm dialog promised a rollback). Now a short-lived systemd unit outside the panel's own service waits 60 s after an update; if the new binary has not started listening by then, it restores the previous one and restarts the panel. The tab then says which version failed and that it went back, and the error log records it (`E-UPDATE-09`).
- **Check Now works.** On an up-to-date panel the Check button was disabled, so it could never be pressed. It now asks GitHub again instead of answering from the 10-minute cache (at most every 30 s), and a failed check no longer retries every 5 s forever.
- **The page waits for the new version.** It reloaded as soon as `/api/health` answered, which the old panel often did before restarting, so the page came back on the old version. It now waits until the version changes and shows the steps: download and verify, restart, reload.
- **What's New:** release notes for every version between the installed and the latest one.
- **Other server:** shows the linked server's panel version and says when the two differ (peers now report their version).
- Installed and available versions side by side, last-checked time, release dates in the version list, the installed version cannot be "reinstalled" from it, and older versions moved under "Install a specific version". Fully translated to Persian.

### Setup tab
- **A foreign server could not join an Iran server set up with KCP, QUIC, WebSocket or WSS.** That bundle has eight parts (`…_fou443-55555_tr-kcp`) and the Setup form refused anything over seven. It now reads the transport too, shows it, and locks the FRP transport list to it (the server applied the bundle's transport anyway, whatever the list said).
- **Add Another Server Instead** (shown when the form is locked) did nothing; it now jumps to the add-server form.
- Joining from a foreign server that already has a tunnel asks before replacing it (it replaced it silently).
- Encryption and compression chosen while joining are saved to the performance settings too. Before, the Performance tab showed them as not applied and the next update removed them from frpc.
- The public IP lookup asks over IPv4 only: on a dual-stack server behind NAT it could fill in the IPv6 address, which GRE and the bundles cannot use.
- A new server's suggested control port and GRE pair skip the ones already in use (it suggested 7000 next to a tunnel on 7000), and the form clears after adding so the next suggestion is fresh. The added server's bundle has a Copy button.
- After an Iran setup the form locks right away instead of offering Apply again. The bundle info no longer turns later error messages blue, options a Backhaul bundle does not use are hidden, the diagram follows the chosen engine, the panel no longer calls `/api/setup` on every 15-second refresh, and plain TCP is no longer labelled "Multiplexed".

### Performance tab
- **Says what applies here.** On a server with no tunnel or with Backhaul, the FRP settings are greyed out with a note instead of offering an Apply that fails. On the Iran server, encryption and compression are greyed out: frps ignores them, they are set on the foreign servers. A hub with only numbered `frps-N.toml` files is now recognised as the Iran server.
- **New Network Stack card:** live congestion control and queue, socket buffers, connection-tracking use (warns at 70 % full), GRE MTU, MSS clamp and whether the settings survive a reboot, with Optimize Network and Restore right there.
- **FRP transport:** an "Unsaved changes" marker, Save is disabled until something changes, the top Apply button only shows when the running config differs, and the multiplexing line reads "In the running config: On / Off / mixed".
- **Auto Pool:** decisions in words (Scaled up, Waiting, …), last check time, and manual pool sizes are checked as you type. The API now refuses out-of-range values (pool 2–1000, max 10–2000) instead of ignoring them silently.
- **Carrier card:** the leftover FOU wording and fake "Manual / Auto Failover OFF" box are gone. It shows the active carrier, the ping to the other server ("No tunnel" instead of "Packet Loss / Link Down" when there is no GRE interface) and the WSS state. Switch Carrier asks first and is disabled until you pick a different carrier.
- **WSS settings:** a new port now moves the active carrier and Cycle to that port (they kept the old one), an empty SNI clears it, the saved SNI is shown, the port is validated, and the response no longer includes the WSS auth token.
- Fully translated to Persian; numbers and ports keep their order in RTL.

### Dashboard

- **Status hero:** one card answers "is the tunnel up": Healthy / Degraded / Down / Not set up, the first reason when it is not healthy, this server ⇄ the other server with their IPs and the engine chips (GRE, FRP, Backhaul, Bagher; GRE is not shown as a fault on engines that do not use it), and latency rated Good / Fair / High instead of always "Optimal".
- **Live traffic:** download and upload rates are the numbers; the lifetime total is a footnote. A separate Connections card shows the current count and the peak over the chart range.
- **Charts:** colors come from the theme tokens and match the legend (the connections legend was violet on a green line). A stopped tunnel greys the history instead of drawing it red. The axis uses round values in one unit (20 / 15 / 10 MB/s, not 18.6 GB/s and 512 KB/s), and rescales at once after a spike. The connections chart says what it counts: established TCP/UDP connections on the server.
- **Details:** no green "Stable / Zero Drops" and red "Down" before anything is set up; GRE and engine cards appear only when they exist; Role shows Iran/Foreign server (it never matched before); failover reads Automatic / Manual; times are local.
- **System:** CPU, RAM and disk as ring gauges colored by load, with uptime.
- **Tunnels table** for multi-peer hubs: status, foreign IP, engine, ports, ping and traffic per peer; a row opens its card in the Tunnel tab.
- Layout follows the space the dashboard has (container queries), so the activity side panel no longer squeezes it; works at 375px and in RTL.
- **Donate popup** now appears on the first visit after install ("Thanks for installing Hashem"), not only after a tunnel has been healthy, then every 7 days while the tunnel is healthy (30 days after "Don't remind me", 90 after Donate). It and the Settings/palette links point to pdnczone.com; the installer's final screen prints the link too.

### Upgrade notes (this release)
- **Bagher:** after updating, re-apply the bundle from the Bagher tab on the foreign server once. Its frpc config is only rewritten then (the old one made frpc exit at start). The Iran key line in `authorized_keys` is tightened automatically when the panel starts; other keys are not touched.
- **iPerf3** (Diagnostics) now listens on the GRE address only, not on every address.
- **Switch Engine** from the Iran server switches the linked foreign server too and says whether it did.

### Bagher, Diagnostics and Tunnel tab
- Bagher carried no data: the generated frpc config had an frps-only field, so frpc exited on start. Tested end to end in a three-namespace lab (`tests/test_bagher_lab.sh`, now in CI).
- Security: the Iran key could run commands as root on the foreign server and open forwards to any local service there. It is now limited to its one reverse forward.
- Live engine switch always failed with `invalid engine ""` (request field name mismatch). The foreign side is now told and waited for (40 s), and the result is shown.
- Diagnostics: no more false "MTU fragmented" on every GRE server (it probed 1420/1400 on a 1380 interface); ping now runs inside the tunnel and, separately, to the peer's public IP; Backhaul and Bagher servers are judged by their own engine instead of scoring 20/100; issues and their fixes no longer drift apart; Quick Repair adds the installer's MSS rule and restarts a stopped engine.
- Tunnel tab: Restart on Backhaul servers restarted a non-existent frps; Copy Bundle never showed; GRE cards on GRE-less servers; Bagher shown as active when only enabled; carrier and engine switches now ask first; Restore shows whenever a backup exists.
- Dashboard: throughput chart spikes when the traffic source changed; Details values overflowing their cards; Diagnostics showing login errors as tunnel errors. Live Activity Stream is a structured event feed. Browser tab icon and a premium tier mark.

### Design review (Apple HIG) and Persian UI

Review of the panel UI against Apple's Human Interface Guidelines, then fixes in seven phases.

#### Upgrade notes
- **FA mode is now Persian.** It used to switch the layout to right-to-left but keep English text. Switching language reloads the page.
- **Theme follows the system** until you pick one with the theme button.
- Before a tunnel is set up the dashboard and Diagnostics show a neutral "Not set up" state instead of red errors.

#### Fixed
- Contrast: white text on the default blue was 3.6:1, light-theme status colors 2.3–3.7:1, several badges and the login button below 4.5:1. Every tab now passes 4.5:1 in both themes.
- A Bagher button referenced a function that did not exist; the error stopped `app.js` during load, so Sentinel, Cluster, license and later handlers never initialised. Two more missing handlers defined.
- Six dialogs ignored Escape and did not keep keyboard focus; all nine now do.
- Performance, Settings and Benchmark scrolled sideways on phones; the light-theme chart tooltip was unreadable; the login page stayed dark in the light theme; undefined CSS variables rendered square corners and missing borders; the Diagnostics repair button could not be hidden.
- Benchmark recommended a carrier that never answered (0/100, 100% loss); it now says no carrier answered and what to check.

#### Changed
- Design tokens for every color (about 500 hard-coded colors replaced), 12px text floor, tabular figures, quieter depth (no glows or hover lifts), one primary button per card, Title Case buttons.
- Emoji replaced by an SVG icon set; 470 inline styles moved to utility classes; 26 fields gained accessible labels.
- Topbar link strip: this server ⇄ the other side · engine · latency, with one live dot.

### Audit fixes (docs/audit/BUG_REPORT_2026-10-17.md)

Fixes for the 61 findings of the 2026-10-17 code audit, plus the Sentinel addon. IDs (C1, H4, …) refer to the report.

#### Upgrade notes (behaviour changes)
- **Reverse proxy on the same server (nginx/Caddy):** loopback is no longer trusted for `X-Forwarded-For` by default. Add `Environment=TRUSTED_PROXY_IPS=127.0.0.1` to `gre-panel` (`systemctl edit gre-panel`), or every visitor is seen as 127.0.0.1. The generated proxy configs say so.
- **Peer Link** works best with both servers updated: the peer API is now also served at the fixed prefix `/_hp` (peer secret only; bare 404 otherwise). An old peer is still reached when its full panel URL (with its base path) is entered as Peer URL.
- **Updates and installs fail closed** when `checksums.txt` cannot be fetched from github.com itself; set `GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1` to accept the risk.
- **Connectivity Rescue** no longer activates on its own; it shows the banner, and auto-activation is a separate opt-in toggle.
- **`hashem watchdog off`** turns off alerts only; the `hashem-watchdog` timer keeps running scheduled backups, scheduled restarts and Auto-Pool.
- Editing an FRP peer's ports on the Iran server no longer touches `frps-N.toml`; apply the ports on the foreign server too.
- The benchmark reports KCP/QUIC as "Not measured" and never recommends them; Apply refuses Backhaul/Bagher (use Switch Engine / the Bagher page).
- The peer limit is 10 everywhere (`GRE_MAX_PEERS` overrides it in the panel and in `hashem.sh`).

#### Security
- 2FA, terminal and TLS settings were wiped from `panel.json` on every restart of a licensed panel (C1).
- The stored password hash was accepted as the password (C2).
- Peer-supplied SSH keys could add an unrestricted root key or delete all root keys (C4, L18).
- License deactivation did not stick (H10); `X-Forwarded-For` via loopback bypassed the login lockout and terminal allowlist (H11).
- Downloads: checksum manifest only from GitHub, verified install in `hashem.sh`, no mirrors for unverifiable files (H12).
- WSS carrier refuses to run without a token (M12); revpath firewall fix limited to the peer IP (M10); token files are 0600 (M15); inline handlers can no longer be broken out of (L10, L11).
- Backup encryption key can be exported (`hashem backup key`, panel with password re-check) (M6).

#### Fixed
- Panel crash `concurrent map iteration and map write` in the cluster code (C3).
- Peer Link reported "Connected" while every call landed on the login page (H1); status writes no longer clobber settings (M13).
- frpc restarted every minute by two competing Auto-Pool controllers (H2); editing Iran peer ports broke frps (H3).
- Switch Engine: real ports only, GRE inner address, kcp/quic listeners, Backhaul v2 schema, health check and rollback (H4).
- Web terminal closed after 30 s without output (H5); installer killed after 60 s (H7); `add-peer --frp-transport` rejected (H8).
- Benchmark faked UDP/loopback results and Apply could leave the two ends on different carriers (H9, L13, L14).
- Let's Encrypt certificate is renewed and reloaded without dropping the HTTPS connection (M7).
- `hashem cluster revert`, `panel-port|user|path`, `setup-foreign --bundle bh1_/gh1_`, `install_panel` stop/overwrite order, update restarting every tunnel, `fuser -k`, removal of unrelated tunnels, ephemeral port clashes, foreign control-port check (M1–M5, M18–M21).
- Private/CGNAT address reported as the public IP (M8); 5-second snapshot running ssh-keygen and IP lookups (M9); Doctor on GRE-less servers (M11); per-proxy options lost on port edits (M14); cluster UI fields (M16); bundles with default GRE IPs (M22).
- Plus L1–L9, L12, L15–L17, L19–L23 (error codes, telegram settings, backup dir, alerts after re-enable, LimitNOFILE source, fleet history, release-list caching, …).
- **Sentinel addon:** install/start/stop/uninstall errors are reported, the chosen port is honoured, concurrent installs are refused, credentials and URL are correct.

## v1.3.3 — downgrade list covers every release

### Changed
- The **Install a specific version (downgrade)** picker (`GET /api/releases`) now lists every published release of the channel, not just the newest 20. The panel pages the GitHub API (100 per page, up to 1000 releases).

## v1.3.2 — downgrade to any of the last 20 releases

### Added
- **Install a specific version from the Update tab** (`Install a specific version (downgrade)` picker, backed by `GET /api/releases`): choose any of the last 20 releases of the active channel and install it, newer or older. Downgrades keep the same safety as updates (SHA256 `checksums.txt` verification, `panel.json` preserved, automatic rollback on failure).
- `POST /api/update {"tag":"v1.1.0"}` now installs that exact release even if it is older than the running build; without a tag the behaviour is unchanged (newest of the channel).
- CLI `hashem update [tag]` (e.g. `hashem update v1.1.0`, `hashem update panel-r140`): validates the tag, then runs the normal update flow pinned to it. Plain `hashem update` still follows the channel's newest.

## v1.3.1 — rescue card always visible

### Fixed
- **Connectivity Rescue card now always shown** on the Tunnel tab. It was hidden until a one-way block was detected, so the Iran hub (the reachable/entry side) had no way to open **Join with code** and paste an `hrc1_…` rescue code.

## v1.3.0 — panel access control

### Added
- **Panel access settings** (Settings card + `GET/POST /api/access` + CLI `hashem panel-port|panel-user|panel-path`): change the HTTP port (1-65535, tunnel/reserved-port conflict checks), login username, and URL base path. Current password required; response carries the new URL and the UI redirects after `gre-panel` restarts. Tunnels untouched.
- **Custom SSL certificate install** (Settings + `POST /api/tls/custom` + `hashem panel-tls-custom <cert> <key>`): paste PEM, upload both files (multipart), or point at server paths. Pair validated with `tls.X509KeyPair` before anything is written; atomic backup/rollback; HTTPS reloads in-process.
- **Self-signed HTTPS on the server IP** (Settings + `POST /api/tls/ip` + `hashem panel-tls-ip [IP]`): persistent local CA (10 years) signs an 825-day server cert with the IP as SAN. `GET /api/tls/ip/ca` downloads the CA to install once in browser/OS. Regenerate rotates only the server cert so trust survives.

## v1.2.0 — traffic that stays

### Added
- **Per-server traffic ledger kept 7 days on disk** (`traffic_peers.json`): one point per minute for the hub total, the main tunnel and every foreign-server peer, plus per-day totals. It survives panel restarts, updates, crashes and reboots.
- `GET /api/traffic/usage?range=1h|6h|24h|7d` (admin session) and a **Traffic usage** card on the Tunnel tab: hub total, a 7-day bar chart and a per-server received/sent table.

### Fixed
- Traffic no longer disappears when the kernel counters restart. `/proc/net/dev` counters go back to zero when a GRE interface is recreated, a tunnel is removed and re-added, or the host reboots; the ledger stores per-interval deltas, treats a lower reading as a counter reset, and keeps its baseline across a gap so a returning interface does not produce a spike.
- Peers are keyed by id, so renaming a peer keeps its history.
- systemd log spam `Got notification message from PID n, but reception only permitted for main PID`: child processes (ping, ip, ss, systemctl) inherited `NOTIFY_SOCKET`. It is now removed from the panel's environment at start.

### Documentation
- Added `README.fa.md` (the language link in the README was broken), a Requirements section, an engine comparison, Troubleshooting, an Uninstall-and-your-data section and Known limitations.
- New guides: `docs/ENGINES.md`, `docs/TROUBLESHOOTING.md`; generated references `docs/API.md` (every route, its auth) and `docs/ERROR_CODES.md` (every `E-…` code), produced by `tools/gen_docs.py`; CI fails if they drift from the code.
- Added `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue forms and a pull request template.
- README: removed the dashboard screenshots, kept the architecture diagrams; documented installing with a pinned `HASHEM_SHA256`; password storage now described correctly as argon2id (README and SECURITY.md said SHA-256).
- Moved `AUDIT_REPORT.md` and `AUDIT_CHECKLIST.md` to `docs/audit/` and `CLAUDE.md` to `docs/dev/DEVELOPMENT.md`; the repository root now holds only the project files.

## v1.1.0 (2026-10-11) — plan r24 (docs/PLAN_IMPROVEMENTS_R24.md)

### Correctness
- Engine switch checks the binary and systemd unit **before** stopping anything, reports write/restart errors instead of "configured and started", and writes configs 0600.
- Backhaul config is read with a real TOML scanner (IPv6, comments, quoted `=`/`#`, multi-line arrays, sectioned dialect).
- Per-peer `backhaul-server-N` units are recognised.
- Doctor understands Backhaul failures (`E-BH-01..03`); the watchdog judges Backhaul by its control-channel session, not unit state.
- Panel logs mask tokens and passwords.

### Security
- Escalating login lockout, audit of every mutating API call, `GET /api/audit`, log rotation.
- Optional TOTP 2FA with recovery codes; optional idle session timeout.
- Terminal: password/2FA re-auth with a single-use ticket, IP allowlist.
- `install.sh` verifies the script (canonical source, mirror quorum, or pinned sha256).

### Operations
- Webhook/Telegram alerts on state change only; 24 h link history + graph; optional Prometheus `/metrics`.
- Backups cover all configs; safer restore with pre-restore safety copy.
- Carrier advisor (advice only), free-port and SNI suggestions.

### Added after the first r24 pass
- Host alerts for disk, RAM and panel TLS-certificate expiry, through the same state-change alert path (baseline tick, hysteresis, per-link gap).
- Link history now survives a panel restart (`history.json`, flushed on SIGTERM; a link must be missing 10 min before its history is dropped).
- Graceful shutdown on SIGTERM/SIGINT.

### Fixed
- **systemd watchdog kill loop**: units carried `WatchdogSec=30` while the installed panel binary predated the heartbeat, so systemd killed it every 30 s. `hashem.sh` now enables the watchdog only for a binary that implements sd_notify, and removes it otherwise.
- `setup.go` split into `setup.go`, `setup_bundle.go`, `setup_ports.go`, `setup_conf.go`, `peers_edit.go` (no code changes; all 51 declarations verified identical).
- Whole tree is gofmt-clean and CI enforces it; Backhaul e2e and GRE reverse-path labs run in CI on every push and weekly.

### Maintenance
- New `ci.yml` (vet, build, `go test -race`, gofmt on changed files, shell tests); fixed two data races found by `-race`.
- UI script moved from `index.html` to `app.js`; `spoof_test.py` moved to `tools/`.

## v1.0.0 (2026-10-10) — first stable-channel release

### Added
- FRP transports `tcp`, `kcp`, `quic`, `websocket`, `wss` with payload encryption, compression and PROXY Protocol v2; Persian UI with RTL layout; Fleet health and topology map.
- Update channels `stable` / `dev`: pick, upgrade or downgrade to any of the last 20 releases; `hashem update-channel`.
- Auto Pool: frpc `poolCount` / frps `maxPoolCount` sized from pool-full errors, load and RAM (on by default).
- Reverse-path auto-fix engine (dry-run by default, snapshot / apply / re-probe / rollback), per-tunnel health checks (PASS / FAIL / UNREACHABLE), multi-signal link health (session > TCP > ICMP) with debounce.
- Dial over the Iran hub's public IP when GRE is dead (`hashem dial`); hub-and-spoke topology view with the main tunnel as a plain spoke.
- TCP multiplexing toggle in the Performance tab and `hashem perf tcpmux` (off by default); `/api/selfstats`, in-process load lab, RAM-scaled unit limits and sd_notify watchdog.
- Connectivity Rescue: detect one-way TCP blocks and reverse the dial direction.

### Security
- Fail-closed SHA-256 verification of updates; CI publishes `checksums.txt` (M-01).
- WSS carrier rejects browser origins, constant-time token compare (M-02).
- argon2id password hashing with transparent upgrade of legacy hashes; random session ids (M-03).
- Security headers, server timeouts, request body limit, peer TLS pinning (TOFU).

### Fixed
- Removed obsolete `hashem-monitor` / `hashem-webui` units that crash-looped on old installs (H-01).

### Removed
- Chaff, DPI Shield and the FOU carrier.

## v0.71.0 and v0.7.2 (2026-10-07)

- Release builds bundling FRP `0.71.0` and Backhaul `0.7.2` respectively; the only change between them is the release signature text.
- Backhaul integration, live engine switcher, carrier switching made strictly manual, watchdog `auto_restart` default off.

## v0.1.3 (2026-09-30)

- Fixed the traffic chart reset; added a live speed KPI.

## v0.1.2 (2026-09-30)

- Fixed GRE routing instability when foreign servers share an IP; fixed bundle token parsing; peer limit raised to 10.

## v0.1.1 (2026-09-29)

- Performance overhaul: ping reduced from about 200 ms to 100 ms.

## v0.1.0 (2026-09-29)

- Simplified the installation flow; credentials are shown at the end of install.
