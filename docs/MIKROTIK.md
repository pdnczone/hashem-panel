# MikroTik links

Create a link on the Hashem server the router will contact. The panel requires
Pro for changes and script export. Each IPv4 link has its own /30 from 10.78.0.0/16,
a Linux interface and a systemd unit named `hashem-mt-<id>.service`. Install
iproute2, iptables (including ip6tables for AmneziaWG on dual-stack hosts)
and the kernel support for your protocol. Startup enables IPv4 forwarding.
Stopping the link removes its own rules and leaves shared forwarding enabled.

## Choose a path

* **A · Via Iran** — Create on the Iran server. Select any Hashem tunnel that can route the selected address families.
  Linux routes packets from the router interface through the foreign inner
  IPv4 gateway. The foreign host must already forward and masquerade that
  traffic to the Internet. A port relay alone cannot do this. Bring up the
  carrier first and restart the link if the carrier interface is recreated.
* **B · Direct foreign** — Create on the foreign server. Linux uses its normal
  outbound routing. An endpoint override changes where the router connects.
  It does not provision a different server.

## Choose a protocol

| Protocol | Router | Requirements |
| --- | --- | --- |
| WireGuard | RouterOS 7 | Install wireguard-tools on Linux and allow the selected UDP port. |
| AmneziaWG | RouterOS 7 with containers | Install wireguard-tools and awg-proxy on Linux. Missing proxy leaves a new link paused. |
| SSTP | RouterOS 7 | TCP 443 or custom. The script imports the supplied CA. Enable server verification before use. |
| L2TP/IPsec | RouterOS 7 | UDP 500, 4500 and 1701. Match the IPsec PSK and require IPsec on the server. |
| OpenVPN | RouterOS 7 | TCP 1194 by default or UDP. Match AES-256-GCM and SHA-256 on both ends. |
| PPTP | RouterOS 7 | TCP 1723 and GRE. Weak legacy security. Avoid on untrusted networks. |
| PPPoE | RouterOS 7 | Use a shared Layer 2 network or EoIP over public IPv4. |
| EoIP | RouterOS 7 | Public IPv4 pair, GRE and matching tunnel ID from 1 to 65535. |
| 6to4 | RouterOS 7 | Public IPv4 pair and IP protocol 41. Carries IPv6 only. |
| IPv6 (GRE6) | RouterOS 7 | Public IPv6 pair and GRE. Carries IPv4 and IPv6. |
| GRE | RouterOS 6 or 7 | Public IPv4 on both ends and IP protocol 47. |
| IPIP | RouterOS 6 or 7 | Public IPv4 on both ends and IP protocol 4. |

GRE, GRE6, 6to4, EoIP and IPIP provide no encryption or peer authentication. Restrict the outer
protocol to the peer at the perimeter. Their status reflects received packets
since interface creation. WireGuard status uses a handshake within 180 seconds.

AmneziaWG uses [awg-proxy](https://github.com/timbrs/amneziawg-mikrotik-c)
on both ends. Review the image and registry before import. On supported
ARM, ARM64 or x86 hardware install the matching container package and enable
`/system/device-mode/update container=yes` with physical confirmation.
Reserve 172.17.0.0/30 for one proxy per router, check disk1 and registry access,
and adapt the storage path or image tag if needed. The generated container
uses the upstream latest image. Check container status after import.

### Client setup

For PPPoE leave the router public IP blank to use the chosen physical or VLAN
interface (default `ether1`). Supplying a public IPv4 creates `hashem-mt<ID>-l2`
instead. Reserve a unique EoIP ID per peer pair. The default is 100 plus the
link ID. Choose an explicit ID if this exceeds 65535. PPP clients negotiate
addresses with the server and use the client interface as the route gateway.

SSTP starts with server verification disabled. Verify the CA independently
and edit the installation script to set `verify-server-certificate=yes`
before importing. OpenVPN imports the CA, client certificate and client key
and enables verification. Use an endpoint matching the server certificate
SAN and synchronize the clock first. Use a recent v7 build with support for
file creation, named PEM imports and the selected cipher/auth combination.
Reserve `hashem-mt<ID>-ca.pem`, `hashem-mt<ID>-client.pem` and
`hashem-mt<ID>-key.pem` for script use. Cleanup deletes these exact files.
The CA and both endpoint certificates expire after ten years. Reissue and
reimport the bundle before expiry.

### IPv6 policy

6to4 and GRE6 use a /126 with the server at ::1 and router at ::2.
IPv6 policy matches the LAN interface list. Provide IPv6 destination prefixes
for 6to4. GRE6 accepts both families and applies each prefix to its family.
Split mode uses a separate IPv6 address list named `iran`. Keep it current.
The IPv6 rules masquerade to the tunnel address. Configure IPv6 forwarding
and outbound connectivity for that address on the server and selected exit.
IPv6 DNS redirection uses 2606:4700:4700::1111. The 6to4 policy and kill
switch leave IPv4 traffic, including DNS, untouched.

## Import and verify

1. Save a backup and keep local access. Verify that the LAN interface list
   contains the intended ports, IPv6 firewall support is present for the kill
   switch, and generated interface names and subnets are free. Review existing
   routing marks, firewall ordering and FastTrack connections.
2. Select whole LAN, destination subnets, split Iran or table only. Split Iran
   uses an operator-maintained IPv4 address list named `iran`. With an empty
   list all non-local destinations use the tunnel. Table only leaves policy
   selection to you. Optional DNS redirection routes TCP and UDP port 53 to
   1.1.1.1 even in table-only mode. It does not intercept encrypted DNS.
3. Save both scripts securely. In a terminal enter **Safe Mode** with Ctrl+X,
   then import the file with `/import file-name=hashem.rsc`. Check the route
   table, gateway ping, a fresh LAN connection and its external IP before
   leaving Safe Mode with Ctrl+X. Large imports may exceed Safe Mode history.
4. The kill switch adds a blackhole backup in the selected table for each
   tunneled family. On IPv4-only links it also blocks **all forwarded IPv6
   from the LAN list**, including in split modes.
   Verify the intended failure behavior by pausing the link before relying on it.
5. Re-import after key rotation. Run the previous uninstall script before
   changing protocol or turning off IPv6 leak protection. Run the uninstall script on the router before
   deleting the server link. Imports replace objects tagged for the same ID.
   IDs are local to one panel. Avoid reusing an ID from another panel on the
   same router. Remove downloaded scripts from router storage after use.

The install script may contain router private keys, passwords and PSKs. Keep it and
the panel's `mikrotik.json` and per-link `wg.conf` private. GET exposes only
public link fields. The server private key stays on Linux.


## Panel integration

Resolve the path and endpoint before generating scripts. The router connects
to the supplied endpoint. Linux selects the Iran carrier or the foreign exit.
Call `Defaults` with an assigned ID, allocate required inner addresses and
supply generated credentials before calling `Scripts`. The link JSON omits
every PPP and TLS secret. Store them separately in protected server state,
restore them before export and return `PublicLink()` for list responses.
