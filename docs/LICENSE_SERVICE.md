# The license service

A panel that runs on a license checks in with the author's license service, so the
author can see how many servers a license is active on and can revoke, renew or limit it.
A panel with no license checks in too, anonymously, so the author can see how many free
installs exist next to how many are licensed. This is the whole list of what happens.

## What is sent

Once shortly after start and then about every six hours:

**A panel with a license**, to `https://pdnczone.com/v1/status` (or `https://pdnczone.ir/v1/status`,
whichever answers):

| Field | What it is |
|---|---|
| `token` | the license key text |
| `machine_hash` | this server's license machine hash (the same one the panel shows in Settings) |
| `version` | the panel version |

The service keeps, per license: the customer name from the key, and per server its machine
hash, version, first and last time seen. Nothing else (no IP list, no traffic, no settings).

**A panel with no license**, to `https://pdnczone.com/v1/ping` (or the `.ir` host):

| Field | What it is |
|---|---|
| `machine_hash` | this server's license machine hash |
| `version` | the panel version |

No name, no license, nothing else. The service only keeps a count of recently-seen machine
hashes (each expires after about a week of silence), so free installs show as a number in the
license bot, never a list. This ping is best effort: it is never retried and never goes
through the tunnels, unlike the licensed check above. Only the Iran side of an install pings: a foreign server and the node core
send nothing, so each install is counted once.

## What comes back

A statement signed by a key the author certified with the master key: `ok`, `revoked`,
`expired` or `over_limit`, for this license on this machine. The panel checks both signatures
against the trusted public keys it already has (`license_status.go`).

- A statement can only make a license **stricter**. A missing, old, forged or foreign
  statement is ignored and the local license check decides exactly as before.
- A refused license keeps its key file; when the author restores it, the next check brings it back.
- There is no setting for this check.

## When a license stops counting

A server that runs on a license which then stops counting is locked (`license_lock.go`):
every Hashem tunnel stops, and the panel answers only its license screen (`E-LIC-07`) until
a valid license is activated. A popup says why.

- `revoked`: at once.
- Expired, or `over_limit`: after three days, with a warning popup in those three days.
- A server that never had a license is never locked (free: one tunnel). Removing the key does
  not lift a lock; only a valid license does, and after a revocation or `over_limit` only the
  service's `ok` or a different license.
- Nothing is removed: `hashem license lock` gives every Hashem unit but the panel a systemd
  drop-in that keeps it from starting while `/etc/gre-panel/license.locked` exists, and stops it,
  so no watchdog or reboot starts a tunnel again. `hashem license unlock` removes the drop-ins
  and starts what is enabled.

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
