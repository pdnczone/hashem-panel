# Jafar — SNI Scanner Addon

[فارسی](JAFAR.fa.md)

Jafar is an optional addon inside Hashem (available on every install, no license required) that finds the best VLESS REALITY SNIs across your Hashem servers and applies winners directly to your Xray Reality tunnels with automatic 45-second rollback.

## Where to install Jafar

| Setup | Where to install | What Jafar sees |
| --- | --- | --- |
| **Central + Nodes** | On the **central** panel | This server + every node in `nodes.json` + all tunnels automatically. |
| **Standalone (no central)** | On your Iran (or foreign) panel | This server + every Peer Link peer and Xray tunnel automatically. |
| **Managed Node** | Do **not** install on nodes | The Jafar card links directly to your central panel. |

## How installation & upgrades work

- Hashem **does not embed** the Jafar bundle in the panel binary.
- On **Install**, Hashem downloads the arch-matched bundle (`linux/amd64` or `linux/arm64`) from the Jafar GitHub release, falling back to Hashem's mirror (`https://pdnczone.com/dl/`), and verifies its pinned SHA-256 (`panel/jafar_version.go`) before unpacking. A hash mismatch is always refused.
- **Offline install**: upload a bundle in the Jafar modal (`POST /api/jafar/upload`) or run `hashem jafar install --file <path>` (same SHA-256 verification).
- **Port & HTTPS**: Jafar runs as `jafar.service` on a random port in `30000–39999` (never colliding with Hashem or Sentinel) and automatically uses Hashem's TLS certificate via `jafar.service.d/hashem-tls.conf`.
- **Upgrades**: when a new Hashem version pins a newer Jafar release, Hashem downloads, verifies, and upgrades Jafar while preserving `/var/opt/jafar`.

## Single Sign-On & Roles

- At install, Hashem generates a **dedicated Ed25519 key** (`/etc/gre-panel/jafar-sso.key`, `0600`) separate from `node.key`, writes only its public key to `/opt/jafar/hashem-issuer.pub`, and rotates both on reinstall.
- Clicking **Open Jafar** mints a 60-second, single-use signed token delivered in the URL fragment (`#token=…`, never in query strings or logs).
- **Viewer** accounts are read-only in Jafar.

## Probes without SSH

- Probes and temporary responders run over Hashem's pinned TLS 1.3 **node channel** (or **Peer Link** on standalone installs).
- The central pushes the arch-matched `jafar-probe` binary + SHA-256 over the channel on first use; nodes store it in Hashem's state dir and verify its SHA-256 before every run (no internet download on nodes).
- Iran-side probes enforce `nice -n 15`, `GOMEMLIMIT=128MiB`, max concurrency `≤ 8`, a **70% CPU ceiling**, and pause automatically while Autopilot or a carrier swap is active.
- Foreign-side responders bind a free port in `41000–49999` (never overlapping Hashem, Sentinel, or tunnel ports) for the scan duration only.

## Applying an SNI to an Xray Reality tunnel

1. Hashem pre-checks the new SNI **from the foreign server** (TLS 1.3, X25519, h2, valid certificate); if it fails, Apply is blocked with the exact reason.
2. Confirm dialog shows old → new SNI, every updated REALITY field (`target`, `serverNames`, `serverName`), and how many sold customers use that tunnel.
3. Both ends are updated together and logged in the audit log as `via_jafar`. If the tunnel does not come up within 45 seconds, both ends roll back automatically.

## Connected Apps (Jafar Desktop remote control)

1. Open **Settings → Connected apps**. If HTTPS is off, click **Turn on HTTPS for apps** (issues a local IP certificate on the TLS port without changing browser HTTP access).
2. Click **Connect a new app** to mint a 5-minute single-use code (`hpair_XXXXXXXX-XXXXXXXX`) and display the leaf certificate's DER SHA-256 fingerprint (`SHA256:XX:XX:…`).
3. In Jafar Desktop, compare the fingerprint, pair (HMAC-SHA256 bound to the device's Ed25519 key and fingerprint), and manage your entire Hashem fleet from Jafar's **Hashem** section.
4. Viewer pairings are strictly read-only on the server. Revoking a device immediately closes its SSE stream and rejects the next request (`401`). All mutating calls are audited as `via_app:<device name>`.
