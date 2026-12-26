# The license service

A panel that runs on a license checks in with the author's license service, so the
author can see how many servers a license is active on and can revoke, renew or limit it.
A panel with no license checks in too, anonymously, so the author can see how many free
installs exist next to how many are licensed. This is the whole list of what happens.

## What is sent

After startup, licensed panels check every 30–40 minutes when online. Free installs check about every six hours. Failed licensed checks use a backoff of up to four hours plus jitter.

**A panel with a license**, to `https://pdnczone.com/v1/status` (or `https://pdnczone.ir/v1/status`,
whichever answers):

| Field | What it is |
|---|---|
| `token` | the license key text |
| `machine_hash` | this server's license machine hash (the same one the panel shows in Settings) |
| `version` | the panel version |
| `nonce` | random value binding this reply to this request |
| `hw_signals` | hashes of available hardware and OS identifiers |
| `servers`, `tunnels` | locally reported counts |
| `integrity` | result of the panel integrity check |
| `build_digest` | hash of the installed panel build, on release builds |
| `via_tunnel` | whether the check went through one of the panel's own tunnels |

The service associates these signals with a license and machine, customer, version,
first/last seen times and network ASN history. It does not need the raw hardware identifiers.
A change of network or hardware can be legitimate.

**A panel with no license**, to `https://pdnczone.com/v1/ping` (or the `.ir` host):

| Field | What it is |
|---|---|
| `machine_hash` | this server's license machine hash |
| `version` | the panel version |
| `nonce` | request identifier |
| `hw_signals` | hashes of available hardware and OS identifiers, the same ones a licensed panel sends |
| `servers`, `tunnels`, `role` | local counts and server role |
| `integrity`, `pro` | integrity and Pro status flags |
| `build_digest` | hash of the installed panel build, on release builds |

The hardware hashes let the service recognise a blocked server that was reinstalled to get
a new machine hash. The ping sends no customer name, license key or raw hardware identifier. The admin service displays
recent installation hashes, versions, counts, roles, detection reasons, network ASN
and timestamps. Free records expire after about a week of silence. Explicit machine
blocks and release decisions persist separately. This ping is best effort: it is never retried and never goes
through the tunnels, unlike the licensed check above. Only the Iran side of an install pings: a foreign server and the node core
send nothing, so each install is counted once.

## What comes back

A statement signed by a key the author certified with the master key: `ok`, `revoked`,
`expired` or `over_limit`, for this license on this machine. The panel checks both signatures
against the trusted public keys it already has (`license_status.go`).

- A forged or foreign statement is ignored. An `ok` is good for 14 days and is renewed at
  every check; a server that gets no answer for that long stops counting as licensed. A
  server that never had an answer has 14 days from its first run.
- The panel remembers the latest time it has seen and refuses a clock set back by more than
  a day. A fresh signed answer sets that memory to the real time, so a server whose clock was
  wrong gets its license back once the clock is right.
- A refused license keeps its key file; when the author restores it, the next check brings it back.
- There is no setting for this check.

## When a license stops counting

A server that runs on a license which then stops counting is locked (`license_lock.go`):
every Hashem tunnel stops, and the panel answers only its license screen (`E-LIC-07`) until
a valid license is activated. A popup says why.

- `revoked`: at once.
- Expired, `over_limit`, no answer for 14 days, or a clock set back: after three days, with a warning popup in those three days.
- A manual machine block applies at the next successful signed check, including
  participating free installs. An explicit release can only remove the corresponding
  free lock. It grants no Pro access. Removing a paid key cannot lift its lock.
  A global release does not reverse a separate license revocation or per-license ban.
  Offline or modified clients that ignore checks cannot be controlled reliably.
- Nothing is removed: `hashem license lock` gives every Hashem unit but the panel a systemd
  drop-in that keeps it from starting while `/etc/gre-panel/license.locked` exists, and stops it,
  so no watchdog or reboot starts a tunnel again. `hashem license unlock` removes the drop-ins
  and starts what is enabled.

## With no license: one tunnel

An Iran server with no license runs one tunnel (`free_tunnel.go`). The others are stopped the same way
the lock does it, with a drop-in and a flag of their own (`hashem-free-tunnel.conf`,
`/etc/gre-panel/free-tunnel.parked`), so neither rule starts what the other one stopped. Nothing is removed.

- It is decided on the server, from the key files alone; nothing new is sent to the service.
- A genuine key for this server that has `multi_tunnel` turns the rule off, whatever its standing. What
  happens to a license that stopped counting is the section above, with its days of grace.
- While the key files or the tunnels' settings cannot be read, nothing is stopped or started, for up to 30 minutes.
- A node that gets its license from its central is not touched until it has been connected to the central for
  15 minutes without one, or the central has been out of reach for three days.
- Foreign servers and the node core are never touched: the license is on the Iran side.

## When the service cannot be reached directly

An Iran server often cannot reach it. Then the panel asks through its own tunnels: the
foreign panel carries the TLS bytes to `pdnczone.com:443` over the relay the panel already uses
for Telegram and Cloudflare (`tunnel_egress.go`), and the answer is checked here like a direct
one. The relay only reaches an allow-listed set of hosts on port 443; it cannot read or change
the answer, and it learns nothing it did not already carry.

## For people who build the panel

- `panel/license_status.go`: reading and keeping a statement; `panel/license_status_fetch.go`: asking.
- The service's own code lives in the author's site repository, not here.
- `panel/testdata/license_status_fixture.json` was produced by that service with throwaway keys; the
  Go test `TestStatementFromTheWorker` proves the two sides agree on formats.
